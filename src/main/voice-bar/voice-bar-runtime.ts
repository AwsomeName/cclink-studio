import { app } from 'electron'
import { dirname, join } from 'node:path'
import { voiceBarIpcContracts } from '../../shared/voice-bar-contract'
import { voiceBarIpcEvents } from '../../shared/voice-bar'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
  UntrustedIpcSenderError,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeWindowOptions } from '../runtime/bootstrap-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { resolveMainRendererEntryUrl } from '../runtime/main-window'
import { VoiceBarService } from './voice-bar-service'
import { accountScope, VoiceBarStateStore } from './voice-bar-state-store'
import { createVoiceBarView } from './voice-bar-view'

export function createVoiceBarRuntime(
  runtime: CclinkStudioRuntimeState,
  options: RuntimeWindowOptions,
): RuntimeService {
  let registrations: TrustedIpcRegistrationScope | undefined
  function stop() {
    registrations?.dispose()
    registrations = undefined
  }
  return {
    name: 'voice-bar',
    stop,
    start() {
      const { mainWindow: win, settingsService: settings, trustedRendererGuard: trusted } = runtime
      if (!win || !settings || !trusted || registrations) return
      try {
        registrations = new TrustedIpcRegistrationScope()
        const entry = new URL(
          'voice-bar.html',
          resolveMainRendererEntryUrl({ ...options, isDev: runtime.isDev }),
        ).href
        const preload = join(dirname(options.preloadPath), 'voiceBar.js')
        const service = new VoiceBarService({
          win,
          settings,
          positions: new VoiceBarStateStore(app.getPath('userData')),
          scope: () => accountScope(runtime.cclinkAuthService?.currentSession().user?.id),
          create: (crash, blur) => createVoiceBarView(win, preload, entry, crash, blur),
          notify(bar) {
            if (bar && !bar.isDestroyed()) bar.send(voiceBarIpcEvents.changed)
            if (!win.isDestroyed()) win.webContents.send(voiceBarIpcEvents.changed)
          },
        })
        const guard = (allowBar: boolean): TrustedRendererGuard => ({
          ipcRegistrations: registrations,
          isTrusted(event) {
            if (win.isDestroyed()) return false
            if (event.sender === win.webContents) return trusted.isTrusted(event)
            return (
              allowBar &&
              service.owns(event.sender) &&
              !!event.senderFrame &&
              event.senderFrame === event.sender.mainFrame &&
              event.senderFrame.url === entry
            )
          },
          assert(event) {
            if (!this.isTrusted(event)) throw new UntrustedIpcSenderError()
          },
        })
        registerTrustedIpcContract(voiceBarIpcContracts.getSnapshot, guard(true), () =>
          service.snapshot(),
        )
        registerTrustedIpcContract(voiceBarIpcContracts.command, guard(true), (event, cmd) =>
          service.command(cmd, service.owns(event.sender)),
        )
        registerTrustedIpcContract(voiceBarIpcContracts.layout, guard(false), (_event, report) =>
          service.layout(report),
        )
        registrations.onDispose(service.stop)
        service.start()
      } catch (error) {
        stop()
        console.warn('[VoiceBar] 控制栏初始化失败', error)
      }
    },
  }
}
