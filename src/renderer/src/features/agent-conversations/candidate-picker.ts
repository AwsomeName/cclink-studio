import { parseMessageParts } from '@shared/message-parts'
import { stripTrailingMentionToken } from './payload'
export type CandidatePicker =
  | { kind: 'resource'; source: 'button' | 'input'; query: string }
  | { kind: 'skill'; query: string; includeCommands: boolean }

export const RESOURCE_BUTTON_PICKER = { kind: 'resource', source: 'button', query: '' } as const

export function candidatePickerFromInput(value: string): CandidatePicker | null {
  const { body: text, files } = parseMessageParts(value)
  const match = /(?:^|\s)([@/])([^\s@/]*)$/.exec(text)
  if (!match) return null
  const query = match[2] ?? ''
  return match[1] === '@'
    ? { kind: 'resource', source: 'input', query }
    : { kind: 'skill', query, includeCommands: !files.length && /^\s*\/[^\s@/]*$/.test(text) }
}

/** Only a typed @ completion consumes part of the draft. */
export function resourceCompletionDraft(text: string, picker: CandidatePicker | null): string {
  return picker?.kind === 'resource' && picker.source === 'input'
    ? stripTrailingMentionToken(text)
    : text
}
