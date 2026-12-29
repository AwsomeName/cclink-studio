import { BrowserWindow, desktopCapturer, shell } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import {
  localCaptureIpc,
  type CaptureFocusResult,
  type CapturePrepareResult,
} from '../../shared/ipc/local-capture'
import {
  registerTrustedIpcContract,
  TrustedIpcRegistrationScope,
} from '../ipc/trusted-renderer-guard'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import type { RuntimeService } from '../runtime/service-registry'
import { access, containsStudio, listSources, lookupSource, sourceVisible } from './capture-sources'
import { activateWindow } from './mac-windows'

async function openSettings() {
  if (process.platform !== 'darwin') return false
  try {
    await Promise.race([
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }),
      delay(1000),
    ])
  } catch {
    /* Registration is best effort when permission is denied. */
  }
  try {
    await shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
    )
    return true
  } catch {
    return false
  }
}

async function focusWindow(id: string): Promise<CaptureFocusResult> {
  if (process.platform !== 'darwin') return { ok: false, reason: 'unsupported' }
  const result = await activateWindow(id)
  if (!result || (result.found && !result.activated)) return { ok: false, reason: 'failed' }
  if (!result.found) return { ok: false, reason: 'source-gone' }
  for (let i = 0; i < 20 && BrowserWindow.getFocusedWindow(); i++) await delay(50)
  if (BrowserWindow.getFocusedWindow()) return { ok: false, reason: 'failed' }
  const visible = await sourceVisible(id)
  return visible === null ? { ok: false, reason: 'failed' } : { ok: true, windowVisible: visible }
}

export function createLocalCaptureRuntime(runtime: CclinkStudioRuntimeState): RuntimeService {
  let scope: TrustedIpcRegistrationScope | undefined
  return {
    name: 'local-capture',
    start() {
      const { mainWindow: win, trustedRendererGuard: trusted, captureTicket: tickets } = runtime
      if (scope || !win || !trusted) return
      const wc = win.webContents
      const session = wc.session
      const registrations = new TrustedIpcRegistrationScope()
      scope = registrations
      const guard = {
        assert: trusted.assert.bind(trusted),
        isTrusted: trusted.isTrusted.bind(trusted),
        ipcRegistrations: registrations,
      }
      let epoch = 0
      let listing: ReturnType<typeof listSources> | undefined
      const clear = () => {
        epoch++
        tickets.clear()
        listing = undefined
      }
      try {
        wc.on('did-start-loading', clear)
        wc.on('render-process-gone', clear)
        wc.on('destroyed', clear)
        registrations.onDispose(() => {
          clear()
          wc.off('did-start-loading', clear)
          wc.off('render-process-gone', clear)
          wc.off('destroyed', clear)
        })
        session.setDisplayMediaRequestHandler((request, callback) => {
          const video =
            !wc.isDestroyed() &&
            request.frame === wc.mainFrame &&
            request.videoRequested &&
            !request.audioRequested
              ? tickets.consume(request.frame)
              : null
          // Electron 43 can throw synchronously on denial.
          try {
            callback(video ? { video } : {})
          } catch {
            /* The requester receives AbortError. */
          }
        })
        registrations.onDispose(() => session.setDisplayMediaRequestHandler(null))
        registerTrustedIpcContract(localCaptureIpc.access, guard, access)
        registerTrustedIpcContract(localCaptureIpc.openSettings, guard, openSettings)
        registerTrustedIpcContract(localCaptureIpc.listSources, guard, () => {
          const revision = epoch
          return (listing ??= listSources(win).finally(() => {
            if (revision === epoch) listing = undefined
          }))
        })
        registerTrustedIpcContract(
          localCaptureIpc.prepare,
          guard,
          async (_event, id): Promise<CapturePrepareResult> => {
            if (access() !== 'granted') return { ok: false, reason: 'permission' }
            const revision = epoch
            const frame = wc.mainFrame
            try {
              const source = await lookupSource(id)
              if (revision !== epoch || wc.isDestroyed() || frame !== wc.mainFrame)
                return { ok: false, reason: 'failed' }
              if (!source) return { ok: false, reason: 'source-gone' }
              const recursive = id.startsWith('screen:') && containsStudio(win, source.display_id)
              const ticket = tickets.issue(wc.id, frame, { id, name: source.name })
              return ticket
                ? { ok: true, ticket, containsStudio: recursive }
                : { ok: false, reason: 'busy' }
            } catch {
              return { ok: false, reason: 'failed' }
            }
          },
        )
        registerTrustedIpcContract(localCaptureIpc.cancel, guard, (_event, id) =>
          tickets.cancel(id),
        )
        registerTrustedIpcContract(localCaptureIpc.sourceVisible, guard, (_event, id) =>
          sourceVisible(id),
        )
        registerTrustedIpcContract(localCaptureIpc.focusWindow, guard, (_event, id) =>
          focusWindow(id),
        )
      } catch {
        registrations.dispose()
        scope = undefined
        console.warn('[local-capture] 屏幕预览服务不可用')
      }
    },
    stop() {
      scope?.dispose()
      scope = undefined
    },
  }
}
