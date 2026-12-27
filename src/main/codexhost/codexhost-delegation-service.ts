import type { Initiator, DelegationWake, UpdateDelegation } from '../session-delegation/wake'
import { hostname } from 'node:os'
import type { CodexHostPolicy } from '../../shared/hosts'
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
  followSubmitted,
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

const MAX_COMMAND_OUTPUT_CHARS = 1500
const MAX_TRACKED_SESSIONS = 500
const DELEGATION_ORIGIN_TAG = '[CCLink Studio 跨主机任务]'

export interface AuthorizedCodexHostInfo {
  machineId: string
  name: string
  aliases: string[]
  originKind: string
  production: boolean
  chatEnabled: boolean
  note?: string
  harnesses?: Array<{ id: string; name: string; ready: boolean; reason?: string }>
}

export interface CodexHostDelegationSessionsPort {
  isChatEnabled(machineId: string): boolean
  sessionMachineId?(id: string): string | null
  pinMachine(machineId: string): () => void
  ensureMachineOnline(
    machineId: string,
    options?: { timeoutMs?: number; signal?: AbortSignal },
  ): Promise<void>
  listHarnesses(machineId: string, refresh?: boolean): Promise<CodexHostHarnessOption[]>
  listWorkspace(ref: RemoteWorkspaceRef): Promise<{
    sessions: CodexHostSessionSummary[]
    chatEnabled: boolean
    link: string
    listError?: string
  }>
  createSession(input: {
    ref: RemoteWorkspaceRef
    harness: string
    text: string
  }): Promise<CodexHostSessionSummary & { turnId?: string }>
  sendMessage(input: { sessionId: string; text: string }): Promise<{ turnId?: string }>
  readSession(
    sessionId: string,
    includeHistory?: boolean,
    automatic?: boolean,
  ): Promise<CodexHostSessionView>
  interrupt(input: {
    sessionId: string
    ref: RemoteWorkspaceRef
    turnId: string
    epoch: string
  }): Promise<void>
  subscribe(listener: (event: CodexHostSessionChangedEvent) => void): () => void
}

export interface CodexHostDelegationHostPolicyPort {
  isCodexHostAllowedForAi(machineId: string): boolean
  getCodexHostPolicy(machineId: string): CodexHostPolicy
  linkedAliasesForCodexHost?(machineId: string): string[]
}

export interface CodexHostDelegationProviderPort {
  listMachines(): CodexHostMachine[]
  listProjects(machineId: string): Promise<CodexHostProjectList>
  prepareOpen(machineId: string, requestedPath: string): Promise<CodexHostPrepareOpenResult>
}

export interface CodexHostDelegationServiceOptions {
  wake?: DelegationWake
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
  return view.interactions.filter((item) => (item.turnId ?? view.activeTurnId ?? turn) === turn)
}

function waitingRequests(view: CodexHostSessionView, turn: string) {
  return turnInteractions(view, turn).map((item) => item.requestId)
}

function deriveStatus(view: CodexHostSessionView, expectedTurnId?: string): DelegatedSessionStatus {
  if (view.removed) return 'failed'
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

function buildDelegatedTaskPrompt(task: string): string {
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
  private readonly tracked = new Map<string, TrackedDelegation>()
  private readonly inFlightSessions = new Set<string>()
  private readonly now: () => number

  constructor(private readonly options: CodexHostDelegationServiceOptions) {
    this.now = options.now ?? Date.now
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
    if (!machine) throw new Error('该会话所属的远程主机已移除，请重新配对后再试')
    this.assertNotSelfLoop(machine)
    if (!hosts.isCodexHostAllowedForAi(machineId)) {
      throw new Error(
        `远程主机「${machine.name}」尚未授权给 AI 使用。请先在 Studio 左上角「主机」中选中该主机并打开「交给 AI 使用」。`,
      )
    }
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

    if (!matched.length) {
      const authorizedNames = withMeta
        .filter((item) => hosts.isCodexHostAllowedForAi(item.machine.id))
        .map((item) => `${item.machine.name} (${item.machine.id})`)
      const hint = authorizedNames.length
        ? `当前已授权的远程主机有：${authorizedNames.join('、')}`
        : '当前还没有任何已授权「交给 AI 使用」的 CodexHost 远程主机'
      throw new Error(`未找到名为「${query}」的 CodexHost 主机。${hint}`)
    }
    if (matched.length > 1) {
      // Prefer already-authorized unique match if only one candidate is authorized.
      const authorizedMatches = matched.filter((item) =>
        hosts.isCodexHostAllowedForAi(item.machine.id),
      )
      if (authorizedMatches.length === 1) {
        matched = authorizedMatches
      } else {
        const list = matched.map((item) => `${item.machine.name} (${item.machine.id})`).join('、')
        throw new Error(`主机名「${query}」匹配到多台机器：${list}。请改用明确名称或 machineId`)
      }
    }

    const found = matched[0]!
    this.assertNotSelfLoop(found.machine)
    if (!hosts.isCodexHostAllowedForAi(found.machine.id)) {
      throw new Error(
        `远程主机「${found.machine.name}」尚未授权给 AI 使用。请先在 Studio 左上角「主机」中选中该主机并打开「交给 AI 使用」。`,
      )
    }
    return {
      machine: found.machine,
      policy: hosts.getCodexHostPolicy(found.machine.id),
      aliases: found.aliases,
    }
  }

  /** Lists only CodexHost machines explicitly authorized by the user ("交给 AI 使用"). */
  async listAuthorizedHosts(
    options: {
      includeHarnesses?: boolean
      signal?: AbortSignal
    } = {},
  ): Promise<AuthorizedCodexHostInfo[]> {
    const { provider, sessions, hosts } = this.requirePorts()
    const machines = provider
      .listMachines()
      .filter((machine) => hosts.isCodexHostAllowedForAi(machine.id))
      .filter((machine) => {
        try {
          this.assertNotSelfLoop(machine)
          return true
        } catch {
          return false
        }
      })

    const results: AuthorizedCodexHostInfo[] = []
    for (const machine of machines) {
      const policy = hosts.getCodexHostPolicy(machine.id)
      const aliases = hosts.linkedAliasesForCodexHost?.(machine.id) ?? []
      let harnesses: AuthorizedCodexHostInfo['harnesses']
      if (options.includeHarnesses) {
        try {
          const list = await sessions.listHarnesses(machine.id, false)
          harnesses = list
            .filter((h) => h.ready)
            .map((h) => ({
              id: h.id,
              name: h.name,
              ready: h.ready,
            }))
        } catch {
          harnesses = undefined
        }
      }
      results.push({
        machineId: machine.id,
        name: machine.name,
        aliases,
        originKind: machine.originKind,
        production: policy.production,
        chatEnabled: sessions.isChatEnabled(machine.id),
        ...(policy.note ? { note: policy.note } : {}),
        ...(harnesses ? { harnesses } : {}),
      })
    }
    return results
  }

  /** Lists projects (and optionally recent sessions of a matched project) on an authorized host. */
  async listRemoteProjects(input: {
    host: string
    query?: string
    includeSessions?: boolean
    signal?: AbortSignal
  }): Promise<{
    machineId: string
    machineName: string
    hostname: string
    version: string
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
      const list = await provider.listProjects(machine.id)
      const q = input.query?.trim()
      const filtered = q
        ? list.projects.filter(
            (p) =>
              normalizeText(p.name).includes(normalizeText(q)) ||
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

      return {
        machineId: machine.id,
        machineName: list.machineName,
        hostname: list.hostname,
        version: list.version,
        projects: enriched,
      }
    } finally {
      release()
    }
  }

  private async resolveProjectPath(
    machineId: string,
    machineName: string,
    project: string,
  ): Promise<string> {
    const { provider } = this.requirePorts()
    const raw = project.trim()
    if (!raw) throw new Error('请指定远程项目名称或目录路径')

    if (raw.startsWith('/') || raw === '~' || raw.startsWith('~/')) {
      const checked = await provider.prepareOpen(machineId, raw)
      if (!checked.ok) {
        throw new Error(`远程目录「${raw}」无法访问：${checked.message}`)
      }
      return checked.path
    }

    const list = await provider.listProjects(machineId)
    const norm = normalizeText(raw)
    let matched = list.projects.filter((item) => normalizeText(item.name) === norm)
    if (!matched.length) {
      matched = list.projects.filter(
        (item) =>
          normalizeText(item.name).includes(norm) ||
          item.path.toLowerCase().endsWith('/' + raw.toLowerCase()),
      )
    }
    if (!matched.length) {
      const names = list.projects.map((p) => `${p.name} (${p.path})`).join('、')
      throw new Error(
        `在远程主机「${machineName}」未找到名为「${raw}」的项目。` +
          (names
            ? `已知项目：${names}`
            : '该主机暂无已登记项目，请提供完整远端路径（如 /Users/...）。'),
      )
    }
    if (matched.length > 1) {
      const candidates = matched.map((p) => `${p.name} (${p.path})`).join('、')
      throw new Error(`项目名「${raw}」匹配到多个项目：${candidates}。请指定完整路径`)
    }
    return matched[0]!.path
  }

  private async resolveHarness(machineId: string, requested?: string): Promise<string> {
    const { sessions } = this.requirePorts()
    const want = requested?.trim().toLowerCase() || 'codex'
    if (want === 'codex') return 'codex'
    const harnesses = await sessions.listHarnesses(machineId, false)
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
    const pendingInteractions: DelegatedInteractionSummary[] = view.interactions.map((item) => ({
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
        ...(view.activeTurnId ? { activeTurnId: view.activeTurnId } : {}),
        turnCount: view.turns.length,
        reply: extracted.reply,
        recentCommands: extracted.recentCommands,
        changedFiles: extracted.changedFiles,
        pendingInteractions,
        ...(view.removed
          ? { error: '远端会话已被删除' }
          : extracted.error
            ? { error: extracted.error }
            : {}),
        ...(actionHint ? { actionHint } : {}),
      },
    )
  }

  /**
   * Starts a delegated task on an authorized CodexHost machine (creating or reusing a session),
   * optionally waiting until completion / user interaction / timeout.
   */
  async startTask(input: {
    caller?: Initiator
    host: string
    project: string
    task: string
    harness?: string
    reuseSession?: boolean
    wait?: boolean
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const task = input.task.trim()
    if (!task) throw new Error('任务描述 task 不能为空')
    if (task.length > MAX_DELEGATE_TASK_LENGTH) {
      throw new Error(`任务描述长度不能超过 ${MAX_DELEGATE_TASK_LENGTH} 个字符`)
    }

    const { machine } = this.resolveAuthorizedMachine(input.host)
    if (!sessions.isChatEnabled(machine.id)) {
      throw new Error(
        `远程主机「${machine.name}」尚未开启远程对话权限。请在 Studio「主机」或「设置 → CodexHost」中重新开启授权。`,
      )
    }

    const prompt = buildDelegatedTaskPrompt(task)
    const release = sessions.pinMachine(machine.id)
    try {
      await sessions.ensureMachineOnline(machine.id, { timeoutMs: 15_000, signal: input.signal })
      const workspacePath = await this.resolveProjectPath(machine.id, machine.name, input.project)
      const harness = await this.resolveHarness(machine.id, input.harness)
      const ref = remoteRefFor(machine.id, workspacePath)

      let sessionId: string | null = null
      if (input.reuseSession) {
        const ws = await sessions.listWorkspace(ref)
        const candidate = ws.sessions.find((s) => !s.archivedAt && s.harness === harness)
        if (candidate) {
          const candidateId = scopedSessionId(candidate.id) ? candidate.id : sessionKey(candidate)
          try {
            const view = await sessions.readSession(candidateId, false, true)
            if (deriveStatus(view) !== 'running' && !view.removed && !view.interactions.length) {
              sessionId = candidateId
            }
          } catch {
            sessionId = null
          }
        }
      }

      this.assertMaySubmit(machine.id, input.signal)
      const facts = { machineId: machine.id, machineName: machine.name, workspacePath, harness }
      let submittedTurnId: string | undefined
      if (sessionId) {
        const receipt = await this.sendInFlightGuarded(sessionId, () =>
          sessions.sendMessage({ sessionId: sessionId!, text: prompt }),
        )
        submittedTurnId = receipt.turnId
      } else {
        const created = await sessions
          .createSession({ ref, harness, text: prompt })
          .catch((error) => {
            // The thread exists even though its first turn is unconfirmed: keep it addressable.
            const createdId =
              error instanceof CodexHostSessionError ? error.delivery?.createdSessionId : undefined
            if (createdId) this.rememberSession({ sessionId: createdId, ...facts })
            throw error
          })
        sessionId = scopedSessionId(created.id) ? created.id : sessionKey(created)
        submittedTurnId = created.turnId
      }

      return await this.followSubmitted({ sessionId, ...facts }, submittedTurnId, input)
    } finally {
      release()
    }
  }

  /** Sends a follow-up prompt to an existing remote session on an authorized host. */
  async sendFollowUp(input: {
    caller?: Initiator
    sessionId: string
    message: string
    wait?: boolean
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const message = input.message.trim()
    if (!message) throw new Error('追问内容 message 不能为空')
    if (message.length > MAX_DELEGATE_TASK_LENGTH) {
      throw new Error(`追问内容长度不能超过 ${MAX_DELEGATE_TASK_LENGTH} 个字符`)
    }
    if (message.includes(DELEGATION_ORIGIN_TAG)) {
      throw new Error('检测到嵌套跨主机委派任务标记，已拦截以防止循环委派')
    }
    const meta = await this.resolveAuthorizedTrackedSession(input.sessionId)
    const machine = this.authorizedMachineById(meta.machineId)
    if (!sessions.isChatEnabled(machine.id)) {
      throw new Error(`远程主机「${machine.name}」的远程对话权限已关闭，无法继续发送`)
    }

    const release = sessions.pinMachine(machine.id)
    try {
      await sessions.ensureMachineOnline(machine.id, { timeoutMs: 15_000, signal: input.signal })
      this.assertMaySubmit(machine.id, input.signal)
      const receipt = await this.sendInFlightGuarded(meta.sessionId, () =>
        sessions.sendMessage({ sessionId: meta.sessionId, text: message }),
      )
      return await this.followSubmitted(meta, receipt.turnId, input)
    } finally {
      release()
    }
  }

  /**
   * The remote already accepted the turn. Whatever happens while reading it back, the caller must
   * get the sessionId; an error here would make an Agent submit the same work again.
   */
  private async followSubmitted(
    session: TrackedDelegation,
    turnId: string | undefined,
    input: { caller?: Initiator; wait?: boolean; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const meta: TrackedDelegation = { ...session, pendingTurnId: turnId }
    this.rememberSession(meta)
    const wake = this.options.wake
    if (wake && input.caller && turnId) {
      await wake.track(input.caller, meta.sessionId, turnId, 'codexhost', (update) =>
        this.subscribeTurn(sessions, meta, turnId, update),
      )
    }
    return followSubmitted(
      meta,
      input,
      async () =>
        this.settlePending(meta, await sessions.readSession(meta.sessionId, false, true), turnId),
      () =>
        this.waitSessions({
          ...input,
          sessionIds: [meta.sessionId],
          expectedTurns: turnId ? { [meta.sessionId]: turnId } : undefined,
        }),
    )
  }

  private subscribeTurn(
    sessions: CodexHostDelegationSessionsPort,
    meta: TrackedDelegation,
    turn: string,
    update: UpdateDelegation,
  ) {
    const unpin = sessions.pinMachine(meta.machineId)
    let stopped = false,
      reading = false,
      dirty = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (stopped || timer || reading) return
      timer = setTimeout(() => {
        timer = undefined
        void refresh()
      }, 400)
      timer.unref?.()
    }
    const refresh = async () => {
      if (stopped) return
      reading = true
      dirty = false
      try {
        try {
          this.authorizedMachineById(meta.machineId)
        } catch {
          this.options.wake?.cancel(meta.sessionId, turn)
          return
        }
        const view = await sessions.readSession(meta.sessionId, false, true)
        if (stopped) return
        const target = view.turns.find((t) => t.id === turn)
        if (target && target.items.filter((i) => i.kind === 'user').length > 1) {
          this.options.wake?.takeover(meta.sessionId)
          return
        }
        if (target || view.removed) update(deriveStatus(view, turn), waitingRequests(view, turn))
      } catch (error) {
        if (error instanceof CodexHostSessionError && error.code === 'STALE') dirty = true
        // Offline is not a failed turn. A reconnect emits an 'all' change.
      } finally {
        reading = false
        if (dirty) schedule()
      }
    }
    const off = sessions.subscribe((event) => {
      if (
        event.machineId !== meta.machineId ||
        (event.contentOnly && !event.urgent) ||
        (event.sessionIds !== 'all' && !event.sessionIds.includes(meta.sessionId))
      )
        return
      dirty = true
      schedule()
    })
    // Cover a completion between submission and subscription even if the first read fails.
    schedule()
    return () => {
      stopped = true
      clearTimeout(timer)
      off()
      unpin()
    }
  }

  /** Formats a view and forgets the pending turn once the remote has listed it. */
  private settlePending(
    meta: TrackedDelegation,
    view: CodexHostSessionView,
    expectedTurnId = this.tracked.get(meta.sessionId)?.pendingTurnId,
    caller?: Initiator,
  ): DelegatedSessionSnapshot {
    const current = this.tracked.get(meta.sessionId)
    if (current?.pendingTurnId && view.turns.some((turn) => turn.id === current.pendingTurnId))
      current.pendingTurnId = undefined
    const snapshot = this.formatSessionView(view, meta.machineName, false, expectedTurnId)
    const turn = expectedTurnId ?? view.activeTurnId ?? view.turns.at(-1)?.id
    if (turn) {
      if (caller) this.options.wake?.read(caller.id, meta.sessionId, turn, snapshot.status)
      this.options.wake?.status(meta.sessionId, turn, snapshot.status, waitingRequests(view, turn))
    }
    return snapshot
  }

  /** Reads the latest authoritative snapshot of a remote session on an authorized host. */
  async readSessionSnapshot(input: {
    caller?: Initiator
    sessionId: string
    signal?: AbortSignal
  }): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const meta = await this.resolveAuthorizedTrackedSession(input.sessionId)
    const release = sessions.pinMachine(meta.machineId)
    try {
      const view = await sessions.readSession(meta.sessionId, false, true)
      return this.settlePending(meta, view, undefined, input.caller)
    } finally {
      release()
    }
  }

  /**
   * Waits for one or more remote sessions (even across multiple hosts in parallel) until all
   * reach a terminal or user-actionable state, timeout expires, or abort signal fires.
   */
  async waitSessions(input: {
    caller?: Initiator
    sessionIds: string[]
    expectedTurns?: Record<string, string>
    timeoutMs?: number
    signal?: AbortSignal
  }): Promise<DelegatedSessionSnapshot[]> {
    const { sessions } = this.requirePorts()
    const ids = sessionIds(input.sessionIds)
    // Two spellings of one session (raw thread id and scoped key) must not be counted twice.
    const resolved = new Map<string, TrackedDelegation>()
    for (const id of ids) {
      const meta = await this.resolveAuthorizedTrackedSession(id)
      resolved.set(meta.sessionId, meta)
    }
    const metas = [...resolved.values()]

    const machineIds = [...new Set(metas.map((meta) => meta.machineId))]
    const releases: Array<() => void> = []
    try {
      for (const id of machineIds) releases.push(sessions.pinMachine(id))
      return await waitForSessions(metas, input, {
        submitted: !!input.expectedTurns,
        now: this.now,
        subscribe: (notify) =>
          sessions.subscribe((event) => {
            if (machineIds.includes(event.machineId)) notify()
          }),
        errorCode: (error) => (error instanceof CodexHostSessionError ? error.code : undefined),
        read: async (meta) => {
          this.authorizedMachineById(meta.machineId)
          const view = await sessions.readSession(meta.sessionId, false, true)
          return this.settlePending(meta, view, input.expectedTurns?.[meta.sessionId], input.caller)
        },
      })
    } finally {
      for (const release of releases) release()
    }
  }

  /** Interrupts the active turn of a remote session on an authorized host. */
  async interruptSession(input: {
    caller?: Initiator
    sessionId: string
    signal?: AbortSignal
  }): Promise<DelegatedSessionSnapshot> {
    const { sessions } = this.requirePorts()
    const meta = await this.resolveAuthorizedTrackedSession(input.sessionId)
    const machine = this.authorizedMachineById(meta.machineId)
    const release = sessions.pinMachine(machine.id)
    try {
      await sessions.ensureMachineOnline(machine.id, { timeoutMs: 15_000, signal: input.signal })
      const view = await sessions.readSession(meta.sessionId, false, true)
      if (!view.activeTurnId || !view.epoch) {
        return this.settlePending(meta, view, undefined, input.caller)
      }
      this.assertMaySubmit(machine.id, input.signal)
      await sessions.interrupt({
        sessionId: meta.sessionId,
        ref: remoteRefFor(machine.id, view.session.workspacePath),
        turnId: view.activeTurnId,
        epoch: view.epoch,
      })
      const after = await sessions.readSession(meta.sessionId, false, true)
      return this.settlePending(meta, after, view.activeTurnId, input.caller)
    } finally {
      release()
    }
  }

  /** Lookup helper for the authorization broker (e.g. production host confirmation). */
  resolveTargetMachineId(params: Record<string, unknown>): string | null {
    const hostParam = typeof params.host === 'string' ? params.host.trim() : ''
    if (hostParam) {
      try {
        return this.resolveAuthorizedMachine(hostParam).machine.id
      } catch {
        // Conservative fallback for broker policy: match exact id/name/alias or substring, preferring any production candidate.
        const provider = this.options.provider()
        const hosts = this.options.hosts()
        if (!provider) return null
        const all = provider.listMachines()
        const norm = normalizeText(hostParam)
        const matches = all.filter((m) => {
          const aliases = hosts?.linkedAliasesForCodexHost?.(m.id) ?? []
          return (
            m.id === hostParam ||
            normalizeText(m.name) === norm ||
            aliases.some((a) => normalizeText(a) === norm) ||
            normalizeText(m.name).includes(norm) ||
            aliases.some((a) => normalizeText(a).includes(norm))
          )
        })
        if (!matches.length) return null
        const prodMatch = matches.find((m) => hosts?.getCodexHostPolicy(m.id).production)
        return (prodMatch ?? matches[0]!).id
      }
    }
    const sessionId = typeof params.sessionId === 'string' ? params.sessionId.trim() : ''
    if (sessionId) {
      const tracked = this.tracked.get(sessionId)
      if (tracked) return tracked.machineId
      const fromService = this.options.sessions()?.sessionMachineId?.(sessionId)
      if (fromService) return fromService
    }
    return null
  }

  private rememberSession(info: TrackedDelegation): void {
    if (this.tracked.has(info.sessionId)) this.tracked.delete(info.sessionId)
    this.tracked.set(info.sessionId, info)
    if (this.tracked.size > MAX_TRACKED_SESSIONS) {
      const oldestKey = this.tracked.keys().next().value
      if (oldestKey !== undefined) this.tracked.delete(oldestKey)
    }
  }

  /**
   * Resolves session ownership and enforces per-host AI authorization BEFORE issuing any remote
   * `readSession` network call. Prevents probing unauthorized hosts by guessing a sessionId.
   */
  private async resolveAuthorizedTrackedSession(sessionId: string): Promise<TrackedDelegation> {
    const id = sessionId.trim()
    if (!id) throw new Error('sessionId 不能为空')
    const cached = this.tracked.get(id)
    if (cached) {
      this.authorizedMachineById(cached.machineId)
      return cached
    }
    const { sessions, provider } = this.requirePorts()
    const knownMachineId = sessions.sessionMachineId?.(id) ?? null
    if (!knownMachineId) {
      throw new Error('找不到该远程会话或无法核实其所属主机，请先列出已授权主机的项目会话')
    }
    // Enforce host authorization & anti-self-loop BEFORE touching the remote host over the network.
    const machine = this.authorizedMachineById(knownMachineId)
    const view = await sessions.readSession(id, false, true)
    const scopedId = scopedSessionId(view.session.id) ? view.session.id : sessionKey(view.session)
    const machineName =
      provider.listMachines().find((m) => m.id === view.session.machineId)?.name ?? machine.name
    const meta: TrackedDelegation = {
      sessionId: scopedId,
      machineId: view.session.machineId,
      machineName,
      workspacePath: view.session.workspacePath,
      harness: view.session.harness,
    }
    const existing = this.tracked.get(scopedId)
    if (existing) return existing
    this.rememberSession(meta)
    return meta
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
