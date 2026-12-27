import { ipcRenderer } from 'electron'
import { nativeEditIpcEvents, type NativeEditTarget } from '../shared/ipc/native-edit'
import {
  invalidateNativeEdit,
  isContextMenuKeyboardEvent,
  nativeEditControl,
} from '../shared/native-edit-target'

// Only the isolated preload sees both the trusted DOM trigger and the exact element
// losing focus. WebContents alone cannot distinguish two inputs in the same frame.
export function installNativeEditTarget(): () => void {
  let active = false
  const cancel = () => {
    if (active) ipcRenderer.send(nativeEditIpcEvents.target, 'cancel')
    active = false
  }
  const trigger = (event: MouseEvent | KeyboardEvent) => {
    const keyboard = event instanceof KeyboardEvent
    if (!event.isTrusted || (keyboard && (!isContextMenuKeyboardEvent(event) || event.isComposing)))
      return
    cancel()
    if (event.defaultPrevented) return
    // Chromium includes the selected plaintext in context-menu params even when
    // the main process never reads selectionText. Suppress that event at source.
    const credentialMouse =
      !keyboard &&
      event.target instanceof Element &&
      event.target.hasAttribute('data-studio-credential')
    if (credentialMouse) event.preventDefault()
    const control = nativeEditControl(event.target)
    if (!control || control !== document.activeElement) return
    const sensitive = control.type === 'password' || control.hasAttribute('data-studio-credential')
    const target: NativeEditTarget = { sensitive, readOnly: control.readOnly }
    if (keyboard || credentialMouse) {
      const editFlags = {
        canUndo: document.queryCommandEnabled('undo'),
        canRedo: document.queryCommandEnabled('redo'),
        canCut: !sensitive && document.queryCommandEnabled('cut'),
        canCopy: !sensitive && document.queryCommandEnabled('copy'),
        canPaste: !control.readOnly,
        canDelete: document.queryCommandEnabled('delete'),
        canSelectAll: true,
      }
      if (keyboard) {
        // macOS does not generate a context-menu event for Shift+F10.
        event.preventDefault()
        const rect = control.getBoundingClientRect()
        target.keyboard = {
          x: Math.max(0, Math.round(rect.left + Math.min(24, rect.width / 2))),
          y: Math.max(0, Math.round(rect.top + Math.min(24, rect.height))),
          editFlags,
        }
      } else {
        target.credentialMouse = editFlags
      }
    }
    active = true
    ipcRenderer.send(nativeEditIpcEvents.target, target)
  }
  window.addEventListener('contextmenu', trigger, true)
  window.addEventListener('keydown', trigger, true)
  window.addEventListener('blur', cancel, true)
  window.addEventListener(invalidateNativeEdit, cancel)
  return () => {
    cancel()
    window.removeEventListener('contextmenu', trigger, true)
    window.removeEventListener('keydown', trigger, true)
    window.removeEventListener('blur', cancel, true)
    window.removeEventListener(invalidateNativeEdit, cancel)
  }
}

if (typeof window !== 'undefined' && process.isMainFrame) {
  window.addEventListener('pagehide', installNativeEditTarget(), { once: true })
}
