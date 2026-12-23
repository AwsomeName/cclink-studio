import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import type { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { browserIpcEvents } from '../../shared/ipc/browser'
import { browserRequirement, type BrowserRequirement } from './browser-task-completion'
import type {
  BrowserActionLog,
  BrowserActionLogChangedPayload,
  BrowserTaskChangedPayload,
  BrowserTaskRun,
  BrowserTaskStatus,
  FailBrowserActionLogOptions,
  FailBrowserTaskOptions,
  StartBrowserActionLogOptions,
  StartBrowserTaskOptions,
  UpdateBrowserTaskCorrelationOptions,
} from './browser-task-types'

function bindTaskCorrelation(
  original: NonNullable<BrowserTaskRun['correlation']>,
  patch: UpdateBrowserTaskCorrelationOptions,
) {
  const next = { ...original, ...patch }
  if (next.workspaceKey !== original.workspaceKey) throw Error('BrowserTask 不能转移到其他工作空间')
  return next
}

const FINAL_STATUSES = new Set<BrowserTaskStatus>(['completed', 'failed', 'cancelled'])

export interface BrowserAccountRecoveryLease {
  id: string
  accountId: string
  profileId: string
  affairId: string
  attemptId: string
  executionGeneration: number
  launchOperationId: string
  acquiredAt: number
}

type AutomationGrant = {
  session?: AbortSignal
  controller: AbortController
  signal: AbortSignal
}

type RecoveryOwner = { conversationId: string; agentRunId: string }

type RecoveryAutomation = AutomationGrant & {
  recipient: RecoveryOwner | null
  workspaceKey: string
  tabId: string
  browserViewRuntimeGeneration: number
  webContentsId: number
  taskId?: string
  isCurrent: () => boolean
}

type BrowserAccountLeaseOwner =
  | { kind: 'task'; taskRunId: string }
  | ({ kind: 'recovery'; automation?: RecoveryAutomation } & BrowserAccountRecoveryLease)

export class BrowserTaskRuntime {
  // One revocable grant per running task. Owning a page connection never grants an account lease.
  private readonly automationGrants = new Map<string, AutomationGrant>()
  private readonly tasks = new Map<string, BrowserTaskRun>()
  private readonly requirements = new WeakMap<BrowserTaskRun, BrowserRequirement>()
  // Keep physical identity in main only. Download events can arrive after a
  // directory was replaced, including on a derived tab or a detached window.
  private readonly outputOrigins = new WeakMap<BrowserTaskRun, string>()
  private readonly activeTaskByTab = new Map<string, string>()
  /** Single main-owned authority for both recovery and Agent account ownership. */
  private readonly accountLeaseByAccount = new Map<string, BrowserAccountLeaseOwner>()
  private readonly actionLogs = new Map<string, BrowserActionLog[]>()
  private readonly actionLogById = new Map<string, BrowserActionLog>()
  // Electron may report destruction before Playwright resolves page.close().
  private readonly pendingAgentCloses = new Map<string, { logId: string; destroyed: boolean }>()
  private readonly taskListeners = new Set<(task: BrowserTaskRun) => void>()
  private readonly actionLogListeners = new Set<(log: BrowserActionLog) => void>()

  constructor(
    private readonly mainWindow: BrowserWindow,
    private readonly sendToTabOwner?: (tabId: string, channel: string, payload: unknown) => boolean,
  ) {}

  assertAccountAvailable(accountId: string): void {
    const owner = this.getLiveAccountLeaseOwner(accountId)
    if (owner?.kind === 'recovery') throw new Error('该账号正在恢复原网页事务')
    if (owner) throw new Error('该账号正在由另一个 Agent 任务使用，请先完成或取消原任务')
  }

  startTask(options: StartBrowserTaskOptions): BrowserTaskRun {
    const root = options.correlation?.workspaceKey ?? null
    const accountId = options.correlation?.accountId
    const source = options.sourceTaskId ? this.tasks.get(options.sourceTaskId) : undefined
    if (
      options.sourceTaskId &&
      (!source?.correlation ||
        source.status !== 'running' ||
        source.reobservationRequired ||
        source.correlation.affairId ||
        (source.correlation.accountId &&
          !this.isTaskAccountLeaseOwner(source.correlation.accountId, source.id)) ||
        (options.independentSite
          ? !options.correlation?.profileId ||
            source.correlation.profileId === options.correlation.profileId ||
            (source.correlation.accountId && source.correlation.accountId === accountId)
          : source.correlation.accountId &&
            (source.correlation.accountId !== accountId ||
              source.correlation.profileId !== options.correlation?.profileId)) ||
        source.correlation.workspaceKey !== root ||
        source.correlation.conversationId !== options.correlation?.conversationId ||
        source.correlation.agentRunId !== options.correlation?.agentRunId)
    )
      throw Error('来源任务的工作空间或账号租约发生变化，未切换操作目标')
    const origin = source ? this.outputOrigins.get(source) : workspaceDirectoryIdentity(root)
    const existing = this.getActiveTaskForTab(options.tabId)
    if (existing?.correlation && existing.correlation.workspaceKey !== root)
      throw Error('此网页正在由其他工作空间操作')
    // 先校验目标页归属，再释放任何账号租约。首次工具调用也可能直接走到这里。
    if (
      existing?.correlation?.conversationId &&
      existing.correlation.conversationId !== options.correlation?.conversationId &&
      !(
        accountId &&
        existing.correlation.accountId === accountId &&
        resumesSameAffairAttempt(existing, options)
      )
    ) {
      throw new Error('此网页正在由另一会话操作，请先结束该任务')
    }
    if (accountId) {
      const owner = this.getLiveAccountLeaseOwner(accountId)
      if (owner?.kind === 'recovery') {
        throw new Error('该账号正在恢复原网页事务，请等待恢复完成或取消后重试')
      }
      const leasedTask = owner?.kind === 'task' ? this.tasks.get(owner.taskRunId) : undefined
      // Only a same-account child can inherit a lease. An independent site needs a free account.
      if (
        source &&
        (source.correlation?.accountId && !options.independentSite
          ? leasedTask !== source
          : leasedTask)
      )
        throw new Error('来源任务的账号租约发生变化，未切换操作目标')
      if (leasedTask && !FINAL_STATUSES.has(leasedTask.status)) {
        if (leasedTask.correlation?.workspaceKey !== root)
          throw Error('该账号正在由其他工作空间操作')
        if (
          leasedTask.correlation?.conversationId !== options.correlation?.conversationId &&
          !resumesSameAffairAttempt(leasedTask, options)
        ) {
          throw new Error('该账号正在由另一个 Agent 任务使用，请先完成或取消原任务')
        }
        if (options.sourceTaskId) this.finishTask(leasedTask.id)
        else this.cancelTask(leasedTask.id)
      }
    }
    if (existing && this.getActiveTaskForTab(options.tabId)?.id === existing.id) {
      this.cancelTask(existing.id)
    }

    const task: BrowserTaskRun = {
      id: randomUUID(),
      tabId: options.tabId,
      goal: options.goal,
      correlation: options.correlation ? { ...options.correlation } : undefined,
      status: 'running',
      startedAt: Date.now(),
      downloadIds: [],
    }
    const requirement = source ? this.requirements.get(source) : options.requirement
    if (requirement)
      this.requirements.set(task, source && requirement === 'answer' ? 'action' : requirement)
    if (origin) this.outputOrigins.set(task, origin)
    this.tasks.set(task.id, task)
    this.activeTaskByTab.set(task.tabId, task.id)
    if (accountId) this.accountLeaseByAccount.set(accountId, { kind: 'task', taskRunId: task.id })
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  acquireAccountRecoveryLease(
    input: Omit<BrowserAccountRecoveryLease, 'id' | 'acquiredAt'>,
  ): BrowserAccountRecoveryLease {
    const owner = this.getLiveAccountLeaseOwner(input.accountId)
    if (owner) {
      throw new Error(
        owner.kind === 'recovery'
          ? '该账号已有恢复任务正在核验原页面，请等待完成后重试'
          : '该账号正在由另一个 Agent 任务使用，请先完成或取消原任务',
      )
    }
    const lease: BrowserAccountRecoveryLease = {
      ...input,
      id: randomUUID(),
      acquiredAt: Date.now(),
    }
    this.accountLeaseByAccount.set(input.accountId, { kind: 'recovery', ...lease })
    return { ...lease }
  }

  /** Pin one native view before the Agent exists. Only the account owner can promote it. */
  grantRecoveryAutomation(
    lease: BrowserAccountRecoveryLease,
    workspaceKey: string,
    view: { tabId: string; browserViewRuntimeGeneration: number; webContentsId: number },
    currentAttempt: () => boolean,
    recipient: RecoveryOwner | null,
  ) {
    const owner = this.accountLeaseByAccount.get(lease.accountId)
    if (owner?.kind !== 'recovery' || owner.id !== lease.id || !currentAttempt())
      throw new Error('账号恢复租约或发布事务已失效')
    if (!owner.automation) {
      const controller = new AbortController()
      const automation: RecoveryAutomation = {
        ...view,
        recipient,
        workspaceKey,
        controller,
        signal: controller.signal,
        isCurrent: () => {
          if (controller.signal.aborted || !currentAttempt()) return false
          if (!automation.taskId) return this.accountLeaseByAccount.get(owner.accountId) === owner
          return (
            this.automationGrants.get(automation.taskId) === automation &&
            this.activeTaskByTab.get(automation.tabId) === automation.taskId &&
            this.tasks.get(automation.taskId)?.status === 'running' &&
            this.isTaskAccountLeaseOwner(owner.accountId, automation.taskId)
          )
        },
      }
      owner.automation = automation
    }
    const grant = owner.automation
    if (
      grant.workspaceKey !== workspaceKey ||
      grant.tabId !== view.tabId ||
      grant.browserViewRuntimeGeneration !== view.browserViewRuntimeGeneration ||
      grant.webContentsId !== view.webContentsId ||
      !grant.isCurrent()
    )
      throw new Error('原账号恢复页面已变化')
    return {
      ...view,
      workspaceKey,
      profileId: owner.profileId,
      accountId: owner.accountId,
      signal: grant.signal,
      isCurrent: grant.isCurrent,
      get taskId() {
        return grant.taskId
      },
    }
  }

  getTaskAutomationSignal(taskId: string): AbortSignal | undefined {
    return this.automationGrants.get(taskId)?.signal
  }

  /** The same native target acquired a new Page. No change to task, account or session. */
  advanceAutomationBinding(
    taskId: string,
    signal: AbortSignal,
    identity: {
      tabId: string
      browserViewRuntimeGeneration: number
      webContentsId: number
      playwrightConnectionGeneration: number
      playwrightPageBindingGeneration: number
    },
  ): void {
    const task = this.requireTask(taskId)
    const c = task.correlation
    if (
      !c?.affairAttemptId ||
      !c.accountId ||
      task.status !== 'running' ||
      !this.isTaskAccountLeaseOwner(c.accountId, taskId) ||
      signal.aborted ||
      this.getTaskAutomationSignal(taskId) !== signal ||
      task.tabId !== identity.tabId ||
      c.webContentsId !== identity.webContentsId ||
      c.browserViewRuntimeGeneration !== identity.browserViewRuntimeGeneration ||
      identity.playwrightConnectionGeneration <= (c.playwrightConnectionGeneration ?? 0) ||
      identity.playwrightPageBindingGeneration <= (c.playwrightPageBindingGeneration ?? 0)
    )
      throw new Error('发布任务页面重绑定已过期')
    c.playwrightConnectionGeneration = identity.playwrightConnectionGeneration
    c.playwrightPageBindingGeneration = identity.playwrightPageBindingGeneration
    this.emitTaskChanged(task)
  }

  releaseAccountRecoveryLease(leaseId: string): boolean {
    for (const [accountId, owner] of this.accountLeaseByAccount) {
      if (owner.kind !== 'recovery' || owner.id !== leaseId) continue
      this.accountLeaseByAccount.delete(accountId)
      owner.automation?.controller.abort()
      return true
    }
    return false
  }

  transferAccountRecoveryLeaseToTask(
    leaseId: string,
    taskRunId: string,
    patch: UpdateBrowserTaskCorrelationOptions,
  ): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (FINAL_STATUSES.has(task.status) || !task.correlation) {
      throw new Error('恢复租约不能转交给已结束或无 Agent 身份的 BrowserTask')
    }
    const leaseEntry = [...this.accountLeaseByAccount.entries()].find(
      ([, owner]) => owner.kind === 'recovery' && owner.id === leaseId,
    )
    if (!leaseEntry || leaseEntry[1].kind !== 'recovery') {
      throw new Error('恢复租约已失效，拒绝把账号写入权交给 BrowserTask')
    }
    const [accountId, lease] = leaseEntry
    if (
      (patch.accountId && patch.accountId !== accountId) ||
      (task.correlation.accountId && task.correlation.accountId !== accountId)
    ) {
      throw new Error('BrowserTask 与恢复租约的账号或事务代次不匹配')
    }
    const nextCorrelation = bindTaskCorrelation(task.correlation, { ...patch, accountId })
    const generation = nextCorrelation.affairExecutionGeneration
    const transfersCurrentRun =
      generation === lease.executionGeneration &&
      nextCorrelation.affairLaunchOperationId === lease.launchOperationId
    const transfersImmediateContinuation = generation === lease.executionGeneration + 1
    if (
      nextCorrelation.profileId !== lease.profileId ||
      nextCorrelation.affairId !== lease.affairId ||
      nextCorrelation.affairAttemptId !== lease.attemptId ||
      (!transfersCurrentRun && !transfersImmediateContinuation)
    ) {
      throw new Error('BrowserTask 与恢复租约的账号或事务代次不匹配')
    }

    const grant = lease.automation
    if (
      grant &&
      (!transfersCurrentRun ||
        !grant.isCurrent() ||
        task.status !== 'running' ||
        task.tabId !== grant.tabId ||
        this.activeTaskByTab.get(task.tabId) !== task.id ||
        task.correlation.workspaceKey !== grant.workspaceKey ||
        task.correlation.profileId !== lease.profileId ||
        !grant.recipient ||
        task.correlation.conversationId !== grant.recipient.conversationId ||
        task.correlation.agentRunId !== grant.recipient.agentRunId ||
        nextCorrelation.conversationId !== grant.recipient.conversationId ||
        nextCorrelation.agentRunId !== grant.recipient.agentRunId ||
        nextCorrelation.workspaceKey !== grant.workspaceKey ||
        nextCorrelation.agentSessionRef !== task.correlation.agentSessionRef ||
        nextCorrelation.webContentsId !== grant.webContentsId ||
        nextCorrelation.browserViewRuntimeGeneration !== grant.browserViewRuntimeGeneration ||
        task.correlation.webContentsId !== grant.webContentsId ||
        task.correlation.browserViewRuntimeGeneration !== grant.browserViewRuntimeGeneration)
    )
      throw new Error('发布任务与原账号恢复页面不一致')
    // Correlation and owner change in one synchronous main-process operation, so another task
    // cannot acquire the account between recovery verification and Agent ownership.
    this.revokeAutomation(task.id)
    task.correlation = nextCorrelation
    this.accountLeaseByAccount.set(accountId, { kind: 'task', taskRunId: task.id })
    if (grant) {
      grant.taskId = task.id
      this.automationGrants.set(task.id, grant)
      grant.signal.addEventListener(
        'abort',
        () => {
          if (this.automationGrants.get(task.id) === grant) this.automationGrants.delete(task.id)
        },
        { once: true },
      )
    }
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  listTasks(): BrowserTaskRun[] {
    return Array.from(this.tasks.values()).map(cloneTask)
  }

  onTaskChanged(listener: (task: BrowserTaskRun) => void): () => void {
    this.taskListeners.add(listener)
    return () => this.taskListeners.delete(listener)
  }

  onActionLogChanged(listener: (log: BrowserActionLog) => void): () => void {
    this.actionLogListeners.add(listener)
    return () => this.actionLogListeners.delete(listener)
  }

  getTask(taskRunId: string): BrowserTaskRun | null {
    const task = this.tasks.get(taskRunId)
    return task ? cloneTask(task) : null
  }

  getRequirement(taskId: string): BrowserRequirement | undefined {
    const task = this.tasks.get(taskId)
    return task && !task.correlation?.affairId ? this.requirements.get(task) : undefined
  }

  supplementRequirement(taskId: string, message: string): void {
    const task = this.tasks.get(taskId)
    const current = this.getRequirement(taskId)
    if (!task || !current || FINAL_STATUSES.has(task.status)) return
    const next = browserRequirement(message)
    if (next === 'answer') return
    if (Array.isArray(current) && Array.isArray(next)) {
      this.requirements.set(task, [...new Set([...current, ...next])])
    } else if (current === 'answer' || Array.isArray(next)) {
      this.requirements.set(task, next)
    }
  }

  getTaskOutputOrigin(taskId: string, root: string | null): string | null {
    const task = this.tasks.get(taskId)
    if (!task || !root || task.correlation?.workspaceKey !== root) return null
    return this.outputOrigins.get(task) ?? null
  }

  getActiveTaskForTab(tabId: string): BrowserTaskRun | null {
    const taskId = this.activeTaskByTab.get(tabId)
    if (!taskId) return null
    const task = this.tasks.get(taskId)
    if (!task || FINAL_STATUSES.has(task.status)) return null
    return cloneTask(task)
  }

  getActiveTaskForConversation(
    conversationId: string,
    workspaceKey?: string | null,
  ): BrowserTaskRun | null {
    return this.findConversationTask(
      conversationId,
      workspaceKey,
      (task) => !FINAL_STATUSES.has(task.status),
    )
  }

  getTaskForAgentRun(
    conversationId: string,
    agentRunId: string,
    workspaceKey?: string | null,
  ): BrowserTaskRun | null {
    return this.findConversationTask(
      conversationId,
      workspaceKey,
      (task) => task.correlation?.agentRunId === agentRunId,
    )
  }

  private findConversationTask(
    conversationId: string,
    workspaceKey: string | null | undefined,
    accept: (task: BrowserTaskRun) => boolean,
  ) {
    let selected: BrowserTaskRun | undefined
    for (const task of this.tasks.values()) {
      const ref = task.correlation
      if (ref?.conversationId !== conversationId || !accept(task)) continue
      if (workspaceKey !== undefined && ref.workspaceKey !== workspaceKey) continue
      // Old callers with no workspace binding may resolve only an unambiguous owner.
      if (selected && selected.correlation?.workspaceKey !== ref.workspaceKey) return null
      selected = task
    }
    return selected ? cloneTask(selected) : null
  }

  assertCanRunAction(tabId: string): BrowserTaskRun | null {
    const taskId = this.activeTaskByTab.get(tabId)
    if (!taskId) return null
    const task = this.tasks.get(taskId)
    if (!task) return null

    if (task.status === 'paused') {
      throw new Error('Browser task is paused')
    }
    if (task.status === 'cancelled') {
      throw new Error('Browser task is cancelled')
    }
    if (task.status === 'failed') {
      throw new Error('Browser task has failed')
    }

    return cloneTask(task)
  }

  /** Called after tool authorization. Bind to the host session, never to model arguments. */
  grantAutomation(
    taskId: string,
    owner: {
      conversationId: string
      agentRunId: string
      workspaceKey: string | null
      session: AbortSignal
    },
    view: { tabId: string; browserViewRuntimeGeneration: number; webContentsId: number },
  ) {
    const task = this.requireTask(taskId)
    const c = task.correlation
    const { session } = owner
    if (
      !c ||
      !c.profileId ||
      !owner.agentRunId ||
      !owner.conversationId ||
      task.status !== 'running' ||
      session.aborted ||
      c.conversationId !== owner.conversationId ||
      c.agentRunId !== owner.agentRunId ||
      c.workspaceKey !== owner.workspaceKey ||
      task.tabId !== view.tabId ||
      this.activeTaskByTab.get(task.tabId) !== taskId ||
      this.getActiveTaskForConversation(c.conversationId, c.workspaceKey)?.id !== taskId ||
      (c.accountId && !this.isTaskAccountLeaseOwner(c.accountId, taskId)) ||
      (c.browserViewRuntimeGeneration !== undefined &&
        c.browserViewRuntimeGeneration !== view.browserViewRuntimeGeneration) ||
      (c.webContentsId !== undefined && c.webContentsId !== view.webContentsId)
    )
      throw new Error('网页任务授权或页面身份已失效')
    let grant = this.automationGrants.get(taskId)
    if (grant && !grant.session) {
      // The launch handshake predates creation of the MCP host session.
      grant.session = session
      const { controller } = grant
      session.addEventListener('abort', () => controller.abort(), {
        once: true,
        signal: controller.signal,
      })
    }
    if (grant && grant.session !== session) throw new Error('网页已绑定到其他工具会话')
    if (!grant) {
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, session])
      grant = { session, controller, signal }
      this.automationGrants.set(taskId, grant)
      signal.addEventListener(
        'abort',
        () => {
          if (this.automationGrants.get(taskId) === grant) this.automationGrants.delete(taskId)
        },
        { once: true },
      )
    }
    const { signal } = grant
    return {
      taskId,
      tabId: task.tabId,
      workspaceKey: c.workspaceKey,
      profileId: c.profileId,
      accountId: c.accountId ?? null,
      browserViewRuntimeGeneration: view.browserViewRuntimeGeneration,
      webContentsId: view.webContentsId,
      signal,
      isCurrent: () =>
        !signal.aborted &&
        !session.aborted &&
        task.status === 'running' &&
        task.correlation === c &&
        this.activeTaskByTab.get(task.tabId) === taskId &&
        (!c.accountId || this.isTaskAccountLeaseOwner(c.accountId, taskId)),
    }
  }

  private revokeAutomation(taskId: string): void {
    this.automationGrants.get(taskId)?.controller.abort()
  }

  pauseTask(taskRunId: string): BrowserTaskRun {
    return this.transition(taskRunId, 'paused', { reobservationRequired: true })
  }

  pauseForTakeover(taskRunId: string, reason: string): BrowserTaskRun {
    return this.transition(taskRunId, 'paused', {
      reobservationRequired: true,
      takeoverReason: reason,
    })
  }

  /** Pausing detaches immediately. Dismiss first so a hidden confirm() cannot block the page. */
  async handleBackgroundDialog(
    taskId: string,
    signal: AbortSignal,
    isCurrentPage: () => boolean,
    dismiss: () => Promise<void>,
  ): Promise<void> {
    const current = () =>
      !signal.aborted &&
      this.getTaskAutomationSignal(taskId) === signal &&
      this.tasks.get(taskId)?.status === 'running' &&
      isCurrentPage()
    if (!current()) return
    let stop!: () => void
    const deadline = new Promise<boolean>((resolve) => {
      stop = () => resolve(false)
    })
    const timer = setTimeout(stop, 5000)
    signal.addEventListener('abort', stop, { once: true })
    let dismissed = false
    try {
      dismissed = await Promise.race([dismiss().then(() => true), deadline])
    } catch {
      // The page or user may have closed the dialog first. Never guess the answer.
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    if (!current()) return
    this.pauseForTakeover(
      taskId,
      dismissed
        ? '已取消后台网页对话框，请核对页面结果后再继续'
        : '后台网页对话框状态未确认，请打开网页检查后再继续',
    )
  }

  resumeTask(taskRunId: string, userConfirmedUrl?: string): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (task.correlation?.accountId && !task.correlation.affairId && userConfirmedUrl) {
      try {
        const parsed = new URL(userConfirmedUrl)
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          const allowedOrigins = new Set(task.correlation.allowedOrigins ?? [])
          allowedOrigins.add(parsed.origin)
          task.correlation = { ...task.correlation, allowedOrigins: [...allowedOrigins] }
        }
      } catch {
        // 非网页 URL 不扩张账号边界，仍可恢复到原 Origin 后继续。
      }
    }
    return this.transition(taskRunId, 'running')
  }

  markReobserved(taskRunId: string): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (!task.reobservationRequired) return cloneTask(task)
    task.reobservationRequired = false
    task.actionResultUnknown = false
    task.takeoverReason = undefined
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  markActionResultUnknown(taskRunId: string, errorMessage?: string): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (FINAL_STATUSES.has(task.status)) return cloneTask(task)
    task.reobservationRequired = true
    this.revokeAutomation(task.id)
    task.actionResultUnknown = true
    task.errorMessage = errorMessage
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  cancelTaskForConversation(conversationId: string): void {
    const task = this.getActiveTaskForConversation(conversationId)
    if (task) this.cancelTask(task.id)
  }

  finishTask(taskRunId: string): BrowserTaskRun {
    return this.transition(taskRunId, 'completed', { endedAt: Date.now() })
  }

  cancelTask(taskRunId: string): BrowserTaskRun {
    return this.transition(taskRunId, 'cancelled', {
      endedAt: Date.now(),
      failureReason: 'user_interrupted',
    })
  }

  failTask(taskRunId: string, options: FailBrowserTaskOptions): BrowserTaskRun {
    return this.transition(taskRunId, 'failed', {
      endedAt: Date.now(),
      failureReason: options.reason,
      errorMessage: options.errorMessage,
    })
  }

  cancelTasksForTab(tabId: string, reason: 'tab_closed' | 'user_interrupted' = 'tab_closed'): void {
    const taskId = this.activeTaskByTab.get(tabId)
    if (!taskId) return
    const task = this.tasks.get(taskId)
    if (!task || FINAL_STATUSES.has(task.status)) return
    const close = this.pendingAgentCloses.get(taskId)
    if (reason === 'tab_closed' && close) {
      close.destroyed = true
      return
    }
    this.transition(taskId, 'cancelled', {
      endedAt: Date.now(),
      failureReason: reason,
      errorMessage: reason === 'tab_closed' ? '浏览器标签页已关闭' : undefined,
    })
  }

  beginAgentTabClose(logId: string, targetTabId: string): void {
    const log = this.requireActionLog(logId)
    const task = this.requireTask(log.taskRunId)
    if (
      log.action !== 'closeTab' ||
      log.status !== 'started' ||
      log.tabId !== targetTabId ||
      task.tabId !== targetTabId ||
      !task.correlation ||
      task.correlation.affairId ||
      task.correlation.accountId
    )
      return
    if (
      task.status !== 'running' ||
      task.reobservationRequired ||
      this.activeTaskByTab.get(targetTabId) !== task.id ||
      this.pendingAgentCloses.has(task.id)
    )
      throw new Error('网页任务状态已变化，未关闭标签页')
    this.pendingAgentCloses.set(task.id, { logId, destroyed: false })
  }

  private settleAgentTabClose(log: BrowserActionLog): void {
    const close = this.pendingAgentCloses.get(log.taskRunId)
    if (close?.logId !== log.id) return
    this.pendingAgentCloses.delete(log.taskRunId)
    const task = this.requireTask(log.taskRunId)
    if (this.activeTaskByTab.get(task.tabId) !== task.id || FINAL_STATUSES.has(task.status)) return
    if (log.status === 'succeeded' && task.status === 'running' && !task.reobservationRequired) {
      // Closing the page cannot turn an unrecovered read/action failure into success.
      const actions = this.actionLogs.get(task.id) ?? []
      const previous = actions.filter((action) => action.action !== 'closeTab').at(-1)
      if (previous?.status === 'failed') {
        this.failTask(task.id, {
          reason: previous.failureReason ?? 'unknown',
          errorMessage: previous.errorMessage ?? '网页操作失败，页面已关闭。',
        })
      } else if (actions.some((action) => action.status === 'started')) {
        this.cancelTasksForTab(task.tabId)
      } else {
        this.finishTask(task.id)
      }
    } else if (close.destroyed || log.status === 'succeeded') {
      this.cancelTasksForTab(task.tabId)
    }
  }

  addDownload(taskRunId: string, downloadId: string): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (!task.downloadIds.includes(downloadId)) {
      task.downloadIds.push(downloadId)
    }
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  updateCorrelation(taskRunId: string, patch: UpdateBrowserTaskCorrelationOptions): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (!task.correlation) return cloneTask(task)
    const nextCorrelation = bindTaskCorrelation(task.correlation, patch)
    const changed = Object.entries(patch).some(
      ([key, value]) => task.correlation?.[key as keyof typeof task.correlation] !== value,
    )
    if (!changed) return cloneTask(task)
    const previousAccountId = task.correlation.accountId
    const nextAccountId = nextCorrelation.accountId
    if (nextAccountId && nextAccountId !== previousAccountId) {
      const owner = this.getLiveAccountLeaseOwner(nextAccountId)
      if (owner?.kind === 'recovery') {
        throw new Error('该账号正在恢复原网页事务，普通 BrowserTask 不能取得写入权')
      }
      if (owner?.kind === 'task' && owner.taskRunId !== task.id) {
        throw new Error('该账号正在由另一个 Agent 任务使用，请先完成或取消原任务')
      }
    }
    this.revokeAutomation(task.id)
    task.correlation = nextCorrelation
    if (
      previousAccountId &&
      previousAccountId !== nextAccountId &&
      this.isTaskAccountLeaseOwner(previousAccountId, task.id)
    ) {
      this.accountLeaseByAccount.delete(previousAccountId)
    }
    if (nextAccountId) {
      this.accountLeaseByAccount.set(nextAccountId, { kind: 'task', taskRunId: task.id })
    }
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  startActionLog(options: StartBrowserActionLogOptions): BrowserActionLog {
    this.requireTask(options.taskRunId)
    const log: BrowserActionLog = {
      id: randomUUID(),
      taskRunId: options.taskRunId,
      tabId: options.tabId,
      action: options.action,
      paramsSummary: options.paramsSummary,
      status: 'started',
      startedAt: Date.now(),
    }

    const logs = this.actionLogs.get(options.taskRunId) ?? []
    logs.push(log)
    this.actionLogs.set(options.taskRunId, logs)
    this.actionLogById.set(log.id, log)
    this.emitActionLogChanged(log)
    return { ...log }
  }

  succeedActionLog(logId: string): BrowserActionLog {
    const log = this.requireActionLog(logId)
    if (log.status !== 'started') return { ...log }
    log.status = 'succeeded'
    log.endedAt = Date.now()
    this.settleAgentTabClose(log)
    this.emitActionLogChanged(log)
    return { ...log }
  }

  failActionLog(logId: string, options: FailBrowserActionLogOptions): BrowserActionLog {
    const log = this.requireActionLog(logId)
    if (log.status !== 'started') return { ...log }
    log.status = 'failed'
    log.endedAt = Date.now()
    log.failureReason = options.reason
    log.errorMessage = options.errorMessage
    this.settleAgentTabClose(log)
    this.emitActionLogChanged(log)
    return { ...log }
  }

  listActionLogs(taskRunId: string): BrowserActionLog[] {
    return (this.actionLogs.get(taskRunId) ?? []).map((log) => ({ ...log }))
  }

  private transition(
    taskRunId: string,
    status: BrowserTaskStatus,
    patch: Partial<BrowserTaskRun> = {},
  ): BrowserTaskRun {
    const task = this.requireTask(taskRunId)
    if (FINAL_STATUSES.has(task.status)) {
      return cloneTask(task)
    }

    Object.assign(task, patch, { status })
    if (status !== 'running') this.revokeAutomation(taskRunId)
    if (status === 'completed') {
      this.activeTaskByTab.delete(task.tabId)
    } else {
      this.activeTaskByTab.set(task.tabId, task.id)
    }
    if (FINAL_STATUSES.has(status)) {
      this.pendingAgentCloses.delete(task.id)
      const accountId = task.correlation?.accountId
      if (accountId && this.isTaskAccountLeaseOwner(accountId, task.id)) {
        this.accountLeaseByAccount.delete(accountId)
      }
    }
    this.emitTaskChanged(task)
    return cloneTask(task)
  }

  private requireTask(taskRunId: string): BrowserTaskRun {
    const task = this.tasks.get(taskRunId)
    if (!task) throw new Error(`浏览器任务不存在: ${taskRunId}`)
    return task
  }

  private requireActionLog(logId: string): BrowserActionLog {
    const log = this.actionLogById.get(logId)
    if (!log) throw new Error(`浏览器动作日志不存在: ${logId}`)
    return log
  }

  private getLiveAccountLeaseOwner(accountId: string): BrowserAccountLeaseOwner | null {
    const owner = this.accountLeaseByAccount.get(accountId)
    if (!owner || owner.kind === 'recovery') return owner ?? null
    const task = this.tasks.get(owner.taskRunId)
    if (task && !FINAL_STATUSES.has(task.status)) return owner
    this.accountLeaseByAccount.delete(accountId)
    return null
  }

  private isTaskAccountLeaseOwner(accountId: string, taskRunId: string): boolean {
    const owner = this.accountLeaseByAccount.get(accountId)
    return owner?.kind === 'task' && owner.taskRunId === taskRunId
  }

  private emitTaskChanged(task: BrowserTaskRun): void {
    const snapshot = cloneTask(task)
    for (const listener of this.taskListeners) {
      try {
        listener(snapshot)
      } catch (error) {
        console.warn('[BrowserTaskRuntime] task listener 失败:', error)
      }
    }
    if (this.mainWindow.isDestroyed()) return
    const payload: BrowserTaskChangedPayload = {
      task: snapshot,
    }
    if (this.sendToTabOwner?.(task.tabId, browserIpcEvents.taskChanged, payload)) return
    this.mainWindow.webContents.send(browserIpcEvents.taskChanged, payload)
  }

  private emitActionLogChanged(log: BrowserActionLog): void {
    const snapshot = { ...log }
    for (const listener of this.actionLogListeners) {
      try {
        listener(snapshot)
      } catch (error) {
        console.warn('[BrowserTaskRuntime] action listener 失败:', error)
      }
    }
    if (this.mainWindow.isDestroyed()) return
    const payload: BrowserActionLogChangedPayload = {
      log: snapshot,
    }
    if (this.sendToTabOwner?.(log.tabId, browserIpcEvents.actionLogChanged, payload)) return
    this.mainWindow.webContents.send(browserIpcEvents.actionLogChanged, payload)
  }
}

function resumesSameAffairAttempt(task: BrowserTaskRun, options: StartBrowserTaskOptions): boolean {
  const next = options.correlation
  return (
    task.status === 'paused' &&
    Boolean(next?.affairId && next.affairAttemptId) &&
    task.correlation?.affairId === next?.affairId &&
    task.correlation?.affairAttemptId === next?.affairAttemptId &&
    task.correlation?.workspaceKey === next?.workspaceKey &&
    task.correlation?.profileId === next?.profileId
  )
}

function cloneTask(task: BrowserTaskRun): BrowserTaskRun {
  return {
    ...task,
    correlation: task.correlation
      ? {
          ...task.correlation,
          allowedOrigins: task.correlation.allowedOrigins
            ? [...task.correlation.allowedOrigins]
            : undefined,
        }
      : undefined,
    downloadIds: [...task.downloadIds],
  }
}

const SENSITIVE_KEY_RE = /(password|passwd|pwd|token|secret|cookie|authorization|api[-_]?key)/i

// 打开页面时使用原 URL，交给模型和动作日志的副本不能携带登录回调凭证。
export function redactBrowserActionUrl(raw: string): string {
  if (!raw) return raw
  try {
    const url = new URL(raw)
    url.username = ''
    url.password = ''
    const sensitive =
      /token|secret|key|code|signature|credential|session|auth|password|passwd|cookie|ticket/iu
    for (const key of [...url.searchParams.keys()]) {
      if (sensitive.test(key)) url.searchParams.set(key, '[redacted]')
    }
    if (sensitive.test(url.hash) && url.hash.includes('=')) url.hash = '[redacted]'
    return url.href
  } catch {
    return '[redacted]'
  }
}

export function summarizeBrowserActionParams(
  action: string,
  params: Record<string, unknown>,
): string {
  const summary: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(params)) {
    if (key === 'type') continue
    if ((key === 'url' || key.endsWith('Url')) && typeof value === 'string') {
      summary[key] = redactBrowserActionUrl(value)
      continue
    }
    if (SENSITIVE_KEY_RE.test(key)) {
      summary[key] = '[redacted]'
      continue
    }
    if (action === 'fill' && key === 'value') {
      summary[key] = typeof value === 'string' ? `[redacted:${value.length} chars]` : '[redacted]'
      continue
    }
    if (action === 'evaluate' && key === 'expression') {
      summary[key] =
        typeof value === 'string' ? `[javascript:${value.length} chars]` : '[javascript]'
      continue
    }
    if (action === 'setCookie' && key === 'value') {
      summary[key] = '[redacted]'
      continue
    }
    if (Array.isArray(value)) {
      summary[key] = value.map((item) => (typeof item === 'string' ? item.split('/').pop() : item))
      continue
    }
    summary[key] = value
  }

  const serialized = JSON.stringify(summary)
  return serialized.length > 500 ? `${serialized.slice(0, 497)}...` : serialized
}
