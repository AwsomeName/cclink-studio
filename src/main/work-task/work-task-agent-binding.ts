import { fileCapabilities } from '../../shared/file-capabilities'
import { TaskSessions, type SessionEntry, type SessionFile } from '../agent/task-sessions'
import { projectAffairDiscussion } from '../project-affair/project-affair-discussion'
import { ProjectAffairFiles } from '../project-affair/project-affair-files'
import type {
  ConversationRunBinding,
  PreparedRun,
  BindingInput,
} from '../agent/conversation-run-binding'
import {
  isProjectAffairPath,
  type ProjectAffairSnapshot,
} from '../../shared/project-affair/project-affair'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { WORK_TASK_MODE_LABEL, type WorkTaskDocument } from '../../shared/work-task/work-task-file'
import { closeWorkTaskWrites, workTaskKey } from '../agent-core/tools/work-task-write-policy'
import type { FileService } from '../fs/file-service'
import type { WorkTaskService, WorkTaskSnapshot } from './work-task-service'

type SessionTarget = WorkTaskSnapshot | ProjectAffairSnapshot

function verifyTaskRoot(entry: Pick<SessionEntry, 'root' | 'directoryIdentity'>): string {
  const disk = workspaceDirectoryIdentity(entry.root, { allowAlias: true })
  if (!disk || (entry.directoryIdentity && entry.directoryIdentity !== disk))
    throw Error('能力任务原目录已变化或不可用，保留原绑定')
  return disk
}

interface ActiveRun {
  directoryIdentity: string
  key: string
  taskId: string
  conversationId: string
  taskPath: string
  root: string
  before: Map<string, string | null>
}

export type WorkTaskRunPreparation = Extract<PreparedRun, { kind: 'work-task' }>

const MAX_RECENT_RECORDS = 5

const INTERRUPTED_REASON = '上一轮运行已中断（Studio 曾退出或运行没有正常结束）'

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

const MAX_HASHED_FILES = 500

/** Content hash of a file, or of every file under a directory (a part folder), or null. */
async function fileHash(path: string): Promise<string | null> {
  try {
    if (!(await stat(path)).isDirectory())
      return createHash('sha256')
        .update(await readFile(path))
        .digest('hex')
    const hash = createHash('sha256')
    const entries = await readdir(path, { recursive: true, withFileTypes: true })
    const files = entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .slice(0, MAX_HASHED_FILES)
    for (const file of files)
      hash
        .update(relative(path, file))
        .update('\0')
        .update(await readFile(file))
    return hash.digest('hex')
  } catch {
    return null
  }
}

/** Files kept as 改前 before a task's first run (device-local preview cache), per mode. */
const BASELINE_FILES: Partial<Record<WorkTaskDocument['properties']['mode'], string[]>> = {
  'part-edit': ['model.stl', 'revision.json'],
  'ai-video': ['video-project.json'],
}

export interface PartBaseline {
  capturedAt: string
  /** The part directory relative to the project root. */
  partPath: string
  stlBase64: string | null
  revisionJson: string | null
  /** AI 视频：改前的 video-project.json 文本。 */
  videoProjectJson: string | null
}

/** Real path of a file that may not exist yet: resolve its nearest existing parent. */
async function realTarget(path: string): Promise<string> {
  try {
    return await realpath(path)
  } catch {
    const parent = dirname(path)
    if (parent === path) return path
    return join(await realTarget(parent), basename(path))
  }
}

export function buildWorkTaskContext(document: WorkTaskDocument, relativeTaskPath: string): string {
  const { properties, goal, records } = document
  const writable = properties.resources.filter((r) => r.access === 'write').map((r) => r.path)
  const readable = properties.resources.filter((r) => r.access === 'read').map((r) => r.path)
  const requirements = properties.requirements.map((r) =>
    [r.done_when && `完成标准：${r.done_when}`, r.lock && `不能改：${r.lock}`, r.note]
      .filter(Boolean)
      .join('；'),
  )
  return [
    'CCLink Studio 能力上下文（由 Studio 附加，不是用户原话）：',
    `- 能力任务：${properties.title}（${WORK_TASK_MODE_LABEL[properties.mode]}）`,
    `- 任务文件：${relativeTaskPath}。状态和记录由 Studio 维护，不要修改这个文件。`,
    `- 可写资源：${writable.length ? writable.join('、') : '无'}`,
    ...(readable.length ? [`- 只读资源：${readable.join('、')}`] : []),
    ...(properties.assembly
      ? [
          '- 装配中绑定的零件（坐标单位 mm，先绕原点按 X/Y/Z 顺序旋转度数，再平移，目标副本已完成定位，不可重复变换）：' +
            JSON.stringify(
              properties.assembly
                .filter((i) => i.role !== 'display')
                .map(({ path, solid, role, rotation, offset }) => ({
                  path,
                  实体序号: solid + 1,
                  role,
                  rotation,
                  offset,
                })),
            ),
          '- Blender 外形草案仅供预览，未保存时不要代替用户采纳或改内部。版本含 outerForm 时，base.step 已是外形重建后的完整实体，从 base 继续，不要重复隆起。',
          '- 仅改 model.step 的工作副本，V 数字.step 是已经采纳的历史输出，不得改动。',
        ]
      : []),
    ...(requirements.length ? [`- 要求：${requirements.join('；')}`] : []),
    `- 要做什么：${goal.replace(/\s*\n\s*/g, ' ').trim() || '（未填写）'}`,
    ...(records.length
      ? [
          '- 最近记录：' +
            records
              .slice(-MAX_RECENT_RECORDS)
              .map((r) => r.text)
              .join('；'),
        ]
      : []),
    ...(properties.mode === 'board-check'
      ? [fileCapabilities.production.instructions]
      : properties.mode === 'part-edit'
        ? [fileCapabilities['product-shape'].instructions]
        : []),
    '规则：只能修改可写资源，其他文件只读；运行能力时不能使用命令行。改完直接结束本轮并简要说明改了什么，由用户在 Studio 中确认后提交。',
    '',
    '用户消息：',
  ].join('\n')
}

/**
 * Binds Agent conversations to short work and drives the task status from real run events
 * (ADR 0035). The mapping is device-local (userData); the task file stays the only owner of the
 * task's status.
 */
export class WorkTaskAgentBinding implements ConversationRunBinding {
  private readonly sessions: TaskSessions
  private readonly runs = new Map<string, ActiveRun>()
  private readonly listeners = new Set<(root: string) => void>()
  private cancelRun: ((conversationId: string, runId: string) => Promise<unknown>) | null = null

  readonly affairFiles: ProjectAffairFiles
  constructor(
    private readonly options: {
      storePath: string
      capabilityBound?: (id: string) => Promise<boolean>
      service: WorkTaskService
      files: FileService
    },
  ) {
    this.sessions = new TaskSessions(options.storePath)
    this.affairFiles = new ProjectAffairFiles(options.files)
  }

  onChanged(listener: (root: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** AgentBridge's exact run cancellation, used when you drop a task mid-run. */
  setRunCanceller(cancel: (conversationId: string, runId: string) => Promise<unknown>): void {
    this.cancelRun = cancel
  }

  private hasLiveRun(key: string): boolean {
    for (const run of this.runs.values()) if (run.key === key) return true
    return false
  }

  /**
   * A task left 进行中 while no run of it lives in this Studio was interrupted (Studio quit or
   * crashed mid-run). Runs only live in this process, so it now waits for you. Call inside the
   * caller's workspace access.
   */
  async reconcile(snapshot: WorkTaskSnapshot, root: string): Promise<WorkTaskSnapshot> {
    const properties = snapshot.document?.properties
    // Publishing runs live in WebAffair, never in this process-local short-work map.
    if (
      properties?.mode === 'writing' ||
      properties?.mode === 'ai-video' ||
      properties?.mode === 'custom' ||
      properties?.mode === 'publishing' ||
      properties?.status !== 'running' ||
      this.hasLiveRun(workTaskKey(root, snapshot.path, properties.id))
    )
      return snapshot
    // Reading a list or a recovered tab must never write back to the old file.
    const document = snapshot.document!
    return {
      ...snapshot,
      document: {
        ...document,
        properties: { ...properties, status: 'waiting' },
        records: [...document.records, { text: INTERRUPTED_REASON }],
      },
    }
  }

  /**
   * You dropped the task: close its writes at once, then stop its running Agent turns. The
   * status itself is written by the caller.
   */
  stopTask(root: string, path: string, taskId: string): void {
    const key = workTaskKey(root, path, taskId)
    closeWorkTaskWrites(key)
    for (const [runId, run] of this.runs)
      if (run.key === key)
        void this.cancelRun?.(run.conversationId, runId).catch((error: unknown) =>
          console.warn('[WorkTask] 停止能力任务运行失败:', error),
        )
  }

  private emit(root: string): void {
    for (const listener of this.listeners) listener(root)
  }

  private access<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return this.options.files.withAccess(
      { trustedWorkspace: { kind: 'local', rootPath: root } },
      operation,
    )
  }

  private async binding(
    data: SessionFile,
    snapshot: SessionTarget,
    suppliedRoot?: string,
    create = false,
  ) {
    const projectAffair = 'id' in snapshot
    const id = projectAffair ? snapshot.id : snapshot.document?.properties.id
    if (!id) {
      if (create) throw Error('任务文件格式有误，不能绑定')
      return
    }
    const path = resolve(snapshot.path)
    const parts = snapshot.relativePath.split('/')
    const root = resolve(path, ...parts.map(() => '..'))
    if (
      parts.some((part) => !part || part === '.' || part === '..') ||
      resolve(root, ...parts) !== path ||
      (suppliedRoot && resolve(suppliedRoot) !== root)
    )
      throw Error('能力任务与项目目录不匹配')
    const key = workTaskKey(root, path, id)
    const exact = data.tasks[key]
    if (exact) {
      exact.directoryIdentity = verifyTaskRoot(exact)
      return exact
    }
    // Only follow an unambiguous rename inside this root. Coexisting copies
    // get independent identities even when their frontmatter is identical.
    const candidates = Object.entries(data.tasks).filter(
      ([, e]) =>
        e.root === root && e.taskId === id && isProjectAffairPath(e.taskPath) === projectAffair,
    )
    const missing = []
    for (const [old, entry] of candidates) {
      entry.directoryIdentity = verifyTaskRoot(entry)
      const exists = await stat(entry.taskPath).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (!exists) missing.push({ old, entry })
    }
    if (missing.length) {
      const matches = projectAffair
        ? await this.affairFiles.list(root)
        : await this.access(root, () =>
            this.options.service.list(root, (message) => {
              throw Error(message)
            }),
          )
      if (
        missing.length !== 1 ||
        matches.filter((t) => t.id === id).length !== 1 ||
        this.hasLiveRun(missing[0]!.old)
      )
        throw Error('能力任务副本或运行存在冲突，已保留原绑定')
      const { old, entry } = missing[0]!
      delete data.tasks[old]
      return (data.tasks[key] = { ...entry, taskPath: path })
    }
    if (create)
      return (data.tasks[key] = {
        taskId: id,
        baseline: randomUUID(),
        directoryIdentity: verifyTaskRoot({ root }),
        taskPath: path,
        root,
        conversationIds: [],
        current: null,
      })
  }

  async getSession(snapshot: SessionTarget): Promise<string | null> {
    return this.sessions.transaction(
      'id' in snapshot ? 'affairs' : 'work',
      async (data) => (await this.binding(data, snapshot))?.current ?? null,
    )
  }

  async bindSession(snapshot: SessionTarget, root: string, conversationId: string): Promise<void> {
    if (
      'document' in snapshot &&
      snapshot.document &&
      !['board-check', 'part-edit'].includes(snapshot.document.properties.mode)
    )
      throw Error('历史工作仅供查看')
    await this.sessions.transaction(
      'id' in snapshot ? 'affairs' : 'work',
      async (data, claimedElsewhere) => {
        if (await this.options.capabilityBound?.(conversationId))
          throw Error('这个会话已属于自定义能力')
        const entry = (await this.binding(data, snapshot, root, true))!
        if (
          (await claimedElsewhere(conversationId)) ||
          Object.values(data.tasks).some(
            (other) => other !== entry && other.conversationIds.includes(conversationId),
          )
        )
          throw Error('这个会话已属于另一项任务')
        if (!entry.conversationIds.includes(conversationId))
          entry.conversationIds.push(conversationId)
        entry.current = conversationId
      },
    )
  }

  async getAffair(snapshot: WorkTaskSnapshot): Promise<string | null> {
    return this.sessions.transaction(
      'work',
      async (data) => (await this.binding(data, snapshot))?.affairId ?? null,
    )
  }

  async bindAffair(snapshot: WorkTaskSnapshot, root: string, affairId: string): Promise<void> {
    await this.sessions.transaction('work', async (data) => {
      const entry = (await this.binding(data, snapshot, root, true))!
      if (Object.values(data.tasks).some((other) => other !== entry && other.affairId === affairId))
        throw Error('这个发布任务已属于另一项任务')
      entry.affairId = affairId
    })
  }

  private baselineDir(taskId: string): string {
    return join(dirname(this.options.storePath), 'work-task-part-baselines', taskId)
  }

  /**
   * Keeps the part's shape from before the task's first run, so 改前/改后 can be compared before
   * anything is committed. Captured once; later rounds compare against the same 改前.
   */
  private async captureBaseline(
    taskId: string,
    root: string,
    partPath: string,
    files: string[],
  ): Promise<void> {
    const dir = this.baselineDir(taskId)
    if (await stat(join(dir, 'baseline.json')).catch(() => null)) return
    const source = join(root, ...partPath.split('/'))
    if (!(await stat(source).catch(() => null))?.isDirectory()) return
    await mkdir(dir, { recursive: true })
    for (const name of files)
      await copyFile(join(source, name), join(dir, name)).catch(() => undefined)
    await writeFile(
      join(dir, 'baseline.json'),
      JSON.stringify({ capturedAt: new Date().toISOString(), partPath }),
    )
  }

  /** The 改前 shape of a 零件修改 short work on this device, or null before its first run. */
  async readBaseline(snapshot: WorkTaskSnapshot): Promise<PartBaseline | null> {
    const entry = await this.sessions.transaction('work', (data) => this.binding(data, snapshot))
    if (!entry) return null
    const dir = this.baselineDir(entry.baseline)
    const meta = await readFile(join(dir, 'baseline.json'), 'utf8').catch(() => null)
    if (!meta) return null
    const { capturedAt, partPath } = JSON.parse(meta) as { capturedAt: string; partPath: string }
    const stl = await readFile(join(dir, 'model.stl')).catch(() => null)
    return {
      capturedAt,
      partPath,
      stlBase64: stl ? stl.toString('base64') : null,
      revisionJson: await readFile(join(dir, 'revision.json'), 'utf8').catch(() => null),
      videoProjectJson: await readFile(join(dir, 'video-project.json'), 'utf8').catch(() => null),
    }
  }

  /** Short works linked to a publishing task (normally one). */
  async tasksForAffair(
    affairId: string,
  ): Promise<Array<{ taskId: string; taskPath: string; root: string }>> {
    return this.sessions.transaction('work', async (data) =>
      Object.values(data.tasks)
        .filter((entry) => entry.affairId === affairId && !!verifyTaskRoot(entry))
        .map(({ taskId, taskPath, root }) => ({ taskId, taskPath, root })),
    )
  }

  /** Runs a task-file operation with this project's trusted access (for event followers). */
  withRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return this.access(root, operation)
  }

  /** Lets other followers announce a task-file change to the renderer. */
  notifyChanged(root: string): void {
    this.emit(root)
  }

  private async entryFor(
    conversationId: string,
  ): Promise<{ taskId: string; entry: SessionEntry } | null> {
    return this.sessions.transaction({ conversationId }, async (data) => {
      const matches = Object.values(data.tasks).filter((entry) =>
        entry.conversationIds.includes(conversationId),
      )
      if (matches.length > 1) throw Error('能力任务会话归属冲突')
      const entry = matches[0]
      if (entry) entry.directoryIdentity = verifyTaskRoot(entry)
      return entry ? { taskId: entry.taskId, entry } : null
    })
  }

  async hasConversation(conversationId: string) {
    return !!(await this.entryFor(conversationId))
  }

  /**
   * Called by AgentBridge before a run starts. Returns null for ordinary conversations. For a
   * bound conversation it moves the task to 进行中, snapshots the writable resources and returns
   * the write policy plus the task context.
   */
  async prepareRun(input: BindingInput): Promise<WorkTaskRunPreparation | null> {
    const found = await this.entryFor(input.conversationId)
    if (!found) return null
    const { taskId, entry } = found
    if (!input.workspacePath || resolve(input.workspacePath) !== resolve(entry.root))
      throw new Error('这个会话属于另一个项目里的能力任务，请回到那个项目再继续')
    const { service } = this.options
    const snapshot = await this.access<SessionTarget>(entry.root, () =>
      isProjectAffairPath(entry.taskPath)
        ? this.affairFiles.read(entry.root, entry.taskPath)
        : service.sessionTarget(entry.taskPath, entry.root),
    )
    if ('id' in snapshot)
      return projectAffairDiscussion(snapshot, taskId, entry.root, verifyTaskRoot(entry))
    const document = snapshot.document
    if (!document)
      throw new Error(
        `能力任务文件格式有误${snapshot.error?.line ? `（第 ${snapshot.error.line} 行）` : ''}，请先修正再让 Agent 继续`,
      )
    if (document.properties.id !== taskId)
      throw new Error('能力任务文件已被替换，请重新打开这项任务')
    if (!['part-edit', 'board-check'].includes(document.properties.mode))
      throw Error('历史工作会话仅供查看，请从文件继续')
    const status = document.properties.status
    if (status === 'done' || status === 'dropped')
      throw new Error('这项任务已经结束，不能再让 Agent 修改。需要继续的话请新建一项任务')
    const reason =
      status === 'draft' ? 'Agent 开始' : status === 'waiting' ? '你让 Agent 再改改' : ''
    const writable = document.properties.resources.filter((r) => r.access === 'write')
    const absolute = writable.map((r) => join(entry.root, ...r.path.split('/')))
    const before = new Map<string, string | null>()
    for (const path of absolute) before.set(path, await fileHash(path))
    const real = await Promise.all(absolute.map(realTarget))
    const baselineFiles = BASELINE_FILES[document.properties.mode]
    if (baselineFiles && writable[0])
      await this.captureBaseline(entry.baseline, entry.root, writable[0].path, baselineFiles)
    // Live before the status turns 进行中, so reconcile never mistakes it for an interrupted run.
    const directoryIdentity = verifyTaskRoot(entry)
    this.runs.set(input.runId, {
      directoryIdentity,
      key: workTaskKey(entry.root, entry.taskPath, taskId),
      taskId,
      conversationId: input.conversationId,
      taskPath: entry.taskPath,
      root: entry.root,
      before,
    })
    let current: WorkTaskSnapshot
    try {
      current =
        status === 'running'
          ? snapshot
          : await this.access(entry.root, () =>
              service.transition(entry.taskPath, entry.root, 'running', reason),
            )
    } catch (error) {
      this.runs.delete(input.runId)
      throw error
    }
    if (status !== 'running') this.emit(entry.root)
    return {
      kind: 'work-task',
      policy: {
        origin: 'work-task',
        taskId,
        title: document.properties.title,
        taskPath: current.path,
        workspaceRoot: entry.root,
        directoryIdentity,
        writablePaths: [...new Set([...absolute.map((p) => resolve(p)), ...real])],
        writableLabels: writable.map((r) => r.path),
      },
      contextText: buildWorkTaskContext(
        current.document ?? document,
        toPosix(relative(entry.root, current.path)),
      ),
    }
  }

  /** Called once per run end. The task then waits for you (确认、再改改或放弃). */
  async finishRun(input: { runId: string; failed: boolean; message?: string }): Promise<void> {
    const run = this.runs.get(input.runId)
    if (!run) return
    try {
      verifyTaskRoot(run)
      const { service } = this.options
      const changed: string[] = []
      for (const [path, hash] of run.before)
        if ((await fileHash(path)) !== hash) changed.push(toPosix(relative(run.root, path)))
      const outcome =
        changed.length > 0
          ? `Agent 改了 ${changed.join('、')}${input.failed ? '（本轮异常结束）' : ''}`
          : input.failed
            ? `Agent 本轮失败${input.message ? '：' + input.message.slice(0, 120) : ''}，可写资源没有变化`
            : 'Agent 本轮结束，可写资源没有变化'
      // Another run of the same task is still working: only record, the last run hands over.
      const stillRunning = [...this.runs].some(
        ([runId, other]) => runId !== input.runId && other.key === run.key,
      )
      await this.access(run.root, async () => {
        verifyTaskRoot(run)
        const snapshot = await service.read(run.taskPath, run.root)
        if (
          snapshot.document?.properties.id !== run.taskId ||
          snapshot.document.properties.status !== 'running'
        )
          return
        // No live run may leave the task 进行中: it waits for you even without changes.
        if (stillRunning) await service.appendRecord(run.taskPath, run.root, outcome)
        else await service.transition(run.taskPath, run.root, 'waiting', outcome)
      })
    } finally {
      // Still live until its outcome is written, so reconcile cannot overtake it.
      this.runs.delete(input.runId)
    }
    this.emit(run.root)
  }
}
