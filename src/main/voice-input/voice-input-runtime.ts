import { shell, systemPreferences, type IpcMainInvokeEvent } from 'electron'
import {
  VOICE_MODEL_ID,
  type VoiceMicrophoneAccess,
  type VoiceResult,
} from '../../shared/voice-input'
import { voiceInputIpcContracts } from '../../shared/voice-input-contract'
import {
  TrustedIpcRegistrationScope,
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { SherpaAsrEngine } from './asr-engine'
import { VoiceInputService } from './voice-input-service'

const MIC_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'

function microphoneAccess(): VoiceMicrophoneAccess {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return 'unknown'
  try {
    const status = systemPreferences.getMediaAccessStatus('microphone')
    return status === 'granted' ||
      status === 'denied' ||
      status === 'restricted' ||
      status === 'not-determined'
      ? status
      : 'unknown'
  } catch {
    return 'unknown'
  }
}

export function createVoiceInputRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let service: VoiceInputService | null = null
  let registrations: TrustedIpcRegistrationScope | null = null
  let cleanups: Array<() => void> = []
  return {
    name: 'voice-input',
    start: () => {
      const trusted = runtime.trustedRendererGuard
      if (!trusted) return
      registrations = new TrustedIpcRegistrationScope()
      const assert = (event: IpcMainInvokeEvent): void => {
        trusted.assert(event)
        if (event.sender.id !== runtime.mainWindow?.webContents.id)
          throw new Error('语音输入仅允许主工作台调用')
      }
      const guard: TrustedRendererGuard = {
        assert,
        isTrusted: (event) =>
          trusted.isTrusted(event) && event.sender.id === runtime.mainWindow?.webContents.id,
        ipcRegistrations: registrations,
      }
      const manager = () => {
        if (!runtime.runtimeComponentManager) throw new Error('语音资源安装器暂不可用')
        return runtime.runtimeComponentManager
      }
      const current = new VoiceInputService({
        resource: () =>
          runtime.runtimeComponentManager
            ?.listRuntimeResources()
            .find((s) => s.componentId === VOICE_MODEL_ID) ?? null,
        install: () => manager().installRuntimeResource(VOICE_MODEL_ID),
        microphone: microphoneAccess,
        createEngine: async (events) => {
          const lease = await manager().acquireRuntimeResource(VOICE_MODEL_ID)
          if (!lease) throw new Error('语音识别模型缺失或损坏，请在 设置 → 组件管理 中修复')
          try {
            return new SherpaAsrEngine(lease.root, {
              ...events,
              onExit: () => {
                lease.release()
                events.onExit()
              },
            })
          } catch (error) {
            lease.release()
            throw error
          }
        },
      })
      service = current
      registerTrustedIpcContract(voiceInputIpcContracts.status, guard, () => current.status())
      registerTrustedIpcContract(voiceInputIpcContracts.install, guard, () => current.install())
      registerTrustedIpcContract(voiceInputIpcContracts.start, guard, () => current.start())
      registerTrustedIpcContract(voiceInputIpcContracts.push, guard, (_event, id, seq, pcm) =>
        current.push(id, seq, pcm),
      )
      registerTrustedIpcContract(voiceInputIpcContracts.finish, guard, (_event, id) =>
        current.finish(id),
      )
      registerTrustedIpcContract(voiceInputIpcContracts.cancel, guard, (_event, id) =>
        current.cancel(id),
      )
      registerTrustedIpcContract(
        voiceInputIpcContracts.openMicrophoneSettings,
        guard,
        async (): Promise<VoiceResult> => {
          if (process.platform !== 'darwin')
            return {
              ok: false,
              error: { code: 'UNSUPPORTED', message: '请在系统设置中允许麦克风' },
            }
          await shell.openExternal(MIC_SETTINGS_URL)
          return { ok: true }
        },
      )
      if (runtime.browserManager) {
        cleanups.push(runtime.browserManager.onMainWorkspaceChanged(() => current.interrupt()))
      }
      const wc = runtime.mainWindow?.webContents
      if (wc) {
        const stop = () => current.interrupt()
        // 只有整页导航（重载、离开工作台）才结束会话；页内路由不算。
        const navigate = (details: { isSameDocument: boolean; isMainFrame: boolean }) => {
          if (details.isMainFrame && !details.isSameDocument) current.interrupt()
        }
        wc.on('render-process-gone', stop)
        wc.on('did-start-navigation', navigate)
        cleanups.push(() => {
          wc.removeListener('render-process-gone', stop)
          wc.removeListener('did-start-navigation', navigate)
        })
      }
    },
    stop: () => {
      cleanups.forEach((cleanup) => cleanup())
      cleanups = []
      registrations?.dispose()
      registrations = null
      service?.dispose()
      service = null
    },
  }
}
