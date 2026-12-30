// The isolated Studio preload and React's ancestor handlers must agree on the target.
const textTypes = new Set(['text', 'search', 'url', 'email', 'tel', 'number', 'password'])

export function nativeEditControl(target: EventTarget | null) {
  const element =
    target instanceof Node && !(target instanceof Element) ? target.parentElement : target
  if (!(element instanceof Element)) return null
  const control = element.closest('input,textarea,.agent-input[contenteditable=true]')
  if (
    !control ||
    control.matches(
      ':disabled, [data-studio-custom-context-menu="true"], .xterm-helper-textarea',
    ) ||
    control.closest('.xterm')
  )
    return null
  if (control instanceof HTMLDivElement && control.matches('.agent-input[contenteditable=true]'))
    return control
  if (control instanceof HTMLTextAreaElement) return control
  return control instanceof HTMLInputElement && textTypes.has(control.type) ? control : null
}

export function isNativeEditableInputTarget(target: EventTarget | null): boolean {
  return nativeEditControl(target) !== null
}

export function isContextMenuKeyboardEvent(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export const invalidateNativeEdit = 'studio:invalidate-native-edit'
