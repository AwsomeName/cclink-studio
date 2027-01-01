import { managesCodexHostApproval } from '../../shared/codexhost-session'
import type { PermissionMode } from '../../shared/settings-constants'
import { randomUUID } from 'node:crypto'
import {
  CollaborationGuard,
  remoteNode,
  type RunReservation,
} from '../session-delegation/collaboration'
import type { Initiator, DelegationWake, UpdateDelegation } from '../session-delegation/wake'
import { hostname } from 'node:os'
import type { CodexHostPolicy, CodexHostUsage } from '../../shared/hosts'
import type {
  CodexHostHarnessOption,
  CodexHostSessionChangedEvent,
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostTurnView,
} from '../../shared/codexhost-session'
import type {
  CodexHostMachine,
  CodexHostPrepareOpenResult,
  CodexHostProjectList,
} from '../../shared/codexhost-workspace'
import type { RemoteWorkspaceRef } from '../../shared/workspace-ref'
import { scopedSessionId, sessionKey } from './codexhost-session-key'
import { CodexHostSessionError } from './codexhost-session-service'

import {
  type DelegatedSessionSnapshot,
  type TrackedDelegation,
  type DelegatedInteractionSummary,
  type DelegatedCommandStepSummary,
  clipText,
  MAX_DELEGATE_TASK_LENGTH,
  formatSnapshot,
  isDelegationTerminal,
  followSubmitted,
  watchFailure,
  waitForSessions,
  sessionIds,
  turnStatus,
} from '../session-delegation/delegation'
export {
  MAX_DELEGATE_TASK_LENGTH,
  MAX_DELEGATE_WAIT_MS,
  DEFAULT_DELEGATE_WAIT_MS,
  MAX_DELEGATE_PARALLEL_SESSIONS,
  type DelegatedSessionSnapshot,
  type DelegatedSessionStatus,
  type DelegatedInteractionSummary,
  type DelegatedCommandStepSummary,
} from '../session-delegation/delegation'
import type { DelegatedSessionStatus } from '../session-delegation/delegation'

export const CHAT_REQUIRED =
  '请先打开该主机的远程项目，在右侧 Agent 面板发送第一条消息，允许 Studio 在此主机对话。如出现开启对话提示，请勾选并点击「确认开启并发送」。'

const UNREADABLE = '远程会话已无法读取，本次授权已结束。任务状态未知，请本人到远程会话核对。'
/** A new thread can be missing from the Host's folder list for a few seconds. */
const UNREADABLE_AFTER_MS = 10_000
const MAX_COMMAND_OUTPUT_CHARS = 1500
const MAX_TRACKED_SESSIONS = 500
const DELEGATION_ORIGIN_TAG = '[CCLink Studio 跨主机任务]'

type RemoteSlot = RunReservation & { submitting: boolean; accepted: boolean }

interface Task extends TrackedDelegation {
  usage: CodexHostUsage
  turn: string
  /** Since when every read has failed to find the thread. */
  missingSince?: number
  result?: DelegatedSessionSnapshot
  stop?: () => void
  updateWake?: UpdateDelegation
  verifyWakeTurn?: 'registering' | 'committed'
  watchError?: DelegatedSessionSnapshot['watchError']
  active: AbortController
  cancelled: AbortController
}

export interface Submission {
  permissionMode?: PermissionMode
  caller: Initiator
  source: CodexHostUsage['source']
  check: (sessionId?: string) => void
  signal?: AbortSignal
  afterSubmit?: { invalidated: AbortSignal; waitSignal?: AbortSignal }
}

export interface CodexHostDelegationSessionsPort {
  isChatEnabled(machineId: string): boolean
  pinMachine(machineId: string): () => void
  ensureMachineOnline(
    machineId: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<void>
  listHarnesses(
    machineId: string,
    refresh?: boolean,
    check?: () => void,
  ): Promise<CodexHostHarnessOption[]>
  listWorkspace(ref: RemoteWorkspaceRef): Promise<{
    sessions: CodexHostSessionSummary[]
    chatEnabled: boolean
    link: string
    listError?: string
  }>
  createSession(input: {
    studioDelegation?: true
    delegatedMode?: PermissionMode
    onAccepted?: () => void
    ref: RemoteWorkspaceRef
    harness: string
    text: string
    check?: (sessionId?: string) => void
  }): Promise<CodexHostSessionSummary & { turnId?: string }>
  sendMessage(input: {
    delegatedMode?: PermissionMode
    onAccepted?: () => void
    sessionId: string
    text: string
    check?: (sessionId?: string) => void
    previousTurn?: string
  }): Promise<{ turnId?: string }>
  readSession(
    sessionId: string,
    includeHistory?: boolean,
    mode?: 'delegation',
  ): Promise<CodexHostSessionView>
  interrupt(input: {
    sessionId: string
    ref: RemoteWorkspaceRef
    turnId: string
    epoch: string
    check?: () => void
  }): Promise<void>
  subscribe(listener: (event: CodexHostSessionChangedEvent) => void): () => void
}

export interface CodexHostDelegationHostPolicyPort {
  isCodexHostRevoked(machineId: string, conversationId: string): boolean
  revokeCodexHost(machineId: string, conversationId: string): Promise<void>
  getCodexHostPolicy(machineId: string): CodexHostPolicy
  linkedAliasesForCodexHost?(machineId: string): string[]
}

export interface CodexHostDelegationProviderPort {
  listMachines(): CodexHostMachine[]
  listProjects(machineId: string, check?: () => void): Promise<CodexHostProjectList>
  prepareOpen(
    machineId: string,
    requestedPath: string,
    owner?: number,
    resolveOnly?: boolean,
    check?: () => void,
  ): Promise<CodexHostPrepareOpenResult>
}

export interface CodexHostDelegationServiceOptions {
  wake?: DelegationWake
  connectionIdentity?: (machineId: string) => string | undefined
  changed?: () => void
  notifyUnreadable?: (sessionId: string, message: string) => void
  provider: () => CodexHostDelegationProviderPort | null
  sessions: () => CodexHostDelegationSessionsPort | null
  hosts: () => CodexHostDelegationHostPolicyPort | null
  /** True when the connection's current address belongs to this computer (self-loop protection). */
  isThisMachine?: (machineId: string) => boolean
  /** Allow targeting loopback hosts (only for controlled local integration tests). */
  allowLoopbackSelf?: boolean
  now?: () => number
}

function normalizeText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
}

function remoteRefFor(machineId: string, path: string): RemoteWorkspaceRef {
  return {
    kind: 'remote',
    transport: 'codexhost',
    endpointId: machineId,
    workspaceId: path,
    path,
  }
}

function turnInteractions(view: CodexHostSessionView, turn = view.activeTurnId) {
  if (!turn) return view.interactions
  return view.interactions.filter(
    (item) => (item.turnId ?? view.activeTurnId ?? view.turns.at(-1)?.id) === turn,
  )
}

function waitingRequests(view: CodexHostSessionView, turn: string) {
  return turnInteractions(view, turn).map((item) => item.requestId)
}

function deriveStatus(view: CodexHostSessionView, expectedTurnId?: string): DelegatedSessionStatus {
  const interactions = turnInteractions(view, expectedTurnId)
  if (interactions.length > 0) {
    // An empty questions array means the question requires the Host Web interface.
    const hasQuestion = interactions.some((item) => item.questions !== undefined)
    return hasQuestion ? 'waiting_question' : 'waiting_approval'
  }
  if (expectedTurnId) {
    const matched = view.turns.find((turn) => turn.id === expectedTurnId)
    if (!matched) {
      // Newly submitted turn has not appeared in the remote snapshot yet: never confuse it with an older completed turn.
      return view.link === 'auth-failed' ? 'failed' : 'running'
    }
    if (view.activeTurnId === expectedTurnId) {
      if (matched.state === 'waiting-question') return 'waiting_question'
      if (matched.state === 'waiting-approval') return 'waiting_approval'
      return 'running'
    }
    return turnStatus(matched.state, view.link)
  }
  const latest = view.turns.at(-1)
  if (view.activeTurnId) {
    if (latest?.state === 'waiting-question') return 'waiting_question'
    if (latest?.state === 'waiting-approval') return 'waiting_approval'
    return 'running'
  }
  if (!latest) {
    return view.link === 'offline' || view.link === 'auth-failed' ? 'offline' : 'unknown'
  }
  return turnStatus(latest.state, view.link)
}

function extractLatestReply(
  turns: CodexHostTurnView[],
  expectedTurnId?: string,
): {
  reply: string
  recentCommands: DelegatedCommandStepSummary[]
  changedFiles: string[]
  error?: string
} {
  const latest = expectedTurnId ? turns.find((turn) => turn.id === expectedTurnId) : turns.at(-1)
  if (!latest) return { reply: '', recentCommands: [], changedFiles: [] }

  const assistantChunks: string[] = []
  const commands: DelegatedCommandStepSummary[] = []
  const files = new Set<string>()

  for (const item of latest.items) {
    if (item.kind === 'assistant' && item.text.trim()) {
      assistantChunks.push(item.text.trim())
    } else if (item.kind === 'command') {
      const outputClipped = item.output
        ? clipText(item.output.trim(), MAX_COMMAND_OUTPUT_CHARS).text
        : undefined
      commands.push({
        command: item.command,
        status: item.status,
        ...(item.exitCode !== undefined ? { exitCode: item.exitCode } : {}),
        ...(outputClipped ? { outputSnippet: outputClipped } : {}),
      })
    } else if (item.kind === 'file-change') {
      for (const path of item.paths) files.add(path)
    }
  }

  return {
    reply: assistantChunks.join('\n\n'),
    recentCommands: commands.slice(-10),
    changedFiles: [...files].slice(0, 50),
    ...(latest.error ? { error: latest.error } : {}),
  }
}

export function buildDelegatedTaskPrompt(task: string): string {
  const trimmed = task.trim()
  if (trimmed.includes(DELEGATION_ORIGIN_TAG)) {
    throw new Error('检测到嵌套跨主机委派任务标记，已拦截以防止循环委派')
  }
  return [
    `${DELEGATION_ORIGIN_TAG} 来源主机：${hostname()}`,
    '请在当前项目目录中直接完成下方任务并给出清晰、可核验的结果摘要。不要再反向委派回发起主机。',
    '',
    trimmed,
  ].join('\n')
}

export class CodexHostDelegationService {
  private readonly tracked = new Map<string, Task>()
  private readonly pending = new Set<{
    machineId: string
    conversationId: string
    sessionId?: string
    changed: AbortController
    invalidated: AbortController
  }>()
  private readonly inFlightSessions = new Set<string>()
  private readonly now: () => number
  private readonly guard: CollaborationGuard

  constructor(private readonly options: CodexHostDelegationServiceOptions) {
    this.now = options.now ?? Date.now
    this.guard = options.wake?.guard ?? new CollaborationGuard()
  }

  private requirePorts() {
    const provider = this.options.provider()
    const sessions = this.options.sessions()
    const hosts = this.options.hosts()
    if (!provider || !sessions || !hosts) {
      throw new Error('CodexHost 跨主机协作服务尚未就绪，请稍后重试')
    }
    return { provider, sessions, hosts }
  }

  private assertNotSelfLoop(machine: CodexHostMachine): void {
    if (this.options.allowLoopbackSelf) return
    if (machine.originKind === 'loopback') {
      throw new Error(`主机「${machine.name}」指向本机回环地址，已禁止自我委派以防止循环`)
    }
    if (this.options.isThisMachine?.(machine.id)) {
      throw new Error(`主机「${machine.name}」的地址就是本机，已禁止自我委派以防止循环`)
    }
  }

  /** For a machine already bound to a session: never falls back to name matching. */
  private authorizedMachineById(machineId: string): CodexHostMachine {
    const { provider, hosts } = this.requirePorts()
    const machine = provider.listMachines().find((item) => item.id === machineId)
    if (
      !machine ||
      (this.options.connectionIdentity && !this.options.connectionIdentity(machineId))
    )
      throw new Error('该目标不是已配对的 CodexHost 主机或已移除，请重新配对后再试')
    this.assertNotSelfLoop(machine)
    if (hosts.getCodexHostPolicy(machineId).blockAi) throw Error('此主机已禁止 AI 申请')
    return machine
  }

  /** Connecting and resolving can take long enough for the user to cancel or withdraw access. */
  private assertMaySubmit(machineId: string, signal?: AbortSignal): void {
    if (signal?.aborted) throw new Error('本轮已取消，内容未发送到远程主机')
    this.authorizedMachineById(machineId)
  }

  /** Resolves a host by exact machineId or unambiguous name/alias match, enforcing AI authorization. */
  resolveAuthorizedMachine(hostQuery: string): {
    machine: CodexHostMachine
    policy: CodexHostPolicy
    aliases: string[]
  } {
    const { provider, hosts } = this.requirePorts()
    const query = hostQuery.trim()
    if (!query) throw new Error('请指定远程主机名称或 machineId')

    const allMachines = provider.listMachines()
    if (!allMachines.length) {
      throw new Error('当前没有已配对的 CodexHost 远程主机，请先在「设置 → CodexHost」中配对')
    }

    const wanted = normalizeText(query)
    const withMeta = allMachines.map((machine) => ({
      machine,
      aliases: hosts.linkedAliasesForCodexHost?.(machine.id) ?? [],
    }))

    // 1. Exact machineId
    let matched = withMeta.filter((item) => item.machine.id === query)
    // Never reinterpret a stale machine identifier as another machine's name.
    if (!matched.length && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(query))
      throw Error('未找到指定的 CodexHost 主机')
    // 2. Exact normalized name or linked alias
    if (!matched.length) {
      matched = withMeta.filter(
        (item) =>
          normalizeText(item.machine.name) === wanted ||
          item.aliases.some((alias) => normalizeText(alias) === wanted),
      )
    }
    // 3. Unique substring match on name or alias. "-" normalizes to nothing and must match nothing.
    if (!matched.length && wanted) {
      matched = withMeta.filter(
        (item) =>
          normalizeText(item.machine.name).includes(wanted) ||
          item.aliases.some((alias) => normalizeText(alias).includes(wanted)),
      )
    }

    if (!matched.length) throw Error('未找到指定的 CodexHost 主机')
    if (matched.length > 1) throw Error('主机名不唯一，请改用 machineId')
    const found = matched[0]!
    this.authorizedMachineById(found.machine.id)
    return { ...found, policy: hosts.getCodexHostPolicy(found.machine.id) }
  }

  listHosts() {
    const { provider, hosts } = this.requirePorts()
    return provider.listMachines().flatMap((machine) => {
      try {
        this.authorizedMachineById(machine.id)
        return [
          {
            machineId: machine.id,
            name: machine.name,
            note: hosts.getCodexHostPolicy(machine.id).note ?? '',
          },
        ]
      } catch {
        return []
      }
    })
  }

  usage(): CodexHostUsage[] {
    return [...this.tracked.values()].filter((t) => !t.result).map((t) => ({ ...t.usage }))
  }

  async revoke(grantId: string) {
    const grant = this.usage().find((u) => u.grantId === grantId)
    if (!grant) throw Error('这项授权已失效')
    await this.requirePorts().hosts.revokeCodexHost(grant.machineId, grant.conversationId)
  }

  private forget(t: Task, reason?: typeof UNREADABLE) {
    if (this.tracked.get(t.sessionId) !== t) return
    this.tracked.delete(t.sessionId)
    t.active.abort()
    t.cancelled.abort(reason)
    t.stop?.()
    this.options.wake?.cancel(
      t.usage.conversationId,
      'codexhost',
      t.sessionId,
      t.turn,
      reason ? 'notified' : 'failed',
    )
    this.options.changed?.()
    if (reason) this.options.notifyUnreadable?.(t.sessionId, reason)
  }

  accessChanged(machineId: string, conversationId?: string) {
    const invalid =
      !!conversationId ||
      !this.options
        .provider()
        ?.listMachines()
        .some((m) => m.id === machineId) ||
      this.options.hosts()?.getCodexHostPolicy(machineId).blockAi
    for (const p of this.pending)
      if (p.machineId === machineId && (!conversationId || p.conversationId === conversationId))
        (invalid ? p.invalidated : p.changed).abort()
    if (invalid)
      for (const t of this.tracked.values())
        if (
          t.machineId === machineId &&
          (!conversationId || t.usage.conversationId === conversationId)
        )
          this.forget(t)
  }

  takeover(id: string) {
    for (const p of this.pending) if (p.sessionId === id) p.invalidated.abort()
    const task = this.tracked.get(id)
    if (task && !task.result) this.forget(task)
  }

  invalidateMachine(id: string) {
    for (const p of this.pending) if (p.machineId === id) p.invalidated.abort()
    for (const t of this.tracked.values()) if (t.machineId === id) this.forget(t)
  }

  closeConversation(id: string) {
    for (const p of this.pending) if (p.conversationId === id) p.invalidated.abort()
    for (const t of this.tracked.values()) if (t.usage.conversationId === id) this.forget(t)
  }

  dispose() {
    this.options.wake?.disable('codexhost')
    for (const p of this.pending) p.invalidated.abort()
    for (const t of this.tracked.values()) this.forget(t)
  }

  /** Capture the exact target, including the host behind a follow-up. Never trust a second host argument. */
  request(
    caller: Initiator,
    target: { host: string } | { sessionId: string; interrupt: boolean },
    end?: AbortSignal,
  ) {
    const { provider, hosts, sessions } = this.requirePorts()
    const task = 'sessionId' in target ? this.owned(target.sessionId, caller) : undefined
    const resolve = () =>
      'host' in target
        ? this.resolveAuthorizedMachine(target.host).machine
        : this.authorizedMachineById(this.owned(target.sessionId, caller).machineId)
    const machine = resolve()
    const machineId = machine.id
    const facts = () => {
      const m = resolve()
      return {
        id: m.id,
        name: m.name,
        duplicateName: provider
          .listMachines()
          .some(
            (other) =>
              other.id !== m.id && other.name.trim().toLowerCase() === m.name.trim().toLowerCase(),
          ),
        origin: this.options.connectionIdentity?.(m.id),
        policy: hosts.getCodexHostPolicy(m.id),
        revoked: hosts.isCodexHostRevoked(m.id, caller.id),
        chat: sessions.isChatEnabled(m.id),
      }
    }
    const initial = facts()
    // Only a real loss of access invalidates a successful remote receipt. Preview
    // changes still withdraw the card and stop every pre-submit operation.
    const pending = {
      machineId,
      conversationId: caller.id,
      sessionId: task?.sessionId,
      changed: new AbortController(),
      invalidated: new AbortController(),
    }
    this.pending.add(pending)
    const signal = AbortSignal.any([
      pending.changed.signal,
      pending.invalidated.signal,
      ...(end ? [end] : []),
      ...(task && 'interrupt' in target && target.interrupt ? [task.active.signal] : []),
    ])
    const check = (sessionId?: string) => {
      if (sessionId) pending.sessionId = sessionId
      if (
        signal.aborted ||
        JSON.stringify(initial) !== JSON.stringify(facts()) ||
        (task && this.tracked.get(task.sessionId) !== task)
      )
        throw Error('CODEXHOST_DELEGATE_TARGET_CHANGED 申请已失效或目标已变化，请重新申请')
    }
    return {
      ...initial,
      afterSubmit: { invalidated: pending.invalidated.signal, waitSignal: end },
      task,
      signal,
      check,
      dispose: () => {
        this.pending.delete(pending)
      },
    }
  }

  /** Lists projects (and optionally recent sessions of a matched project) on an authorized host. */
  async listRemoteProjects(input: {
    check: () => void
    host: string
    query?: string
    includeSessions?: boolean
    signal?: AbortSignal
  }): Promise<{
    machineId: string
    machineName: string
    projects: Array<{
      name: string
      path: string
      threadCount: number
      sessions?: Array<{
        sessionId: string
        title: string
        harness: string
        updatedAt: number
      }>
    }>
  }> {
    const { provider, sessions } = this.requirePorts()
    const { machine } = this.resolveAuthorizedMachine(input.host)
    const release = sessions.pinMachine(machine.id)
    try {
      await sessions.ensureMachineOnline(machine.id, { timeoutMs: 15_000, signal: input.signal })
      input.check()
      const list = await provider.listProjects(machine.id, input.check)
      input.check()
      const q = input.query?.trim()
      const normalized = q && normalizeText(q)
      const filtered = q
        ? list.projects.filter(
            (p) =>
              (normalized ? normalizeText(p.name).includes(normalized) : p.name.includes(q)) ||
              p.path.toLowerCase().includes(q.toLowerCase()),
          )
        : list.projects

      const enriched = []
      for (const project of filtered) {
        let projectSessions:
          | Array<{ sessionId: string; title: string; harness: string; updatedAt: number }>
          | undefined
        if (input.includeSessions && filtered.length <= 5) {
          try {
            input.check()
            const ws = await sessions.listWorkspace(remoteRefFor(machine.id, project.path))
            projectSessions = ws.sessions
              .filter((s) => !s.archivedAt)
              .slice(0, 10)
              .map((s) => ({
                sessionId: scopedSessionId(s.id) ? s.id : sessionKey(s),
                title: s.title,
                harness: s.harness,
                updatedAt: s.updatedAt,
              }))
          } catch {
            projectSessions = undefined
          }
        }
        enriched.push({
          name: project.name,
          path: project.path,
          threadCount: project.threadCount,
          ...(projectSessions ? { sessions: projectSessions } : {}),
        })
      }

      input.check()
      return {
        machineId: machine.id,
        machineName: machine.name,
        projects: enriched,
      }
    } finally {
      release()
    }
  }

  private async resolveProjectPath(
    machineId: string,
    project: string,
    resolveOnly: boolean,
    check: () => void,
  ): Promise<string> {
    const { provider } = this.requirePorts()
    const raw = project.trim()
    if (!raw) throw new Error('请指定远程项目名称或目录路径')

    if (raw.startsWith('/') || raw === '~' || raw.startsWith('~/')) {
      const checked = await provider.prepareOpen(machineId, raw, undefined, resolveOnly, check)
      if (!checked.ok) {
        throw new Error('指定远程目录无法访问')
      }
      return checked.path
    }

    const list = await provider.listProjects(machineId, check)
    const norm = normalizeText(raw)
    let matched = list.projects.filter((item) => normalizeText(item.name) === norm)
    if (!matched.length) {
      matched = list.projects.filter(
        (item) =>
          normalizeText(item.name).includes(norm) ||
          item.path.toLowerCase().endsWith('/' + raw.toLowerCase()),
      )
    }
    if (!norm || matched.length !== 1)
      throw Error('未找到唯一匹配的远程项目，请指定完整路径或单独申请查看项目列表')
    return matched[0]!.path
  }

  private async resolveHarness(
    machineId: string,
    requested: string | undefined,
    check: () => void,
  ): Promise<string> {
    const { sessions } = this.requirePorts()
    const want = requested?.trim().toLowerCase() || 'codex'
    if (want === 'codex') return 'codex'
    const harnesses = await sessions.listHarnesses(machineId, false, check)
    const exact = harnesses.find(
      (item) => item.id.toLowerCase() === want || normalizeText(item.name) === normalizeText(want),
    )
    if (!exact) {
      const available = harnesses.map((h) => `${h.id}${h.ready ? '' : '(未就绪)'}`).join('、')
      throw new Error(`远程主机不支持运行时「${requested}」。可用运行时：${available || 'codex'}`)
    }
    if (!exact.ready) {
      throw new Error(
        `远程运行时 ${exact.name} 未就绪：${exact.reason ?? '请在对端主机检查登录与安装'}`,
      )
    }
    return exact.id
  }

  private formatSessionView(
    view: CodexHostSessionView,
    machineName: string,
    timedOut = false,
    expectedTurnId?: string,
  ): DelegatedSessionSnapshot {
    const status = deriveStatus(view, expectedTurnId)
    const extracted = extractLatestReply(view.turns, expectedTurnId)
    const pendingInteractions: DelegatedInteractionSummary[] = turnInteractions(
      view,
      expectedTurnId,
    ).map((item) => ({
      requestId: item.requestId,
      title: item.title,
      description: item.description,
      ...(item.questions?.length
        ? {
            questions: item.questions.map((q) => ({
              id: q.id,
              prompt: q.prompt,
              choices: q.choices,
            })),
          }
        : {}),
      actions: item.actions.map((a) => ({ id: a.id, label: a.label })),
    }))

    let actionHint: string | undefined
    if (status === 'waiting_approval') {
      actionHint =
        '远端 Agent 正在等待高风险操作审批。请告知用户前往 Studio 对应远程主机项目中审批，审批后可调用 codexhost_delegate_wait 继续等待。'
    } else if (status === 'waiting_question') {
      actionHint =
        '远端 Agent 提出了需要用户回答的问题。请向用户转述问题内容，或由用户在远程会话中回答后继续等待。'
    } else if (timedOut && status === 'running') {
      actionHint =
        '本次等待已超时，但远端任务仍在运行。可继续调用 codexhost_delegate_wait 等待完成，或调用 codexhost_delegate_interrupt 中断任务。'
    } else if (status === 'offline') {
      actionHint = '远程主机暂时离线或正在重连，请稍后调用 codexhost_delegate_read 核对进度。'
    }

    const scopedId = scopedSessionId(view.session.id) ? view.session.id : sessionKey(view.session)

    return formatSnapshot(
      {
        sessionId: scopedId,
        machineId: view.session.machineId,
        machineName,
        workspacePath: view.session.workspacePath,
        harness: view.session.harness,
      },
      {
        status,
        link: view.link,
        ...(view.activeTurnId && view.activeTurnId === expectedTurnId
          ? { activeTurnId: view.activeTurnId }
          : {}),
        turnCount: expectedTurnId
          ? Number(view.turns.some((t) => t.id === expectedTurnId))
          : view.turns.length,
        reply: extracted.reply,
        recentCommands: extracted.recentCommands,
        changedFiles: extracted.changedFiles,
        pendingInteractions,
        ...(extracted.error ? { error: extracted.error } : {}),
        ...(actionHint ? { actionHint } : {}),
      },
    )
  }

  private reusable(machineId: string, caller: Initiator) {
    return [...this.tracked.values()].filter(
      (t) =>
        t.machineId === machineId &&
        t.result &&
        t.usage.conversationId === caller.id &&
        t.usage.callerPath === caller.path,
    )
  }

  private submissionAction(sessionId?: string) {
    return sessionId
      ? { target: remoteNode(sessionId), advance: 'reverse-send' as const }
      : { create: true }
  }

  checkPreview(caller: Initiator, machineId: string, reuse: boolean, sessionId?: string) {
    this.options.wake?.checkRemoteCaller(caller)
    const unresolved = reuse && this.reusable(machineId, caller).length > 0
    this.guard.checkAutomatic(caller, unresolved ? {} : this.submissionAction(sessionId))
  }

  async resolveStart(
    machineId: string,
    project: string,
    harness: string | undefined,
    reuse: boolean | undefined,
    caller: Initiator,
    options: { check(): void },
  ) {
    const workspacePath = await this.resolveProjectPath(machineId, project, true, options.check)
    options.check()
    const runtime = await this.resolveHarness(machineId, harness, options.check)
    // Reuse only a thread for which this caller already received a result.
    const previous = reuse
      ? this.reusable(machineId, caller)
          .reverse()
          .find((t) => t.workspacePath === workspacePath && t.harness === runtime)
      : undefined
    return {
      workspacePath,
      harness: runtime,
      sessionId: previous?.sessionId,
      previousTurn: previous?.turn,
    }
  }

  private reserveSubmission(input: Submission, sessionId?: string) {
    const slot: RemoteSlot = {
      ...this.guard.reserveFor(input.caller, this.submissionAction(sessionId)),
      submitting: false,
      accepted: false,
    }
    // Before dispatch there is nothing to charge. During dispatch release
    // concurrency on revocation, but let the receipt settle consumption.
    input.afterSubmit?.invalidated.addEventListener(
      'abort',
      () => {
        if (slot.submitting) slot.end()
        else slot.release()
      },
      { once: true },
    )
    return slot
  }

  // A lost receipt consumes the advance/creation. Without a verified grant
  // there is no authorized turn to keep pinned or to poll for completion.
  private failedSubmission(slot: RemoteSlot | undefined, error: unknown) {
    if (!slot) return
    if (
      slot.submitting &&
      (slot.accepted ||
        (error instanceof CodexHostSessionError &&
          ((error.code === 'DELIVERY_UNKNOWN' && !error.previousDeliveryUnknown) ||
            error.code === 'THREAD_UNKNOWN' ||
            error.delivery?.createdSessionId)))
    ) {
      slot.confirm()
      slot.end()
    } else slot.release()
  }

  async startTask(
    input: Submission & {
      host: string
      project: string
      task: string
      harness?: string
      reuseSession?: boolean
      approvedPrompt?: string
      expected?: Awaited<ReturnType<CodexHostDelegationService['resolveStart']>>
      wait?: boolean
      timeoutMs?: number
    },
  ): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const task = input.task.trim()
    if (!task || task.length > MAX_DELEGATE_TASK_LENGTH) throw Error('任务为空或内容过长')
    const { machine } = this.resolveAuthorizedMachine(input.host)
    if (!sessions.isChatEnabled(machine.id)) throw Error(CHAT_REQUIRED)
    const prompt = buildDelegatedTaskPrompt(task)
    if (input.approvedPrompt !== undefined && input.approvedPrompt !== prompt)
      throw Error('任务内容与申请不符，未发送')
    const wake = this.options.wake
    let release: (() => void) | undefined
    let slot: RemoteSlot | undefined
    const check = (sessionId?: string) => {
      wake?.checkRemoteCaller(input.caller)
      this.assertMaySubmit(machine.id, input.signal)
      input.check(sessionId)
    }
    try {
      check()
      // A reuse request needs the resolved project and harness. Plain
      // starts can be refused even before connecting to the remote host.
      const canReuse =
        input.reuseSession &&
        (input.expected
          ? !!input.expected.sessionId
          : this.reusable(machine.id, input.caller).length > 0)
      if (!canReuse) slot = this.reserveSubmission(input)
      else
        this.guard.checkAutomatic(
          input.caller,
          input.expected?.sessionId ? this.submissionAction(input.expected.sessionId) : {},
        )
      const connect = async () => {
        release = sessions.pinMachine(machine.id)
        await sessions.ensureMachineOnline(machine.id, { timeoutMs: 15_000, signal: input.signal })
        check()
      }
      if (slot) await connect()
      const target = await this.resolveStart(
        machine.id,
        input.project,
        input.harness,
        input.reuseSession,
        input.caller,
        { check },
      )
      if (input.expected && JSON.stringify(input.expected) !== JSON.stringify(target))
        throw Error('项目、运行时或复用会话已变化，未执行')
      check()
      const { workspacePath, harness, sessionId, previousTurn } = target
      // A real path verification may allocate a scope thread. Only run it
      // for the exact admitted target, after the read-only resolution.
      const verify = async () => {
        const raw = input.project.trim()
        if (!raw.startsWith('/') && raw !== '~' && !raw.startsWith('~/')) return
        const actual = await this.resolveProjectPath(machine.id, raw, false, check)
        check()
        if (actual !== workspacePath) throw Error('项目目录已变化，未执行')
      }
      if (sessionId) {
        const prior = this.owned(sessionId, input.caller)
        slot?.release()
        return await this.submitExisting(prior, prompt, previousTurn!, input, verify)
      }
      const ref = remoteRefFor(machine.id, workspacePath)
      if (!slot) {
        slot = this.reserveSubmission(input)
        await connect()
      }
      await verify()
      check()
      slot.submitting = true
      const submitted = slot
      const created = await sessions.createSession({
        studioDelegation: true,
        delegatedMode: input.permissionMode,
        ref,
        harness,
        text: prompt,
        check,
        onAccepted: () => {
          submitted.accepted = true
        },
      })
      slot.accepted = true
      const id = scopedSessionId(created.id) ? created.id : sessionKey(created)
      if (
        created.machineId !== machine.id ||
        created.workspacePath !== workspacePath ||
        created.harness !== harness ||
        this.tracked.has(id)
      ) {
        slot.confirm()
        slot.end()
        throw Error('远端返回的目标不匹配，请在远程会话核对送达情况')
      }
      return await this.followSubmitted(
        { sessionId: id, machineId: machine.id, machineName: machine.name, workspacePath, harness },
        created.turnId,
        task,
        input,
        slot,
      )
    } catch (error) {
      this.failedSubmission(slot, error)
      throw error
    } finally {
      release?.()
    }
  }

  async sendFollowUp(
    input: Submission & {
      sessionId: string
      message: string
      wait?: boolean
      timeoutMs?: number
    },
  ): Promise<DelegatedSessionSnapshot> {
    const message = input.message.trim()
    if (!message || message.length > MAX_DELEGATE_TASK_LENGTH) throw Error('追加指令为空或内容过长')
    if (message.includes(DELEGATION_ORIGIN_TAG))
      throw Error('检测到嵌套跨主机委派任务标记，已拦截以防止循环委派')
    const meta = this.owned(input.sessionId, input.caller)
    return this.submitExisting(meta, message, meta.turn, input)
  }

  async requireCompleted(sessionId: string, caller: Initiator) {
    const meta = this.owned(sessionId, caller)
    if (this.inFlightSessions.has(meta.sessionId))
      throw Error('该远程会话正在提交消息，请稍候不要重复发送')
    // A preflight can discover completion, but has not delivered the result to the caller.
    if (!meta.result) await this.readTask(meta)
    if (meta.cancelled.signal.reason === UNREADABLE) throw Error(UNREADABLE)
    if (!meta.result) throw Error('远端任务尚未结束，请等待结束后再申请追加')
  }

  private async submitExisting(
    meta: Task,
    message: string,
    previousTurn: string,
    input: Submission & { wait?: boolean; timeoutMs?: number },
    verify?: () => Promise<void>,
  ) {
    const { sessions } = this.requirePorts()
    const wake = this.options.wake
    let release: (() => void) | undefined
    let slot: RemoteSlot | undefined
    const check = () => {
      wake?.checkRemoteCaller(input.caller)
      input.check(meta.sessionId)
      this.assertMaySubmit(meta.machineId, input.signal)
      if (this.owned(meta.sessionId, input.caller) !== meta || meta.turn !== previousTurn)
        throw Error('原任务已变化，未追加')
    }
    try {
      check()
      if (meta.result) slot = this.reserveSubmission(input, meta.sessionId)
      release = sessions.pinMachine(meta.machineId)
      await sessions.ensureMachineOnline(meta.machineId, { timeoutMs: 15000, signal: input.signal })
      check()
      await this.requireCompleted(meta.sessionId, input.caller)
      check()
      slot ??= this.reserveSubmission(input, meta.sessionId)
      if (verify) {
        await verify()
        check()
      }
      slot.submitting = true
      const submitted = slot
      const receipt = await this.sendInFlightGuarded(meta.sessionId, () =>
        sessions.sendMessage({
          delegatedMode: input.permissionMode,
          sessionId: meta.sessionId,
          text: message,
          check,
          previousTurn,
          onAccepted: () => {
            submitted.accepted = true
          },
        }),
      )
      slot.accepted = true
      return await this.followSubmitted(meta, receipt.turnId, message, input, slot)
    } catch (error) {
      this.failedSubmission(slot, error)
      throw error
    } finally {
      release?.()
    }
  }

  private async followSubmitted(
    session: TrackedDelegation,
    turnId: string | undefined,
    task: string,
    input: Submission & { wait?: boolean; timeoutMs?: number },
    slot: RemoteSlot,
  ): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const { caller } = input
    const { sessionId, machineId, machineName, workspacePath, harness } = session
    const facts = { sessionId, machineId, machineName, workspacePath, harness }
    const previous = this.tracked.get(sessionId)
    try {
      this.authorizedMachineById(machineId)
      if (
        input.afterSubmit?.invalidated.aborted ||
        !sessions.isChatEnabled(machineId) ||
        ('turn' in session && previous !== session)
      )
        throw Error('授权已失效')
      if (!turnId || previous?.turn === turnId) throw Error('未核实新任务编号')
    } catch {
      slot.confirm()
      slot.end()
      return formatSnapshot(facts, {
        status: 'unknown',
        actionHint: '远端可能已收到任务，授权已失效或任务编号未核实，请本人在远程会话核对。',
      })
    }
    slot.bind(remoteNode(sessionId), turnId)
    slot.confirm()
    slot.submitting = false
    const meta: Task = {
      ...facts,
      turn: turnId,
      active: new AbortController(),
      cancelled: new AbortController(),
      usage: {
        grantId: randomUUID(),
        machineId,
        conversationId: caller.id,
        callerPath: caller.path,
        project: workspacePath,
        source: input.source,
        task,
      },
    }
    meta.active.signal.addEventListener('abort', slot.end, { once: true })
    const wake = this.options.wake
    // Only a verified replacement supersedes the prior turn's pending completion wake.
    if (previous?.result)
      wake?.read(caller.id, sessionId, previous.turn, previous.result.status, 'codexhost')
    this.tracked.delete(sessionId)
    this.tracked.set(sessionId, meta)
    this.options.changed?.()
    try {
      // Keep the grant's own lifecycle even if writing the wake fails.
      meta.stop = this.subscribeTurn(sessions, meta)
      await wake?.track(caller, sessionId, turnId, 'codexhost', (update) => {
        meta.verifyWakeTurn = 'registering'
        meta.updateWake = update
        return () => {
          meta.updateWake = undefined
        }
      })
      if (meta.updateWake) meta.verifyWakeTurn = 'committed'
    } catch (error) {
      meta.watchError = watchFailure(error)
    }
    if (this.tracked.get(sessionId) !== meta) {
      wake?.cancel(caller.id, 'codexhost', sessionId, turnId)
      return formatSnapshot(facts, {
        status: 'unknown',
        actionHint: '任务已提交，授权已失效。请本人核对远程会话。',
      })
    }
    const waitOptions = {
      wait: input.wait,
      timeoutMs: input.timeoutMs,
      signal: input.afterSubmit ? input.afterSubmit.waitSignal : input.signal,
    }
    const receipt = await followSubmitted(
      meta,
      waitOptions,
      () => this.readTask(meta),
      () => this.waitSessions({ ...waitOptions, caller, sessionIds: [sessionId], submitted: true }),
    )
    // The remote MCP adapter spreads the receipt into its existing wire
    // contract. Keep the diagnostic on the internal receipt only; actionHint
    // carries the recovery instructions to the caller.
    if (receipt.watchError) Object.defineProperty(receipt, 'watchError', { enumerable: false })
    return receipt
  }

  private subscribeTurn(sessions: CodexHostDelegationSessionsPort, meta: Task) {
    const unpin = sessions.pinMachine(meta.machineId)
    let stopped = false,
      reading = false,
      dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let backoff = 0
    const schedule = (delay = 400) => {
      if (stopped || timer || reading) return
      timer = setTimeout(() => {
        timer = undefined
        void refresh()
      }, delay)
      timer.unref?.()
    }
    const refresh = async () => {
      if (stopped) return
      reading = true
      dirty = false
      try {
        const snapshot = await this.readTask(meta)
        if (isDelegationTerminal(snapshot.status) && !meta.result) dirty = true
        backoff = 0
      } catch (error) {
        // A reconnect emits an 'all' change. Other transient errors may be
        // the last event for a completed turn, so retry with a capped delay.
        backoff =
          error instanceof CodexHostSessionError && error.code === 'OFFLINE'
            ? 0
            : Math.min(30_000, backoff ? backoff * 2 : 800)
      } finally {
        reading = false
        if (dirty) schedule()
        else if (backoff) schedule(backoff)
      }
    }
    let off: () => void
    try {
      off = sessions.subscribe((event) => {
        if (
          event.machineId !== meta.machineId ||
          (event.contentOnly && !event.urgent) ||
          (event.sessionIds !== 'all' && !event.sessionIds.includes(meta.sessionId))
        )
          return
        dirty = true
        if (backoff && timer) {
          backoff = 0
          clearTimeout(timer)
          timer = undefined
        }
        schedule()
      })
    } catch (error) {
      stopped = true
      clearTimeout(timer)
      unpin()
      throw error
    }
    // Cover a completion between submission and subscription even if the first read fails.
    schedule()
    return () => {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      try {
        off()
      } finally {
        unpin()
      }
    }
  }

  private checkTaskAccess(meta: Task) {
    try {
      this.authorizedMachineById(meta.machineId)
    } catch (error) {
      // Whichever reader notices withdrawal first must also cancel concurrent waits.
      this.forget(meta)
      throw error
    }
  }

  private owned(id: string, caller: Initiator): Task {
    const meta = this.tracked.get(id.trim())
    if (!meta || meta.usage.conversationId !== caller.id || meta.usage.callerPath !== caller.path)
      throw Error('本会话尚未授权此任务，或授权已失效')
    this.checkTaskAccess(meta)
    return meta
  }

  private settle(meta: Task, view: CodexHostSessionView, caller?: Initiator) {
    const { sessionId, turn } = meta
    const session = view.session
    const key = scopedSessionId(session.id) ? session.id : sessionKey(session)
    this.checkTaskAccess(meta)
    if (
      this.tracked.get(sessionId) !== meta ||
      key !== sessionId ||
      session.machineId !== meta.machineId ||
      session.workspacePath !== meta.workspacePath ||
      session.harness !== meta.harness
    ) {
      this.forget(meta)
      throw Error('远端任务授权已失效')
    }
    if (meta.result) {
      if (caller)
        this.options.wake?.read(caller.id, sessionId, turn, meta.result.status, 'codexhost')
      return meta.result
    }
    if (
      (view.turns.find((t) => t.id === turn)?.items.filter((i) => i.kind === 'user').length ?? 0) >
      1
    ) {
      this.options.wake?.takeover(meta.sessionId, 'codexhost')
      this.forget(meta)
      throw Error('任务已被接管，授权已失效')
    }
    const snapshot = this.formatSessionView(view, meta.machineName, false, turn)
    // A stale cache may not include the receipt yet. Only an ordered snapshot
    // containing both turns proves the remote session has already advanced.
    if (meta.updateWake && meta.verifyWakeTurn && view.turns.some((t) => t.id === turn)) {
      // A background poll before commit cannot replace the post-write check.
      if (meta.verifyWakeTurn === 'committed') meta.verifyWakeTurn = undefined
      if (view.turns.at(-1)?.id !== turn) {
        this.options.wake?.cancel(meta.usage.conversationId, 'codexhost', sessionId, turn)
        meta.watchError = 'stale'
      }
    }
    if (isDelegationTerminal(snapshot.status)) {
      // A background terminal snapshot must not freeze the thread before
      // the registration's authoritative read. Keep the pin for that read.
      if (!caller && meta.updateWake && meta.verifyWakeTurn === 'registering') return snapshot
      meta.result = snapshot
      meta.active.abort()
      meta.stop?.()
      meta.stop = undefined
      this.options.changed?.()
      if (this.tracked.size > MAX_TRACKED_SESSIONS) {
        const oldest = [...this.tracked.values()].find((t) => t.result && t !== meta)
        if (oldest) this.forget(oldest)
      }
    }
    if (caller) this.options.wake?.read(caller.id, sessionId, turn, snapshot.status, 'codexhost')
    meta.updateWake?.(snapshot.status, waitingRequests(view, turn))
    return snapshot
  }

  private unreadableSnapshot(meta: Task) {
    return formatSnapshot(meta, { status: 'unknown', actionHint: UNREADABLE })
  }

  private async readView(meta: Task) {
    try {
      const view = await this.requirePorts().sessions.readSession(
        meta.sessionId,
        false,
        'delegation',
      )
      if (!view.removed) {
        meta.missingSince = undefined
        // The raw Host can be waiting during automatic delivery/recovery. It
        // must not wake the parent or notify the desktop for a manual approval.
        if (managesCodexHostApproval(view)) {
          return {
            ...view,
            interactions: view.interactions.filter((item) => item.questions !== undefined),
            turns: view.turns.map((turn) =>
              turn.state === 'waiting-approval' ? { ...turn, state: 'running' as const } : turn,
            ),
          }
        }
        return view
      }
    } catch (error) {
      if (!(error instanceof CodexHostSessionError && error.code === 'NOT_FOUND')) throw error
    }
    // A concurrent read may already have proved completion. A late miss must
    // neither discard that result nor cancel a newer turn on the same thread.
    if (!meta.result) {
      meta.missingSince ??= this.now()
      if (this.now() - meta.missingSince < UNREADABLE_AFTER_MS)
        throw new CodexHostSessionError('STALE', '暂时读不到远程会话，请稍后重试')
      this.forget(meta, UNREADABLE)
    }
    return undefined
  }

  private async readTask(meta: Task, caller?: Initiator) {
    if (meta.cancelled.signal.aborted) throw Error('授权已失效')
    if (!meta.result) {
      this.checkTaskAccess(meta)
      const view = await this.readView(meta)
      if (view) return this.settle(meta, view, caller)
      if (meta.cancelled.signal.reason === UNREADABLE) return this.unreadableSnapshot(meta)
    }
    if (!meta.result || this.tracked.get(meta.sessionId) !== meta) throw Error('授权已失效')
    if (caller)
      this.options.wake?.read(caller.id, meta.sessionId, meta.turn, meta.result.status, 'codexhost')
    return meta.result
  }

  async readSessionSnapshot(input: { caller: Initiator; sessionId: string; signal?: AbortSignal }) {
    input.signal?.throwIfAborted()
    const result = await this.readTask(this.owned(input.sessionId, input.caller), input.caller)
    input.signal?.throwIfAborted()
    return result
  }

  async waitSessions(input: {
    caller: Initiator
    sessionIds: string[]
    submitted?: boolean
    timeoutMs?: number
    signal?: AbortSignal
  }) {
    const { sessions } = this.requirePorts()
    const metas = sessionIds(input.sessionIds).map((id) => this.owned(id, input.caller))
    const signal = AbortSignal.any([
      ...metas.map((t) => t.cancelled.signal),
      ...(input.signal ? [input.signal] : []),
    ])
    const results = await waitForSessions(
      metas,
      { ...input, signal },
      {
        submitted: input.submitted,
        now: this.now,
        subscribe: (notify) =>
          sessions.subscribe((event) => {
            if (metas.some((t) => t.machineId === event.machineId)) notify()
          }),
        errorCode: (error) => (error instanceof CodexHostSessionError ? error.code : undefined),
        read: (meta) => this.readTask(meta, input.caller),
      },
    )
    if (metas.some((t) => t.cancelled.signal.aborted && t.cancelled.signal.reason !== UNREADABLE))
      throw Error('任务授权已失效，已停止等待')
    return results.map((result, i) =>
      metas[i].cancelled.signal.reason === UNREADABLE ? this.unreadableSnapshot(metas[i]) : result,
    )
  }

  async interruptSession(input: {
    caller: Initiator
    sessionId: string
    signal?: AbortSignal
    check: () => void
  }) {
    const { sessions } = this.requirePorts()
    const meta = this.owned(input.sessionId, input.caller)
    if (meta.result) throw Error('任务已结束，不能中断')
    const check = () => {
      input.check()
      this.assertMaySubmit(meta.machineId, input.signal)
      if (meta.result || this.owned(input.sessionId, input.caller) !== meta)
        throw Error('任务已变化，未中断')
    }
    await sessions.ensureMachineOnline(meta.machineId, { timeoutMs: 15000, signal: input.signal })
    check()
    const view = await this.readView(meta)
    if (!view)
      return meta.cancelled.signal.reason === UNREADABLE
        ? this.unreadableSnapshot(meta)
        : this.readTask(meta, input.caller)
    const snapshot = this.settle(meta, view, input.caller)
    if (view.activeTurnId !== meta.turn || !view.epoch) return snapshot
    check()
    await sessions.interrupt({
      sessionId: meta.sessionId,
      ref: remoteRefFor(meta.machineId, meta.workspacePath),
      turnId: meta.turn,
      epoch: view.epoch,
      check,
    })
    return this.readTask(meta, input.caller)
  }

  private async sendInFlightGuarded<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
    if (this.inFlightSessions.has(sessionId)) {
      throw new Error('该远程会话正在提交消息，请稍候不要重复发送')
    }
    this.inFlightSessions.add(sessionId)
    try {
      return await fn()
    } finally {
      this.inFlightSessions.delete(sessionId)
    }
  }
}
