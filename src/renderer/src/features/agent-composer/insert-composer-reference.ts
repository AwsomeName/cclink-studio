import { rememberInsertedTerminal } from './inline-terminal-grants'
import type { AgentMountedResource } from '../../types'
import { MAX_AGENT_MESSAGE_LENGTH } from '@shared/agent-protocol'
import { useToastStore } from '../../components/common/Toast'
import {
  resourceKey,
  referenceLimit,
  isSelection,
  legacyLimit,
} from '../agent-conversations/payload'
import type { ComposerEditorHandle } from './composer-handle'
import {
  insertReferenceAt,
  parseMessageParts,
  referenceAnchor,
  type BodyRange,
  type NewReference,
} from '@shared/message-parts'
import type { ReferenceResult } from './composer-handle'

export function insertComposerReference(
  value: string,
  item: NewReference,
  range: BodyRange,
  validate?: (value: string) => string | undefined,
): ReferenceResult {
  const { body, refs } = parseMessageParts(value)
  const key = resourceKey(item)
  const duplicate =
    key && refs.find((r) => item.ref.workspaceKey === r.ref.workspaceKey && key === resourceKey(r))
  if (duplicate) {
    const anchor = referenceAnchor(duplicate)
    return {
      status: 'duplicate',
      id: duplicate.id,
      caret: body.indexOf(anchor) + anchor.length,
      value,
    }
  }
  const result = insertReferenceAt(value, item, range)
  const reason = result.status === 'inserted' && validate?.(result.value)
  return reason ? { status: 'rejected', reason, value } : result
}

export function migrateSelections(
  input: string,
  mountedResources: AgentMountedResource[],
  workspaceKey: string | null,
  maxLength = MAX_AGENT_MESSAGE_LENGTH,
) {
  const remaining = mountedResources.filter((r) => !isSelection(r))
  for (const item of mountedResources.filter(isSelection)) {
    const end = parseMessageParts(input).body.length
    const result = insertComposerReference(
      input,
      { ...item, ref: { ...item.ref, workspaceKey: item.ref.workspaceKey ?? workspaceKey } },
      { start: end, end },
      (value) =>
        value.length > maxLength ? legacyLimit : referenceLimit(value, remaining, workspaceKey),
    )
    if (result.status === 'rejected') remaining.push({ ...item, detail: legacyLimit })
    else input = result.value
  }
  return { input, mountedResources: remaining }
}

export function insertIntoDraft(
  target: {
    scope: string
    editor: ComposerEditorHandle | null
    value: string
    write: (value: string) => void
    onInsert?: (id: string) => void
    validate: (value: string) => string | undefined
  },
  item: NewReference,
) {
  const { editor, value, write, validate } = target
  if (editor && editor.draft !== value) throw Error('当前会话草稿已变化，请重新选择')
  const result = editor
    ? editor.insertReference(item)
    : insertComposerReference(value, item, { start: 0, end: 0 }, validate)
  if (result.status === 'rejected') throw Error(result.reason)
  if (result.status === 'duplicate') {
    useToastStore.getState().show('已定位到输入框中已有的引用', 'info')
    return false
  }
  if (item.kind === 'terminal' && item.ref.selectedText === undefined)
    rememberInsertedTerminal(result, target.scope)
  if (!editor) write(result.value)
  target.onInsert?.(result.id)
  return true
}
