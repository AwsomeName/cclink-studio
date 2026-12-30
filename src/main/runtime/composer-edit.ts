import type { WebContents } from 'electron'

// Chromium does not issue historyRedo for programmatic edits. Dispatch the
// same cancellable beforeinput in the Studio shell, without reading text.
export function editHistory(wc: WebContents, command: 'undo' | 'redo') {
  const native = () => {
    if (!wc.isDestroyed()) wc[command]()
  }
  if (!wc.executeJavaScript) return native()
  const type = command === 'undo' ? 'historyUndo' : 'historyRedo'
  void wc
    .executeJavaScript(
      `(() => {
 const field=document.activeElement
 return field?.matches('.agent-input[contenteditable=true]') &&
 !field.dispatchEvent(new InputEvent('beforeinput',{inputType:'${type}',bubbles:true,cancelable:true}))
 })()`,
    )
    .then((handled) => {
      if (!handled && wc.isFocused()) native()
    })
    .catch(() => undefined)
}
