import type { BodyRange } from '@shared/message-parts'
import type { ComposerEditorHandle } from '../agent-composer/composer-handle'
import { rememberInsertedTerminal } from '../agent-composer/inline-terminal-grants'
import type { AgentResourceCandidate } from './view-model'
import { useToastStore } from '../../components/common/Toast'
import { parseMessageParts } from '@shared/message-parts'
import { overlaps, overlapNotice, stripTrailingMentionToken } from './payload'
export type CandidatePicker =
  | { kind: 'resource'; source: 'button' | 'input'; query: string; range?: BodyRange }
  | { kind: 'skill'; query: string; includeCommands: boolean }

export const RESOURCE_BUTTON_PICKER = { kind: 'resource', source: 'button', query: '' } as const

export function candidatePickerFromInput(value: string, caret?: number): CandidatePicker | null {
  const { body: text, files } = parseMessageParts(value)
  const end = caret ?? text.length
  const mention = /(?:^|[^A-Za-z0-9._@-])@([^\s@/]*)$/u.exec(text.slice(0, end))
  if (mention)
    return {
      kind: 'resource',
      source: 'input',
      query: mention[1],
      range: { start: end - mention[1].length - 1, end },
    }
  if (end !== text.length) return null
  const match = /(?:^|\s)(\/)([^\s@/]*)$/.exec(text)
  if (!match) return null
  const query = match[2] ?? ''
  return { kind: 'skill', query, includeCommands: !files.length && /^\s*\/[^\s@/]*$/.test(text) }
}

/** Only a typed @ completion consumes part of the draft. */
export function resourceCompletionDraft(text: string, picker: CandidatePicker | null): string {
  return picker?.kind === 'resource' && picker.source === 'input'
    ? stripTrailingMentionToken(text)
    : text
}

export function pickInlineCandidate(
  editor: ComposerEditorHandle | null,
  picker: CandidatePicker | null,
  item: AgentResourceCandidate,
  scope: string,
  workspaceKey: string | null,
  mounted: import('../../types').AgentMountedResource[] = [],
) {
  if (picker?.kind !== 'resource' || picker.source !== 'input') return false
  const { range, query } = picker
  const warn = (message: string) => useToastStore.getState().show(message, 'warning')
  if (
    !editor ||
    !range ||
    editor.value.slice(range.start, range.end) !== '@' + query ||
    editor.selectionEnd !== range.end
  ) {
    warn('输入内容已变化，请重新选择')
    return true
  }
  if (item.ref.workspaceKey !== undefined && item.ref.workspaceKey !== workspaceKey) {
    warn('此选区属于其他工作空间')
    return true
  }
  const result = editor.insertReference({ ...item, ref: { ...item.ref, workspaceKey } }, range)
  if (result.status === 'rejected') warn(result.reason)
  else if (result.status === 'duplicate') {
    editor.replaceRange(range.start, range.end, '', 'reference')
    const pos = result.caret > range.end ? result.caret - range.end + range.start : result.caret
    editor.setSelectionRange(pos, pos)
    warn('这段内容已在输入框中')
  } else {
    if (item.kind === 'terminal') rememberInsertedTerminal(result, scope)
    if (overlaps(item, mounted)) useToastStore.getState().show(overlapNotice, 'info')
  }
  return true
}
