import {
  historicalAffairNotice,
  isAffairClock,
} from '../../shared/scheduled-task/project-affair-clock'
import { isActivationRunnable } from '../../shared/scheduled-task/task-activation'
import type { StopTaskRequest } from '../../shared/background-work'
import { runShutdownStep } from '../runtime/shutdown'
import { ReminderStore } from './reminder-store'
import { StudioNotifications } from './studio-notifications'
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/settings-constants'
import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  materializeScheduledTaskDefinition,
  parseStoredScheduledTaskDefinition,
} from '../../shared/scheduled-task/scheduled-task-schema'
import type {
  ScheduledTaskBundleResult,
  CancelScheduledTaskRunInput,
  DeleteScheduledTaskInput,
  RunScheduledTaskInput,
  SaveScheduledTaskInput,
  ScheduledTaskActivation,
  ScheduledTaskDefinition,
  ScheduledTaskDefinitionIssue,
  ScheduledTaskErrorCode,
  ScheduledTaskFailure,
  ScheduledTaskListResult,
  ScheduledTaskOperationResult,
  ScheduledTaskRun,
  ScheduledTaskRunListResult,
  ScheduledTaskDraft,
  ScheduledTaskDraftListResult,
  ScheduledTaskRunResult,
  ScheduledTaskRunTrigger,
  ScheduledTaskRuntimeStatus,
  ScheduledTaskWorkspaceRuntimeStatusResult,
  ScheduledTaskSnapshot,
  SetScheduledTaskEnabledInput,
  StoredScheduledTaskDefinitionV2,
} from '../../shared/scheduled-task/scheduled-task-types'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import type { AgentBridge } from '../agent/agent-bridge'
import { calculateNextRunAt } from '../../shared/scheduled-task/schedule-calculator'
import {
  ScheduledTaskAgentRunner,
  ScheduledTaskSkippedError,
  ScheduledTaskCancelledError,
  type ScheduledTaskAgentRunnerOptions,
  type ScheduledTaskRunExecutor,
} from './scheduled-task-agent-runner'
import { ScheduledTaskRunStore } from './scheduled-task-run-store'
import {
  BUILT_IN_MAX_TIMER_MS,
  planBuiltInDailyFlow,
  resolveDueBuiltInFlow,
  type BuiltInDailyFlow,
  type BuiltInDailyPlan,
} from './built-in-daily-flow'
import {
  scheduledSearchSummary,
  supportsScheduledSearch,
  type ScheduledSearchReport,
} from '../../shared/scheduled-task/scheduled-search'
import type { WebSearchStatus } from '../../shared/web-search/web-search-types'
import type { ScheduledSearchAccess } from '../mcp/types'
import {
  computeScheduledTaskExecutionDigest,
  scheduledSearchDigest,
} from './scheduled-task-definition-digest'
import {
  isDailyDiaryDraft,
  isLongtermInstruction,
  splitDiaryInstruction,
} from '../../shared/scheduled-task/task-instruction-file'
import { containsObviousSecretText } from '../git/cclink-studio-path-policy'
import {
  type ActivationFile,
  ScheduledTaskServiceError,
  activationKey,
  shortId,
  toBundledDefinition,
  normalizeInstruction,
  isMissingFileError,
} from './scheduled-task-storage-codec'
import { ScheduledTaskActivationStore } from './scheduled-task-activation-store'
import {
  ScheduledTaskDefinitionStore,
  retireLegacyDiaryTemplate,
} from './scheduled-task-definition-store'
import { canAdoptInlineConfirmation, occurrenceEligibility } from './scheduled-task-transitions'

interface ScheduledTaskServiceOptions {
  lookupNotificationRun?: ConstructorParameters<typeof StudioNotifications>[1]
  settings?: () => AppSettings
  getLocalOwnerKey?: () => Promise<string | null>
  userDataPath?: string
  homePath?: string
  now?: () => number
  runExecutor?: ScheduledTaskRunExecutor
  beforeDiaryDraft?: ScheduledTaskAgentRunnerOptions['beforeDiaryDraft']
  editorSessionState?: ScheduledTaskAgentRunnerOptions['editorSessionState']
}

// Only persistence failed. The executor is no longer an owner and load() can reconcile the disk.
export class ScheduledTaskStopWriteError extends AggregateError {}

export class ScheduledTaskService {
  private async cancelExecutor(id: string, strict = false) {
    if (strict) await this.runExecutor?.cancel(id, true)
    else await this.runExecutor?.cancel(id)
  }

  readonly reminders: ReminderStore
  private readonly beforeDiaryDraft?: ScheduledTaskAgentRunnerOptions['beforeDiaryDraft']
  private readonly editorSessionState?: ScheduledTaskAgentRunnerOptions['editorSessionState']
  private readonly activationStore: ScheduledTaskActivationStore
  private readonly definitionStore: ScheduledTaskDefinitionStore
  private readonly now: () => number
  private readonly runStore: ScheduledTaskRunStore
  /** `<runId>.md`: what each run wrote, as written; kept while the run is in the ledger. */
  private readonly draftDirectory: string
  private runExecutor: ScheduledTaskRunExecutor | null
  private activeExecution?: ReturnType<ScheduledTaskRunExecutor['run']>
  private stopping?: Promise<void>
  private activationFile: ActivationFile = { schemaVersion: 2, activations: {} }
  private activationLoadError: Error | null = null
  /** A confirmation was carried over to a task's file-based definition and is not on disk yet. */
  private activationAdopted = false
  private runStoreLoadError: Error | null = null
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private readonly changeListeners = new Set<(workspacePath: string) => void>()
  private readonly runQueue: string[] = []
  private schedulerTimer: ReturnType<typeof setTimeout> | null = null
  private reconciliation?: symbol
  private timerDueAt: number | null = null
  private currentRunId: string | null = null
  private updatePaused = false
  private runtimeState: ScheduledTaskRuntimeStatus['state'] = 'stopped'
  private runtimeStartedAt: number | null = null
  private lastRuntimeError: ScheduledTaskFailure | undefined
  /** null 表示 Runtime 全局错误；路径表示只属于该工作空间。 */
  private lastRuntimeErrorWorkspacePath: string | null = null

  private readonly getLocalOwnerKey?: () => Promise<string | null>
  /** ADR 0029: code-registered daily flows sharing this service's single timer. */
  private readonly builtInFlows = new Map<
    string,
    { flow: BuiltInDailyFlow; plan: BuiltInDailyPlan | null }
  >()

  constructor(
    private readonly workspaceStateService: WorkspaceStateService,
    options: ScheduledTaskServiceOptions = {},
  ) {
    this.getLocalOwnerKey = options.getLocalOwnerKey
    const root = join(options.userDataPath ?? app.getPath('userData'), 'scheduled-tasks')
    this.activationStore = new ScheduledTaskActivationStore(join(root, 'activations.json'))
    this.definitionStore = new ScheduledTaskDefinitionStore(
      resolve(options.homePath ?? app.getPath('home')),
      options.now ?? Date.now,
      (path) => this.workspaceStateService.getLocalProjectId(path),
      options.editorSessionState,
    )
    this.now = options.now ?? Date.now
    this.runStore = new ScheduledTaskRunStore(join(root, 'runs.json'))
    this.draftDirectory = join(root, 'drafts')
    this.runExecutor = options.runExecutor ?? null
    this.beforeDiaryDraft = options.beforeDiaryDraft
    this.editorSessionState = options.editorSessionState
    this.reminders = new ReminderStore(
      dirname(root),
      {
        projects: async () =>
          this.workspaceStateService.listLocalWorkspaces(await this.getLocalOwnerKey?.()),
        exclude: (path) => this.definitionStore.ensureDefinitionExcluded(path),
        busy: async (file) => {
          const state = await this.editorSessionState?.(file)
          return !!(state?.dirty || state?.conflict)
        },
        tasks: async (path) => (await this.inspect(path)).tasks.map((t) => t.definition.id),
        now: this.now,
        rearm: () => this.armScheduler(),
      },
      new StudioNotifications(
        options.settings ?? (() => DEFAULT_SETTINGS),
        options.lookupNotificationRun,
      ),
    )
  }

  async load(): Promise<void> {
    this.activationLoadError = null
    try {
      this.activationFile = await this.activationStore.load()
      this.activationAdopted = false
    } catch (error) {
      if (isMissingFileError(error)) {
        this.activationFile = { schemaVersion: 2, activations: {} }
      } else {
        this.activationLoadError = error instanceof Error ? error : new Error(String(error))
        this.activationFile = { schemaVersion: 2, activations: {} }
        console.error('[ScheduledTaskService] 本机启用状态加载失败:', error)
      }
    }
    this.runStoreLoadError = null
    try {
      await this.runStore.load(this.now())
    } catch (error) {
      this.runStoreLoadError = error instanceof Error ? error : new Error(String(error))
      console.error('[ScheduledTaskService] 运行账本加载失败，调度能力降级:', error)
    }
    if (!this.runStoreLoadError) await this.pruneDrafts()
  }

  /** Drop drafts whose run has left the ledger (it keeps the newest runs only). */
  private async pruneDrafts(): Promise<void> {
    const names = await readdir(this.draftDirectory).catch(() => [] as string[])
    const kept = new Set(this.runStore.list().map((run) => `${run.id}.md`))
    for (const name of names)
      if (!kept.has(name)) await unlink(join(this.draftDirectory, name)).catch(() => undefined)
  }

  private draftPath(runId: string): string {
    if (!/^[\w-]{1,128}$/.test(runId)) throw new Error('运行 ID 无效')
    return join(this.draftDirectory, `${runId}.md`)
  }

  /** Best effort: a draft that cannot be kept only loses the 起草／你改的 distinction. */
  private async saveDraft(runId: string, markdown: string): Promise<void> {
    try {
      await mkdir(this.draftDirectory, { recursive: true, mode: 0o700 })
      const target = this.draftPath(runId)
      const temporary = `${target}.${process.pid}.tmp`
      await writeFile(temporary, markdown, { encoding: 'utf-8', mode: 0o600 })
      await rename(temporary, target)
    } catch (error) {
      console.warn('[ScheduledTaskService] 起草原稿未能保存:', error)
    }
  }

  async readDrafts(
    workspacePath: string,
    relativePaths: string[],
  ): Promise<ScheduledTaskDraftListResult> {
    try {
      this.assertRunStoreAvailable()
      const context = await this.resolveWorkspace(workspacePath, false)
      const wanted = new Set(relativePaths)
      const latest = new Map<string, ScheduledTaskRun>()
      // Newest first: the latest run that wrote each path holds that file's draft.
      for (const run of this.runStore.list(context.workspacePath)) {
        const path = run.artifact?.relativePath
        if (path && wanted.has(path) && !latest.has(path)) latest.set(path, run)
      }
      const drafts: ScheduledTaskDraft[] = []
      for (const [relativePath, run] of latest) {
        const markdown = await readFile(this.draftPath(run.id), 'utf-8').catch(() => null)
        // Only a snapshot matching what the run recorded writing counts as its draft.
        if (
          markdown === null ||
          createHash('sha256').update(markdown).digest('hex') !== run.artifact?.sha256
        )
          continue
        drafts.push({ relativePath, runId: run.id, markdown })
      }
      return { success: true, drafts }
    } catch (error) {
      return { success: false, drafts: [], error: toFailure(error) }
    }
  }

  private searchStatus?: () => WebSearchStatus | undefined

  async startRuntime(
    agentBridge: AgentBridge,
    searchStatus?: () => WebSearchStatus | undefined,
  ): Promise<void> {
    if (this.stopping) await this.stopping
    if (this.runtimeState === 'ready') return
    if (this.activationLoadError || this.runStoreLoadError) {
      this.runtimeState = 'degraded'
      this.lastRuntimeError = {
        code: 'SCHEDULED_TASK_STORE_INVALID',
        message: '定时任务本机状态损坏，调度已停用',
        recovery: '修复或移走 userData/scheduled-tasks 中的损坏文件后重启',
      }
      this.lastRuntimeErrorWorkspacePath = null
      return
    }
    this.searchStatus = searchStatus
    this.runExecutor ??= new ScheduledTaskAgentRunner(agentBridge, {
      beforeDiaryDraft: this.beforeDiaryDraft,
      editorSessionState: this.editorSessionState,
    })
    this.runtimeState = 'ready'
    this.runtimeStartedAt = this.now()
    this.lastRuntimeError = undefined
    this.lastRuntimeErrorWorkspacePath = null
    const startup = (this.reconciliation = Symbol())
    try {
      await this.reconcileMissedOccurrences(startup)
      if (this.reconciliation === startup) await this.planBuiltInFlows(true)
    } catch (error) {
      if (this.reconciliation !== startup) return
      this.runtimeState = 'degraded'
      this.lastRuntimeError = toFailure(error)
      this.lastRuntimeErrorWorkspacePath = null
      console.error('[ScheduledTaskService] App 内调度启动降级:', error)
    } finally {
      if (this.reconciliation === startup) {
        this.reconciliation = undefined
        this.armScheduler()
      }
    }
  }

  async markRuntimeUnavailable(message: string): Promise<void> {
    if (this.runtimeState === 'ready' || this.runtimeState === 'stopping') {
      await this.stopRuntime()
    }
    this.runtimeState = 'degraded'
    this.armScheduler()
    this.lastRuntimeError = {
      code: 'SCHEDULED_TASK_AGENT_UNAVAILABLE',
      message,
      recovery: '检查 Agent 设置后重试',
    }
    this.lastRuntimeErrorWorkspacePath = null
  }

  stopRuntime(waitForActiveRuns = false): Promise<void> {
    if (this.stopping) return this.stopping
    if (this.runtimeState === 'stopped') return Promise.resolve()
    this.runtimeState = 'stopping'
    this.reconciliation = undefined
    this.clearSchedulerTimer()
    this.stopping = this.finishStop(waitForActiveRuns).finally(() => {
      this.clearSchedulerTimer()
      this.currentRunId = null
      this.activeExecution = undefined
      this.runExecutor = null
      this.searchStatus = undefined
      this.runtimeState = 'stopped'
      this.runtimeStartedAt = null
      this.stopping = undefined
    })
    return this.stopping
  }

  private async finishStop(waitForActiveRuns: boolean): Promise<void> {
    const failures: Error[] = []
    const activeRunId = this.currentRunId
    const execution = this.activeExecution
    // A claim already past the ready check may still append to the queue.
    await this.mutationQueue
    const timestamp = this.now()
    for (const runId of this.runQueue.splice(0)) {
      const run = this.runStore.get(runId)
      if (!run || run.status !== 'queued') continue
      await runShutdownStep(
        `取消排队运行 ${runId}`,
        async () => {
          await this.updateRun(run, {
            status: 'cancelled',
            currentStep: 'App 正在退出，排队运行已取消',
            finishedAt: timestamp,
          })
        },
        failures,
      )
    }
    let executorStopped = true
    if (activeRunId) {
      const run = this.runStore.get(activeRunId)
      if (run && (run.status === 'queued' || run.status === 'running')) {
        await runShutdownStep(
          `中断运行 ${activeRunId}`,
          async () => {
            await this.updateRun(run, {
              status: 'interrupted',
              currentStep: 'App 退出时运行尚未完成',
              finishedAt: timestamp,
              error: {
                code: 'SCHEDULED_TASK_STOPPING',
                message: 'App 退出，运行已中断',
                recovery: '重新打开后手动重试',
              },
            })
          },
          failures,
        )
      }
      executorStopped = await runShutdownStep(
        `停止执行器 ${activeRunId}`,
        () => this.cancelExecutor(activeRunId),
        failures,
      )
      if (waitForActiveRuns && execution && executorStopped) await Promise.allSettled([execution])
    }
    await runShutdownStep('刷新定时任务账本', () => this.flush(), failures)
    if (failures.length) {
      const message = '定时任务停止异常：' + failures.map((error) => error.message).join('、')
      this.lastRuntimeError = {
        code: executorStopped ? 'SCHEDULED_TASK_WRITE_FAILED' : 'SCHEDULED_TASK_STOPPING',
        message,
        recovery: '重新打开后核对运行记录',
      }
      this.lastRuntimeErrorWorkspacePath = null
      if (executorStopped) throw new ScheduledTaskStopWriteError(failures, message)
      throw new AggregateError(failures, message)
    }
  }

  /** Registers a built-in daily flow (ADR 0029); planned with startup catch-up once ready. */
  registerBuiltInFlow(flow: BuiltInDailyFlow): () => void {
    this.builtInFlows.set(flow.id, { flow, plan: null })
    if (this.runtimeState === 'ready') {
      void this.enqueue(async () => {
        await this.planBuiltInFlows(true, flow.id)
        this.armScheduler()
      })
    }
    return () => {
      if (this.builtInFlows.get(flow.id)?.flow !== flow) return
      this.builtInFlows.delete(flow.id)
      this.armScheduler()
    }
  }

  /**
   * Re-reads built-in schedules after their settings changed. Changing the time never starts a
   * catch-up; a flow that had no plan (off, or no My Space yet) catches up today when it turns on.
   */
  async refreshBuiltInFlows(): Promise<void> {
    if (this.runtimeState !== 'ready') return
    await this.enqueue(async () => {
      await this.planBuiltInFlows('if-unplanned')
      this.armScheduler()
    })
  }

  /** Next planned firing of a built-in flow, for status display. */
  getBuiltInFlowPlan(id: string): BuiltInDailyPlan | null {
    const plan = this.builtInFlows.get(id)?.plan
    return plan ? { ...plan } : null
  }

  /**
   * `catchUp`: true at startup; 'if-unplanned' lets only flows without a plan catch up today
   * (turned on, settings synced in, or My Space ready later than the scheduler).
   */
  private async planBuiltInFlows(
    catchUp: boolean | 'if-unplanned',
    onlyId?: string,
    onlyUnplanned = false,
  ): Promise<void> {
    const timestamp = this.now()
    for (const [id, entry] of this.builtInFlows) {
      if (onlyId && id !== onlyId) continue
      if (onlyUnplanned && entry.plan) continue
      const schedule = await entry.flow.readSchedule().catch((error) => {
        console.warn(`[ScheduledTaskService] 内置流程 ${id} 读取时间表失败:`, error)
        return null
      })
      // A pending catch-up survives a refresh (e.g. saving settings within its 30 s delay).
      const allowCatchUp =
        catchUp === 'if-unplanned'
          ? entry.plan === null || entry.plan.trigger === 'catch-up'
          : catchUp
      const previous = entry.plan
      entry.plan = schedule ? planBuiltInDailyFlow(schedule, timestamp, allowCatchUp) : null
      if (onlyUnplanned && previous === entry.plan) continue
      console.log(
        `[ScheduledTaskService] 内置流程 ${id} 排期:`,
        entry.plan
          ? `${entry.plan.trigger} @ ${new Date(entry.plan.dueAt).toISOString()}`
          : '未开启',
      )
    }
  }

  private async runDueBuiltInFlows(): Promise<void> {
    // Unplanned flows are re-read on every wake: settings may arrive by sync or be edited by hand.
    await this.planBuiltInFlows('if-unplanned', undefined, true)
    const timestamp = this.now()
    for (const [id, entry] of this.builtInFlows) {
      entry.flow.onWake?.(timestamp)
      const plan = entry.plan
      if (!plan || plan.dueAt > timestamp) continue
      entry.plan = null
      const schedule = await entry.flow.readSchedule().catch(() => null)
      if (!schedule) continue // stays unplanned; the next wake re-reads it
      const firing = resolveDueBuiltInFlow(plan, schedule, timestamp)
      if (firing) {
        console.log(
          `[ScheduledTaskService] 内置流程 ${id} 触发: ${firing.trigger}（计划 ${new Date(firing.scheduledFor).toISOString()}）`,
        )
        await entry.flow.trigger(firing.trigger, firing.scheduledFor).catch((error) => {
          console.warn(`[ScheduledTaskService] 内置流程 ${id} 触发失败:`, error)
        })
      }
      entry.plan = planBuiltInDailyFlow(schedule, this.now(), false)
    }
  }

  onChanged(listener: (workspacePath: string) => void): () => void {
    this.changeListeners.add(listener)
    return () => this.changeListeners.delete(listener)
  }

  /** Read-only home projection: never recovers migrations or changes activations. */
  async inspect(workspacePath: string): Promise<ScheduledTaskListResult> {
    try {
      const known = this.workspaceStateService
        .listLocalWorkspaces(await this.getLocalOwnerKey?.())
        .find((item) => item.workspacePath === workspacePath)
      if (!known)
        throw new ScheduledTaskServiceError('SCHEDULED_TASK_WORKSPACE_UNAVAILABLE', '来源未登记')
      let root: string
      try {
        root = await realpath(workspacePath)
      } catch (error) {
        if (isMissingFileError(error))
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_WORKSPACE_MISSING',
            '项目目录已不存在',
          )
        throw error
      }
      const manifestPath = join(workspacePath, '.cclink-studio', 'project.json')
      const identityError = new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE',
        '请先打开来源工作空间以确认原身份',
      )
      if (!known.projectId || root !== workspacePath) throw identityError
      try {
        if ((await realpath(manifestPath)) !== manifestPath) throw identityError
        const metadata = await lstat(manifestPath)
        if (!metadata.isFile() || metadata.size > 16384) throw identityError
        const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'))
        if (manifest?.projectId !== known.projectId) throw identityError
      } catch (error) {
        if (isMissingFileError(error) || error instanceof SyntaxError) throw identityError
        throw error
      }
      this.assertActivationStoreAvailable()
      const { definitions, issues } = await this.definitionStore.inspectDefinitions(workspacePath)
      return {
        success: true,
        issues,
        tasks: definitions.map((definition) => this.createSnapshot(definition, known.projectId!)),
      }
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error.code === 'EACCES' || error.code === 'EPERM')
      )
        return {
          success: false,
          tasks: [],
          error: { code: 'SCHEDULED_TASK_WORKSPACE_DENIED', message: '没有读取项目的权限' },
        }
      return { success: false, tasks: [], error: toFailure(error) }
    }
  }

  async list(workspacePath: string): Promise<ScheduledTaskListResult> {
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(workspacePath, false)
        this.assertActivationStoreAvailable()
        await this.moveInstructionsToFiles(context.workspacePath, context.workspaceId)
        const { definitions, issues } = await this.readDefinitions(context.workspacePath)
        await this.reconcileDefinitionActivations(context.workspaceId, definitions, issues)
        return {
          success: true,
          ...(issues.length ? { issues } : {}),
          tasks: definitions
            .map((definition) => this.createSnapshot(definition, context.workspaceId))
            .sort((left, right) => right.definition.updatedAt - left.definition.updatedAt),
        }
      } catch (error) {
        return { success: false, tasks: [], error: toFailure(error) }
      }
    })
  }

  async get(workspacePath: string, taskId: string): Promise<ScheduledTaskOperationResult> {
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(workspacePath, false)
        this.assertActivationStoreAvailable()
        const definition = await this.readDefinition(context.workspacePath, taskId)
        await this.reconcileDefinitionActivations(context.workspaceId, [definition], [], taskId)
        return {
          success: true,
          task: this.createSnapshot(definition, context.workspaceId),
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async exportBundle(workspacePath: string, taskIds: string[]): Promise<ScheduledTaskBundleResult> {
    try {
      const inspected = await this.inspect(workspacePath)
      if (!inspected.success || inspected.issues?.length)
        throw Error(inspected.error?.message || '原任务有冲突，请先处理')
      const tasks = [...new Set(taskIds)].map((id) => {
        const task = inspected.tasks.find((item) => item.definition.id === id)
        if (!task) throw Error('原任务已不存在，请刷新')
        if (task.definition.instructionProblem) throw Error(task.definition.instructionProblem)
        const stored = toBundledDefinition(task.definition)
        if (containsObviousSecret(stored)) throw Error('任务包含疑似凭证，请移除后再导出')
        return stored
      })
      return {
        success: true,
        bundle: JSON.stringify({ version: 1, tasks }, null, 2),
        taskIds: tasks.map((task) => task.id),
      }
    } catch (error) {
      return { success: false, error: toFailure(error) }
    }
  }

  async importBundle(workspacePath: string, bundle: string): Promise<ScheduledTaskBundleResult> {
    return this.enqueue(async () => {
      try {
        const raw = JSON.parse(bundle)
        if (
          raw?.version !== 1 ||
          Object.keys(raw).some((key) => !['version', 'tasks'].includes(key)) ||
          !Array.isArray(raw.tasks) ||
          !raw.tasks.length ||
          raw.tasks.length > 20
        )
          throw Error('任务定义包格式无效')
        const tasks: StoredScheduledTaskDefinitionV2[] = raw.tasks.map((value: unknown) => {
          const stored = parseStoredScheduledTaskDefinition(value)
          if (stored.schemaVersion !== 2 || containsObviousSecret(stored))
            throw Error('只接受不含凭证的 v2 原任务定义')
          return stored
        })
        if (new Set(tasks.map((task) => task.id)).size !== tasks.length)
          throw Error('任务定义包有重复身份')
        const context = await this.resolveWorkspace(workspacePath, true)
        this.assertActivationStoreAvailable()
        const existing = await this.definitionStore.inspectDefinitions(context.workspacePath)
        if (existing.issues.length) throw Error('项目中有任务冲突，请先处理')
        for (const task of tasks) {
          const previous = existing.definitions.find((item) => item.id === task.id)
          if (previous && JSON.stringify(toBundledDefinition(previous)) !== JSON.stringify(task))
            throw Error('同一任务已有不同定义，未覆盖：' + task.title)
        }
        await this.definitionStore.importShared(context.workspacePath, tasks, existing)
        // No activation is copied or enabled. Retry recognizes definitions already created.
        this.notifyChanged(context.workspacePath)
        return { success: true, taskIds: tasks.map((task) => task.id) }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async save(input: SaveScheduledTaskInput): Promise<ScheduledTaskOperationResult> {
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(input.workspacePath, true)
        this.assertActivationStoreAvailable()
        if (isAffairClock(input.taskId))
          throw new ScheduledTaskServiceError('SCHEDULED_TASK_INVALID', historicalAffairNotice)
        const previous = input.taskId
          ? await this.readDefinition(context.workspacePath, input.taskId)
          : null
        if (
          previous &&
          ((input.expectedRevision !== undefined && previous.revision !== input.expectedRevision) ||
            (input.expectedExecutionDigest !== undefined &&
              previous.executionDigest !== input.expectedExecutionDigest))
        ) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_REVISION_CONFLICT',
            '任务已在其他位置更新，未覆盖不同 revision 或内容摘要的版本',
            '重新打开任务并合并修改后再保存',
          )
        }

        // A pause on another surface changes neither revision nor execution digest.
        if (
          previous &&
          input.expectedEnabled !== undefined &&
          input.expectedEnabled !==
            this.createSnapshot(previous, context.workspaceId).activation.enabled
        ) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_REVISION_CONFLICT',
            '本机启用状态已变化，未保存修改',
            '请核对最新启用状态后再保存',
          )
        }

        const timestamp = this.now()
        const source = input.definitionSource ?? previous?.source ?? 'local'
        const instruction = this.resolveSavedInstruction(input, previous)
        if (
          input.allowWebSearch &&
          (!supportsScheduledSearch(input) ||
            normalizeInstruction(instruction) !== normalizeInstruction(input.instruction))
        ) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_INVALID',
            '任务内容已变化或该任务不支持联网搜索，未授权',
            '请重新打开任务并核对内容',
          )
        }
        const content: StoredScheduledTaskDefinitionV2 = {
          schemaVersion: 2,
          id: previous?.id ?? randomUUID(),
          revision: previous ? previous.revision + 1 : 1,
          title: input.title,
          instruction,
          schedule: input.schedule,
          resources: input.resources,
          outputPolicy: input.outputPolicy,
          createdAt: previous?.createdAt ?? timestamp,
          updatedAt: timestamp,
        }
        if (source === 'shared' && containsObviousSecret(content)) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_INVALID',
            '共享任务定义疑似包含密码、Token 或密钥，已阻止保存',
            '移除秘密值，改为由当前设备的凭证配置提供后重试',
          )
        }
        const keptFile = previous?.source === source ? previous.instructionFile : undefined
        const inline = materializeScheduledTaskDefinition(
          content,
          context.workspacePath,
          source,
          computeScheduledTaskExecutionDigest(content),
        )
        const definition = isLongtermInstruction(instruction)
          ? inline
          : await this.definitionStore.giveInstructionFile(
              context.workspacePath,
              keptFile ? { ...inline, instructionFile: keptFile } : inline,
              (await this.readDefinitions(context.workspacePath)).definitions,
              previous?.instruction,
            )
        await this.definitionStore.writeDefinition(
          context.workspacePath,
          definition,
          previous?.source,
        )
        await retireLegacyDiaryTemplate(context.workspacePath, definition)
        if (previous?.instructionFile && previous.instructionFile !== definition.instructionFile)
          await this.removeInstructionFile(context.workspacePath, previous)
        await this.cancelQueuedRunsForChangedDefinition(definition)

        const activation = this.createActivation(definition, context.workspaceId, input.enable)
        if (input.allowWebSearch === true)
          activation.webSearchDigest = scheduledSearchDigest(definition)
        await this.persistActivation(activation)
        await this.refreshAfterActivation(definition, activation)
        return {
          success: true,
          task: {
            definition,
            activation,
            latestRun: this.latestRun(context.workspacePath, definition.id),
          },
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  /** Explicit per-device cleanup. No definition migration, project writes or Git operations. */
  async stopWorkspaceTask(input: StopTaskRequest, verify: () => Promise<void>): Promise<void> {
    await this.enqueue(async () => {
      this.assertRunStoreAvailable()
      const { path, id, workspaceId } = input
      const snapshot = await this.inspect(path)
      const task = snapshot.tasks.find((t) => t.definition.id === id)
      if (!snapshot.success || !task) throw Error('任务无法读取，请重新检查')
      const { definition, activation, latestRun: run } = task
      await verify()
      if (
        activation.workspaceId !== workspaceId ||
        activation.workspaceRef.path !== path ||
        definition.revision !== input.revision ||
        definition.executionDigest !== input.digest ||
        (run?.id ?? null) !== input.runId ||
        (run?.status ?? null) !== input.status ||
        (run && run.workspaceId !== workspaceId) ||
        (input.enabled !== activation.enabled &&
          !(input.clearFailure && input.enabled && !activation.enabled && run))
      )
        throw Error('任务归属或状态已变化，请重新检查')
      const others = this.runStore
        .list()
        .some(
          (r) =>
            r.taskId === id &&
            r.workspaceId === workspaceId &&
            r.id !== run?.id &&
            ['running', 'queued'].includes(r.status),
        )
      if (others) throw Error('还有其他运行，请先核对任务历史')
      if (activation.enabled) {
        await this.persistActivation(
          this.createActivation(definition, workspaceId, false, activation),
        )
        this.armScheduler()
        this.notifyChanged(path)
      }
      if (
        !input.clearFailure ||
        !run ||
        !['queued', 'running', 'failed', 'interrupted'].includes(run.status)
      )
        return
      const current = this.runStore.get(run.id)
      if (!current || current.status !== input.status)
        throw Error('计划已停用，运行状态已变化，请重新检查')
      if (current.status === 'queued') {
        const index = this.runQueue.indexOf(run.id)
        if (index >= 0) this.runQueue.splice(index, 1)
        await this.updateRun(current, {
          status: 'cancelled',
          currentStep: '清理后台工作时取消排队',
          finishedAt: this.now(),
        })
      } else if (current.status === 'running') {
        await this.stopRunningTask(current.id)
      } else if (['failed', 'interrupted'].includes(current.status)) {
        await this.runStore.markHandled(current, this.now())
        this.notifyChanged(path)
      }
      const saved = (await this.runStore.listPersisted(path, id)).find((r) => r.id === run.id)
      if (!saved || (!saved.handledAt && saved.status !== 'cancelled'))
        throw Error('尚未确认停止，请重新检查')
    })
  }

  async setEnabled(input: SetScheduledTaskEnabledInput): Promise<ScheduledTaskOperationResult> {
    if (input.enabled && isAffairClock(input.taskId))
      return {
        success: false,
        error: {
          code: 'SCHEDULED_TASK_CONFIRMATION_REQUIRED',
          message: historicalAffairNotice,
        },
      }
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(input.workspacePath, false)
        this.assertActivationStoreAvailable()
        const definition = await this.readDefinition(context.workspacePath, input.taskId)
        if (
          input.enabled &&
          ((input.expectedSource !== undefined && input.expectedSource !== definition.source) ||
            (input.expectedExecutionDigest !== undefined &&
              input.expectedExecutionDigest !== definition.executionDigest))
        ) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_REVISION_CONFLICT',
            '任务已更新，未开启。请查看最新内容后重新确认。',
            '打开任务查看最新内容',
          )
        }
        const activation = this.createActivation(
          definition,
          context.workspaceId,
          input.enabled,
          this.activationFile.activations[activationKey(context.workspaceId, definition.id)],
        )
        await this.persistActivation(activation)
        console.log(
          `[ScheduledTaskService] 本机启用状态已写入: task=${shortId(definition.id)}, source=${definition.source}, enabled=${activation.enabled}, revision=${definition.revision}, digest=${shortDigest(definition.executionDigest)}`,
        )
        await this.refreshAfterActivation(definition, activation)
        return {
          success: true,
          task: {
            definition,
            activation,
            latestRun: this.latestRun(context.workspacePath, definition.id),
          },
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async delete(input: DeleteScheduledTaskInput): Promise<ScheduledTaskOperationResult> {
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(input.workspacePath, true)
        this.assertActivationStoreAvailable()
        const definition = await this.readDefinition(context.workspacePath, input.taskId)
        if (isAffairClock(definition.id))
          throw new ScheduledTaskServiceError('SCHEDULED_TASK_INVALID', historicalAffairNotice)
        if (definition.revision !== input.expectedRevision) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_REVISION_CONFLICT',
            '任务已更新，未删除较新的版本',
            '重新打开任务并确认后再删除',
          )
        }
        await this.cancelQueuedRuns(
          context.workspaceId,
          definition.id,
          '任务已删除',
          'SCHEDULED_TASK_DEFINITION_REMOVED',
          '运行历史仍会保留；需要继续执行时请重新创建任务',
        )
        await this.definitionStore.deleteDefinition(context.workspacePath, definition)
        await this.removeInstructionFile(context.workspacePath, definition)
        delete this.activationFile.activations[activationKey(context.workspaceId, definition.id)]
        await this.writeActivationFile()
        this.armScheduler()
        this.notifyChanged(context.workspacePath)
        return {
          success: true,
          task: {
            definition,
            activation: this.createActivation(definition, context.workspaceId, false),
            latestRun: this.latestRun(context.workspacePath, definition.id),
          },
        }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async runNow(input: RunScheduledTaskInput): Promise<ScheduledTaskRunResult> {
    return this.enqueue(async () => {
      try {
        this.assertRunStoreAvailable()
        if (this.runtimeState !== 'ready' || !this.runExecutor) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_AGENT_UNAVAILABLE',
            '本地 Agent 尚未就绪，无法运行定时任务',
            '检查 Agent 设置后重试',
          )
        }
        const context = await this.resolveWorkspace(input.workspacePath, false)
        const definition = await this.readDefinition(context.workspacePath, input.taskId)
        if (isAffairClock(definition.id))
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_CONFIRMATION_REQUIRED',
            historicalAffairNotice,
          )
        const activation =
          this.activationFile.activations[activationKey(context.workspaceId, definition.id)]
        if (definition.source === 'shared' && !isActivationRunnable(activation, definition)) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_CONFIRMATION_REQUIRED',
            '共享任务尚未在当前设备确认，不能运行',
            '检查任务内容后点击“在此设备启用”',
          )
        }
        if (definition.instructionProblem)
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_INVALID',
            definition.instructionProblem,
            '恢复该文件，或在任务页重新填写任务内容并保存',
          )
        const duplicate = this.runStore
          .list(context.workspacePath, definition.id)
          .find((run) => run.status === 'queued' || run.status === 'running')
        if (duplicate) return { success: true, run: duplicate }
        const run = await this.claimRun(
          definition,
          context.workspaceId,
          'manual',
          null,
          `manual:${context.workspaceId}:${definition.id}:${randomUUID()}`,
        )
        this.queueRun(run)
        return { success: true, run }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  /** Only processQueue publishes the terminal state, after the executor has stopped. */
  private async stopRunningTask(id: string): Promise<void> {
    if (!this.runExecutor || this.currentRunId !== id) throw Error('运行状态待核实')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        this.cancelExecutor(id, true),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error('停止执行尚未确认，请重新检查')), 8000)
        }),
      ])
    } finally {
      clearTimeout(timer)
    }
    for (let i = 0; i < 50 && this.currentRunId === id; i++)
      await new Promise((resolve) => setTimeout(resolve, 40))
    if (this.currentRunId === id || this.runStore.get(id)?.status !== 'cancelled')
      throw Error('停止执行尚未确认，请重新检查')
  }

  async cancelRun(input: CancelScheduledTaskRunInput): Promise<ScheduledTaskRunResult> {
    const deadline = Date.now() + 10000
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(input.workspacePath, false)
        const run = this.runStore.get(input.runId)
        if (Date.now() >= deadline) throw Error('停止请求已过期，请重新检查')
        if (
          !run ||
          run.workspaceRef.path !== context.workspacePath ||
          run.workspaceId !== context.workspaceId
        ) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_RUN_NOT_FOUND',
            '找不到要取消的运行',
            '刷新运行历史后重试',
          )
        }
        if (run.status === 'queued') {
          const index = this.runQueue.indexOf(run.id)
          if (index >= 0) this.runQueue.splice(index, 1)
          await this.updateRun(run, {
            status: 'cancelled',
            currentStep: '已由用户取消',
            finishedAt: this.now(),
          })
        } else if (run.status === 'running') {
          try {
            await this.stopRunningTask(run.id)
          } catch {
            throw new ScheduledTaskServiceError(
              'SCHEDULED_TASK_STOPPING',
              '尚未确认停止本次运行',
              '请查看任务状态后重试',
            )
          }
        }
        return { success: true, run: this.runStore.get(run.id) ?? run }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async listRuns(workspacePath: string, taskId: string): Promise<ScheduledTaskRunListResult> {
    try {
      this.assertRunStoreAvailable()
      const context = await this.resolveWorkspace(workspacePath, false)
      return {
        success: true,
        runs: await this.runStore.listPersisted(context.workspacePath, taskId),
      }
    } catch (error) {
      return { success: false, runs: [], error: toFailure(error) }
    }
  }

  getRuntimeStatus(): ScheduledTaskRuntimeStatus {
    return {
      state: this.runtimeState,
      startedAt: this.runtimeStartedAt,
      timerDueAt: this.timerDueAt,
      queuedCount: this.runQueue.length,
      runningRunId: this.currentRunId,
      enabledCount: Object.values(this.activationFile.activations).filter(
        (activation) => activation.enabled,
      ).length,
      ...(this.lastRuntimeError ? { lastError: this.lastRuntimeError } : {}),
      systemScheduler: 'none',
    }
  }

  /** Pause new dispatch without cancelling user work. In-flight enqueue is caught by updater reinspection. */
  pauseForUpdate(): (() => void) | null {
    if (this.updatePaused || this.currentRunId || this.runQueue.length) return null
    this.updatePaused = true
    this.clearSchedulerTimer()
    return () => {
      this.updatePaused = false
      this.armScheduler()
      void this.processQueue()
    }
  }

  async getWorkspaceRuntimeStatus(
    workspacePath: string,
  ): Promise<ScheduledTaskWorkspaceRuntimeStatusResult> {
    try {
      const context = await this.resolveWorkspace(workspacePath, false)
      const activations = Object.values(this.activationFile.activations).filter(
        (activation) =>
          activation.workspaceId === context.workspaceId &&
          activation.workspaceRef.path === context.workspacePath,
      )
      const queuedRuns = this.runQueue
        .map((runId) => this.runStore.get(runId))
        .filter((run) => run?.workspaceRef.path === context.workspacePath)
      const runningRun = this.currentRunId ? this.runStore.get(this.currentRunId) : undefined
      const timerDueAt =
        this.runtimeState === 'ready'
          ? (activations
              .filter((activation) => activation.enabled && activation.nextRunAt !== null)
              .map((activation) => activation.nextRunAt as number)
              .sort((left, right) => left - right)[0] ?? null)
          : null
      return {
        success: true,
        runtime: {
          scope: 'workspace',
          state: this.runtimeState,
          startedAt: this.runtimeStartedAt,
          timerDueAt,
          queuedCount: queuedRuns.length,
          runningRunId:
            runningRun?.workspaceRef.path === context.workspacePath ? runningRun.id : null,
          enabledCount: activations.filter((activation) => activation.enabled).length,
          ...(this.lastRuntimeError &&
          (this.lastRuntimeErrorWorkspacePath === null ||
            this.lastRuntimeErrorWorkspacePath === context.workspacePath)
            ? { lastError: this.lastRuntimeError }
            : {}),
          systemScheduler: 'none',
        },
      }
    } catch (error) {
      return { success: false, error: toFailure(error) }
    }
  }

  async stopReminders(): Promise<void> {
    await this.reminders.stop()
    this.armScheduler()
  }

  async flush(): Promise<void> {
    await this.mutationQueue.catch(() => {})
    if (!this.runStoreLoadError) await this.runStore.flush()
  }

  private async refreshAfterActivation(
    definition: ScheduledTaskDefinition,
    activation: ScheduledTaskActivation,
  ): Promise<void> {
    try {
      await this.catchUpTodayDraft(definition, activation.workspaceId, activation)
    } catch (error) {
      const failure = toFailure(error)
      throw new ScheduledTaskServiceError(
        failure.code,
        `任务已启用，今天的起草补跑失败：${failure.message}`,
        failure.recovery,
      )
    } finally {
      this.armScheduler()
      this.notifyChanged(definition.workspaceRef.path)
    }
  }

  /**
   * Enabling the daily diary draft after today's time still produces today's draft (once);
   * the runner skips when today's diary already exists.
   */
  private async catchUpTodayDraft(
    definition: ScheduledTaskDefinition,
    workspaceId: string,
    activation: ScheduledTaskActivation,
  ): Promise<void> {
    if (!activation.enabled || !isDailyDiaryDraft(definition) || this.runtimeState !== 'ready')
      return
    if (!isActivationRunnable(activation, definition)) return
    const timestamp = this.now()
    const occurrence = calculateNextRunAt(definition.schedule, timestamp - 86_400_000)
    if (
      occurrence === null ||
      occurrence > timestamp ||
      !sameScheduleDay(definition.schedule.timezone, occurrence, timestamp)
    )
      return
    const key = occurrenceKey(workspaceId, definition.id, occurrence)
    if (this.runStore.findOccurrence(key)) return
    const run = await this.claimRun(definition, workspaceId, 'catch-up', occurrence, key)
    this.queueRun(run)
  }

  private currentActivation(candidate: ScheduledTaskActivation) {
    return this.activationFile.activations[activationKey(candidate.workspaceId, candidate.taskId)]
  }
  private async runnableOccurrence(
    candidate: ScheduledTaskActivation,
    definition: ScheduledTaskDefinition,
    timestamp: number,
  ) {
    if (this.currentActivation(candidate) !== candidate) return null
    this.adoptInlineConfirmation(definition)
    const activation = this.currentActivation(candidate)
    if (!activation?.enabled || activation.nextRunAt === null || activation.nextRunAt > timestamp)
      return null
    const decision = occurrenceEligibility(
      activation,
      definition,
      this.runStore.hasOccurrenceConflict(activation.workspaceId, activation.taskId),
    )
    if (decision === 'definition-changed') {
      await this.suspendActivationForDefinitionChange(activation, definition)
      return null
    }
    if (decision === 'definition-conflict') {
      await this.suspendActivationForOccurrenceConflict(activation)
      return null
    }
    return { definition, activation, dueAt: activation.nextRunAt }
  }
  private async failOccurrence(candidate: ScheduledTaskActivation, error: unknown) {
    const activation = this.currentActivation(candidate)
    if (!activation || activation !== candidate) return
    activation.enabled = false
    activation.nextRunAt = null
    activation.suspensionReason = 'definition-conflict'
    await this.cancelQueuedRuns(activation.workspaceId, activation.taskId, '任务定义不可用')
    this.lastRuntimeError = toFailure(error)
    this.lastRuntimeErrorWorkspacePath = activation.workspaceRef.path
  }
  private async reconcileMissedOccurrences(startup: symbol): Promise<void> {
    const timestamp = this.now()
    for (const candidate of Object.values(this.activationFile.activations)) {
      if (!candidate.enabled || candidate.nextRunAt === null || candidate.nextRunAt > timestamp) {
        continue
      }
      // Read outside the mutation queue so an edit or deletion can supersede this selection.
      const { nextRunAt: dueAt, confirmedTaskRevision: revision } = candidate
      const read = await this.definitionStore
        .readDefinition(candidate.workspaceRef.path, candidate.taskId)
        .then(
          (definition) => ({ definition }),
          (error: unknown) => ({ error }),
        )
      await this.enqueue(async () => {
        const current = this.currentActivation(candidate)
        // save and setEnabled replace the record, including for local tasks with no confirmation.
        if (
          this.reconciliation !== startup ||
          current !== candidate ||
          !current.enabled ||
          current.nextRunAt !== dueAt ||
          current.confirmedTaskRevision !== revision ||
          dueAt > timestamp
        )
          return
        try {
          if ('error' in read) throw read.error
          const occurrence = await this.runnableOccurrence(candidate, read.definition, timestamp)
          if (!occurrence) return
          const { definition, activation } = occurrence
          const scheduledFor = latestDueOccurrence(definition, dueAt, timestamp)
          const key = occurrenceKey(activation.workspaceId, definition.id, scheduledFor)
          if (!this.runStore.findOccurrence(key)) {
            if (
              definition.schedule.kind !== 'once' &&
              (timestamp - scheduledFor <= activation.catchUpPolicy.windowMinutes * 60_000 ||
                // A missed daily diary draft is still useful later the same day.
                (isDailyDiaryDraft(definition) &&
                  sameScheduleDay(definition.schedule.timezone, scheduledFor, timestamp)))
            ) {
              const run = await this.claimRun(
                definition,
                activation.workspaceId,
                'catch-up',
                scheduledFor,
                key,
              )
              this.queueRun(run)
            } else {
              await this.recordMissed(definition, activation.workspaceId, scheduledFor, key)
            }
          }
          activation.lastEvaluatedAt = timestamp
          activation.nextRunAt =
            definition.schedule.kind === 'once'
              ? null
              : calculateNextRunAt(definition.schedule, timestamp)
        } catch (error) {
          await this.failOccurrence(candidate, error)
        }
      })
    }
    await this.enqueue(() => this.writeActivationFile())
  }

  private armScheduler(): void {
    if (this.updatePaused) return
    this.clearSchedulerTimer()
    const reminderDue = this.reminders.dueAt
    const ready = this.runtimeState === 'ready' && !this.reconciliation
    if (!ready && reminderDue === null) return
    const nextRunAt = Object.values(this.activationFile.activations)
      .filter(
        (activation): activation is ScheduledTaskActivation & { nextRunAt: number } =>
          activation.enabled && activation.nextRunAt !== null,
      )
      .reduce<number | null>(
        (earliest, activation) =>
          earliest === null || activation.nextRunAt < earliest ? activation.nextRunAt : earliest,
        null,
      )
    const builtInDue = [...this.builtInFlows.values()]
      .flatMap((entry) => [entry.plan?.dueAt ?? null, entry.flow.nextWakeAt?.() ?? null])
      .filter((dueAt): dueAt is number => dueAt !== null)
    const earliest = [reminderDue, ...(ready ? [nextRunAt, ...builtInDue] : [])].filter(
      (dueAt): dueAt is number => dueAt !== null,
    )
    // Registered built-in flows wake at least every 5 minutes: sleep stalls timers, and an
    // unplanned flow re-reads its settings then.
    const watching = this.builtInFlows.size > 0
    if (earliest.length === 0 && !watching) return
    const dueAt = earliest.length > 0 ? Math.min(...earliest) : this.now() + BUILT_IN_MAX_TIMER_MS
    this.timerDueAt = dueAt
    const cap = watching ? BUILT_IN_MAX_TIMER_MS : 2_147_000_000
    const delay = Math.max(0, Math.min(dueAt - this.now(), cap))
    this.schedulerTimer = setTimeout(() => {
      this.schedulerTimer = null
      this.timerDueAt = null
      void this.handleDueOccurrences()
    }, delay)
  }

  private clearSchedulerTimer(): void {
    if (this.schedulerTimer) clearTimeout(this.schedulerTimer)
    this.schedulerTimer = null
    this.timerDueAt = null
  }

  private async handleDueOccurrences(): Promise<void> {
    if (this.updatePaused) return
    if (this.reminders.dueAt !== null && this.reminders.dueAt <= this.now())
      await this.reminders.tick()
    await this.enqueue(async () => {
      if (this.runtimeState !== 'ready' || this.reconciliation) return
      const timestamp = this.now()
      const due = Object.values(this.activationFile.activations)
        .filter(
          (activation): activation is ScheduledTaskActivation & { nextRunAt: number } =>
            activation.enabled &&
            activation.nextRunAt !== null &&
            activation.nextRunAt <= timestamp,
        )
        .sort(
          (left, right) =>
            left.nextRunAt - right.nextRunAt || left.taskId.localeCompare(right.taskId),
        )
      for (const candidate of due) {
        try {
          const selected = await this.definitionStore.readDefinition(
            candidate.workspaceRef.path,
            candidate.taskId,
          )
          const occurrence = await this.runnableOccurrence(candidate, selected, timestamp)
          if (!occurrence) continue
          const { definition, activation, dueAt } = occurrence
          const scheduledFor = dueAt
          const key = occurrenceKey(activation.workspaceId, definition.id, scheduledFor)

          activation.lastEvaluatedAt = timestamp
          activation.nextRunAt =
            definition.schedule.kind === 'once'
              ? null
              : calculateNextRunAt(definition.schedule, scheduledFor)
          if (!this.runStore.findOccurrence(key)) {
            const run = await this.claimRun(
              definition,
              activation.workspaceId,
              'scheduled',
              scheduledFor,
              key,
            )
            this.queueRun(run)
          }
        } catch (error) {
          await this.failOccurrence(candidate, error)
        }
      }
      if (due.length > 0) await this.writeActivationFile()
      await this.runDueBuiltInFlows()
      this.armScheduler()
    })
  }

  private async claimRun(
    definition: ScheduledTaskDefinition,
    workspaceId: string,
    trigger: ScheduledTaskRunTrigger,
    scheduledFor: number | null,
    key: string,
  ): Promise<ScheduledTaskRun> {
    if (this.runStore.hasOccurrenceConflict(workspaceId, definition.id)) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_DEFINITION_CONFLICT',
        '运行账本存在重复 occurrence，已禁止创建新的运行',
        '导出诊断并修复 userData/scheduled-tasks/runs.json 后重试',
      )
    }
    const existing = this.runStore.findOccurrence(key)
    if (existing) return existing
    const timestamp = this.now()
    const id = randomUUID()
    const run: ScheduledTaskRun = {
      schemaVersion: 2,
      id,
      occurrenceKey: key,
      taskId: definition.id,
      taskRevision: definition.revision,
      taskExecutionDigest: definition.executionDigest,
      workspaceId,
      workspaceRef: definition.workspaceRef,
      conversationId: `scheduled-task:${id}`,
      trigger,
      scheduledFor,
      status: 'queued',
      currentStep: '等待本地 Agent',
      createdAt: timestamp,
      startedAt: null,
      finishedAt: null,
    }
    await this.runStore.put(run)
    this.notifyChanged(definition.workspaceRef.path)
    return run
  }

  private queueRun(run: ScheduledTaskRun): void {
    if (run.status !== 'queued' || this.runQueue.includes(run.id) || this.currentRunId === run.id) {
      return
    }
    this.runQueue.push(run.id)
    void this.processQueue()
  }

  private async processQueue(): Promise<void> {
    if (this.updatePaused) return
    if (
      this.currentRunId ||
      this.runtimeState !== 'ready' ||
      !this.runExecutor ||
      this.runQueue.length === 0
    ) {
      return
    }
    const runId = this.runQueue.shift()
    if (!runId) return
    const run = this.runStore.get(runId)
    if (!run || run.status !== 'queued') {
      void this.processQueue()
      return
    }
    this.currentRunId = run.id
    let definition = await this.readDefinition(run.workspaceRef.path, run.taskId).catch(() => null)
    if (this.runStore.get(run.id)?.status !== 'queued') {
      if (this.currentRunId === run.id) this.currentRunId = null
      void this.processQueue()
      return
    }
    const activation = this.activationFile.activations[activationKey(run.workspaceId, run.taskId)]
    if (
      !definition ||
      isAffairClock(definition.id) ||
      definition.revision !== run.taskRevision ||
      definition.executionDigest !== run.taskExecutionDigest ||
      (definition.source === 'shared' && !isActivationRunnable(activation, definition))
    ) {
      await this.updateRun(run, {
        status: 'cancelled',
        currentStep: '任务定义或本机确认已变化，排队运行已取消',
        finishedAt: this.now(),
        error: {
          code: 'SCHEDULED_TASK_REVISION_CONFLICT',
          message: '运行固定的任务 revision/digest 已不可用或尚未确认',
          recovery: '检查当前任务内容并重新确认后运行',
        },
      })
      this.currentRunId = null
      void this.processQueue()
      return
    }
    if (definition.instructionProblem) {
      await this.updateRun(run, {
        status: 'failed',
        currentStep: definition.instructionProblem,
        finishedAt: this.now(),
        error: {
          code: 'SCHEDULED_TASK_INVALID',
          message: definition.instructionProblem,
          recovery: '恢复该文件，或在任务页重新填写任务内容并保存',
        },
      })
      this.currentRunId = null
      void this.processQueue()
      return
    }
    // A diary template is text to keep ("少用手机"), not something the AI is asked to operate.
    const unsupportedCapability = findUnsupportedCapability(
      isDailyDiaryDraft(definition)
        ? splitDiaryInstruction(definition.instruction).request
        : definition.instruction,
    )
    if (unsupportedCapability) {
      await this.updateRun(run, {
        status: 'failed',
        currentStep: `首版不支持 ${unsupportedCapability}`,
        finishedAt: this.now(),
        error: {
          code: 'SCHEDULED_TASK_INVALID',
          message: `定时任务首版不支持 ${unsupportedCapability}，没有执行任何外部动作`,
          recovery: '改为只读取工作空间资料并生成 Markdown 后重试',
        },
      })
      this.currentRunId = null
      void this.processQueue()
      return
    }
    if (this.runtimeState !== 'ready') {
      this.currentRunId = null
      return
    }
    const preparedDefinition = await this.enqueue(async () => {
      const queued = this.runStore.get(run.id)
      if (!queued || queued.status !== 'queued') return null
      const latestDefinition = await this.readDefinition(run.workspaceRef.path, run.taskId).catch(
        () => null,
      )
      const latestActivation =
        this.activationFile.activations[activationKey(run.workspaceId, run.taskId)]
      if (
        !latestDefinition ||
        latestDefinition.revision !== run.taskRevision ||
        latestDefinition.executionDigest !== run.taskExecutionDigest ||
        isAffairClock(latestDefinition.id) ||
        (latestDefinition.source === 'shared' &&
          !isActivationRunnable(latestActivation, latestDefinition))
      ) {
        if (latestDefinition?.source === 'shared' && latestActivation) {
          await this.suspendActivationForDefinitionChange(latestActivation, latestDefinition)
          await this.writeActivationFile()
          this.armScheduler()
        }
        await this.updateRun(queued, {
          status: 'cancelled',
          currentStep: '执行前复验发现任务定义或本机确认已变化',
          finishedAt: this.now(),
          error: {
            code: 'SCHEDULED_TASK_REVISION_CONFLICT',
            message: '排队运行绑定的 revision/digest 已失效',
            recovery: '检查任务内容并重新确认后运行',
          },
        })
        return null
      }
      await this.updateRun(queued, {
        status: 'running',
        currentStep: 'Agent 正在执行任务',
        ...(supportsScheduledSearch(latestDefinition)
          ? { webSearch: this.searchReport(latestDefinition, latestActivation) }
          : {}),
        startedAt: this.now(),
      })
      return latestDefinition
    })
    if (!preparedDefinition) {
      this.currentRunId = null
      void this.processQueue()
      return
    }
    definition = preparedDefinition
    const runnable = this.runStore.get(run.id)
    if (
      this.runtimeState !== 'ready' ||
      this.currentRunId !== run.id ||
      runnable?.status !== 'running'
    ) {
      if (this.currentRunId === run.id) this.currentRunId = null
      void this.processQueue()
      return
    }
    try {
      this.activeExecution = this.runExecutor.run({
        ...(runnable.webSearch && !runnable.webSearch.reason
          ? { webSearch: this.searchAccess(runnable, definition) }
          : {}),
        runId: run.id,
        conversationId: run.conversationId,
        definition,
        scheduledFor: run.scheduledFor,
      })
      const result = await this.activeExecution
      if (this.runtimeState !== 'ready' || this.currentRunId !== run.id) return
      if (result.draft !== undefined) await this.saveDraft(run.id, result.draft)
      const current = this.runStore.get(run.id)
      if (current?.status === 'running') {
        await this.updateRun(current, {
          status: result.generationError === undefined ? 'completed' : 'failed',
          currentStep:
            result.generationError === undefined
              ? '任务已完成，运行结果已保存'
              : '模板已保存，AI 补充失败；可打开文件继续填写',
          finishedAt: this.now(),
          artifact: result.artifact,
          ...(result.generationError === undefined
            ? {}
            : { error: classifyRunFailure(new Error(result.generationError)) }),
        })
      }
    } catch (error) {
      if (this.runtimeState !== 'ready' || this.currentRunId !== run.id) return
      const current = this.runStore.get(run.id)
      if (current?.status === 'running' && error instanceof ScheduledTaskCancelledError) {
        await this.updateRun(current, {
          status: 'cancelled',
          currentStep: '已由用户取消',
          finishedAt: this.now(),
        })
      } else if (current?.status === 'running' && error instanceof ScheduledTaskSkippedError) {
        await this.updateRun(current, {
          status: 'skipped',
          currentStep: error.message,
          finishedAt: this.now(),
        })
      } else if (current?.status === 'running') {
        await this.updateRun(current, {
          status: 'failed',
          currentStep: '运行失败',
          finishedAt: this.now(),
          error: classifyRunFailure(error),
        })
      }
    } finally {
      if (this.currentRunId === run.id) {
        this.currentRunId = null
        this.activeExecution = undefined
      }
      void this.processQueue()
    }
  }

  private searchReport(
    definition: ScheduledTaskDefinition,
    activation?: ScheduledTaskActivation,
  ): ScheduledSearchReport {
    const report: ScheduledSearchReport = {
      visible: [],
      used: [],
      failed: [],
      empty: [],
      succeeded: [],
    }
    if (!activation?.webSearchDigest) return { ...report, reason: 'off' }
    if (activation.webSearchDigest !== scheduledSearchDigest(definition))
      return { ...report, reason: 'changed' }
    try {
      const { visible, reason } = scheduledSearchSummary(this.searchStatus?.())
      return { ...report, visible, reason }
    } catch {
      return { ...report, reason: 'unavailable' }
    }
  }

  private searchAccess(
    run: ScheduledTaskRun,
    definition: ScheduledTaskDefinition,
  ): ScheduledSearchAccess {
    const key = activationKey(run.workspaceId, run.taskId)
    const digest = scheduledSearchDigest(definition)
    // Same ledger as cancellation and completion. Late replies cannot reopen a terminal run.
    const record = (change: (report: ScheduledSearchReport) => ScheduledSearchReport) => {
      const current = this.runStore.get(run.id)
      if (current?.status !== 'running' || !current.webSearch) return
      const next = change(current.webSearch)
      if (next !== current.webSearch)
        void this.updateRun(current, { webSearch: next }).catch((error) =>
          console.warn('[ScheduledTask] 搜索记录写入失败', error),
        )
    }
    return {
      isGranted: () =>
        this.runStore.get(run.id)?.status === 'running' &&
        this.activationFile.activations[key]?.webSearchDigest === digest,
      observe: (id, event) =>
        record((report) =>
          report[event].includes(id) ? report : { ...report, [event]: [...report[event], id] },
        ),
      blocked: (reason) => record((report) => (report.reason ? report : { ...report, reason })),
    }
  }

  private async updateRun(
    run: ScheduledTaskRun,
    updates: Partial<ScheduledTaskRun>,
  ): Promise<ScheduledTaskRun> {
    const next = { ...run, ...updates }
    await this.runStore.put(next)
    if (this.reminders.dueAt !== null && (next.status === 'completed' || next.status === 'failed'))
      void this.reminders.tick(next)
    this.notifyChanged(next.workspaceRef.path)
    return next
  }

  private async recordMissed(
    definition: ScheduledTaskDefinition,
    workspaceId: string,
    scheduledFor: number,
    key: string,
  ): Promise<void> {
    if (this.runStore.findOccurrence(key)) return
    const timestamp = this.now()
    const run: ScheduledTaskRun = {
      schemaVersion: 2,
      id: randomUUID(),
      occurrenceKey: key,
      taskId: definition.id,
      taskRevision: definition.revision,
      taskExecutionDigest: definition.executionDigest,
      workspaceId,
      workspaceRef: definition.workspaceRef,
      conversationId: '',
      trigger: 'scheduled',
      scheduledFor,
      status: 'missed',
      currentStep: 'App 未运行或恢复时已超过 30 分钟补执行窗口',
      createdAt: timestamp,
      startedAt: null,
      finishedAt: timestamp,
    }
    await this.runStore.put(run)
    this.notifyChanged(definition.workspaceRef.path)
  }

  private latestRun(workspacePath: string, taskId: string): ScheduledTaskRun | undefined {
    if (this.runStoreLoadError) return undefined
    return this.runStore.list(workspacePath, taskId)[0]
  }

  private notifyChanged(workspacePath: string): void {
    for (const listener of this.changeListeners) listener(workspacePath)
  }

  private async resolveWorkspace(
    workspacePath: string,
    requireWritable: boolean,
  ): Promise<{ workspacePath: string; workspaceId: string }> {
    const resolved = await this.workspaceStateService.resolveLocalWorkspace(workspacePath)
    if (!resolved.valid || !resolved.workspacePath) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE',
        '当前工作空间不可用',
        '重新打开本地工作空间后重试',
      )
    }
    const workspaceId = await this.workspaceStateService.getLocalProjectId(resolved.workspacePath)
    if (!workspaceId) {
      throw new ScheduledTaskServiceError(
        requireWritable
          ? 'SCHEDULED_TASK_WORKSPACE_READ_ONLY'
          : 'SCHEDULED_TASK_WORKSPACE_UNAVAILABLE',
        requireWritable ? '当前工作空间不可写，无法保存定时任务' : '工作空间身份不可用',
        '确认工作空间可写后重新打开',
      )
    }
    return { workspacePath: resolved.workspacePath, workspaceId }
  }

  private async readDefinitions(workspacePath: string) {
    const result = await this.definitionStore.readDefinitions(workspacePath)
    for (const definition of result.definitions) this.adoptInlineConfirmation(definition)
    return result
  }
  private async readDefinition(workspacePath: string, taskId: string) {
    const definition = await this.definitionStore.readDefinition(workspacePath, taskId)
    this.adoptInlineConfirmation(definition)
    return definition
  }
  private adoptInlineConfirmation(definition: ScheduledTaskDefinition) {
    if (
      !definition.instructionFile ||
      definition.instructionProblem ||
      definition.source !== 'shared'
    )
      return
    for (const activation of Object.values(this.activationFile.activations)) {
      if (!canAdoptInlineConfirmation(activation, definition)) continue
      activation.confirmedExecutionDigest = definition.executionDigest
      this.activationAdopted = true
    }
  }
  /** The diary template in this workspace's 每日起草 task, for a blank day; null = built-in. */
  async readDiaryTemplate(workspacePath: string): Promise<string | null> {
    const { definitions } = await this.definitionStore.inspectDefinitions(workspacePath)
    const drafts = definitions.filter(isDailyDiaryDraft)
    const enabled = drafts.find((definition) =>
      Object.values(this.activationFile.activations).some(
        (activation) =>
          activation.enabled &&
          activation.taskId === definition.id &&
          activation.workspaceRef.path === workspacePath,
      ),
    )
    const draft = enabled ?? drafts[0]
    return draft ? splitDiaryInstruction(draft.instruction).template : null
  }

  /** What to store: the saved text, unless the file changed elsewhere and this edit did not. */
  private resolveSavedInstruction(
    input: SaveScheduledTaskInput,
    previous: ScheduledTaskDefinition | null,
  ): string {
    if (
      !previous?.instructionFile ||
      previous.instructionProblem ||
      input.expectedInstruction === undefined
    )
      return input.instruction
    const expected = normalizeInstruction(input.expectedInstruction)
    if (previous.instruction === expected) return input.instruction
    if (normalizeInstruction(input.instruction) === expected) return previous.instruction
    if (normalizeInstruction(input.instruction) === previous.instruction) return input.instruction
    throw new ScheduledTaskServiceError(
      'SCHEDULED_TASK_REVISION_CONFLICT',
      `${previous.instructionFile} 已在其他位置修改，未覆盖`,
      '重新载入任务并合并修改后再保存',
    )
  }

  /** Removes a file its task no longer uses; kept when another task names the same file. */
  private async removeInstructionFile(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
  ): Promise<void> {
    const path = definition.instructionFile
    if (!path) return
    try {
      const { definitions } = await this.readDefinitions(workspacePath)
      if (definitions.some((item) => item.instructionFile === path)) return
      await this.definitionStore.removeInstructionFile(workspacePath, definition.id, path)
    } catch (error) {
      if (!isMissingFileError(error))
        console.warn('[ScheduledTaskService] 任务内容文件未能移除:', error)
    }
  }

  /** Tasks saved before instructions had files: move each one once, keeping its enablement. */
  private async moveInstructionsToFiles(workspacePath: string, workspaceId: string): Promise<void> {
    const needsMove = (definition: ScheduledTaskDefinition): boolean =>
      !definition.instructionFile &&
      !isAffairClock(definition.id) &&
      !isLongtermInstruction(definition.instruction) &&
      // A run in progress is pinned to the definition it was claimed with.
      !this.runStore
        .list(workspacePath, definition.id)
        .some((run) => run.status === 'queued' || run.status === 'running')
    const { definitions, issues } = await this.readDefinitions(workspacePath)
    const blocked = new Set(issues.map((issue) => issue.taskId))
    // Stable order, so colliding titles get the same names on every computer.
    for (const definition of definitions.sort((a, b) => a.id.localeCompare(b.id))) {
      if (!needsMove(definition) || blocked.has(definition.id)) continue
      try {
        const moved = await this.definitionStore.giveInstructionFile(
          workspacePath,
          definition,
          definitions,
        )
        const activation =
          this.activationFile.activations[activationKey(workspaceId, definition.id)]
        const confirmed = activation?.confirmedExecutionDigest === definition.executionDigest
        await this.definitionStore.writeDefinition(workspacePath, moved)
        await retireLegacyDiaryTemplate(workspacePath, moved)
        Object.assign(definition, moved)
        if (activation && confirmed) {
          activation.confirmedExecutionDigest = moved.executionDigest
          await this.writeActivationFile()
        }
      } catch (error) {
        // The inline text still works; the next listing tries again.
        console.warn(
          `[ScheduledTaskService] 任务内容未能移到 md 文件: task=${shortId(definition.id)}`,
          error,
        )
      }
    }
  }

  private async reconcileDefinitionActivations(
    workspaceId: string,
    definitions: ScheduledTaskDefinition[],
    issues: ScheduledTaskDefinitionIssue[],
    onlyTaskId?: string,
  ): Promise<void> {
    let changed = this.activationAdopted
    const byId = new Map(definitions.map((definition) => [definition.id, definition]))
    const conflictingIds = new Set(issues.flatMap((issue) => issue.taskId ?? []))
    for (const activation of Object.values(this.activationFile.activations)) {
      if (
        activation.workspaceId !== workspaceId ||
        (onlyTaskId && onlyTaskId !== activation.taskId)
      )
        continue
      const definition = byId.get(activation.taskId)
      if (!definition || conflictingIds.has(activation.taskId)) {
        if (!definition && !conflictingIds.has(activation.taskId)) {
          issues.push({
            taskId: activation.taskId,
            relativePath: `(task ${activation.taskId})`,
            kind: 'definition-removed',
            message: '任务定义已从项目删除；本机启用已失效，运行历史仍保留',
          })
        }
        const suspensionReason =
          !definition && !conflictingIds.has(activation.taskId)
            ? 'definition-removed'
            : 'definition-conflict'
        if (
          activation.enabled ||
          activation.nextRunAt !== null ||
          activation.suspensionReason !== suspensionReason
        ) {
          activation.enabled = false
          activation.nextRunAt = null
          activation.suspensionReason = suspensionReason
          changed = true
          await this.cancelQueuedRuns(
            activation.workspaceId,
            activation.taskId,
            '任务定义已删除或冲突',
            suspensionReason === 'definition-removed'
              ? 'SCHEDULED_TASK_DEFINITION_REMOVED'
              : 'SCHEDULED_TASK_DEFINITION_CONFLICT',
            suspensionReason === 'definition-removed'
              ? '运行历史仍会保留；需要继续执行时请恢复定义并重新确认'
              : '解决任务定义冲突后重新确认',
          )
        }
        continue
      }
      // The file may still be on its way from another computer; runs report it until it arrives.
      if (definition.instructionProblem) continue
      // A task the user simply paused here has nothing to suspend; it is not "changed elsewhere".
      const pausedByUser =
        !activation.enabled && activation.nextRunAt === null && activation.suspensionReason === null
      if (
        (definition.source === 'shared' || isAffairClock(definition.id)) &&
        !pausedByUser &&
        !isActivationRunnable(activation, definition)
      ) {
        if (
          activation.enabled ||
          activation.nextRunAt !== null ||
          activation.suspensionReason !== 'definition-changed'
        ) {
          logDefinitionChangeSuspension('读取定义', activation, definition)
          activation.enabled = false
          activation.nextRunAt = null
          activation.suspensionReason = 'definition-changed'
          changed = true
          await this.cancelQueuedRuns(
            activation.workspaceId,
            activation.taskId,
            '共享任务定义已变化',
          )
        }
      }
    }
    if (changed) {
      await this.writeActivationFile()
      this.armScheduler()
    }
  }

  private async cancelQueuedRunsForChangedDefinition(
    definition: ScheduledTaskDefinition,
  ): Promise<void> {
    const activation = Object.values(this.activationFile.activations).find(
      (candidate) =>
        candidate.taskId === definition.id &&
        candidate.workspaceRef.path === definition.workspaceRef.path,
    )
    if (!activation) return
    await this.cancelQueuedRuns(
      activation.workspaceId,
      definition.id,
      '任务定义已更新',
      'SCHEDULED_TASK_DEFINITION_CHANGED',
      '检查新版本内容并在此设备重新确认',
    )
  }

  private async cancelQueuedRuns(
    workspaceId: string,
    taskId: string,
    reason: string,
    code: ScheduledTaskErrorCode = 'SCHEDULED_TASK_REVISION_CONFLICT',
    recovery = '检查任务内容并重新确认后运行',
  ): Promise<void> {
    const queuedIds = this.runQueue.filter((runId) => {
      const run = this.runStore.get(runId)
      return run?.workspaceId === workspaceId && run.taskId === taskId && run.status === 'queued'
    })
    for (const runId of queuedIds) {
      const index = this.runQueue.indexOf(runId)
      if (index >= 0) this.runQueue.splice(index, 1)
      const run = this.runStore.get(runId)
      if (!run || run.status !== 'queued') continue
      await this.updateRun(run, {
        status: 'cancelled',
        currentStep: `${reason}，排队运行已取消`,
        finishedAt: this.now(),
        error: {
          code,
          message: reason,
          recovery,
        },
      })
    }
  }

  private async suspendActivationForDefinitionChange(
    activation: ScheduledTaskActivation,
    definition: ScheduledTaskDefinition,
  ): Promise<void> {
    logDefinitionChangeSuspension('调度/运行前复验', activation, definition)
    activation.enabled = false
    activation.nextRunAt = null
    activation.suspensionReason = 'definition-changed'
    await this.cancelQueuedRuns(
      activation.workspaceId,
      definition.id,
      '共享任务定义已变化',
      'SCHEDULED_TASK_DEFINITION_CHANGED',
      '检查新版本内容并在此设备重新确认',
    )
  }

  private async suspendActivationForOccurrenceConflict(
    activation: ScheduledTaskActivation,
  ): Promise<void> {
    activation.enabled = false
    activation.nextRunAt = null
    activation.suspensionReason = 'definition-conflict'
    await this.cancelQueuedRuns(
      activation.workspaceId,
      activation.taskId,
      '运行账本 occurrence 冲突',
      'SCHEDULED_TASK_RUN_LEDGER_CONFLICT',
      '修复运行账本冲突后再重新启用任务',
    )
  }

  private createSnapshot(
    definition: ScheduledTaskDefinition,
    workspaceId: string,
  ): ScheduledTaskSnapshot {
    const existing = this.activationFile.activations[activationKey(workspaceId, definition.id)]
    return {
      definition,
      activation:
        existing?.webSearchDigest && existing.webSearchDigest !== scheduledSearchDigest(definition)
          ? { ...existing, webSearchDigest: undefined }
          : (existing ?? this.createActivation(definition, workspaceId, false)),
      latestRun: this.latestRun(definition.workspaceRef.path, definition.id),
    }
  }

  private createActivation(
    definition: ScheduledTaskDefinition,
    workspaceId: string,
    enabled: boolean,
    previous?: ScheduledTaskActivation,
  ): ScheduledTaskActivation {
    return {
      taskId: definition.id,
      workspaceId,
      workspaceRef: definition.workspaceRef,
      enabled,
      confirmedTaskRevision: definition.source === 'shared' && enabled ? definition.revision : null,
      confirmedExecutionDigest:
        definition.source === 'shared' && enabled ? definition.executionDigest : null,
      suspensionReason: null,
      catchUpPolicy: { mode: 'latest-within-window', windowMinutes: 30 },
      ...(previous?.webSearchDigest &&
      previous.webSearchDigest === scheduledSearchDigest(definition)
        ? { webSearchDigest: previous.webSearchDigest }
        : {}),
      lastEvaluatedAt: previous?.lastEvaluatedAt ?? null,
      nextRunAt: enabled ? calculateNextRunAt(definition.schedule, this.now()) : null,
    }
  }

  private assertActivationStoreAvailable(): void {
    if (!this.activationLoadError) return
    throw new ScheduledTaskServiceError(
      'SCHEDULED_TASK_STORE_INVALID',
      '本机定时任务启用状态损坏，已阻止静默覆盖',
      '修复或移走 userData/scheduled-tasks/activations.json 后重启',
    )
  }

  private assertRunStoreAvailable(): void {
    if (!this.runStoreLoadError) return
    throw new ScheduledTaskServiceError(
      'SCHEDULED_TASK_STORE_INVALID',
      '定时任务运行账本损坏，已阻止运行',
      '修复或移走 userData/scheduled-tasks/runs.json 后重启',
    )
  }

  /** Publish the new per-device state only after the atomic file replacement succeeds. */
  private async persistActivation(activation: ScheduledTaskActivation): Promise<void> {
    const key = activationKey(activation.workspaceId, activation.taskId)
    const next = {
      ...this.activationFile,
      activations: { ...this.activationFile.activations, [key]: activation },
    }
    await this.writeActivationFile(next)
    this.activationFile = next
  }

  private async writeActivationFile(file = this.activationFile): Promise<void> {
    await this.activationStore.write(file)
    this.activationAdopted = false
  }
  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation, operation)
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}

function occurrenceKey(workspaceId: string, taskId: string, scheduledFor: number): string {
  return `scheduled:${workspaceId}:${taskId}:${scheduledFor}`
}

function latestDueOccurrence(
  definition: ScheduledTaskDefinition,
  firstDueAt: number,
  now: number,
): number {
  if (definition.schedule.kind === 'once') return firstDueAt
  let latest = firstDueAt
  for (let count = 0; count < 10_000; count += 1) {
    const next = calculateNextRunAt(definition.schedule, latest)
    if (next === null || next > now) return latest
    latest = next
  }
  return latest
}

function shortDigest(digest: string | null): string {
  return digest ? digest.slice(0, 10) : '无'
}

/** Why this device paused a shared task: ids and digest prefixes only, never task content. */
function logDefinitionChangeSuspension(
  stage: string,
  activation: ScheduledTaskActivation,
  definition: ScheduledTaskDefinition,
): void {
  console.warn(
    `[ScheduledTaskService] 共享任务本机暂停(definition-changed): stage=${stage}, task=${shortId(definition.id)}, wasEnabled=${activation.enabled}, previousReason=${activation.suspensionReason ?? '无'}, confirmedDigest=${shortDigest(activation.confirmedExecutionDigest)}, currentDigest=${shortDigest(definition.executionDigest)}, revision=${definition.revision}`,
  )
}

function containsObviousSecret(definition: StoredScheduledTaskDefinitionV2): boolean {
  const candidate = JSON.stringify({
    instruction: definition.instruction,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
  })
  return containsObviousSecretText(candidate)
}

function toFailure(error: unknown): ScheduledTaskFailure {
  if (error instanceof ScheduledTaskServiceError) {
    return { code: error.code, message: error.message, recovery: error.recovery }
  }
  console.error('[ScheduledTaskService] 未分类错误:', error)
  return {
    code: 'SCHEDULED_TASK_WRITE_FAILED',
    message: '定时任务操作失败',
    recovery: '刷新任务列表后重试',
  }
}

function classifyRunFailure(error: unknown): ScheduledTaskFailure {
  const message = error instanceof Error ? error.message : String(error)
  // Match the explicit provider refusal, not a provider-specific numeric code alone.
  if (
    /API Error\s*:/i.test(message) &&
    message.includes('系统检测到输入或生成内容可能包含不安全或敏感内容')
  ) {
    return {
      code: 'SCHEDULED_TASK_CONTENT_REJECTED',
      message,
      recovery:
        '模型服务因内容安全策略拒绝了本次请求；无法判断是输入还是生成内容触发。请检查任务指令与绑定资料是否符合服务政策；如认为是误判，请联系模型服务商并提供请求编号。',
    }
  }
  if (message.includes('create-only') || message.includes('已存在')) {
    return {
      code: 'SCHEDULED_TASK_OUTPUT_EXISTS',
      message: '输出文件已存在，create-only 任务未覆盖它',
      recovery: '调整文件名模板或移走已有文件后重试',
    }
  }
  if (
    message.includes('输出') ||
    message.includes('Markdown') ||
    message.includes('逃逸') ||
    message.includes('读取路径')
  ) {
    return {
      code: 'SCHEDULED_TASK_OUTPUT_INVALID',
      message,
      recovery: '检查绑定资源和输出目录后重试',
    }
  }
  return {
    code: 'SCHEDULED_TASK_AGENT_UNAVAILABLE',
    message,
    recovery: '检查 Agent 配置与网络后重试',
  }
}

function findUnsupportedCapability(instruction: string): string | null {
  const patterns: Array<[RegExp, string]> = [
    [/(?:运行|执行|调用|使用|打开).{0,16}(?:terminal|终端|shell|命令)/i, 'Terminal'],
    [/(?:运行|执行|调用|使用|打开).{0,16}(?:browser|浏览器)/i, 'Browser'],
    [/(?:运行|执行|调用|使用|连接).{0,16}(?:android|安卓|手机)/i, 'Android'],
    [/(?:运行|执行|调用|使用|提交).{0,16}\bgit\b/i, 'Git'],
    [/(?:运行|执行|调用|使用|查询).{0,16}(?:数据源|database|数据库)/i, '数据源'],
  ]
  return patterns.find(([pattern]) => pattern.test(instruction))?.[1] ?? null
}

function sameScheduleDay(timezone: string, left: number, right: number): boolean {
  const day = (value: number): string =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(value))
  return day(left) === day(right)
}
