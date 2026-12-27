import type { ContextTarget } from './context-target'
import type { ShowContextMenuInput } from './context-menu-store'

type ContextMenuTriggerElement = HTMLElement

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
])

/**
 * Recognizes standard text controls (<input>/<textarea>) that rely on the main
 * process native editing menu instead of React business menus. Specialized
 * surfaces (SourceTextEditor, xterm hidden helper textarea, Tiptap/CodeMirror)
 * keep their own context menus.
 */
export function isNativeEditableInputTarget(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  if (!element) return false
  const control = element.closest('input, textarea')
  if (!control) return false
  if (control.getAttribute('data-studio-custom-context-menu') === 'true') return false
  if (control.classList.contains('xterm-helper-textarea') || control.closest('.xterm')) return false
  if (control instanceof HTMLTextAreaElement) return !control.disabled
  if (control instanceof HTMLInputElement) {
    if (control.disabled) return false
    const type = (control.getAttribute('type') ?? control.type ?? 'text').toLowerCase()
    return !NON_TEXT_INPUT_TYPES.has(type)
  }
  return false
}

export function isContextMenuKeyboardEvent(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function buildKeyboardContextMenuInput(
  target: ContextTarget,
  element: ContextMenuTriggerElement,
): ShowContextMenuInput {
  const rect = element.getBoundingClientRect()
  return {
    target,
    x: rect.left + Math.min(24, rect.width / 2),
    y: rect.top + Math.min(24, rect.height),
    focusReturn: element,
  }
}
