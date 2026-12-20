import type { WebContents } from 'electron'

type Answer = (accepted: boolean, text: string) => void
type NativeDialog = [details: { dialogType: string }, answer: Answer]
const SUPPORTED_DIALOG_ELECTRON = '43.1.1'

export function assertViewDialogSupport() {
  if (process.versions.electron !== SUPPORTED_DIALOG_ELECTRON)
    throw new Error('按需连接未验证当前 Electron 网页对话框接口')
}

// Electron starts its own modal before Playwright delivers Page.dialog. On a
// detached View that modal has no parent and can take focus from the workbench.
// This private event belongs to one WebContents, never the global dialog API.
export function scopeViewDialogs(contents: WebContents, background: () => boolean) {
  const event = '-run-dialog'
  const events = contents as unknown as NodeJS.EventEmitter<{ '-run-dialog': NativeDialog }>
  const listeners = events.rawListeners(event)
  if (listeners.length !== 1 || listeners[0].length !== 2)
    throw new Error('当前 Electron 网页对话框接口不兼容')
  const [native] = listeners

  let pending: Answer | undefined
  let disposed = false
  const run = (...[details, answer]: NativeDialog) => {
    if (!background() || !['confirm', 'alert'].includes(details.dialogType))
      return native.call(contents, details, answer)
    // Playwright answers via Page.handleJavaScriptDialog. Retain the native
    // cancellation callback only until Chromium acknowledges or we disconnect.
    pending = answer
  }
  events.off(event, native)
  events.on(event, run)
  return {
    get pending() {
      return !!pending
    },
    closed() {
      pending = undefined
    },
    dispose() {
      if (disposed) return
      disposed = true
      events.off(event, run)
      const cancel = pending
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
