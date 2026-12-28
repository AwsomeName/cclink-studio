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

// Cross-check every identity supplied by a harness. A missing interaction turn is
// valid only when the enclosing snapshot identifies the single active turn.
export function approvalIdentity(
  snapshot: Snapshot,
  requestId: CodexHostRequestId,
  threadId: string,
  turnId: string,
) {
  const matches = entries(snapshot.interactions).filter((row) => row.requestId === requestId)
  if (matches.length !== 1) return
  const entry = matches[0]!
  const interaction = record(entry.interaction)
  const params = record(record(entry.request).params)
  const subject = record(interaction.subject)
  const rows = [entry, interaction, params, subject]
  const conflicts = (value: unknown, expected: string) =>
    value != null &&
    value !== '' &&
    (typeof value !== 'string' || (value.trim() && value !== expected))
  if (
    entry.kind !== 'approval' ||
    conflicts(record(snapshot.thread).id, threadId) ||
    rows.some((row) => conflicts(row.threadId, threadId) || conflicts(row.turnId, turnId))
  )
    return
  const live = entries(record(snapshot.turnsPage).data).find((row) => row.id === turnId)
  if (
    live &&
    ['failed', 'completed', 'interrupted', 'cancelled', 'canceled'].includes(String(live.status))
  )
    return
  // Even when the native classification is incomplete, forward any structured
  // command to the broker for the production-host check. Never use display text.
  const commands = new Set<string>()
  for (const candidate of [params.command, subject.command, record(params.input).command]) {
    if (typeof candidate === 'string' && candidate.trim()) commands.add(candidate.trim())
    if (Array.isArray(candidate) && candidate.every((value) => typeof value === 'string')) {
      const joined = candidate.join(' ').trim()
      if (joined) commands.add(joined)
      // A shell's script is one operand, even if it contains spaces or quotes.
      const flag = candidate.findIndex((arg) => /^-[a-z]*c$/.test(arg))
      if (flag >= 0 && candidate[flag + 1]?.trim()) commands.add(candidate[flag + 1].trim())
    }
  }
  const actions = entries(interaction.actions)
  const allow = actions.find(isSingleUseAllow)
  return {
    digest: fingerprint([entry.request, interaction, entry.turnId, entry.threadId]),
    allowId: text(allow?.id),
    commands: [...commands],
  }
}

function isSingleUseAllow(action: Record<string, unknown>) {
  if (!text(action.id)) return false
  const normalize = (value: unknown) => text(value)?.replace(/[-_ ]/g, '').toLowerCase() ?? ''
  const [effect, kind, id] = [action.effect, action.kind, action.id].map(normalize)
  if (
    [effect, kind, id].some((value) =>
      /session|always|remember|permanent|persistent|forever|^deny|^reject|^decline|^cancel|execpolicyamendment/.test(
        value,
      ),
    )
  )
    return false
  const single = (value: string) => ['allowonce', 'allow', 'accept', 'acceptonce'].includes(value)
  return single(effect) || single(kind) || (!effect && !kind && single(id))
}
