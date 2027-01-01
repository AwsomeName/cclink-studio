import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { isProjectAffairPath } from '../../shared/project-affair/project-affair'
import { resolve } from 'node:path'
export function sessionKey(root: string, path: string, id: string) {
  return JSON.stringify([resolve(root), resolve(path), id])
}

export interface SessionEntry {
  directoryIdentity?: string
  taskId: string
  baseline: string

  taskPath: string
  root: string
  conversationIds: string[]
  current: string | null
  /** 文章发布能力任务：这台电脑上对应的网页事务（WebAffair）。 */
  affairId?: string
}

export interface SessionFile {
  version: 2
  imported?: true
  tasks: Record<string, SessionEntry>
}

async function readSessions(file: string): Promise<SessionFile> {
  const raw = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  const data: SessionFile = { version: 2, tasks: {} }
  if (raw === null) return data
  const parsed = JSON.parse(raw) as {
    imported?: boolean
    version: number
    tasks: Record<string, SessionEntry>
  }
  if (
    ![1, 2].includes(parsed.version) ||
    !parsed.tasks ||
    Array.isArray(parsed.tasks) ||
    typeof parsed.tasks !== 'object'
  )
    throw Error('能力任务索引无效，已保留原件')
  for (const [key, item] of Object.entries(parsed.tasks)) {
    const id = parsed.version === 1 ? key : item.taskId
    if (
      !id ||
      typeof id !== 'string' ||
      !item.root ||
      !item.taskPath ||
      !Array.isArray(item.conversationIds) ||
      (item.current && !item.conversationIds.includes(item.current))
    )
      throw Error('能力任务索引归属异常')
    const scoped = sessionKey(item.root, item.taskPath, id)
    if (
      parsed.version === 2 &&
      (key !== scoped ||
        !item.baseline ||
        basename(item.baseline) !== item.baseline ||
        ['.', '..'].includes(item.baseline))
    )
      throw Error('能力任务索引键无效')
    if (parsed.version === 1 && (basename(id) !== id || ['.', '..'].includes(id)))
      throw Error('能力任务编号无效')
    data.tasks[scoped] = {
      ...item,
      taskId: id,
      baseline: parsed.version === 1 ? id : item.baseline,
    }
  }
  if (parsed.imported === true) data.imported = true
  return data
}

async function save(file: string, data: SessionFile) {
  await mkdir(dirname(file), { recursive: true })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true }).catch(() => undefined)
  }
}

function owners(data: SessionFile, id: string) {
  return Object.values(data.tasks).filter((entry) => entry.conversationIds.includes(id))
}

// Keep one queue for both indexes so competing binds cannot claim the same conversation.
export class TaskSessions {
  private writing: Promise<void> = Promise.resolve()
  private work?: SessionFile
  private affairs?: SessionFile
  private readonly affairPath: string
  constructor(private readonly workPath: string) {
    this.affairPath = join(dirname(workPath), 'project-affair-sessions.json')
  }

  // A preview must never trigger migration or rewrite either binding index.
  async referencedConversationIds() {
    const pending = this.writing
    await pending
    // Cached entries remain usable for recovery, but cannot prove absence when
    // an index has become unreadable since it was loaded.
    const [affairs, work] = await Promise.all([
      readSessions(this.affairPath),
      readSessions(this.workPath),
    ])
    if (pending !== this.writing) throw Error('交办索引正在更新，请重试')
    if (
      (this.affairs &&
        Object.keys(this.affairs.tasks).length &&
        !Object.keys(affairs.tasks).length) ||
      (this.work && Object.keys(this.work.tasks).length && !Object.keys(work.tasks).length)
    )
      throw Error('任务索引暂不可用')
    const entries = [
      ...Object.values(affairs.tasks),
      ...Object.values(this.affairs?.tasks ?? {}),
      ...Object.values(this.work?.tasks ?? {}),
      ...Object.values(work.tasks).filter(
        (entry) => !affairs.imported || !isProjectAffairPath(entry.taskPath),
      ),
    ]
    const ids = entries.flatMap((entry) => entry.conversationIds)
    if (ids.some((id) => !id || typeof id !== 'string')) throw Error('任务索引会话编号无效')
    return new Set(ids)
  }

  private async loadAffairs() {
    const data = await readSessions(this.affairPath)
    if (data.imported) {
      this.affairs = data
      return data
    }
    let source: SessionFile
    try {
      source = await readSessions(this.workPath)
    } catch {
      // Preserve the destination and retry on a later read. Never mark a failed import complete.
      console.warn('[ProjectAffair] 旧会话索引读取失败，保留已导入的交办绑定')
      return data
    }
    for (const [key, entry] of Object.entries(source.tasks)) {
      if (!isProjectAffairPath(entry.taskPath)) continue
      const existing = data.tasks[key]
      if (!existing) data.tasks[key] = entry
      else {
        // Resume a partial import without losing ownership of earlier discussions.
        existing.conversationIds = [
          ...new Set([...existing.conversationIds, ...entry.conversationIds]),
        ]
      }
    }
    // A crash exposes either the prior snapshot or all entries and the marker together.
    data.imported = true
    if (Object.keys(data.tasks).length) await save(this.affairPath, data)
    this.affairs = data
    return data
  }

  private async loadWork() {
    if (this.work) return this.work
    const data = await readSessions(this.workPath)
    // Legacy entries are input to migration only. They must never claim a conversation again.
    for (const [key, entry] of Object.entries(data.tasks))
      if (isProjectAffairPath(entry.taskPath)) {
        delete data.tasks[key]
      }
    this.work = data
    return data
  }

  transaction<T>(
    target: 'work' | 'affairs' | { conversationId: string },
    operation: (
      data: SessionFile,
      claimedElsewhere: (id: string) => Promise<boolean>,
    ) => Promise<T>,
  ): Promise<T> {
    const result = this.writing.then(async () => {
      const affairs = this.affairs ?? (await this.loadAffairs())
      const useAffairs =
        target === 'affairs' ||
        (typeof target === 'object' && owners(affairs, target.conversationId).length > 0)
      if (useAffairs && typeof target === 'object') {
        // A damaged legacy index must not strand a verified discussion. A readable
        // index claiming the same id for a short task is still an ownership conflict.
        const work = await this.loadWork().catch(() => null)
        if (work && owners(work, target.conversationId).length) throw Error('能力任务会话归属冲突')
      }
      const original = useAffairs ? affairs : await this.loadWork()
      const next = structuredClone(original)
      const value = await operation(
        next,
        async (id) => owners(useAffairs ? await this.loadWork() : affairs, id).length > 0,
      )
      if (useAffairs && JSON.stringify(original) !== JSON.stringify(next)) {
        await save(this.affairPath, next)
        this.affairs = next.imported ? next : undefined
      }
      return value
    })
    this.writing = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }
}
