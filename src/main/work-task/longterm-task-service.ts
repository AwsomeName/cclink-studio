import { markConflicts, scanTaskFiles } from './task-file-scan'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, posix, relative, sep } from 'node:path'
import {
  LONGTERM_FORMAT,
  appendLongtermRun,
  describeLongtermSchedule,
  isLongtermPath,
  longtermFileName,
  longtermProperties,
  newLongtermBody,
  parseLongtermFile,
  serializeLongterm,
  type LongtermDocument,
  type LongtermSchedule,
} from '../../shared/work-task/longterm-task-file'
import type {
  ScheduledTaskRun,
  ScheduledTaskSchedule,
} from '../../shared/scheduled-task/scheduled-task-types'
import { parseSaveScheduledTaskInput } from '../../shared/scheduled-task/scheduled-task-schema'
import type { FileService } from '../fs/file-service'
import type { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'

export const DEFAULT_LONGTERM_DIR = '任务/长期任务'

type Scheduled = Pick<ScheduledTaskService, 'save' | 'get' | 'runNow' | 'listRuns' | 'onChanged'>

export interface LongtermSnapshot {
  path: string
  relativePath: string
  hash: string
  document: LongtermDocument | null
  error: { line: number | null; message: string } | null
}

export interface LongtermListItem {
  path: string
  relativePath: string
  title: string
  id: string | null
  scheduledTask: string | null
  error: string | null
}

export interface CreateLongtermInput {
  root: string
  folder?: string
  title: string
  duty: string
  resources: string[]
  schedule: LongtermSchedule
  rules: string[]
  /** 创建并试运行一次：在本机启用并立即运行；否则只写文件、登记但不在本机启用。 */
  trialRun: boolean
}

export interface UpdateLongtermInput {
  expectedHash?: string
  root: string
  path: string
  duty: string
  schedule: LongtermSchedule
  rules: string[]
}

const TRIGGER_LABEL: Record<ScheduledTaskRun['trigger'], string> = {
  manual: '手动运行',
  scheduled: '定时运行',
  'catch-up': '补跑',
}
const FINISHED_LABEL: Partial<Record<ScheduledTaskRun['status'], string>> = {
  completed: '完成',
  failed: '失败',
  cancelled: '已取消',
  interrupted: '中断',
  missed: '错过',
  skipped: '跳过',
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

function stamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function isoWithOffset(date: Date): string {
  const pad = (n: number) => String(Math.abs(n)).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`
  )
}

/** Short run id written into each 运行记录 line; it is how a run is recognised as logged. */
function runTag(run: ScheduledTaskRun): string {
  return `运行 ${run.id.replace(/-/g, '').slice(0, 8)}`
}

export function longtermInstruction(document: LongtermDocument, relativeTaskPath: string): string {
  const { properties, experience } = document
  return [
    `这是 CCLink Studio 周期值守「${properties.title}」（任务文件 ${relativeTaskPath}）。`,
    `职责：${properties.duty}`,
    `只读资源：${properties.resources.map((r) => r.path).join('、')}`,
    ...(properties.rules.length ? [`规则：${properties.rules.join('；')}`] : []),
    ...(experience && !experience.startsWith('（') ? [`积累的经验：${experience}`] : []),
    '每次运行：只读检查上述资源，不修改任何文件。输出一份简短的 Markdown 报告，第一行必须是「结论：正常」或「结论：发现问题」，后面列出发现的问题和依据（写明文件路径）。',
  ].join('\n')
}

/**
 * Owner of `.longterm.md` files (ADR 0035). Scheduling, local enablement and runs belong to the
 * scheduled-task service; this service registers the file's schedule there and appends one line to
 * 运行记录 for every finished run.
 */
export class LongtermTaskService {
  private readonly listeners = new Set<(root: string) => void>()
  private readonly reconciling = new Map<string, Promise<void>>()
  private stopped = false
  private unsubscribe: (() => void) | null = null

  constructor(
    private readonly files: FileService,
    private readonly scheduled: () => Scheduled | null,
    private readonly now: () => Date = () => new Date(),
  ) {}

  // Background run records need their own notification. The IPC mutation wrapper
  // already notifies once for create/update, including a partially saved definition.
  onChanged(listener: (root: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Follow scheduled-task changes so finished runs are logged even with no view open. */
  start(): void {
    if (this.unsubscribe) return
    this.stopped = false
    const service = this.scheduled()
    if (!service) return
    const unsubscribe = service.onChanged((root) => {
      if (this.unsubscribe === unsubscribe) void this.reconcile(root)
    })
    this.unsubscribe = unsubscribe
  }

  async stop(): Promise<void> {
    this.stopped = true
    const unsubscribe = this.unsubscribe
    this.unsubscribe = null
    unsubscribe?.()
    // Finish already accepted writes before a replacement can read the same files.
    await Promise.all(this.reconciling.values())
  }

  private withRoot<T>(root: string, operation: () => Promise<T>): Promise<T> {
    return this.files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: root } }, operation)
  }

  async read(path: string, root: string): Promise<LongtermSnapshot> {
    if (!isLongtermPath(path)) throw new Error('不是长期任务文件（.longterm.md）')
    const text = await this.files.readTextDocument(path)
    const parsed = parseLongtermFile(text.content)
    return {
      path: text.path,
      relativePath: toPosix(relative(root, text.path)),
      hash: text.hash,
      document: parsed.ok ? parsed.document : null,
      error: parsed.ok ? null : parsed.error,
    }
  }

  async list(
    root: string,
    warn?: (message: string) => void,
    paths?: string[],
  ): Promise<LongtermListItem[]> {
    const found = paths ?? (await scanTaskFiles(this.files, root, isLongtermPath, warn))
    const items: LongtermListItem[] = []
    for (const path of found) {
      const snapshot = await this.read(path, root).catch(
        (error: unknown): LongtermSnapshot => ({
          path,
          relativePath: toPosix(relative(root, path)),
          hash: '',
          document: null,
          error: { line: null, message: error instanceof Error ? error.message : String(error) },
        }),
      )
      const properties = snapshot.document?.properties
      items.push({
        path: snapshot.path,
        relativePath: snapshot.relativePath,
        title: properties?.title ?? basename(path).replace(/\.longterm\.md$/i, ''),
        id: properties?.id ?? null,
        scheduledTask: properties?.scheduled_task ?? null,
        error: snapshot.error?.message ?? null,
      })
    }
    markConflicts(items, (item) => item.id)
    markConflicts(items, (item) => item.scheduledTask, '多个周期值守指向同一登记，请核对文件')
    return items
  }

  private async write(snapshot: LongtermSnapshot, document: LongtermDocument): Promise<void> {
    const result = await this.files.saveTextDocument({
      filePath: snapshot.path,
      content: serializeLongterm(document.properties, document.body),
      expectedHash: snapshot.hash,
    })
    if (result.status === 'conflict') throw new Error('任务文件已在外部变化，请刷新后再操作')
  }

  private async appendRun(path: string, root: string, text: string): Promise<void> {
    const snapshot = await this.read(path, root)
    if (!snapshot.document) return
    await this.write(snapshot, {
      ...snapshot.document,
      body: appendLongtermRun(snapshot.document.body, text),
    })
  }

  /** Writes the file, registers its schedule and, for 试运行, enables it here and runs once. */
  async create(
    input: CreateLongtermInput,
  ): Promise<{ snapshot: LongtermSnapshot; problem: string | null }> {
    const scheduled = this.scheduled()
    const folderRel = (input.folder ?? DEFAULT_LONGTERM_DIR).replace(/^\/+|\/+$/g, '')
    if (folderRel.split('/').some((part) => part === '..'))
      throw new Error('任务文件夹必须在项目内')
    const folder = folderRel ? join(input.root, ...folderRel.split('/')) : input.root
    const now = this.now()
    const properties = longtermProperties.parse({
      cclink: LONGTERM_FORMAT,
      id: randomUUID(),
      title: input.title,
      duty: input.duty,
      resources: input.resources.map((path) => ({ path, access: 'read' })),
      schedule: input.schedule,
      rules: input.rules,
      on_issue: 'notify',
      scheduled_task: null,
      created: isoWithOffset(now),
    })
    // Resources must exist: a long-term task that checks nothing would quietly pass every run.
    // Scheduled tasks always run against the whole project; the listed paths narrow attention.
    const resources: Array<{ kind: 'workspace' } | { kind: 'file' | 'directory'; path: string }> = [
      { kind: 'workspace' },
    ]
    for (const resource of properties.resources) {
      const stat = await this.files
        .stat(join(input.root, ...resource.path.split('/')))
        .catch(() => null)
      if (!stat) throw new Error(`资源「${resource.path}」不存在`)
      resources.push({
        kind: stat.type === 'directory' ? 'directory' : 'file',
        path: resource.path,
      })
    }
    await this.files.mkdir(folder)
    const base = longtermFileName(properties.title)
    let path = join(folder, base)
    for (
      let n = 2;
      await this.files.stat(path).then(
        () => true,
        () => false,
      );
      n++
    ) {
      path = join(folder, base.replace(/\.longterm\.md$/i, ` ${n}.longterm.md`))
      if (n > 999) throw new Error('同名任务太多，请换一个标题')
    }
    const body = appendLongtermRun(newLongtermBody(), `${stamp(now)} 新建`)
    const saved = await this.files.saveTextDocument({
      filePath: path,
      content: serializeLongterm(properties, body),
      expectedHash: null,
    })
    if (saved.status !== 'saved')
      throw new Error('同名任务文件刚被其他程序创建，本次没有覆盖它，请重试')
    let snapshot = await this.read(path, input.root)
    const problem = async (
      text: string,
    ): Promise<{ snapshot: LongtermSnapshot; problem: string }> => {
      await this.appendRun(path, input.root, `${stamp(this.now())} ${text}`)
      return { snapshot: await this.read(path, input.root), problem: text }
    }
    if (!scheduled) return problem('本机定时任务服务不可用，只创建了任务文件，不能定时运行')

    const relativeTaskPath = toPosix(relative(input.root, path))
    // Same checks as the scheduled-task IPC: a definition the service cannot read back must not
    // be written in the first place.
    let saveInput: ReturnType<typeof parseSaveScheduledTaskInput>
    try {
      saveInput = parseSaveScheduledTaskInput({
        workspacePath: input.root,
        title: `周期值守 · ${properties.title}`,
        instruction: longtermInstruction(snapshot.document!, relativeTaskPath),
        schedule: properties.schedule as ScheduledTaskSchedule,
        resources,
        outputPolicy: {
          directory: posix.join(folderRel || '.', '运行结果', basename(base, '.longterm.md')),
          fileNameTemplate: '{date}-{time}.md',
          mode: 'create-only',
        },
        // The definition travels with the project; running it stays a per-device decision.
        definitionSource: 'shared',
        enable: input.trialRun,
      })
    } catch (error) {
      return problem(`登记定时任务失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const saveResult = await scheduled.save(saveInput)
    if (!saveResult.success || !saveResult.task)
      return problem(`登记定时任务失败：${saveResult.error?.message ?? '未知原因'}`)
    const taskId = saveResult.task.definition.id
    await this.write(snapshot, {
      ...snapshot.document!,
      properties: { ...snapshot.document!.properties, scheduled_task: taskId },
      body: appendLongtermRun(
        snapshot.document!.body,
        `${stamp(this.now())} 已登记定时任务（${describeLongtermSchedule(properties.schedule)}）${
          input.trialRun ? '，并在本机启用' : '，本机未启用'
        }`,
      ),
    })
    snapshot = await this.read(path, input.root)
    if (input.trialRun) {
      const run = await scheduled.runNow({ workspacePath: input.root, taskId })
      if (!run.success) return problem(`试运行没有开始：${run.error?.message ?? '未知原因'}`)
    }
    return { snapshot, problem: null }
  }

  /**
   * Changes 职责、计划、规则 in the file — the definition's only owner — and re-registers the linked
   * scheduled task with the new instruction and schedule, keeping its title, resources, output
   * and this device's enablement. 定时调度 shows such a task read-only.
   */
  async update(
    input: UpdateLongtermInput,
  ): Promise<{ snapshot: LongtermSnapshot; problem: string | null }> {
    const snapshot = await this.read(input.path, input.root)
    if (!snapshot.document) throw new Error('任务文件格式有误，不能修改')
    if (input.expectedHash !== undefined && input.expectedHash !== snapshot.hash)
      throw Error('周期值守文件已变化，请重新打开后核对修改')
    const linked = (await this.list(input.root)).find((row) => row.path === snapshot.path)
    if (linked?.error) throw Error(linked.error)
    const previous = snapshot.document.properties
    const properties = longtermProperties.parse({
      ...previous,
      duty: input.duty,
      schedule: input.schedule,
      rules: input.rules,
    })
    const changed = [
      previous.duty !== properties.duty && '职责',
      JSON.stringify(previous.schedule) !== JSON.stringify(properties.schedule) && '计划',
      JSON.stringify(previous.rules) !== JSON.stringify(properties.rules) && '规则',
    ].filter(Boolean)
    if (changed.length === 0) return { snapshot, problem: null }
    const document = {
      ...snapshot.document,
      properties,
      body: appendLongtermRun(
        snapshot.document.body,
        `${stamp(this.now())} 修改了${changed.join('、')}（${describeLongtermSchedule(properties.schedule)}）`,
      ),
    }
    await this.write(snapshot, document)
    let next = await this.read(input.path, input.root)
    const problem = async (
      text: string,
    ): Promise<{ snapshot: LongtermSnapshot; problem: string }> => {
      await this.appendRun(input.path, input.root, `${stamp(this.now())} ${text}`)
      return { snapshot: await this.read(input.path, input.root), problem: text }
    }
    const taskId = properties.scheduled_task
    const scheduled = this.scheduled()
    if (!taskId) return { snapshot: next, problem: null }
    if (!scheduled) return problem('本机定时任务服务不可用，计划没有同步到定时调度')
    const current = await scheduled.get(input.root, taskId)
    if (!current.success || !current.task)
      return problem(`没有找到登记的定时任务：${current.error?.message ?? '可能已被删除'}`)
    const definition = current.task.definition
    let saveInput: ReturnType<typeof parseSaveScheduledTaskInput>
    try {
      saveInput = parseSaveScheduledTaskInput({
        workspacePath: input.root,
        taskId,
        title: definition.title,
        instruction: longtermInstruction(next.document!, next.relativePath),
        schedule: properties.schedule as ScheduledTaskSchedule,
        resources: definition.resources,
        outputPolicy: definition.outputPolicy,
        definitionSource: definition.source,
        enable: current.task.activation.enabled,
      })
    } catch (error) {
      return problem(`同步定时任务失败：${error instanceof Error ? error.message : String(error)}`)
    }
    const saved = await scheduled.save(saveInput)
    if (!saved.success) return problem(`同步定时任务失败：${saved.error?.message ?? '未知原因'}`)
    next = await this.read(input.path, input.root)
    return { snapshot: next, problem: null }
  }

  private emit(root: string): void {
    for (const listener of this.listeners) listener(root)
  }

  /** Appends one 运行记录 line per finished run that the file does not mention yet. */
  reconcile(root: string): Promise<void> {
    if (this.stopped) return Promise.resolve()
    const previous = this.reconciling.get(root) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(() => this.withRoot(root, () => this.reconcileNow(root)))
      .catch((error: unknown) => console.warn('[LongtermTask] 运行记录对账失败:', error))
      .finally(() => {
        if (this.reconciling.get(root) === next) this.reconciling.delete(root)
      })
    this.reconciling.set(root, next)
    return next
  }

  private async reconcileNow(root: string): Promise<void> {
    const scheduled = this.scheduled()
    if (!scheduled) return
    let changed = false
    for (const item of await this.list(root)) {
      if (item.error || !item.scheduledTask) continue
      const runs = await scheduled.listRuns(root, item.scheduledTask)
      if (!runs.success) continue
      const finished = runs.runs
        .filter((run) => FINISHED_LABEL[run.status])
        .sort((a, b) => (a.finishedAt ?? a.createdAt) - (b.finishedAt ?? b.createdAt))
      for (const run of finished) {
        const snapshot = await this.read(item.path, root)
        if (
          !snapshot.document ||
          snapshot.document.properties.id !== item.id ||
          snapshot.document.properties.scheduled_task !== item.scheduledTask
        )
          break
        const tag = runTag(run)
        if (snapshot.document.runs.some((line) => line.text.includes(tag))) continue
        const line = await this.describeRun(run, root, snapshot.path)
        await this.write(snapshot, {
          ...snapshot.document,
          body: appendLongtermRun(snapshot.document.body, line),
        })
        changed = true
      }
    }
    if (changed) this.emit(root)
  }

  private async describeRun(
    run: ScheduledTaskRun,
    root: string,
    taskPath: string,
  ): Promise<string> {
    const when = stamp(new Date(run.finishedAt ?? run.startedAt ?? run.createdAt))
    let conclusion = ''
    let link = ''
    if (run.artifact) {
      const absolute = join(root, ...run.artifact.relativePath.split('/'))
      const report = await this.files.readTextDocument(absolute).catch(() => null)
      const first = report?.content
        .split('\n')
        .map((line) => line.replace(/^[#>*\s-]+/, '').trim())
        .find((line) => line.startsWith('结论'))
      if (first) conclusion = ` · ${first.slice(0, 80)}`
      const target = toPosix(relative(dirname(taskPath), absolute))
      link = ` → [结果](<${target}>)`
    }
    const failure = run.error ? ` · ${run.error.message.slice(0, 80)}` : ''
    return `${when} ${TRIGGER_LABEL[run.trigger]} · ${FINISHED_LABEL[run.status]}${conclusion}${failure}${link}（${runTag(run)}）`
  }
}
