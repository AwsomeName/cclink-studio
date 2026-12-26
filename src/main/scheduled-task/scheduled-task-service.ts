import { isAffairClock } from '../../shared/scheduled-task/project-affair-clock'
import type { ScheduledTaskAgentRunResult } from './scheduled-task-agent-runner'
import { isActivationRunnable } from '../../shared/scheduled-task/task-activation'
import type { StopTaskRequest } from '../../shared/background-work'
import { ReminderStore } from './reminder-store'
import { StudioNotifications } from './studio-notifications'
import { DEFAULT_SETTINGS, type AppSettings } from '../../shared/settings-constants'
import { app } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  MAX_INSTRUCTION_LENGTH,
  materializeScheduledTaskDefinition,
  parseStoredScheduledTaskDefinition,
  parseScheduledTaskId,
  parseWorkspacePath,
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
  ScheduledTaskDefinitionSource,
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
  composeDiaryInstruction,
  dailyDraftDirectory,
  inlineInstructionEquivalents,
  isDailyDiaryDraft,
  isLocalTaskInstructionPath,
  isLongtermInstruction,
  parseTaskInstructionPointer,
  splitDiaryInstruction,
  taskInstructionPath,
  taskInstructionPointer,
} from '../../shared/scheduled-task/task-instruction-file'
import {
  containsObviousSecretText,
  updateCclinkStudioExcludeBlock,
} from '../git/cclink-studio-path-policy'

interface ActivationFile {
  schemaVersion: 2
  activations: Record<string, ScheduledTaskActivation>
}

interface DefinitionListReadResult {
  definitions: ScheduledTaskDefinition[]
  issues: ScheduledTaskDefinitionIssue[]
}

interface DefinitionMigrationJournal {
  schemaVersion: 1
  operationId: string
  workspaceId: string
  taskId: string
  from: ScheduledTaskDefinitionSource
  to: ScheduledTaskDefinitionSource
  sourceRelativePath: string
  sourceBackupRelativePath: string
  targetRelativePath: string
  sourceRevision: number
  sourceFileSha256: string
  targetRevision: number
  targetFileSha256: string
  phase: 'prepared' | 'target-written' | 'source-removed'
  createdAt: number
}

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

class ScheduledTaskServiceError extends Error {
  constructor(
    readonly code: ScheduledTaskErrorCode,
    message: string,
    readonly recovery?: string,
  ) {
    super(message)
    this.name = 'ScheduledTaskServiceError'
  }
}

type AffairRunner = (
  run: ScheduledTaskRun,
  definition: ScheduledTaskDefinition,
  signal: AbortSignal,
) => Promise<ScheduledTaskAgentRunResult>
export class ScheduledTaskService {
  private affairRunner?: AffairRunner
  private affairAbort?: AbortController
  registerAffairRunner(runner: AffairRunner) {
    if (this.affairRunner) throw Error('周期交办已登记')
    this.affairRunner = runner
    return () => {
      if (this.affairRunner === runner) {
        this.affairRunner = undefined
        this.affairAbort?.abort()
      }
    }
  }
  private async dispatchAffair(run: ScheduledTaskRun, definition: ScheduledTaskDefinition) {
    if (!this.affairRunner) throw Error('周期交办服务未就绪')
    const controller = new AbortController()
    this.affairAbort = controller
    try {
      const result = await this.affairRunner(run, definition, controller.signal)
      controller.signal.throwIfAborted()
      return result
    } catch (e) {
      if (controller.signal.aborted) throw new ScheduledTaskCancelledError()
      throw e
    } finally {
      if (this.affairAbort === controller) this.affairAbort = undefined
    }
  }
  private async cancelExecutor(id: string, strict = false) {
    if (this.currentRunId === id && isAffairClock(this.runStore.get(id)?.taskId)) {
      this.affairAbort?.abort()
      return
    }
    if (strict) await this.runExecutor?.cancel(id, true)
    else await this.runExecutor?.cancel(id)
  }

  readonly reminders: ReminderStore
  private readonly beforeDiaryDraft?: ScheduledTaskAgentRunnerOptions['beforeDiaryDraft']
  private readonly editorSessionState?: ScheduledTaskAgentRunnerOptions['editorSessionState']
  private readonly activationFilePath: string
  private readonly activationBackupPath: string
  private readonly activationTempPath: string
  private readonly homePath: string
  private readonly now: () => number
  private readonly runStore: ScheduledTaskRunStore
  /** `<runId>.md`: what each run wrote, as written; kept while the run is in the ledger. */
  private readonly draftDirectory: string
  private runExecutor: ScheduledTaskRunExecutor | null
  private activationFile: ActivationFile = { schemaVersion: 2, activations: {} }
  private activationLoadError: Error | null = null
  /** A confirmation was carried over to a task's file-based definition and is not on disk yet. */
  private activationAdopted = false
  private runStoreLoadError: Error | null = null
  private mutationQueue: Promise<unknown> = Promise.resolve()
  private readonly changeListeners = new Set<(workspacePath: string) => void>()
  private readonly runQueue: string[] = []
  private schedulerTimer: ReturnType<typeof setTimeout> | null = null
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
    this.activationFilePath = join(root, 'activations.json')
    this.activationBackupPath = `${this.activationFilePath}.bak`
    this.activationTempPath = `${this.activationFilePath}.${process.pid}.tmp`
    this.homePath = resolve(options.homePath ?? app.getPath('home'))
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
        exclude: (path) => this.ensureDefinitionExcluded(path),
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
      const parsed = parseActivationFile(
        JSON.parse(await readFile(this.activationFilePath, 'utf-8')),
      )
      this.activationFile = parsed.file
      if (parsed.migrated) await this.writeActivationFile()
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
    try {
      await this.reconcileMissedOccurrences()
      await this.planBuiltInFlows(true)
      this.armScheduler()
    } catch (error) {
      this.runtimeState = 'degraded'
      this.lastRuntimeError = toFailure(error)
      this.lastRuntimeErrorWorkspacePath = null
      console.error('[ScheduledTaskService] App 内调度启动降级:', error)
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

  async stopRuntime(): Promise<void> {
    if (this.runtimeState === 'stopped') return
    this.runtimeState = 'stopping'
    this.clearSchedulerTimer()
    const timestamp = this.now()
    for (const runId of this.runQueue.splice(0)) {
      const run = this.runStore.get(runId)
      if (!run || run.status !== 'queued') continue
      await this.updateRun(run, {
        status: 'cancelled',
        currentStep: 'App 正在退出，排队运行已取消',
        finishedAt: timestamp,
      })
    }
    if (this.currentRunId) {
      const activeRunId = this.currentRunId
      const run = this.runStore.get(activeRunId)
      if (run && (run.status === 'queued' || run.status === 'running')) {
        await this.updateRun(run, {
          status: 'interrupted',
          currentStep: 'App 退出时运行尚未完成',
          finishedAt: this.now(),
          error: {
            code: 'SCHEDULED_TASK_STOPPING',
            message: 'App 退出，运行已中断',
            recovery: '重新打开后手动重试',
          },
        })
      }
      await this.cancelExecutor(activeRunId).catch(() => {})
    }
    this.currentRunId = null
    this.runtimeState = 'stopped'
    this.runtimeStartedAt = null
    await this.flush()
  }

  /** Registers a built-in daily flow (ADR 0029); planned with startup catch-up once ready. */
  registerBuiltInFlow(flow: BuiltInDailyFlow): void {
    this.builtInFlows.set(flow.id, { flow, plan: null })
    if (this.runtimeState !== 'ready') return
    void this.enqueue(async () => {
      await this.planBuiltInFlows(true, flow.id)
      this.armScheduler()
    })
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
      const { definitions, issues } = await this.readDefinitions(workspacePath, false)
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
        const existing = await this.readDefinitions(context.workspacePath, false)
        if (existing.issues.length) throw Error('项目中有任务冲突，请先处理')
        for (const task of tasks) {
          const previous = existing.definitions.find((item) => item.id === task.id)
          if (previous && JSON.stringify(toBundledDefinition(previous)) !== JSON.stringify(task))
            throw Error('同一任务已有不同定义，未覆盖：' + task.title)
        }
        const directory = definitionsDirectory(context.workspacePath, 'shared')
        let parent = context.workspacePath
        for (const name of ['.cclink-studio', 'shared', 'scheduled-tasks']) {
          parent = join(parent, name)
          await mkdir(parent).catch((error) => {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
          })
          const metadata = await lstat(parent)
          if (!metadata.isDirectory() || metadata.isSymbolicLink())
            throw Error('任务目录不是普通目录')
        }
        await assertDefinitionDirectorySafe(context.workspacePath, directory)
        const known = [...existing.definitions]
        for (const task of tasks) {
          if (known.some((item) => item.id === task.id)) continue
          const definition = materializeScheduledTaskDefinition(
            task,
            context.workspacePath,
            'shared',
            computeScheduledTaskExecutionDigest(task),
          )
          const stored = toStoredDefinition(
            await this.giveInstructionFile(context.workspacePath, definition, known),
          )
          known.push(definition)
          await writeFile(
            join(directory, task.id + '.json'),
            JSON.stringify(stored, null, 2) + '\n',
            { encoding: 'utf8', flag: 'wx', mode: 0o600 },
          )
        }
        // No activation is copied or enabled. Retry recognizes definitions already created.
        this.notifyChanged(context.workspacePath)
        return { success: true, taskIds: tasks.map((task) => task.id) }
      } catch (error) {
        return { success: false, error: toFailure(error) }
      }
    })
  }

  async save(
    input: SaveScheduledTaskInput,
    affairId?: string,
  ): Promise<ScheduledTaskOperationResult> {
    return this.enqueue(async () => {
      try {
        const context = await this.resolveWorkspace(input.workspacePath, true)
        this.assertActivationStoreAvailable()
        if (
          affairId
            ? !isAffairClock(affairId) || (input.taskId && input.taskId !== affairId)
            : isAffairClock(input.taskId)
        )
          throw Error('周期定义请在交办中修改')
        const previous = input.taskId
          ? await this.readDefinition(context.workspacePath, input.taskId)
          : null
        if (affairId && !previous) {
          const existing = await this.readDefinition(context.workspacePath, affairId).catch((e) => {
            if (e instanceof ScheduledTaskServiceError && e.code === 'SCHEDULED_TASK_NOT_FOUND')
              return null
            throw e
          })
          if (existing) throw Error('周期交办已登记，请刷新')
        }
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
          id: previous?.id ?? affairId ?? randomUUID(),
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
        const definition =
          affairId || isLongtermInstruction(instruction)
            ? inline
            : await this.giveInstructionFile(
                context.workspacePath,
                keptFile ? { ...inline, instructionFile: keptFile } : inline,
                (await this.readDefinitions(context.workspacePath)).definitions,
                previous?.instruction,
              )
        await this.writeDefinition(context.workspacePath, definition, previous?.source)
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
          message: '请在交办中确认方案和资料后启用',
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
        await unlink(
          join(
            definitionsDirectory(context.workspacePath, definition.source),
            `${definition.id}.json`,
          ),
        )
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

  async runNow(
    input: RunScheduledTaskInput,
    affairDigest?: string,
  ): Promise<ScheduledTaskRunResult> {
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
        if (isAffairClock(definition.id) && affairDigest !== definition.executionDigest)
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_CONFIRMATION_REQUIRED',
            '请在交办中确认后试跑',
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

  private async reconcileMissedOccurrences(): Promise<void> {
    const timestamp = this.now()
    for (const activation of Object.values(this.activationFile.activations)) {
      if (
        !activation.enabled ||
        activation.nextRunAt === null ||
        activation.nextRunAt > timestamp
      ) {
        continue
      }
      try {
        const definition = await this.readDefinition(
          activation.workspaceRef.path,
          activation.taskId,
        )
        if (!isActivationRunnable(activation, definition)) {
          await this.suspendActivationForDefinitionChange(activation, definition)
          continue
        }
        if (this.runStore.hasOccurrenceConflict(activation.workspaceId, activation.taskId)) {
          await this.suspendActivationForOccurrenceConflict(activation)
          continue
        }
        const scheduledFor = latestDueOccurrence(definition, activation.nextRunAt, timestamp)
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
        activation.enabled = false
        activation.nextRunAt = null
        activation.suspensionReason = 'definition-conflict'
        await this.cancelQueuedRuns(activation.workspaceId, activation.taskId, '任务定义不可用')
        this.lastRuntimeError = toFailure(error)
        this.lastRuntimeErrorWorkspacePath = activation.workspaceRef.path
      }
    }
    await this.writeActivationFile()
  }

  private armScheduler(): void {
    if (this.updatePaused) return
    this.clearSchedulerTimer()
    const reminderDue = this.reminders.dueAt
    const ready = this.runtimeState === 'ready'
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
      .map((entry) => entry.plan?.dueAt ?? null)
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
      if (this.runtimeState !== 'ready') return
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
      for (const activation of due) {
        try {
          const definition = await this.readDefinition(
            activation.workspaceRef.path,
            activation.taskId,
          )
          if (!isActivationRunnable(activation, definition)) {
            await this.suspendActivationForDefinitionChange(activation, definition)
            continue
          }
          if (this.runStore.hasOccurrenceConflict(activation.workspaceId, activation.taskId)) {
            await this.suspendActivationForOccurrenceConflict(activation)
            continue
          }
          const scheduledFor = activation.nextRunAt
          const key = occurrenceKey(activation.workspaceId, definition.id, scheduledFor)
          const mutableActivation: ScheduledTaskActivation = activation
          mutableActivation.lastEvaluatedAt = timestamp
          mutableActivation.nextRunAt =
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
          const mutableActivation = activation as ScheduledTaskActivation
          mutableActivation.enabled = false
          mutableActivation.nextRunAt = null
          mutableActivation.suspensionReason = 'definition-conflict'
          await this.cancelQueuedRuns(activation.workspaceId, activation.taskId, '任务定义不可用')
          this.lastRuntimeError = toFailure(error)
          this.lastRuntimeErrorWorkspacePath = activation.workspaceRef.path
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
        ((latestDefinition.source === 'shared' ||
          (isAffairClock(latestDefinition.id) && queued.trigger !== 'manual')) &&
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
      const result = isAffairClock(definition.id)
        ? await this.dispatchAffair(runnable, definition)
        : await this.runExecutor.run({
            ...(runnable.webSearch && !runnable.webSearch.reason
              ? { webSearch: this.searchAccess(runnable, definition) }
              : {}),
            runId: run.id,
            conversationId: run.conversationId,
            definition,
            scheduledFor: run.scheduledFor,
          })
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
      if (this.currentRunId === run.id) this.currentRunId = null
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

  private async readDefinitions(
    workspacePath: string,
    recover = true,
  ): Promise<DefinitionListReadResult> {
    if (!recover) {
      const pending = await readdir(
        join(workspacePath, '.cclink-studio', 'scheduled-task-migrations'),
      ).catch((error) => {
        if (isMissingFileError(error)) return []
        throw error
      })
      if (pending.some((name) => name.endsWith('.json')))
        throw new Error('原任务存在待处理转换，请在原空间处理后重新读取')
    }
    const migrationIssues = recover ? await this.recoverDefinitionMigrations(workspacePath) : []
    const blockedTaskIds = new Set(migrationIssues.flatMap((issue) => issue.taskId ?? []))
    const candidates = new Map<
      string,
      Array<{ source: ScheduledTaskDefinitionSource; filePath: string; relativePath: string }>
    >()
    const issues: ScheduledTaskDefinitionIssue[] = [...migrationIssues]
    for (const source of ['local', 'shared'] as const) {
      const directory = definitionsDirectory(workspacePath, source)
      let entries
      try {
        entries = await readdir(directory, { withFileTypes: true })
      } catch (error) {
        if (isMissingFileError(error)) continue
        throw error
      }
      for (const entry of entries) {
        if (!entry.name.endsWith('.json')) continue
        const relativePath = definitionRelativePath(source, entry.name)
        if (!entry.isFile()) {
          issues.push({
            relativePath,
            kind: 'invalid-definition',
            message: '任务定义必须是普通 JSON 文件，不能是目录或符号链接',
          })
          continue
        }
        let taskId: string
        try {
          taskId = parseScheduledTaskId(entry.name.slice(0, -5))
        } catch {
          issues.push({
            relativePath,
            kind: 'invalid-definition',
            message: '任务定义文件名不是合法任务 ID',
          })
          continue
        }
        const values = candidates.get(taskId) ?? []
        values.push({ source, filePath: join(directory, entry.name), relativePath })
        candidates.set(taskId, values)
      }
    }

    const definitions: ScheduledTaskDefinition[] = []
    for (const [taskId, values] of candidates) {
      if (blockedTaskIds.has(taskId)) continue
      if (values.length !== 1) {
        issues.push({
          taskId,
          relativePath: values.map((value) => value.relativePath).join(', '),
          kind: 'duplicate-definition',
          message: '同一任务同时存在本机和共享定义，已禁止调度',
        })
        continue
      }
      try {
        definitions.push(
          await this.readDefinitionFile(
            workspacePath,
            taskId,
            values[0].source,
            values[0].filePath,
            recover,
          ),
        )
      } catch (error) {
        issues.push({
          taskId,
          relativePath: values[0].relativePath,
          kind: 'invalid-definition',
          message: error instanceof Error ? error.message : '任务定义不可读取',
        })
      }
    }
    return { definitions, issues }
  }

  private async readDefinition(
    workspacePath: string,
    taskId: string,
  ): Promise<ScheduledTaskDefinition> {
    parseScheduledTaskId(taskId)
    const migrationIssues = await this.recoverDefinitionMigrations(workspacePath)
    if (migrationIssues.some((issue) => issue.taskId === taskId)) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_DEFINITION_CONFLICT',
        '任务定义转换存在冲突，已禁止调度',
        '保留两份定义并手动解决转换冲突',
      )
    }
    const matches: Array<{ source: ScheduledTaskDefinitionSource; filePath: string }> = []
    for (const source of ['local', 'shared'] as const) {
      const filePath = join(definitionsDirectory(workspacePath, source), `${taskId}.json`)
      try {
        const metadata = await lstat(filePath)
        if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('任务定义不是普通文件')
        matches.push({ source, filePath })
      } catch (error) {
        if (!isMissingFileError(error)) {
          throw new ScheduledTaskServiceError(
            'SCHEDULED_TASK_STORE_INVALID',
            '定时任务定义不可读取',
            '检查任务定义是否为普通 JSON 文件',
          )
        }
      }
    }
    if (matches.length > 1) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_DEFINITION_CONFLICT',
        '同一任务同时存在本机和共享定义，已禁止调度',
        '保留两份文件并手动选择正确版本后再删除另一份',
      )
    }
    if (matches.length === 0) {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_NOT_FOUND',
        '定时任务不存在',
        '刷新侧栏后重试',
      )
    }
    try {
      return await this.readDefinitionFile(
        workspacePath,
        taskId,
        matches[0].source,
        matches[0].filePath,
      )
    } catch (error) {
      if (isMissingFileError(error)) {
        throw new ScheduledTaskServiceError(
          'SCHEDULED_TASK_NOT_FOUND',
          '定时任务不存在',
          '刷新侧栏后重试',
        )
      }
      if (error instanceof ScheduledTaskServiceError) throw error
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_STORE_INVALID',
        '定时任务定义不可读取',
        '检查工作空间中的任务定义文件后重试',
      )
    }
  }

  private async writeDefinition(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    previousSource?: ScheduledTaskDefinitionSource,
  ): Promise<void> {
    const directory = definitionsDirectory(workspacePath, definition.source)
    const filePath = join(directory, `${definition.id}.json`)
    const backupPath = `${filePath}.bak`
    const tempPath = `${filePath}.${process.pid}.tmp`
    try {
      await mkdir(directory, { recursive: true })
      await assertDefinitionDirectorySafe(workspacePath, directory)
      await this.ensureDefinitionExcluded(workspacePath)
      const stored = toStoredDefinition(definition)
      const serialized = `${JSON.stringify(stored, null, 2)}\n`
      if (previousSource && previousSource !== definition.source) {
        await this.convertDefinition(workspacePath, definition, previousSource, serialized)
        return
      }
      try {
        if ((await stat(filePath)).isFile()) await copyFile(filePath, backupPath)
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
      await writeFile(tempPath, serialized, 'utf-8')
      await rename(tempPath, filePath)
    } catch (error) {
      console.error('[ScheduledTaskService] 定时任务定义写入失败:', error)
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WRITE_FAILED',
        '定时任务定义写入失败',
        '确认工作空间可写且磁盘空间充足后重试',
      )
    }
  }

  private async readDefinitionFile(
    workspacePath: string,
    taskId: string,
    source: ScheduledTaskDefinitionSource,
    filePath: string,
    adoptConfirmation = true,
  ): Promise<ScheduledTaskDefinition> {
    await assertDefinitionPathSafe(workspacePath, source, filePath)
    const contents = await readFile(filePath, 'utf-8')
    if (Buffer.byteLength(contents, 'utf-8') > 128 * 1024) throw new Error('任务定义超过 128 KiB')
    const stored = parseStoredScheduledTaskDefinition(JSON.parse(contents))
    if (stored.id !== taskId) throw new Error('任务定义 ID 与文件名不匹配')
    if (source === 'shared' && stored.schemaVersion !== 2) {
      throw new Error('共享任务只允许可移植的 v2 定义')
    }
    const portable = stored.schemaVersion === 1 ? toPortableStoredDefinition(stored) : stored
    const definition = materializeScheduledTaskDefinition(
      portable,
      workspacePath,
      source,
      computeScheduledTaskExecutionDigest(portable),
    )
    const instructionFile = parseTaskInstructionPointer(portable.instruction)
    if (!instructionFile) return definition
    definition.instructionFile = instructionFile
    try {
      definition.instruction = await readInstructionFile(workspacePath, instructionFile)
      if (adoptConfirmation) this.adoptInlineConfirmation(definition)
    } catch (error) {
      definition.instruction = ''
      definition.instructionProblem = isMissingFileError(error)
        ? `找不到任务内容文件 ${instructionFile}`
        : `任务内容文件 ${instructionFile} 不可用：${error instanceof Error ? error.message : String(error)}`
    }
    return definition
  }

  /** The diary template in this workspace's 每日起草 task, for a blank day; null = built-in. */
  async readDiaryTemplate(workspacePath: string): Promise<string | null> {
    const { definitions } = await this.readDefinitions(workspacePath, false)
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

  /**
   * Writes the task's instruction to its Markdown file, choosing the file for a task that has none.
   * The caller stores the returned definition; until then nothing refers to a newly made file.
   */
  private async giveInstructionFile(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    others: ScheduledTaskDefinition[],
    previousInstruction?: string,
  ): Promise<ScheduledTaskDefinition> {
    let instruction = normalizeInstruction(definition.instruction)
    if (!definition.instructionFile && isDailyDiaryDraft(definition)) {
      const directory = dailyDraftDirectory(definition)
      const template = await readInstructionFile(
        workspacePath,
        legacyDiaryTemplatePath(definition),
      ).catch(() => null)
      instruction = composeDiaryInstruction(instruction, directory, template)
    }
    if (instruction.length > MAX_INSTRUCTION_LENGTH)
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_INVALID',
        `任务内容超过 ${MAX_INSTRUCTION_LENGTH} 字`,
        '缩短任务内容后重试',
      )
    let path = definition.instructionFile
    if (!path) {
      const taken = new Set(
        others.filter((item) => item.id !== definition.id).map((item) => item.instructionFile),
      )
      for (const suffix of ['', ` ${shortId(definition.id)}`]) {
        const candidate = taskInstructionPath(definition.title, definition.source, suffix)
        if (taken.has(candidate)) continue
        const existing = await readInstructionFile(workspacePath, candidate).catch((error) =>
          isMissingFileError(error) ? null : undefined,
        )
        // Same text: another computer already moved this task here.
        if (existing === null || existing === instruction) {
          path = candidate
          break
        }
      }
      if (!path) throw new Error(`定时任务文件夹里已有同名文件：${definition.title}`)
    }
    if (isLocalTaskInstructionPath(path)) await this.ensureDefinitionExcluded(workspacePath)
    await this.writeInstructionFile(workspacePath, definition.id, path, instruction, {
      changed: previousInstruction !== instruction,
    })
    const next: ScheduledTaskDefinition = { ...definition, instruction, instructionFile: path }
    next.executionDigest = computeScheduledTaskExecutionDigest(toStoredDefinition(next))
    return next
  }

  private async writeInstructionFile(
    workspacePath: string,
    taskId: string,
    path: string,
    instruction: string,
    { changed }: { changed: boolean },
  ): Promise<void> {
    const filePath = join(workspacePath, path)
    const current = await readInstructionFile(workspacePath, path).catch((error) => {
      // Missing or emptied files are simply written again; anything else is not ours to replace.
      if (isMissingFileError(error) || error instanceof EmptyInstructionError) return null
      throw error
    })
    if (current === instruction) return
    if (changed && current !== null) {
      const session = await this.editorSessionState?.(filePath).catch(() => null)
      if (session?.dirty || session?.conflict)
        throw new ScheduledTaskServiceError(
          'SCHEDULED_TASK_REVISION_CONFLICT',
          `你正在编辑器里修改 ${path}，未覆盖`,
          '先保存或放弃编辑器里的修改，再保存任务',
        )
    }
    let parent = workspacePath
    for (const part of dirname(path).split('/')) {
      parent = join(parent, part)
      await mkdir(parent).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
      })
      const metadata = await lstat(parent)
      if (!metadata.isDirectory() || metadata.isSymbolicLink())
        throw new Error('定时任务文件夹不是普通目录')
    }
    await this.backupInstruction(workspacePath, taskId, current)
    await writeTextAtomically(filePath, `${instruction}\n`)
  }

  /** One previous copy per task, next to this computer's private task data. */
  private async backupInstruction(
    workspacePath: string,
    taskId: string,
    contents: string | null,
  ): Promise<void> {
    if (contents === null) return
    const directory = definitionsDirectory(workspacePath, 'local')
    await mkdir(directory, { recursive: true })
    await assertDefinitionDirectorySafe(workspacePath, directory)
    await writeTextAtomically(join(directory, `${taskId}.md.bak`), `${contents}\n`)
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
      const contents = await readInstructionFile(workspacePath, path)
      await this.backupInstruction(workspacePath, definition.id, contents)
      await unlink(join(workspacePath, path))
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
        const moved = await this.giveInstructionFile(workspacePath, definition, definitions)
        const activation =
          this.activationFile.activations[activationKey(workspaceId, definition.id)]
        const confirmed = activation?.confirmedExecutionDigest === definition.executionDigest
        await this.writeDefinition(workspacePath, moved)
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

  /**
   * Another computer (or an interrupted upgrade) moved the text into a file: this device already
   * confirmed the same task, so its enablement carries over instead of asking again.
   */
  private adoptInlineConfirmation(definition: ScheduledTaskDefinition): void {
    if (definition.source !== 'shared') return
    for (const activation of Object.values(this.activationFile.activations)) {
      if (
        activation.taskId !== definition.id ||
        activation.workspaceRef.path !== definition.workspaceRef.path ||
        !activation.enabled ||
        activation.suspensionReason !== null ||
        activation.confirmedExecutionDigest === definition.executionDigest
      )
        continue
      if (
        inlineInstructionEquivalents(definition).some(
          (instruction) =>
            computeScheduledTaskExecutionDigest({ ...definition, instruction }) ===
            activation.confirmedExecutionDigest,
        )
      ) {
        activation.confirmedExecutionDigest = definition.executionDigest
        this.activationAdopted = true
      }
    }
  }

  private async ensureDefinitionExcluded(workspacePath: string): Promise<void> {
    const dotGitPath = join(workspacePath, '.git')
    let dotGitStat
    try {
      dotGitStat = await stat(dotGitPath)
    } catch (error) {
      if (isMissingFileError(error)) return
      throw error
    }

    let gitDirectory: string
    if (dotGitStat.isDirectory()) {
      gitDirectory = await realpath(dotGitPath)
    } else if (dotGitStat.isFile()) {
      const pointer = (await readFile(dotGitPath, 'utf-8')).trim()
      const match = /^gitdir:\s*(.+)$/i.exec(pointer)
      if (!match || pointer.length > 4096) throw new Error('Git worktree 元数据无效')
      const candidate = match[1]
      gitDirectory = await realpath(
        isAbsolute(candidate) ? candidate : resolve(workspacePath, candidate),
      )
      try {
        const commonDirectory = (await readFile(join(gitDirectory, 'commondir'), 'utf-8')).trim()
        if (commonDirectory) {
          gitDirectory = await realpath(
            isAbsolute(commonDirectory) ? commonDirectory : resolve(gitDirectory, commonDirectory),
          )
        }
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
    } else {
      return
    }

    const canonicalHomePath = await realpath(this.homePath)
    if (!isPathWithin(canonicalHomePath, gitDirectory)) {
      throw new Error('Git 元数据不在用户主目录下')
    }
    const excludePath = join(gitDirectory, 'info', 'exclude')
    await mkdir(dirname(excludePath), { recursive: true })
    let current = ''
    try {
      current = await readFile(excludePath, 'utf-8')
    } catch (error) {
      if (!isMissingFileError(error)) throw error
    }
    const next = updateCclinkStudioExcludeBlock(current)
    if (next === current) return
    if (current) await copyFile(excludePath, `${excludePath}.cclink-studio.bak`)
    const tempExcludePath = `${excludePath}.${process.pid}.cclink-studio.tmp`
    await writeFile(tempExcludePath, next, 'utf-8')
    await rename(tempExcludePath, excludePath)
  }

  private async convertDefinition(
    workspacePath: string,
    definition: ScheduledTaskDefinition,
    previousSource: ScheduledTaskDefinitionSource,
    targetContents: string,
  ): Promise<void> {
    const sourcePath = join(
      definitionsDirectory(workspacePath, previousSource),
      `${definition.id}.json`,
    )
    const targetPath = join(
      definitionsDirectory(workspacePath, definition.source),
      `${definition.id}.json`,
    )
    const migrationDirectory = join(workspacePath, '.cclink-studio', 'scheduled-task-migrations')
    const journalPath = join(migrationDirectory, `${definition.id}.json`)
    const backupPath = join(migrationDirectory, `${definition.id}.source.bak`)
    await assertDefinitionPathSafe(workspacePath, previousSource, sourcePath)
    await assertDefinitionDirectorySafe(workspacePath, dirname(targetPath))
    const sourceContents = await readFile(sourcePath, 'utf-8')
    const workspaceId = await this.workspaceStateService.getLocalProjectId(workspacePath)
    if (!workspaceId) throw new Error('工作空间身份不可用')
    const journal: DefinitionMigrationJournal = {
      schemaVersion: 1,
      operationId: randomUUID(),
      workspaceId,
      taskId: definition.id,
      from: previousSource,
      to: definition.source,
      sourceRelativePath: definitionRelativePath(previousSource, `${definition.id}.json`),
      sourceBackupRelativePath: `.cclink-studio/scheduled-task-migrations/${definition.id}.source.bak`,
      targetRelativePath: definitionRelativePath(definition.source, `${definition.id}.json`),
      sourceRevision: definition.revision - 1,
      sourceFileSha256: hashContents(sourceContents),
      targetRevision: definition.revision,
      targetFileSha256: hashContents(targetContents),
      phase: 'prepared',
      createdAt: this.now(),
    }
    await mkdir(migrationDirectory, { recursive: true })
    await assertDefinitionDirectorySafe(workspacePath, migrationDirectory)
    await writeFile(backupPath, sourceContents, { encoding: 'utf-8', mode: 0o600 })
    await writeJsonAtomically(journalPath, journal)
    await mkdir(dirname(targetPath), { recursive: true })
    await writeTextAtomically(targetPath, targetContents)
    journal.phase = 'target-written'
    await writeJsonAtomically(journalPath, journal)
    await unlink(sourcePath)
    journal.phase = 'source-removed'
    await writeJsonAtomically(journalPath, journal)
    await unlink(backupPath).catch((error) => {
      if (!isMissingFileError(error)) throw error
    })
    await unlink(journalPath)
  }

  private async recoverDefinitionMigrations(
    workspacePath: string,
  ): Promise<ScheduledTaskDefinitionIssue[]> {
    const directory = join(workspacePath, '.cclink-studio', 'scheduled-task-migrations')
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if (isMissingFileError(error)) return []
      throw error
    }
    const issues: ScheduledTaskDefinitionIssue[] = []
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const journalPath = join(directory, entry.name)
      let journal: DefinitionMigrationJournal
      try {
        journal = parseDefinitionMigrationJournal(JSON.parse(await readFile(journalPath, 'utf-8')))
      } catch (error) {
        issues.push({
          relativePath: `.cclink-studio/scheduled-task-migrations/${entry.name}`,
          kind: 'migration-conflict',
          message: error instanceof Error ? error.message : '转换日志损坏',
        })
        continue
      }
      const sourcePath = join(workspacePath, journal.sourceRelativePath)
      const targetPath = join(workspacePath, journal.targetRelativePath)
      const sourceContents = await readOptionalRegularFile(sourcePath)
      const targetContents = await readOptionalRegularFile(targetPath)
      const sourceMatches =
        sourceContents !== null && hashContents(sourceContents) === journal.sourceFileSha256
      const targetMatches =
        targetContents !== null && hashContents(targetContents) === journal.targetFileSha256

      if (
        sourceContents !== null &&
        targetContents === null &&
        sourceMatches &&
        journal.phase === 'prepared'
      ) {
        await cleanupConversionTemps(targetPath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      if (sourceContents !== null && targetContents !== null && sourceMatches && targetMatches) {
        await unlink(sourcePath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      if (sourceContents === null && targetContents !== null && targetMatches) {
        await cleanupConversionTemps(targetPath)
        await this.cleanupMigrationJournal(workspacePath, journal, journalPath)
        continue
      }
      issues.push({
        taskId: journal.taskId,
        relativePath: `.cclink-studio/scheduled-task-migrations/${entry.name}`,
        kind: 'migration-conflict',
        message: '转换源或目标 hash 不匹配，已保留两份文件并禁止调度',
      })
    }
    return issues
  }

  private async cleanupMigrationJournal(
    workspacePath: string,
    journal: DefinitionMigrationJournal,
    journalPath: string,
  ): Promise<void> {
    await cleanupConversionTemps(join(workspacePath, journal.targetRelativePath))
    await unlink(join(workspacePath, journal.sourceBackupRelativePath)).catch((error) => {
      if (!isMissingFileError(error)) throw error
    })
    await unlink(journalPath)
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
      confirmedTaskRevision:
        (definition.source === 'shared' || isAffairClock(definition.id)) && enabled
          ? definition.revision
          : null,
      confirmedExecutionDigest:
        (definition.source === 'shared' || isAffairClock(definition.id)) && enabled
          ? definition.executionDigest
          : null,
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
    try {
      await mkdir(dirname(this.activationFilePath), { recursive: true })
      try {
        if ((await stat(this.activationFilePath)).isFile()) {
          await copyFile(this.activationFilePath, this.activationBackupPath)
        }
      } catch (error) {
        if (!isMissingFileError(error)) throw error
      }
      await writeFile(this.activationTempPath, `${JSON.stringify(file, null, 2)}\n`, {
        encoding: 'utf-8',
        mode: 0o600,
      })
      await rename(this.activationTempPath, this.activationFilePath)
      this.activationAdopted = false
    } catch {
      throw new ScheduledTaskServiceError(
        'SCHEDULED_TASK_WRITE_FAILED',
        '本机启用状态写入失败',
        '确认磁盘空间充足后重试',
      )
    }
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

function definitionsDirectory(
  workspacePath: string,
  source: ScheduledTaskDefinitionSource,
): string {
  return source === 'local'
    ? join(workspacePath, '.cclink-studio', 'scheduled-tasks')
    : join(workspacePath, '.cclink-studio', 'shared', 'scheduled-tasks')
}

function definitionRelativePath(source: ScheduledTaskDefinitionSource, fileName: string): string {
  return source === 'local'
    ? `.cclink-studio/scheduled-tasks/${fileName}`
    : `.cclink-studio/shared/scheduled-tasks/${fileName}`
}

function isPathWithin(rootPath: string, candidatePath: string): boolean {
  const root = resolve(rootPath)
  const candidate = resolve(candidatePath)
  return candidate === root || candidate.startsWith(`${root}${sep}`)
}

async function assertDefinitionDirectorySafe(
  workspacePath: string,
  directory: string,
): Promise<void> {
  const canonicalWorkspace = await realpath(workspacePath)
  const canonicalDirectory = await realpath(directory)
  if (!isPathWithin(canonicalWorkspace, canonicalDirectory)) {
    throw new Error('任务定义目录通过符号链接逃逸工作空间')
  }
}

async function assertDefinitionPathSafe(
  workspacePath: string,
  source: ScheduledTaskDefinitionSource,
  filePath: string,
): Promise<void> {
  const directory = definitionsDirectory(workspacePath, source)
  await assertDefinitionDirectorySafe(workspacePath, directory)
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('任务定义不是普通文件')
  const canonicalDirectory = await realpath(directory)
  const canonicalFile = await realpath(filePath)
  if (!isPathWithin(canonicalDirectory, canonicalFile)) {
    throw new Error('任务定义通过符号链接逃逸定义目录')
  }
}

function activationKey(workspaceId: string, taskId: string): string {
  return `${workspaceId}:${taskId}`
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

function parseActivationFile(value: unknown): { file: ActivationFile; migrated: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('本机启用状态不是对象')
  }
  const input = value as { schemaVersion?: unknown; activations?: unknown }
  assertExactKeys(input as Record<string, unknown>, ['schemaVersion', 'activations'])
  if (
    (input.schemaVersion !== 1 && input.schemaVersion !== 2) ||
    !input.activations ||
    typeof input.activations !== 'object'
  ) {
    throw new Error('本机启用状态版本无效')
  }
  const migrated = input.schemaVersion === 1
  const activations: Record<string, ScheduledTaskActivation> = {}
  for (const [key, raw] of Object.entries(input.activations as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('本机启用记录无效')
    }
    const rawActivation = raw as Record<string, unknown>
    assertExactKeys(rawActivation, [
      'taskId',
      'workspaceId',
      'workspaceRef',
      'enabled',
      ...(migrated
        ? []
        : [
            'confirmedTaskRevision',
            'confirmedExecutionDigest',
            'suspensionReason',
            'webSearchDigest',
          ]),
      'catchUpPolicy',
      'lastEvaluatedAt',
      'nextRunAt',
    ])
    const activation = {
      ...rawActivation,
      confirmedTaskRevision: migrated ? null : rawActivation.confirmedTaskRevision,
      confirmedExecutionDigest: migrated ? null : rawActivation.confirmedExecutionDigest,
      suspensionReason: migrated ? null : rawActivation.suspensionReason,
    } as unknown as ScheduledTaskActivation
    const workspaceRef = activation.workspaceRef as unknown as Record<string, unknown>
    const catchUpPolicy = activation.catchUpPolicy as unknown as Record<string, unknown>
    assertExactKeys(workspaceRef, ['kind', 'path'])
    assertExactKeys(catchUpPolicy, ['mode', 'windowMinutes'])
    if (
      typeof activation.workspaceId !== 'string' ||
      activation.workspaceRef?.kind !== 'local' ||
      typeof activation.workspaceRef.path !== 'string' ||
      typeof activation.enabled !== 'boolean' ||
      (activation.webSearchDigest !== undefined &&
        (typeof activation.webSearchDigest !== 'string' ||
          !/^[0-9a-f]{64}$/.test(activation.webSearchDigest))) ||
      (activation.confirmedTaskRevision !== null &&
        (typeof activation.confirmedTaskRevision !== 'number' ||
          !Number.isSafeInteger(activation.confirmedTaskRevision))) ||
      (activation.confirmedExecutionDigest !== null &&
        (typeof activation.confirmedExecutionDigest !== 'string' ||
          !/^[0-9a-f]{64}$/i.test(activation.confirmedExecutionDigest))) ||
      (activation.suspensionReason !== null &&
        activation.suspensionReason !== 'definition-changed' &&
        activation.suspensionReason !== 'definition-removed' &&
        activation.suspensionReason !== 'definition-conflict' &&
        activation.suspensionReason !== 'migration-conflict') ||
      activation.catchUpPolicy?.mode !== 'latest-within-window' ||
      activation.catchUpPolicy.windowMinutes !== 30 ||
      (activation.lastEvaluatedAt !== null &&
        (typeof activation.lastEvaluatedAt !== 'number' ||
          !Number.isSafeInteger(activation.lastEvaluatedAt))) ||
      (activation.nextRunAt !== null &&
        (typeof activation.nextRunAt !== 'number' || !Number.isSafeInteger(activation.nextRunAt)))
    ) {
      throw new Error('本机启用记录无效')
    }
    parseScheduledTaskId(activation.taskId)
    parseWorkspacePath(activation.workspaceRef.path)
    if (key !== activationKey(activation.workspaceId, activation.taskId)) {
      throw new Error('本机启用记录键无效')
    }
    activations[key] = activation
  }
  return { file: { schemaVersion: 2, activations }, migrated }
}

function shortId(id: string): string {
  return id.slice(0, 8)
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

function toStoredDefinition(definition: ScheduledTaskDefinition): StoredScheduledTaskDefinitionV2 {
  return {
    schemaVersion: 2,
    id: definition.id,
    revision: definition.revision,
    title: definition.title,
    instruction: definition.instructionFile
      ? taskInstructionPointer(definition.instructionFile)
      : definition.instruction,
    schedule: definition.schedule,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
    createdAt: definition.createdAt,
    updatedAt: definition.updatedAt,
  }
}

/** Self-contained form for moving a task to another project: the text travels inside it. */
function toBundledDefinition(definition: ScheduledTaskDefinition): StoredScheduledTaskDefinitionV2 {
  return { ...toStoredDefinition(definition), instruction: definition.instruction }
}

class EmptyInstructionError extends Error {}

const normalizeInstruction = (text: string): string =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .trim()

/** Reads a task's Markdown as an ordinary file inside the workspace, never through a link. */
async function readInstructionFile(workspacePath: string, path: string): Promise<string> {
  const filePath = join(workspacePath, path)
  const metadata = await lstat(filePath)
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('不是普通文件')
  if (metadata.size > 128 * 1024) throw new Error('超过 128 KiB')
  const directory = await realpath(dirname(filePath))
  if (directory !== join(await realpath(workspacePath), dirname(path)))
    throw new Error('通过符号链接指向了别处')
  const text = normalizeInstruction(await readFile(filePath, 'utf-8'))
  if (!text) throw new EmptyInstructionError('内容为空')
  if (text.length > MAX_INSTRUCTION_LENGTH) throw new Error(`超过 ${MAX_INSTRUCTION_LENGTH} 字`)
  return text
}

const legacyDiaryTemplatePath = (definition: ScheduledTaskDefinition): string =>
  `${dailyDraftDirectory(definition)}/模板/日记模板.md`

/**
 * Once a stored task holds the old template's text, that file no longer has any effect; its name
 * says so instead of inviting edits that would be ignored. Nothing is deleted.
 */
async function retireLegacyDiaryTemplate(
  workspacePath: string,
  definition: ScheduledTaskDefinition,
): Promise<void> {
  if (!definition.instructionFile || !isDailyDiaryDraft(definition)) return
  const path = legacyDiaryTemplatePath(definition)
  const text = await readInstructionFile(workspacePath, path).catch(() => null)
  if (text === null || splitDiaryInstruction(definition.instruction).template !== text) return
  const source = join(workspacePath, path)
  const target = join(
    dirname(source),
    `旧日记模板（已并入 ${definition.instructionFile.replaceAll('/', '-').replace(/\.md$/, '')}）.md`,
  )
  try {
    await lstat(target)
  } catch (error) {
    if (isMissingFileError(error)) await rename(source, target).catch(() => undefined)
  }
}

function toPortableStoredDefinition(
  definition: ReturnType<typeof parseStoredScheduledTaskDefinition>,
): StoredScheduledTaskDefinitionV2 {
  return {
    schemaVersion: 2,
    id: definition.id,
    revision: definition.revision,
    title: definition.title,
    instruction: definition.instruction,
    schedule: definition.schedule,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
    createdAt: definition.createdAt,
    updatedAt: definition.updatedAt,
  }
}

function hashContents(contents: string): string {
  return createHash('sha256').update(contents, 'utf8').digest('hex')
}

function containsObviousSecret(definition: StoredScheduledTaskDefinitionV2): boolean {
  const candidate = JSON.stringify({
    instruction: definition.instruction,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
  })
  return containsObviousSecretText(candidate)
}

async function writeTextAtomically(filePath: string, contents: string): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  await writeFile(tempPath, contents, 'utf-8')
  await rename(tempPath, filePath)
}

async function writeJsonAtomically(filePath: string, value: unknown): Promise<void> {
  await writeTextAtomically(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

async function readOptionalRegularFile(filePath: string): Promise<string | null> {
  try {
    const metadata = await lstat(filePath)
    if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('转换文件不是普通文件')
    return await readFile(filePath, 'utf-8')
  } catch (error) {
    if (isMissingFileError(error)) return null
    throw error
  }
}

async function cleanupConversionTemps(targetPath: string): Promise<void> {
  let entries
  try {
    entries = await readdir(dirname(targetPath), { withFileTypes: true })
  } catch (error) {
    if (isMissingFileError(error)) return
    throw error
  }
  const prefix = `${basename(targetPath)}.`
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.startsWith(prefix) || !entry.name.endsWith('.tmp')) continue
    await unlink(join(dirname(targetPath), entry.name))
  }
}

function parseDefinitionMigrationJournal(value: unknown): DefinitionMigrationJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('任务转换日志不是对象')
  }
  const journal = value as DefinitionMigrationJournal
  assertExactKeys(journal as unknown as Record<string, unknown>, [
    'schemaVersion',
    'operationId',
    'workspaceId',
    'taskId',
    'from',
    'to',
    'sourceRelativePath',
    'sourceBackupRelativePath',
    'targetRelativePath',
    'sourceRevision',
    'sourceFileSha256',
    'targetRevision',
    'targetFileSha256',
    'phase',
    'createdAt',
  ])
  parseScheduledTaskId(journal.taskId)
  const expectedSource = definitionRelativePath(journal.from, `${journal.taskId}.json`)
  const expectedTarget = definitionRelativePath(journal.to, `${journal.taskId}.json`)
  const expectedBackup = `.cclink-studio/scheduled-task-migrations/${journal.taskId}.source.bak`
  if (
    journal.schemaVersion !== 1 ||
    typeof journal.operationId !== 'string' ||
    typeof journal.workspaceId !== 'string' ||
    (journal.from !== 'local' && journal.from !== 'shared') ||
    (journal.to !== 'local' && journal.to !== 'shared') ||
    journal.from === journal.to ||
    journal.sourceRelativePath !== expectedSource ||
    journal.targetRelativePath !== expectedTarget ||
    journal.sourceBackupRelativePath !== expectedBackup ||
    typeof journal.sourceFileSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(journal.sourceFileSha256) ||
    typeof journal.targetFileSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(journal.targetFileSha256) ||
    !Number.isSafeInteger(journal.sourceRevision) ||
    !Number.isSafeInteger(journal.targetRevision) ||
    !Number.isSafeInteger(journal.createdAt) ||
    (journal.phase !== 'prepared' &&
      journal.phase !== 'target-written' &&
      journal.phase !== 'source-removed')
  ) {
    throw new Error('任务转换日志字段无效')
  }
  return journal
}

function assertExactKeys(value: Record<string, unknown>, keys: string[]): void {
  const allowed = new Set(keys)
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error('持久化记录包含未知字段')
  }
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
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
