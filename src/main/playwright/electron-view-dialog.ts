import type { WebContents } from 'electron'

type Answer = (accepted: boolean, text: string) => void
type NativeDialog = [details: { dialogType: string }, answer: Answer]
const SUPPORTED_DIALOG_ELECTRON = '43.10.1'

export function assertViewDialogSupport() {
  if (process.versions.electron !== SUPPORTED_DIALOG_ELECTRON)
    throw new Error('按需连接未验证当前 Electron 网页对话框接口')
}

// Electron starts its own modal before Playwright delivers Page.dialog. On a
// detached View that modal has no parent and can take focus from the workbench.
// This private event belongs to one WebContents, never the global dialog API.
export function scopeViewDialogs(
  contents: WebContents,
  background: () => boolean,
  explicit: () => boolean = () => false,
) {
  const event = '-run-dialog'
  const events = contents as unknown as NodeJS.EventEmitter<{ '-run-dialog': NativeDialog }>
  const listeners = events.rawListeners(event)
  if (listeners.length !== 1 || listeners[0].length !== 2)
    throw new Error('当前 Electron 网页对话框接口不兼容')
  const [native] = listeners

  let pending: { args: NativeDialog; foreground: boolean } | undefined
  let disposed = false
  const run = (...[details, answer]: NativeDialog) => {
    const foreground = !background()
    // A visible page stays native unless this exact page already has an
    // authorized waiter. Opening both prompts races the CDP response.
    if ((foreground && !explicit()) || !['confirm', 'alert'].includes(details.dialogType))
      return native.call(contents, details, answer)
    pending = { args: [details, answer], foreground }
  }
  events.off(event, native)
  events.on(event, run)
  return {
    get pending() {
      return pending?.foreground === false
    },
    returnForegroundToUser() {
      if (!pending?.foreground || disposed || contents.isDestroyed()) return
      const { args } = pending
      pending = undefined
      native.call(contents, ...args)
    },
    closed() {
      pending = undefined
    },
    dispose() {
      if (disposed) return
      disposed = true
      events.off(event, run)
      const cancel = pending?.args[1]
      pending = undefined
      if (contents.isDestroyed()) return
      events.on(event, native)
      try {
        cancel?.(false, '')
      } catch {
        // A concurrent document close may already have invalidated the answer.
        console.warn('[Playwright] 后台网页对话框已失效')
      }
    },
  }
}
