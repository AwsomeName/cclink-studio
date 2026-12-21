import { createHash, randomUUID } from 'node:crypto'
import {
  lstat,
  readFile,
  realpath,
  readdir,
  rename,
  unlink,
  mkdir,
  writeFile,
  link,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import {
  nextReminder,
  parseReminder,
  parseTrigger,
  reminderFolder,
  reminderLimit,
  reminderSuffix,
  type ReminderCommand,
  type ReminderEvent,
  type ReminderView,
  type ReminderReply,
} from '../../shared/scheduled-task/reminder'
import type { ScheduledTaskRun } from '../../shared/scheduled-task/scheduled-task-types'
import type { StudioNotifications } from './studio-notifications'

const record = z.object({
  scope: z.string().nullable(),
  projectId: z.string().nullable(),
  file: z.string(),
  id: z.string(),
  revision: z.string(),
  enabled: z.boolean(),
  taskId: z.string().optional(),
  conversation: z.string().optional(),
  since: z.number(),
  checked: z.number(),
  skipped: z.array(z.string()),
  runs: z.array(z.string()),
  last: z.string().optional(),
})
type Entry = z.infer<typeof record>
type Project = { workspacePath: string; projectId?: string | null }
type Hooks = {
  projects: () => Promise<Project[]>
  exclude: (root: string) => Promise<void>
  busy: (file: string) => Promise<boolean>
  tasks: (root: string) => Promise<string[]>
  rearm: () => void
  now: () => number
}
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
const why = (e: unknown) => (e instanceof Error ? e.message : '提醒操作失败')
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const token = (scope: string | null, file: string) => JSON.stringify([scope, file])
const validName = (file: string) =>
  file.endsWith(reminderSuffix) &&
  !file.startsWith('.') &&
  basename(file) === file &&
  !/[\\/\0]/.test(file) &&
  file.length <= 200
async function atomic(file: string, raw: string, create = false) {
  const tmp = join(dirname(file), '.reminder-' + randomUUID() + '.tmp')
  await writeFile(tmp, raw, { flag: 'wx', mode: 0o600 })
  try {
    if (create) await link(tmp, file)
    else await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}
async function safeRead(file: string, limit = reminderLimit) {
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > limit || (await realpath(file)) !== file)
    throw Error('文件过大、存在链接或路径已变化')
  return readFile(file, 'utf8')
}
/** Private document partition of ScheduledTaskService. No separate timers. */
export class ReminderStore {
  private data: Entry[] = []
  private queue: Promise<unknown> = Promise.resolve()
  private stateFile: string
  private loaded = false
  private dirty = new Set<string>()
  private wake: number | null = null
  private lastSnapshot = ''
  private issue = ''
  private listening = false
  private latestDelivery = new WeakMap<Entry, ReminderEvent>()
  constructor(
    private root: string,
    private hooks: Hooks,
    readonly notifications: StudioNotifications,
  ) {
    this.stateFile = join(root, 'reminder-state.json')
  }
  get dueAt() {
    return this.listening ? this.wake : null
  }
  private serial<T>(f: () => Promise<T>) {
    const job = this.queue.then(f, f)
    this.queue = job.catch(() => {})
    return job
  }
  private async load() {
    if (this.loaded) return
    try {
      this.data = z
        .array(record)
        .parse(JSON.parse(await safeRead(this.stateFile, 16 * 1024 * 1024)))
    } catch (e) {
      if (!missing(e)) throw Error('本机提醒状态损坏，已停止提醒，请检查 reminder-state.json')
      this.data = []
    }
    this.loaded = true
  }
  private persist(entries = this.data) {
    return atomic(this.stateFile, JSON.stringify(entries))
  }
  // All mutations run in the same serial queue. Never publish new entries or touch
  // the user's Markdown if the state file cannot be committed.
  private async commit(entries: Entry[], changeDocument: () => Promise<void>) {
    await this.persist(entries)
    try {
      await changeDocument()
    } catch (error) {
      try {
        await this.persist()
      } catch {
        this.loaded = false
        this.issue = '文档和本机状态未能同步，请重新核对提醒'
        this.wake = this.hooks.now() + 30_000
        this.hooks.rearm()
        throw Error(this.issue)
      }
      throw error
    }
    this.data = entries
  }
  clearEditing() {
    this.dirty.clear()
  }
  async start() {
    this.listening = true
    await this.tick(undefined, true)
  }
  stop() {
    this.listening = false
    this.clearEditing()
    this.notifications.dispose()
    return this.queue
  }
  private async directory(scope: string | null, projects: Project[], create = false) {
    const id = scope === null ? null : projects.find((p) => p.workspacePath === scope)?.projectId
    if (scope !== null) {
      if (!id || (await realpath(scope)) !== scope) throw Error('项目未登记或位置已改变')
      const meta = JSON.parse(await safeRead(join(scope, '.cclink-studio', 'project.json')))
      if (meta.projectId !== id) throw Error('项目身份变化，请重新打开原项目')
    }
    let path = scope ?? this.root
    if (create && scope) await this.hooks.exclude(scope)
    for (const part of (scope ? reminderFolder : 'reminders').split('/')) {
      path = join(path, part)
      if (create)
        await mkdir(path, { mode: 0o700 }).catch((e) => {
          if (e.code !== 'EEXIST') throw e
        })
      if ((await realpath(path)) !== path || !(await lstat(path)).isDirectory())
        throw Error('提醒目录不可用或包含链接')
    }
    return { path, projectId: id ?? null }
  }
  private async scan(scope: string | null, projects: Project[]) {
    const { path, projectId } = await this.directory(scope, projects)
    const names = (await readdir(path)).filter(validName)
    if (names.length > 200) throw Error('单个目录最多支持 200 份提醒文档')
    const items: ReminderView[] = []
    let tasks: Promise<string[]> | undefined
    for (const file of names) {
      const item: ReminderView = {
        scope,
        file,
        revision: '',
        raw: '',
        enabled: false,
        upcoming: [],
      }
      items.push(item)
      try {
        item.raw = await safeRead(join(path, file))
        item.revision = digest(item.raw)
        const doc = parseReminder(item.raw)
        item.doc = doc
        const existing = items.find((x) => x !== item && x.doc?.id === doc.id)
        if (existing) {
          existing.problem = '文档 ID 重复'
          throw Error(existing.problem)
        }
        if (doc.taskId) {
          if (!scope || !(await (tasks ??= this.hooks.tasks(scope))).includes(doc.taskId))
            throw Error('关联任务已不可用，请检查本项目的定时任务')
        }
        const state = this.data.find(
          (s) =>
            s.scope === scope && s.file === file && s.projectId === projectId && s.id === doc.id,
        )
        item.enabled = !!state?.enabled
        item.last = state?.last
        item.conversation = state?.conversation
        if (state?.taskId !== doc.taskId && state) throw Error('条件来源已更改，请核对后重新启用')
      } catch (e) {
        item.problem = why(e)
      }
    }
    return items
  }
  private async readScopes(scopes: (string | null)[], projects: Project[]) {
    const items: ReminderView[] = [],
      issues: string[] = []
    for (const scope of new Set(scopes)) {
      try {
        items.push(...(await this.scan(scope, projects)))
      } catch (e) {
        if (!missing(e) || this.data.some((s) => s.scope === scope))
          issues.push(
            (scope ?? 'Studio 个人') + ' · ' + (missing(e) ? '目录不可用，已停止触发' : why(e)),
          )
      }
    }
    return { items, issues }
  }
  private plan(item: ReminderView, after: number, state: Entry) {
    if (!item.doc) return []
    const plans: { row: string; at: number }[] = []
    for (const r of item.doc.rows) {
      let at = nextReminder(r.rule, item.doc.timezone, after)
      while (at !== null && state.skipped.includes(r.id + ':' + at))
        at = nextReminder(r.rule, item.doc.timezone, at)
      if (at !== null) plans.push({ row: r.id, at })
    }
    return plans.sort((a, b) => a.at - b.at)
  }
  private async refresh(run?: ScheduledTaskRun, restarting = false) {
    await this.load()
    const projects = await this.hooks.projects()
    const scopes = this.data.filter((s) => s.enabled).map((s) => s.scope)
    const { items, issues } = await this.readScopes(scopes, projects)
    const now = this.hooks.now()
    let wake = scopes.length ? now + 30000 : null
    const deliveries: {
      item: ReminderView
      row: string
      kind: 'notifySchedule' | 'notifyCondition'
      state: Entry
    }[] = []
    const before = JSON.stringify(this.data)
    for (const state of this.data) {
      if (!state.enabled) continue
      const item = items.find(
        (i) => i.scope === state.scope && i.file === state.file && i.doc?.id === state.id,
      )
      if (!item?.doc || !item.enabled || item.problem) {
        state.enabled = false
        state.last = item?.problem ?? '文件或项目不可用，已暂停'
        continue
      }
      if (item.revision !== state.revision) {
        state.revision = item.revision
        state.since = state.checked = now
        state.skipped = state.skipped.filter((k) => Number(k.split(':').at(-1)) > now)
        state.last = '已重新读取文档'
      }
      const due = this.plan(item, state.checked, state).filter((p) => p.at <= now)
      if (due.length) {
        // plan returns just one occurrence per row. If sleep spans multiple days,
        // find the live occurrence directly instead of advancing past it or replaying history.
        const missed = due.filter(({ at }) => restarting || now - at >= 60_000).length
        if (!restarting) {
          const live = missed ? this.plan(item, Math.max(state.checked, now - 60_000), state) : due
          for (const { row, at } of live) {
            if (at <= now) deliveries.push({ item, row, state, kind: 'notifySchedule' })
          }
        }
        state.checked = now
        state.skipped = state.skipped.filter((k) => Number(k.split(':').at(-1)) > now)
        if (missed) state.last = '错过 ' + missed + ' 项提醒，未补发'
      }
      if (
        run &&
        state.projectId === run.workspaceId &&
        state.scope === run.workspaceRef.path &&
        state.taskId === run.taskId &&
        (run.finishedAt ?? 0) >= state.since &&
        !state.runs.includes(run.id)
      ) {
        state.runs = [...state.runs, run.id].slice(-200)
        for (const row of item.doc.rows) {
          const t = parseTrigger(row.rule)
          if ('result' in t && t.result === run.status)
            deliveries.push({ item, row: row.id, state, kind: 'notifyCondition' })
        }
      }
      const first = this.plan(item, Math.max(state.checked, now), state)[0]
      if (first) wake = Math.min(wake ?? first.at, first.at)
    }
    // Claim before delivery. A failed state write must never allow duplicate notifications.
    if (before !== JSON.stringify(this.data)) {
      try {
        await this.persist()
      } catch (e) {
        this.data = JSON.parse(before)
        throw e
      }
    }
    this.wake = wake
    for (const { item, row, state, kind } of deliveries) {
      if (!this.listening) break
      const text = item.doc!.rows.find((r) => r.id === row)!.text
      const event: ReminderEvent = {
        kind: 'plan',
        scope: item.scope,
        file: item.file,
        row,
        conversation: item.conversation,
      }
      const prefix = new Date(now).toLocaleString() + ' · '
      this.latestDelivery.set(state, event)
      const report = (status: string) => {
        void this.serial(async () => {
          // A late OS callback must not overwrite a newer occurrence, edit or pause.
          if (
            !this.listening ||
            !this.data.includes(state) ||
            this.latestDelivery.get(state) !== event ||
            !state.last?.startsWith(prefix)
          )
            return
          state.last = prefix + status
          await this.persist()
          this.notifications.emit({ kind: 'changed' })
        }).catch(() => {
          this.issue = '无法保存系统通知结果'
        })
      }
      state.last = prefix + this.notifications.send(kind, text, item.doc!.title, event, report)
    }
    if (deliveries.length) await this.persist()
    const snapshot = digest(JSON.stringify([this.data, issues]))
    if (this.lastSnapshot !== snapshot) {
      this.lastSnapshot = snapshot
      this.notifications.emit({ kind: 'changed' })
    }
    this.issue = ''
  }
  tick(run?: ScheduledTaskRun, restarting = false) {
    return this.serial(async () => {
      if (!this.listening) return
      try {
        await this.refresh(run, restarting)
      } catch (e) {
        this.issue = why(e)
        this.wake = this.hooks.now() + 60000
        console.warn('[Reminders] 调度更新失败')
      }
      this.hooks.rearm()
    })
  }
  command(cmd: ReminderCommand, agent = false): Promise<ReminderReply> {
    if (cmd.action === 'test')
      return this.notifications
        .test()
        .then((status) => ({ ok: true as const, items: [], projects: [], issues: [status] }))
    return this.serial(async (): Promise<ReminderReply> => {
      try {
        if (cmd.action === 'viewing') {
          this.notifications.viewing = cmd.ids
          this.notifications.viewingWorkspace = cmd.workspaceKey
          return { ok: true, items: [], projects: [], issues: [] }
        }
        if (cmd.action === 'editing') {
          const k = token(cmd.scope, cmd.file)
          if (cmd.value) this.dirty.add(k)
          else this.dirty.delete(k)
          return { ok: true, items: [], projects: [], issues: [] }
        }
        await this.load()
        const projects = await this.hooks.projects()
        const paths = projects.filter((p) => p.projectId).map((p) => p.workspacePath)
        let saved: string | undefined
        if (cmd.action !== 'list') {
          saved = await this.mutate(cmd, projects, agent)
          try {
            await this.refresh()
          } catch (error) {
            this.issue = why(error)
            this.wake = this.hooks.now() + 30_000
            throw error
          } finally {
            this.hooks.rearm()
          }
        }
        const scopes =
          cmd.scope === undefined ? [null, ...paths, ...this.data.map((s) => s.scope)] : [cmd.scope]
        const { items, issues } = await this.readScopes(scopes, projects)
        for (const item of items) {
          const state = this.data.find((s) => s.scope === item.scope && s.file === item.file)
          if (item.enabled && state && !item.problem)
            item.upcoming = this.plan(item, Math.max(this.hooks.now(), state.checked), state)
        }
        return {
          ok: true,
          items,
          issues: this.issue ? [this.issue, ...issues] : issues,
          projects: paths,
          saved,
        }
      } catch (e) {
        return { ok: false, error: why(e) }
      }
    })
  }
  private async mutate(
    cmd: Exclude<ReminderCommand, { action: 'test' | 'editing' | 'list' | 'viewing' }>,
    projects: Project[],
    agent: boolean,
  ) {
    const { scope } = cmd
    const now = this.hooks.now()
    const create = cmd.action === 'create'
    const raw = 'raw' in cmd ? cmd.raw : null
    const parsed = raw !== null ? parseReminder(raw) : null
    if (
      create &&
      parsed &&
      parsed.rows.every(
        (row) =>
          !('result' in parseTrigger(row.rule)) &&
          nextReminder(row.rule, parsed.timezone, now) === null,
      )
    )
      throw Error('触发时间已过，请选择未来的时间')
    if (raw !== null && Buffer.byteLength(raw) > reminderLimit) throw Error('文档超过 64 KB')
    const { path, projectId } = await this.directory(scope, projects, create)
    const file = create
      ? parsed!.title
          .replace(/[^\p{L}\p{N}_ -]/gu, '_')
          .slice(0, 52)
          .trim() +
        '-' +
        parsed!.id.slice(0, 8) +
        reminderSuffix
      : cmd.file
    if (!validName(file)) throw Error('文档名称无效')
    const target = join(path, file)
    const current = this.data.find(
      (s) => s.scope === scope && s.file === file && s.projectId === projectId,
    )
    const others = this.data.filter((s) => s.scope !== scope || s.file !== file)
    const checkRevision = async () => {
      if (!create && digest(await safeRead(target)) !== cmd.revision)
        throw Error('文件已更改，请重新读取后再操作')
    }
    if (!create) {
      if (agent && this.dirty.has(token(scope, file))) throw Error('提醒编辑器有未保存的修改')
      if (scope && (await this.hooks.busy(target))) throw Error('编辑器有未保存的修改或冲突')
      await checkRevision()
    }
    if (cmd.action === 'remove') {
      await this.commit(others, async () => {
        await checkRevision()
        await unlink(target)
      })
      return file
    }
    const doc = parsed ?? parseReminder(await safeRead(target))
    if (current && current.id !== doc.id) throw Error('不能更改已登记的文档 ID')
    if (doc.taskId && (!scope || !(await this.hooks.tasks(scope)).includes(doc.taskId)))
      throw Error('请选择当前项目内有效的定时任务')
    if (agent && !create && current?.taskId !== doc.taskId)
      throw Error('更换关联任务需要在提醒设置中操作')
    const entries = await this.scan(scope, projects)
    if (entries.some((x) => x.doc?.id === doc.id && (create || x.file !== file)))
      throw Error('已有相同 ID 的提醒文档')
    if (create && entries.length >= 200) throw Error('提醒目录已满')
    const revision = 'raw' in cmd ? digest(cmd.raw) : cmd.revision
    const state: Entry = current
      ? { ...current, skipped: [...current.skipped] }
      : {
          scope,
          file,
          projectId,
          id: doc.id,
          revision,
          enabled: create,
          checked: now,
          since: now,
          skipped: [],
          runs: [],
          conversation: create ? cmd.conversation : undefined,
        }
    if (cmd.action === 'skip') {
      const item = entries.find((x) => x.file === file)
      const next = item && this.plan(item, now, state).find((x) => x.row === cmd.row)
      if (!next || !state.enabled) throw Error('没有可跳过的提醒')
      state.skipped.push(next.row + ':' + next.at)
      state.last = '已跳过 ' + new Date(next.at).toLocaleString()
    } else {
      if (cmd.action === 'enable') state.enabled = cmd.value
      if (!create && cmd.action === 'save' && state.taskId !== doc.taskId) state.enabled = false
      state.taskId = doc.taskId
      state.revision = revision
      state.checked = state.since = now
      state.skipped = state.skipped.filter((k) => Number(k.split(':').at(-1)) > now)
      state.last = state.enabled ? '已启用' : '已暂停'
    }
    await this.commit([...others, state], async () => {
      await checkRevision()
      if (raw === null) return
      await atomic(target, raw, create)
      if ((await safeRead(target)) !== raw) throw Error('文件已被其他程序修改，请重新读取')
    })
    return file
  }
}
