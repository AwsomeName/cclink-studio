import type { CodexHostRequestId } from '../../shared/codexhost-session'
import { createHash } from 'node:crypto'
import { codexCommand, codexPatch, expandsCodexGrant } from '../agent-core/tools/codex-approval'
import { posix } from 'node:path'
import type { RemoteTurnRequest } from '../agent-core/tools/agent-tool-authorization-broker'
import { pathWithinWorkspace } from '../agent-core/tools/remote-tool-authorization-input'
import { record, text } from './codexhost-client'

type Snapshot = Record<string, unknown>
function entries(value: unknown) {
  return Array.isArray(value) ? value.map(record) : []
}

/** Never classify a display title, truncated description or the executing agent's reason. */
export function hostOperation(
  snapshot: Snapshot,
  requestId: CodexHostRequestId,
  threadId: string,
  turnId: string,
  workspacePath: string,
): RemoteTurnRequest['operation'] | undefined {
  const matches = entries(snapshot.interactions).filter((row) => row.requestId === requestId)
  if (matches.length !== 1) return
  const entry = matches[0]!
  const request = record(entry.request)
  const params = record(request.params)
  const subject = record(record(entry.interaction).subject)
  if (
    entry.kind !== 'approval' ||
    params.turnId !== turnId ||
    [record(snapshot.thread).id, entry.threadId, params.threadId, subject.threadId].some(
      (id) => id != null && id !== threadId,
    ) ||
    (subject.turnId != null && subject.turnId !== turnId) ||
    expandsCodexGrant(params) ||
    expandsCodexGrant(subject) ||
    (subject.cwd != null && subject.cwd !== params.cwd) ||
    (subject.itemId != null && subject.itemId !== params.itemId) ||
    entry.truncated ||
    request.truncated ||
    params.truncated ||
    params.inputTruncated ||
    params.requiresExplicitApproval ||
    params.permissions ||
    params.permissionMode ||
    params.requiresUserConfirmation ||
    params.permissionProfile ||
    params.proposedNetworkPolicyAmendments ||
    (record(snapshot.thread).cwd && record(snapshot.thread).cwd !== workspacePath)
  )
    return
  const turn = entries(record(snapshot.turnsPage).data).find((t) => t.id === turnId)
  if (!turn || turn.status !== 'inProgress' || turn.itemsView === 'summary') return
  const item = entries(turn.items).find((t) => t.id === params.itemId)
  if (request.method === 'item/commandExecution/requestApproval') {
    const { command, cwd } = params
    if (
      typeof command !== 'string' ||
      !command.trim() ||
      command.includes('\0') ||
      typeof cwd !== 'string' ||
      !posix.isAbsolute(cwd) ||
      !pathWithinWorkspace(workspacePath, cwd) ||
      (item &&
        (item.type !== 'commandExecution' ||
          item.command !== command ||
          (item.cwd && item.cwd !== cwd))) ||
      (subject.command != null && subject.command !== command)
    )
      return
    return { ...codexCommand(params), workspacePath }
  }
  if (
    request.method !== 'item/fileChange/requestApproval' ||
    !text(params.itemId) ||
    item?.type !== 'fileChange' ||
    item.truncated
  )
    return
  const changes = entries(item.changes)
  if (!changes.length) return
  for (const change of changes) {
    const kind = record(change.kind)
    if (
      !['add', 'update', 'delete'].includes(String(kind.type)) ||
      typeof change.diff !== 'string' ||
      !change.diff.trim() ||
      change.truncated ||
      typeof change.path !== 'string' ||
      !pathWithinWorkspace(workspacePath, change.path) ||
      kind.movePath ||
      kind.move_path
    )
      return
  }
  return { ...codexPatch(changes), workspacePath }
}

export function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
