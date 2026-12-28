import { ProjectAffairFiles } from './project-affair-files'
import { isProjectAffairPath } from '../../shared/work-task/project-affair'
import {
  customReview,
  freshReview,
  missing,
  reviewReport,
  type Review,
} from '../../shared/work-task/custom-review'
import type { ReviewAction } from '../../shared/ipc/work-task'
import { markConflicts, scanTaskFiles } from './task-file-scan'
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, relative, sep } from 'node:path'
import {
  WORK_TASK_FORMAT,
  WORK_TASK_STATUS_LABEL,
  appendWorkTaskRecord,
  canTransitionWorkTask,
  isWorkTaskPath,
  newWorkTaskBody,
  parseWorkTaskFile,
  replaceWorkTaskGoal,
  serializeWorkTask,
  workTaskFileName,
  workTaskProperties,
  type WorkTaskDocument,
  type WorkTaskMode,
  type WorkTaskParseError,
  type WorkTaskProperties,
  type WorkTaskStatus,
} from '../../shared/work-task/work-task-file'
import type { FileService } from '../fs/file-service'

export const DEFAULT_WORK_TASK_DIR = '任务/短工作'

export interface WorkTaskSnapshot {
  /** Absolute path of the .work.md file. */
  path: string
  /** Path relative to the project root, POSIX separators. */
  relativePath: string
  /** sha256 of the file text; pass it back to detect outside edits. */
  hash: string
  document: WorkTaskDocument | null
  error: WorkTaskParseError | null
}

export interface WorkTaskListItem {
  path: string
  relativePath: string
  title: string
  status: WorkTaskStatus | null
  customMode?: { id: string; version: number; name: string; picked: number }
  mode: WorkTaskMode | null
  id: string | null
  error: string | null
}

export interface CreateWorkTaskInput {
  root: string
  /** Project-relative folder; defaults to 任务/短工作. */
  folder?: string
  title: string
  goal: string
  mode: WorkTaskMode
  resources: WorkTaskProperties['resources']
  custom?: Review
  assembly?: WorkTaskProperties['assembly']
  requirements?: WorkTaskProperties['requirements']
  onFinish?: WorkTaskProperties['on_finish']
}

export class WorkTaskConflictError extends Error {
  constructor() {
    super('任务文件已在外部变化，请刷新后再操作')
  }
}

function toPosix(path: string): string {
  return path.split(sep).join('/')
}

function timestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Local ISO time with offset, e.g. 2026-11-30T16:20:00+08:00. */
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

/**
 * Task documents (ADR 0035, 0097) are re-read from disk for each operation.
 * Project affairs use the same workspace access and session binding as short work.
 */
export class WorkTaskService {
  readonly affairs: ProjectAffairFiles
  async sessionTarget(path: string, root: string) {
    return isProjectAffairPath(path) ? this.affairs.read(root, path) : this.read(path, root)
  }
  constructor(
    private readonly files: FileService,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.affairs = new ProjectAffairFiles(files, now)
  }

  async read(path: string, root: string): Promise<WorkTaskSnapshot> {
    if (!isWorkTaskPath(path)) throw new Error('不是能力任务文件（.work.md）')
    const text = await this.files.readTextDocument(path)
    const parsed = parseWorkTaskFile(text.content)
    return {
      path: text.path,
      relativePath: toPosix(relative(root, text.path)),
      hash: text.hash,
      document: parsed.ok ? parsed.document : null,
      error: parsed.ok ? null : parsed.error,
    }
  }

  /** Every .work.md under the project, bounded and skipping build/VCS folders. */
  async list(
    root: string,
    warn?: (message: string) => void,
    paths?: string[],
  ): Promise<WorkTaskListItem[]> {
    const found = paths ?? (await scanTaskFiles(this.files, root, isWorkTaskPath, warn))
    const items: WorkTaskListItem[] = []
    for (const path of found) {
      const snapshot = await this.read(path, root).catch((error: unknown) => ({
        path,
        relativePath: toPosix(relative(root, path)),
        hash: '',
        document: null,
        error: { line: null, message: error instanceof Error ? error.message : String(error) },
      }))
      const properties = snapshot.document?.properties
      items.push({
        path: snapshot.path,
        relativePath: snapshot.relativePath,
        title: properties?.title ?? basename(path).replace(/\.work\.md$/i, ''),
        status: properties?.status ?? null,
        ...(properties?.custom
          ? {
              customMode: {
                id: properties.custom.input.mode.id,
                version: properties.custom.input.mode.version,
                name: properties.custom.input.mode.rules.name,
                picked: properties.custom.progress.items.filter((x) => x.picked).length,
              },
            }
          : {}),
        mode: properties?.mode ?? null,
        id: properties?.id ?? null,
        error: snapshot.error?.message ?? null,
      })
    }
    markConflicts(items, (item) => item.id)
    return items
  }

  private async save(path: string, content: string, expectedHash: string): Promise<void> {
    const result = await this.files.saveTextDocument({ filePath: path, content, expectedHash })
    if (result.status === 'conflict') throw new WorkTaskConflictError()
  }

  private async load(
    path: string,
    root: string,
    expectedHash?: string,
  ): Promise<WorkTaskSnapshot & { document: WorkTaskDocument }> {
    const snapshot = await this.read(path, root)
    if (expectedHash !== undefined && snapshot.hash !== expectedHash)
      throw new WorkTaskConflictError()
    if (!snapshot.document)
      throw new Error(
        `任务文件格式有误${snapshot.error?.line ? `（第 ${snapshot.error.line} 行）` : ''}：` +
          (snapshot.error?.message ?? '无法读取') +
          '。请先修正，Studio 不会覆盖它。',
      )
    return snapshot as WorkTaskSnapshot & { document: WorkTaskDocument }
  }

  async create(input: CreateWorkTaskInput): Promise<WorkTaskSnapshot> {
    if (input.mode === 'publishing') throw Error('已停止新建文章发布短工作')
    const folderRel = (input.folder ?? DEFAULT_WORK_TASK_DIR).replace(/^\/+|\/+$/g, '')
    if (folderRel.split('/').some((part) => part === '..'))
      throw new Error('任务文件夹必须在项目内')
    const folder = folderRel ? join(input.root, ...folderRel.split('/')) : input.root
    const now = this.now()
    const properties = workTaskProperties.parse({
      cclink: WORK_TASK_FORMAT,
      id: randomUUID(),
      title: input.title,
      status: 'draft',
      mode: input.mode,
      resources: input.resources,
      assembly: input.assembly,
      custom: input.custom,
      requirements: input.requirements ?? [],
      on_finish: input.onFinish ?? 'confirm-then-commit',
      created: isoWithOffset(now),
    } satisfies Record<string, unknown>)
    const body = appendWorkTaskRecord(newWorkTaskBody(input.goal), `${timestamp(now)} 新建`)
    await this.files.mkdir(folder)
    const base = workTaskFileName(properties.title)
    let path = join(folder, base)
    for (let n = 2; await this.exists(path); n++) {
      path = join(folder, base.replace(/\.work\.md$/i, ` ${n}.work.md`))
      if (n > 999) throw new Error('同名任务太多，请换一个标题')
    }
    const result = await this.files.saveTextDocument({
      filePath: path,
      content: serializeWorkTask(properties, body),
      expectedHash: null,
    })
    if (result.status !== 'saved')
      throw new Error('同名任务文件刚被其他程序创建，本次没有覆盖它，请重试')
    return this.read(path, input.root)
  }

  private async exists(path: string): Promise<boolean> {
    try {
      await this.files.stat(path)
      return true
    } catch {
      return false
    }
  }

  /** Changes editable properties. Status is never edited here; use transition(). */
  async updateProperties(
    path: string,
    root: string,
    expectedHash: string,
    patch: Partial<
      Pick<WorkTaskProperties, 'title' | 'mode' | 'resources' | 'requirements' | 'on_finish'>
    >,
  ): Promise<WorkTaskSnapshot> {
    const current = await this.load(path, root, expectedHash)
    if (current.document.properties.custom) throw Error('自定义能力已固定输入和规则')
    if (patch.mode === 'publishing' && current.document.properties.mode !== 'publishing')
      throw Error('已停止新建文章发布短工作')
    if (current.document.properties.assembly && (patch.resources || patch.mode))
      throw Error('已绑定装配，修改资源请新建工作')
    const next = workTaskProperties.parse({ ...current.document.properties, ...patch })
    await this.save(path, serializeWorkTask(next, current.document.body), current.hash)
    return this.read(path, root)
  }

  async updateGoal(
    path: string,
    root: string,
    expectedHash: string,
    goal: string,
  ): Promise<WorkTaskSnapshot> {
    const current = await this.load(path, root, expectedHash)
    if (current.document.properties.custom) throw Error('请在自定义能力中核对本次要求')
    const body = replaceWorkTaskGoal(current.document.body, goal)
    await this.save(path, serializeWorkTask(current.document.properties, body), current.hash)
    return this.read(path, root)
  }

  /** A manual CAD operation can finish without an Agent run. Commit its real
   * start, the wait for work completion and the version in a single file CAS. */
  async adoptManualStep(path: string, root: string, expectedHash: string, record: string) {
    const current = await this.load(path, root, expectedHash)
    const props = current.document.properties
    if (
      !props.assembly ||
      !canTransitionWorkTask(props.status, 'running') ||
      !canTransitionWorkTask('running', 'waiting')
    )
      throw Error('当前工作不能保存外形')
    const stamp = timestamp(this.now())
    let body = appendWorkTaskRecord(
      current.document.body,
      stamp + ' 进行中 · 已完成 CAD 重建并回读 STEP',
    )
    body = appendWorkTaskRecord(body, stamp + ' 等你确认 · ' + record)
    await this.save(path, serializeWorkTask({ ...props, status: 'waiting' }, body), current.hash)
  }

  async review(root: string, action: ReviewAction) {
    if (root !== action.root) throw Error('项目已切换，请重新打开工作')
    if (action.kind === 'create') {
      const { input } = action
      return this.create({
        root,
        title: action.title,
        goal: input.mode.rules.output,
        mode: 'custom',
        custom: freshReview(input),
        resources: [],
      })
    }
    const current = await this.load(action.path, root, action.expectedHash)
    const props = current.document.properties
    if (!props.custom || props.status !== 'draft') throw Error('该工作不可编辑')
    const custom = customReview.parse({ input: props.custom.input, progress: action.progress })
    await this.save(
      current.path,
      serializeWorkTask({ ...props, custom }, current.document.body),
      current.hash,
    )
    return this.read(current.path, root)
  }

  /** Like manual CAD adoption, review, user confirmation and the report share one file CAS. */
  async confirmReview(path: string, root: string, hash: string) {
    const current = await this.load(path, root, hash)
    const props = current.document.properties
    if (!props.custom || props.status !== 'draft') throw Error('请重新打开工作核对')
    const error = missing(props.custom)
    if (error) throw Error(error)
    const now = this.now()
    let body = current.document.body
    for (const event of [
      '进行中 · 已核对资料和必填项',
      '等你确认 · 已生成成果',
      '已完成 · 用户确认成果',
    ]) {
      body = appendWorkTaskRecord(body, timestamp(now) + ' ' + event)
    }
    body += '\n## 成果\n\n' + reviewReport(props.title, props.custom) + '\n'
    await this.save(
      path,
      serializeWorkTask({ ...props, status: 'done', finished: isoWithOffset(now) }, body),
      current.hash,
    )
    return this.read(path, root)
  }

  async appendRecord(
    path: string,
    root: string,
    text: string,
    expectedHash?: string,
  ): Promise<WorkTaskSnapshot> {
    const current = await this.load(path, root, expectedHash)
    const body = appendWorkTaskRecord(current.document.body, `${timestamp(this.now())} ${text}`)
    await this.save(path, serializeWorkTask(current.document.properties, body), current.hash)
    return this.read(path, root)
  }

  /**
   * Moves the status forward and records why. Callers pass the real event that caused it
   * (a run started, a check passed, the user confirmed); illegal moves are refused.
   */
  async transition(
    path: string,
    root: string,
    to: WorkTaskStatus,
    reason: string,
  ): Promise<WorkTaskSnapshot> {
    const current = await this.load(path, root)
    const from = current.document.properties.status
    if (from === to) return current
    if (!canTransitionWorkTask(from, to))
      throw new Error(
        `不能从「${WORK_TASK_STATUS_LABEL[from]}」变成「${WORK_TASK_STATUS_LABEL[to]}」`,
      )
    const now = this.now()
    const properties: WorkTaskProperties = {
      ...current.document.properties,
      status: to,
      ...(to === 'done' || to === 'dropped' ? { finished: isoWithOffset(now) } : {}),
    }
    const body = appendWorkTaskRecord(
      current.document.body,
      `${timestamp(now)} ${WORK_TASK_STATUS_LABEL[to]}${reason ? ' · ' + reason : ''}`,
    )
    await this.save(path, serializeWorkTask(properties, body), current.hash)
    return this.read(path, root)
  }

  /** Absolute paths the task may write: its write resources plus the task file itself. */
  writablePaths(snapshot: WorkTaskSnapshot, root: string): string[] {
    const resources = snapshot.document?.properties.resources ?? []
    return [
      snapshot.path,
      ...resources.filter((r) => r.access === 'write').map((r) => join(root, ...r.path.split('/'))),
    ]
  }

  folderOf(snapshot: WorkTaskSnapshot): string {
    return dirname(snapshot.path)
  }
}
