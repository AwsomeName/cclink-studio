import type { BodyRange, NewReference, InsertResult } from '@shared/message-parts'
export type ComposerEditType =
  | 'typing'
  | 'delete'
  | 'reference'
  | 'voice'
  | 'composition'
  | 'paste'
  | 'external'
export type ReferenceResult =
  | InsertResult
  | { status: 'duplicate'; id: string; caret: number; value: string }
export interface ComposerEditorHandle {
  readonly element: HTMLElement
  readonly value: string
  readonly draft: string
  readonly disabled: boolean
  readonly placeholder: string
  readonly selectionStart: number
  readonly selectionEnd: number
  readonly isComposing: boolean
  isFocused(): boolean
  focus(options?: FocusOptions): void
  recall(value: string): void
  select(): void
  setSelectionRange(start: number, end: number): void
  replaceRange(start: number, end: number, text: string, edit?: ComposerEditType): void
  insertReference(item: NewReference, range?: BodyRange): ReferenceResult
  flashReference(id: string): void
}
export const composerHandles = new WeakMap<Element, ComposerEditorHandle>()
export function composerHandleOf(element: Element | null) {
  const target = element?.closest('.agent-input')
  return target ? (composerHandles.get(target) ?? null) : null
}
