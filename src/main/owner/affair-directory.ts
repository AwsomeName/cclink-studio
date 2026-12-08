import { withinDeskRoot } from './owner-desk-files'
import { constants } from 'node:fs'
import {
  mkdir,
  lstat,
  rmdir,
  open,
  realpath,
  rename,
  writeFile,
  link,
  unlink,
  readdir,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { z } from 'zod'
import {
  affair,
  affairDelivered,
  PAUSED_OWNER_DISABLED,
  sameHome,
  homeKey,
  homeOrPersonal,
  type Affair,
  type AffairRecord,
  type HomeLocation,
  type WorkspaceHome,
} from '../../shared/owner/affair'
import { electedHome, MIGRATION_PAUSE } from './owner-home-migration'
import { resolveWritableSubdirs } from './owner-write-directories'
import type { AffairHomes } from './affair-homes'
import {
  OWNER_SLOT_NEEDS_STUDIO_TOOLS,
  ownerSlotKind,
  type OwnerSlotId,
  type OwnerWorkType,
} from '../../shared/ipc/owner-preferences'
import { evidenceSources } from '../../shared/owner/research'
import { applyAmendment, proposalProblem } from '../../shared/owner/amendment'
import { additions, directoryFiles, shortName } from './directory-files'

import { configurationFile, scheduleFile } from './affair-documents'

const journalSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]),
  revision: z.number().int().positive(),
  pending: z.boolean(),
  record: affair,
  history: z.array(
    z.object({ at: z.number(), text: z.string(), ownerApproval: z.literal(true).optional() }),
  ),
  hashes: z.record(z.string(), z.string()),
})
type Journal = z.infer<typeof journalSchema>
const intentSchema = z.object({
  revision: z.number().int().positive(),
  record: affair,
  error: z.string().optional(),
  action: z.enum(['update', 'confirm', 'amend']).optional(),
  verifyStoredAssignment: z.boolean().optional(),
})
type Intent = z.infer<typeof intentSchema>
const pendingError = (e: unknown) => '文件待保存：' + (e instanceof Error ? e.message : String(e))
const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
async function regular(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 12 * 1024 * 1024) throw Error('文件类型或大小异常：' + path)
    return await handle.readFile('utf8')
  } finally {
    await handle.close()
  }
}
type Mode = 'update' | 'confirm' | 'amend'
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
function validateUpdate(a: AffairRecord, before?: AffairRecord, mode: Mode = 'update') {
  const r = a.research!
  const prev = before?.research
  if (a.confirmed !== (before?.confirmed || mode === 'confirm' || false))
    throw Error('需先确认当前版本的范围和交付物')
  if (
    a.confirmed &&
    (sameHome(a.workspaceHome, before?.workspaceHome) || a.writableSubdirs?.length) &&
    !same(a.writableSubdirs ?? [], before?.writableSubdirs ?? [])
  )
    throw Error('已确认的交办写入范围不能由普通更新或来源修订改写')
  if (mode === 'amend') {
    // Only the revision the user confirmed may replace the plan, and it is recorded once.
    if (!before?.confirmed || !prev || proposalProblem(prev) || a.goal !== before.goal)
      throw Error('没有可确认的约定修订')
    if (
      r.proposal ||
      !same(r.plan, prev.proposal!.plan) ||
      (r.amendments?.length ?? 0) !== Math.min(20, (prev.amendments?.length ?? 0) + 1)
    )
      throw Error('约定修订与待确认的内容不一致')
  } else {
    if (a.confirmed && (!r.plan || !same(r.plan, prev?.plan) || a.goal !== before?.goal))
      throw Error('已确认的调研约定不能由普通更新改写')
    if (!same(r.amendments, prev?.amendments) || !same(r.superseded, prev?.superseded))
      throw Error('约定修订记录只能由确认修订写入')
  }
  if (
    !a.confirmed &&
    (r.docs.length ||
      r.decisions?.length ||
      r.report ||
      ['checking', 'reading', 'writing', 'done'].includes(r.phase))
  )
    throw Error('确认前不能派工、取证或交付')
  const sources = evidenceSources(r)
  if (
    r.docs.some((d) => !sources.includes(d.repo)) ||
    r.decisions?.some((d) => d.requests?.some((request) => !sources.includes(request.repo)))
  )
    throw Error('取证对象超出已确认的来源范围')
}
async function atomic(path: string, content: string, create = false) {
  const tmp = join(dirname(path), '.owner-' + randomUUID() + '.tmp')
  await writeFile(tmp, content, { flag: 'wx', mode: 0o600 })
  try {
    if (create) await link(tmp, path)
    else await rename(tmp, path)
  } finally {
    await unlink(tmp).catch((e) => {
      if (!missing(e)) throw e
    })
  }
}
async function directory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  if (!(await lstat(path)).isDirectory()) throw Error('需要在此创建目录，请先移走同名文件：' + path)
  if ((await realpath(path)) !== path) throw Error('目录位置已改变：' + path)
}
export class CrossWorkspaceReassignError extends Error {
  readonly code = 'CROSS_WORKSPACE_REASSIGN_FORBIDDEN'
  constructor() {
    super('CROSS_WORKSPACE_REASSIGN_FORBIDDEN：请选择交办所在项目的 Bot')
  }
}

/** A running backend has an OS-level grant that must end before this binding can change. */
class ActiveDeskGrant extends Error {
  constructor(readonly owners: string[]) {
    super('主聊天已开始新回合，目录仍在使用，请重试')
  }
}

export class AffairDirectoryService {
  private tail: Promise<unknown> = Promise.resolve()
  private readonly unsaved = new Map<string, Intent>()
  /** The home of every affair this process has read or saved, so locating needs no full read. */
  private readonly knownHomes = new Map<string, WorkspaceHome | undefined>()
  constructor(
    private readonly registry: string,
    private readonly personal: () => Promise<string>,
    /** Owner settings may choose another parent; when absent, 我的空间/Owner 事务 is used. */
    private readonly parent?: () => Promise<{ path: string; custom?: boolean }>,
    /** The immutable home of an active Bot; absent for missing or disabled Bots. */
    private readonly activeOwnerHome?: (id: string) => Promise<WorkspaceHome | undefined>,
    /** Checks and locates affair homes (ADR 0042); without it homes are stored as given. */
    private readonly homes?: AffairHomes,
    private readonly forgetSessions?: (affairId: string) => Promise<void>,
    private readonly deskRuns?: {
      running(): Array<{ ownerId: string; workspace: string }>
      active(ownerId: string): boolean
      release(ownerId: string): Promise<void>
    },
  ) {}
  private async checkOwner(ownerId: string | null | undefined) {
    if (!ownerId) return
    const home = await this.activeOwnerHome?.(ownerId)
    if (!home) throw Error('指定的 Bot 不存在或已停用')
    if (home.kind === 'remote') throw Error('远程项目暂不支持运行本地 Bot')
    return home
  }
  private serial<T>(fn: () => Promise<T>) {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }
  private async changeBinding<T>(fn: () => Promise<T>) {
    try {
      return await this.serial(fn)
    } catch (error) {
      if (!(error instanceof ActiveDeskGrant) || !this.deskRuns) throw error
      // An in-flight tool may itself be waiting on the directory queue. Drain outside it, then
      // recheck revision, owner and active grants under the same lock as the filesystem change.
      await Promise.all(error.owners.map((id) => this.deskRuns!.release(id)))
      return this.serial(fn)
    }
  }
  private async bind(j: Journal) {
    const a = j.record
    const parent = await this.parent?.()
    const root = parent?.path ?? join(await realpath(await this.personal()), 'Owner 事务')
    // Default output is already protected in every desk's sandbox. A custom parent can be
    // inside a live writable project or one of its readable affairs.
    const running = parent?.custom ? this.deskRuns?.running() : undefined
    if (running?.length) {
      const { items } = await this.listRecords()
      const affected = running.filter(
        ({ ownerId, workspace }) =>
          withinDeskRoot(workspace, root) ||
          items.some(
            (a) => a.ownerId === ownerId && a.directory && withinDeskRoot(a.directory.path, root),
          ),
      )
      if (affected.length) throw new ActiveDeskGrant(affected.map((desk) => desk.ownerId))
    }
    await directory(root)
    const title = shortName(a.title.split(/[，。；！？]/u)[0])
    await mkdir(this.registry, { recursive: true, mode: 0o700 })
    for (let n = 1; n <= 1000; n++) {
      const path = join(root, n === 1 ? title : title + ' (' + n + ')')
      try {
        await mkdir(path, { mode: 0o700 })
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw e
      }
      try {
        await atomic(join(path, '.owner.json'), JSON.stringify(j), true)
        const st = await lstat(path)
        await atomic(
          join(this.registry, a.id),
          JSON.stringify({ path, ino: st.ino, dev: st.dev }),
          true,
        )
      } catch (e) {
        await unlink(join(path, '.owner.json')).catch(() => {})
        await rmdir(path).catch(() => {})
        throw e
      }
      return path
    }
    throw Error('同名目录过多')
  }
  private async binding(id: string) {
    return z
      .object({ path: z.string(), ino: z.number(), dev: z.number() })
      .parse(JSON.parse(await regular(join(this.registry, id))))
  }
  async location(id: string) {
    const { path, ino, dev } = await this.binding(id)
    const stat = await lstat(path)
    if (
      !stat.isDirectory() ||
      stat.ino !== ino ||
      stat.dev !== dev ||
      (await realpath(path)) !== path
    )
      throw Error('请恢复原事务目录：' + path)
    return path
  }
  private async load(path: string, id: string) {
    const j = journalSchema.parse(JSON.parse(await regular(join(path, '.owner.json'))))
    if (j.record.id !== id || !j.record.research) throw Error('事务标识不匹配：' + path)
    return j
  }
  private view(path: string, j: Journal, error?: string): Affair {
    this.knownHomes.set(j.record.id, j.record.workspaceHome)
    const { reportFile, files } = directoryFiles(j.record, j.history, path, j.revision, j.version)
    return {
      ...j.record,
      directory: {
        path,
        revision: j.revision,
        files: Object.keys(files).filter((name) => Object.hasOwn(j.hashes, name)),
        reportFile: reportFile && Object.hasOwn(j.hashes, reportFile) ? reportFile : undefined,
        autoApprovals: j.history
          .filter((e) => e.ownerApproval)
          .slice(-20)
          .map((e) => e.text),
        error,
      },
    }
  }
  private async flush(path: string, j: Journal, receipt = false) {
    const marker = join(path, '.owner.json')
    const { files, reportFile } = directoryFiles(j.record, j.history, path, j.revision, j.version)
    const publishing = reportFile && !j.hashes[reportFile]
    // Files Studio wrote earlier keep their hash while they are out of the current set (a
    // revision moves a delivered report aside), so delivering under the same name again
    // still recognises Studio's own copy instead of calling it someone else's edit.
    const hashes: Record<string, string> = Object.fromEntries(
      Object.entries(j.hashes).filter(([name]) => !Object.hasOwn(files, name)),
    )
    // An older copy whose text is also being written elsewhere in this flush loses nothing.
    const preserved = new Set(Object.values(files))
    // A copy this version would write, but in the wording from before Owner was called Bot (ADR
    // 0042), was written by an older Studio that stopped halfway: it is Studio's own, not an edit.
    const written: { target: string; original?: string; content: string }[] = []
    const beforeRename = new Set(Object.values(files).map((c) => c.replaceAll('Bot', 'Owner')))
    try {
      for (const [name, content] of Object.entries(files)) {
        hashes[name] = digest(content)
        if (!publishing && j.hashes[name] === hashes[name]) continue
        const target = join(path, name)
        if (dirname(target) !== path) await directory(dirname(target))
        let original: string | undefined
        try {
          original = await regular(target)
        } catch (e) {
          if (!missing(e)) throw e
        }
        if (original === content) continue
        if (
          original !== undefined &&
          digest(original) !== j.hashes[name] &&
          !preserved.has(original) &&
          !beforeRename.has(original)
        )
          throw Error('文件已有其他修改，请先保留或移走该文件再重试：' + name)
        await atomic(target, content, original === undefined)
        if (receipt) written.push({ target, original, content })
        if ((await regular(target)) !== content) throw Error('文件写入后核验失败：' + name)
      }
      const saved = { ...j, pending: false, hashes }
      await atomic(marker, JSON.stringify(saved))
      return this.view(path, saved)
    } catch (e) {
      for (const { target, original, content } of written.reverse()) {
        if ((await regular(target)) !== content) continue
        if (original === undefined) await unlink(target)
        else await atomic(target, original)
      }
      return this.view(path, j, pendingError(e))
    }
  }
  private intentPath(id: string) {
    return join(this.registry, id + '.pending.json')
  }
  private async intent(id: string) {
    const cached = this.unsaved.get(id)
    if (cached) return cached
    try {
      const saved = intentSchema.parse(JSON.parse(await regular(this.intentPath(id))))
      if (saved.record.id !== id) throw Error('待保存事务标识不匹配')
      return saved
    } catch (e) {
      if (!missing(e)) throw e
    }
  }
  private journal(record: AffairRecord, old?: Journal): Journal {
    return {
      version: 2,
      record,
      revision: (old?.revision ?? 0) + 1,
      history: [...(old?.history ?? []), ...additions(old?.record, record)],
      pending: true,
      hashes: old?.hashes ?? {},
    }
  }
  private pendingView(path: string, intent: Intent, message: string) {
    return this.view(
      path,
      { ...this.journal(intent.record), revision: intent.revision + 1 },
      message,
    )
  }
  private async rememberFailure(path: string, intent: Intent, message: string) {
    const failed = { ...intent, error: message }
    this.unsaved.set(intent.record.id, failed)
    // The original intent remains recoverable even if recording the diagnostic fails.
    await atomic(this.intentPath(intent.record.id), JSON.stringify(failed)).catch(() => {})
    return this.pendingView(path, failed, message)
  }
  private async applyIntent(path: string, intent: Intent) {
    const { record, revision } = intent
    try {
      await this.location(record.id)
      let j = await this.load(path, record.id)
      if (j.revision === revision && !j.pending) {
        // Older versions staged explicit user confirmation without an action field.
        const legacyConfirmation =
          intent.action === undefined &&
          !j.record.confirmed &&
          j.record.research?.phase === 'ready' &&
          record.research?.phase === 'checking' &&
          record.research.chat.at(-1)?.who === '你' &&
          record.research.chat.at(-1)?.text === '确认目标和交付物，开始调研。'
        if (intent.verifyStoredAssignment) {
          record.ownerId = j.record.ownerId
          record.workspaceHome = j.record.workspaceHome
          record.paused = j.record.paused
          record.agentPins = j.record.agentPins
          // Persist the reconciled intent before the journal, so retry sees the same record.
          await atomic(this.intentPath(record.id), JSON.stringify(intent))
        }
        validateUpdate(
          record,
          j.record,
          intent.action === 'confirm' || legacyConfirmation
            ? 'confirm'
            : (intent.action ?? 'update'),
        )
        j = this.journal(record, j)
        const body = JSON.stringify(j)
        if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw Error('事务记录已达到保存上限')
        await atomic(join(path, '.owner.json'), body)
      } else if (
        j.revision !== revision + 1 ||
        JSON.stringify(j.record) !== JSON.stringify(affair.parse(record))
      ) {
        throw Error('事务版本已变化，保留了原报告，请核对目录')
      }
      const result = j.pending ? await this.flush(path, j) : this.view(path, j)
      if (result.directory?.error) return this.rememberFailure(path, intent, result.directory.error)
      await unlink(this.intentPath(record.id)).catch((e) => {
        if (!missing(e)) throw e
      })
      this.unsaved.delete(record.id)
      return result
    } catch (e) {
      return this.rememberFailure(path, intent, pendingError(e))
    }
  }
  async save(a: AffairRecord, revision: number) {
    // Profile lookup can migrate affairs. Always finish it before entering the directory queue.
    const ownerHome = revision === 0 ? await this.checkOwner(a.ownerId) : undefined
    return this.changeBinding(async () => {
      if (!a.research) throw Error('当前仅支持调研事务目录')
      const record = affair.parse({ ...a, updated: Date.now() })
      directoryFiles(record, [], '', revision + 1)
      if (revision === 0) {
        if (
          await lstat(join(this.registry, a.id)).then(
            () => true,
            (e) => {
              if (missing(e)) return false
              throw e
            },
          )
        )
          throw Error('事务已建档，请重新打开')
        validateUpdate(record)
        if (ownerHome) record.workspaceHome = ownerHome
        else if (record.workspaceHome && this.homes)
          record.workspaceHome = await this.homes.normalize(record.workspaceHome)
        const j = this.journal(record)
        if (Buffer.byteLength(JSON.stringify(j)) > 12 * 1024 * 1024)
          throw Error('事务记录已达到保存上限')
        return this.flush(await this.bind(j), j)
      }
      const { path } = await this.binding(a.id)
      if (await this.intent(a.id)) throw Error('事务待保存，请重试原操作')
      // Reject stale writers before accepting their work. An unreadable destination can still be retried.
      const old = await this.location(a.id)
        .then((p) => this.load(p, a.id))
        .catch(() => undefined)
      if (old && (old.pending || old.revision !== revision))
        throw Error('事务版本已变化，请恢复或重新打开')
      if (old) validateUpdate({ ...record, workspaceHome: old.record.workspaceHome }, old.record)
      if (old && (record.ownerId ?? null) !== (old.record.ownerId ?? null))
        throw Error('主负责 Bot 只能通过认领或改派修改')
      // Pausing belongs to the user; a stale writer must not lift or set it.
      if (old) record.paused = old.record.paused ?? null
      // Ordinary updates retain the stored assignment, including pre-0042 implicit My Space.
      if (old) {
        if (old.record.workspaceHome) record.workspaceHome = old.record.workspaceHome
        else delete record.workspaceHome
        // Pinned slots are the user's choice too (ADR 0043); a save never changes them.
        if (old.record.agentPins) record.agentPins = old.record.agentPins
        else delete record.agentPins
      }
      return this.stage(path, {
        record,
        revision,
        action: 'update',
        ...(!old ? { verifyStoredAssignment: true } : {}),
      })
    })
  }
  private async stage(path: string, intent: Intent) {
    const id = intent.record.id
    const body = JSON.stringify(intent)
    if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw Error('事务记录已达到保存上限')
    this.unsaved.set(id, intent)
    try {
      await atomic(this.intentPath(id), body, true)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') {
        this.unsaved.delete(id)
        throw Error('事务待保存，请重试原操作')
      }
      return this.pendingView(path, intent, pendingError(e))
    }
    return this.applyIntent(path, intent)
  }
  confirm(id: string, revision: number) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.revision !== revision || j.pending || (await this.intent(id)))
        throw Error('约定版本已变化，请重新查看并确认')
      const record = j.record,
        r = record.research!
      if (record.confirmed || !r.plan || r.phase !== 'ready') throw Error('没有等待确认的调研约定')
      if (record.writableSubdirs?.length) {
        const home = await this.homes?.locate(homeOrPersonal(record.workspaceHome))
        if (!record.ownerId || !home?.path) throw Error('找不到负责 Bot 所在项目')
        await resolveWritableSubdirs(home.path, record.writableSubdirs)
      }
      record.confirmed = true
      record.updated = Date.now()
      r.phase = 'checking'
      r.chat = [...r.chat, { who: '你' as const, text: '确认目标和交付物，开始调研。' }].slice(-100)
      return this.stage(path, { revision, record, action: 'confirm' })
    })
  }
  /** The user confirms the revised agreement waiting on the record; evidence already read stays. */
  amend(id: string, revision: number) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.revision !== revision || j.pending || (await this.intent(id)))
        throw Error('约定版本已变化，请重新查看并确认')
      const record = structuredClone(j.record)
      if (!record.confirmed || !record.research) throw Error('没有可确认的约定修订')
      record.updated = Date.now()
      applyAmendment(record.research, record.updated)
      record.issue = ''
      return this.stage(path, { revision, record, action: 'amend' })
    })
  }
  /** Sets the primary responsible Owner: claiming a legacy affair, or (slice 1 P3) reassigning. */
  async assign(id: string, ownerId: string, revision: number) {
    const home = await this.checkOwner(ownerId)
    return this.changeBinding(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.revision !== revision || j.pending || (await this.intent(id)))
        throw Error('事务版本已变化，请重新查看')
      if (!sameHome(j.record.workspaceHome, home)) throw new CrossWorkspaceReassignError()
      if (j.record.ownerId === ownerId) return this.view(path, j)
      if (j.record.ownerId && this.deskRuns?.active(j.record.ownerId))
        throw new ActiveDeskGrant([j.record.ownerId])
      // Complete the durable reset before exposing the new owner (including after a crash).
      await this.forgetSessions?.(id)
      const record = { ...structuredClone(j.record), ownerId, updated: Date.now() }
      return this.stage(path, { revision, record, action: 'update' })
    })
  }
  /**
   * Pauses (reason given) or resumes (null) the Owner on this affair. A user action, so it applies
   * to the latest saved version instead of failing on a version race.
   */
  async setPaused(id: string, reason: string | null) {
    const resuming = reason === null ? await this.read(id) : undefined
    const ownerHome = resuming ? await this.checkOwner(resuming.ownerId) : undefined
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending || (await this.intent(id))) throw Error('事务待保存，请先重试保存')
      if (
        resuming &&
        (resuming.ownerId !== j.record.ownerId || !sameHome(ownerHome, j.record.workspaceHome))
      )
        throw Error('请先指派给交办所在项目的 Bot')
      if (j.record.paused?.reason === MIGRATION_PAUSE && reason !== null) return this.view(path, j)
      const paused = reason === null ? null : { at: Date.now(), reason: reason.slice(0, 200) }
      if (reason === null && !j.record.ownerId && j.record.paused) throw Error('请先指派负责 Bot')
      if (!paused && !j.record.paused) return this.view(path, j)
      const record = { ...structuredClone(j.record), paused, updated: Date.now() }
      return this.stage(path, { revision: j.revision, record, action: 'update' })
    })
  }
  /** Release only pauses created by disabling this Bot, using the latest journal revision. */
  resumeDisabledOwnerAffairs(
    owner: { id: string; workspaceHome: WorkspaceHome },
    saved: (a: Affair) => void,
  ) {
    return this.serial(async () => {
      const { items, errors } = await this.listRecords()
      if (errors.length) throw Error(errors.join('；'))
      for (const a of items) {
        if (
          a.ownerId !== owner.id ||
          a.paused?.reason !== PAUSED_OWNER_DISABLED ||
          !sameHome(a.workspaceHome, owner.workspaceHome)
        )
          continue
        if (a.directory?.error) throw Error(a.directory.error)
        const record = affair.parse({ ...a, paused: null, updated: Date.now() })
        const updated = await this.stage(a.directory!.path, {
          revision: a.directory!.revision,
          record,
          action: 'update',
        })
        saved(updated)
        if (updated.directory?.error) throw Error(updated.directory.error)
      }
    })
  }
  /** Repair a missing home; unfinished assigned work waits for a Bot in the repaired project. */
  setHome(id: string, home: WorkspaceHome) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending || (await this.intent(id))) throw Error('事务待保存，请先重试保存')
      if (
        !this.homes ||
        (await this.homes.locate(homeOrPersonal(j.record.workspaceHome))).status !== 'missing'
      )
        throw Error('只有原项目找不到的交办可以修复归属')
      const next = await this.homes.normalize(home)
      if (sameHome(j.record.workspaceHome, next)) return this.view(path, j)
      const record = {
        ...structuredClone(j.record),
        workspaceHome: next,
        writableSubdirs: undefined,
      }
      if (record.ownerId && !affairDelivered(record)) {
        record.paused = { at: Date.now(), reason: '归属已修复，请指派给所在项目的 Bot' }
      }
      return this.stage(path, { revision: j.revision, record, action: 'update' })
    })
  }
  /**
   * Pins or clears the slot one work type of this affair uses (ADR 0043 §3). The user's own
   * action, applied to the latest saved version like pausing. Only new sessions are affected.
   */
  setAgentPin(id: string, type: OwnerWorkType, slot: OwnerSlotId | null) {
    return this.serial(async () => {
      if (slot && !ownerSlotKind(slot)) throw Error(OWNER_SLOT_NEEDS_STUDIO_TOOLS)
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending || (await this.intent(id))) throw Error('事务待保存，请先重试保存')
      if ((j.record.agentPins?.[type] ?? null) === slot) return this.view(path, j)
      const pins = { ...j.record.agentPins }
      if (slot) pins[type] = slot
      else delete pins[type]
      const record = structuredClone(j.record)
      if (Object.keys(pins).length) record.agentPins = pins
      else delete record.agentPins
      return this.stage(path, { revision: j.revision, record, action: 'update' })
    })
  }
  /**
   * Where each affair's home is now, keyed by affair id. Affairs in My Space are left out. Uses
   * the homes last read or saved (the renderer lists affairs first), so it is cheap enough to run
   * whenever the window comes back to the front: only the project folders are checked.
   */
  async locateHomes(): Promise<Record<string, HomeLocation>> {
    if (!this.knownHomes.size) await this.list()
    const found: Record<string, HomeLocation> = {}
    const seen = new Map<string, Promise<HomeLocation>>()
    for (const [id, home] of this.knownHomes) {
      if (!home || home.kind === 'personal' || !this.homes) continue
      const key = homeKey(home)
      if (!seen.has(key)) seen.set(key, this.homes.locate(home))
      try {
        found[id] = await seen.get(key)!
      } catch {
        // Unknown for now: the renderer keeps matching by the stored path.
      }
    }
    return found
  }
  /** Only registry bindings are needed to protect other affairs, including a temporarily
   * unavailable folder. Do not parse every report or block all Bots on a damaged report. */
  async registeredFolders(except?: string) {
    const ids = await readdir(this.registry).catch((e) => {
      if (missing(e)) return []
      throw e
    })
    return Promise.all(
      ids
        .filter((id) => id !== except && z.string().uuid().safeParse(id).success)
        .map(async (id) => (await this.binding(id)).path),
    )
  }

  /** Affair folders an Owner is responsible for and actively advancing (not paused, not done). */
  async engaged(): Promise<Array<{ id: string; title: string; ownerId: string; path: string }>> {
    const { items } = await this.list()
    return items
      .filter(
        (a) =>
          a.ownerId &&
          !a.paused &&
          a.confirmed &&
          a.research &&
          a.research.phase !== 'done' &&
          a.directory &&
          !a.directory.error,
      )
      .map((a) => ({ id: a.id, title: a.title, ownerId: a.ownerId!, path: a.directory!.path }))
  }
  /** An authorization receipt belongs to the journal, outside the editable research record.
   * Keeping the agreement revision allows concurrent workers to return their original receipts. */
  recordApproval(id: string, ownerId: string, text: string, memoryOnly = false) {
    return this.serial(async () => {
      const path = await this.location(id)
      const journal = await this.load(path, id)
      if (
        journal.pending ||
        (await this.intent(id)) ||
        journal.record.ownerId !== ownerId ||
        (!memoryOnly && (journal.record.paused || !journal.record.confirmed))
      )
        throw Error('交办已变化，未记录自动放行')
      journal.history.push({ at: Date.now(), text, ownerApproval: true })
      journal.version = 2
      const body = JSON.stringify(journal)
      if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw Error('事务审计记录已达到保存上限')
      // Keep the last committed journal until all receipt projections are durable.
      const saved = await this.flush(path, journal, true)
      if (saved.directory?.error) throw Error(saved.directory.error)
      return saved
    })
  }
  /** Adds a line to the affair's record without changing anything else (for example who edited it). */
  note(id: string, text: string) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending || (await this.intent(id)) || !j.record.research) return this.view(path, j)
      const record = structuredClone(j.record)
      record.research!.log = [...record.research!.log, text.slice(0, 300)].slice(-60)
      record.updated = Date.now()
      return this.stage(path, { revision: j.revision, record, action: 'update' })
    })
  }
  /**
   * One affair as saved, without touching any other affair's directory. A save that has not
   * reached the files yet is reported as in list(), so the renderer, which re-reads one affair
   * on every change, shows 待保存 and its retry instead of an interrupted step.
   */
  read(id: string) {
    return this.serial(async () => {
      const intent = await this.intent(id)
      if (intent)
        return this.pendingView(
          (await this.binding(id)).path,
          intent,
          intent.error ?? '上次文件保存中断，请重试保存',
        )
      const path = await this.location(id)
      const j = await this.load(path, id)
      return this.view(path, j, j.pending ? '上次文件保存中断，请重试保存' : undefined)
    })
  }
  retry(id: string) {
    return this.serial(async () => {
      const intent = await this.intent(id)
      if (intent) return this.applyIntent((await this.binding(id)).path, intent)
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending) return this.flush(path, j)
      return this.view(path, j)
    })
  }
  upgrade(id: string, revision: number) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.pending || (await this.intent(id))) throw Error('请先重试未完成的保存')
      if (Object.hasOwn(j.hashes, configurationFile) && Object.hasOwn(j.hashes, scheduleFile))
        return this.view(path, j)
      if (revision !== j.revision) throw Error('事务版本已变化，请重新查看')
      return this.stage(path, { revision, record: j.record, action: 'update' })
    })
  }
  list() {
    return this.serial(() => this.listRecords())
  }
  migrateOwnerHomes(ids: string[]): Promise<Map<string, WorkspaceHome>> {
    return this.serial(async () => {
      const { items, errors } = await this.listRecords()
      if (errors.length) throw Error('交办目录读取失败：' + errors.join('；'))
      const homes = new Map<string, WorkspaceHome>()
      for (const id of ids) {
        const owned = items.filter((a) => a.ownerId === id)
        const pending = owned.find((a) => a.directory?.error)
        if (pending) throw Error(pending.title + '：' + pending.directory?.error)
        const winner = electedHome(owned)
        homes.set(id, winner)
        for (const a of owned) {
          if (
            sameHome(a.workspaceHome, winner) ||
            affairDelivered(a) ||
            a.paused?.reason === MIGRATION_PAUSE
          )
            continue
          const record = affair.parse({ ...a, paused: { at: Date.now(), reason: MIGRATION_PAUSE } })
          const saved = await this.stage(a.directory!.path, {
            record,
            revision: a.directory!.revision,
            action: 'update',
          })
          if (saved.directory?.error) throw Error(saved.directory.error)
        }
      }
      return homes
    })
  }
  /** Failed or pending journals cannot grant a desk access, even inside its project. */
  deskFolders(ownerId: string) {
    return this.serial(async () => {
      const readRoots: string[] = []
      const deniedRoots: string[] = []
      const { items } = await this.listRecords(async (id) => {
        // A broken journal still has its independently recorded folder binding. If that too is
        // unreadable we cannot locate the protected folder and must fail closed.
        deniedRoots.push((await this.binding(id)).path)
      })
      for (const a of items) {
        if (!a.directory) continue
        const roots = a.ownerId === ownerId && !a.directory.error ? readRoots : deniedRoots
        roots.push(a.directory.path)
      }
      return { readRoots, deniedRoots }
    })
  }

  private async listRecords(unavailable?: (id: string) => Promise<void>) {
    const items: Affair[] = [],
      errors: string[] = []
    const ids = await readdir(this.registry).catch((e) => {
      if (missing(e)) return []
      throw e
    })
    for (const id of ids.filter((id) => z.string().uuid().safeParse(id).success)) {
      try {
        const intent = await this.intent(id)
        if (intent) {
          items.push(
            this.pendingView(
              (await this.binding(id)).path,
              intent,
              intent.error ?? '上次文件保存中断，请重试保存',
            ),
          )
          continue
        }
        const path = await this.location(id)
        const j = await this.load(path, id)
        items.push(this.view(path, j, j.pending ? '上次文件保存中断，请重试保存' : undefined))
      } catch (e) {
        await unavailable?.(id)
        errors.push(String(e))
      }
    }
    return { items, errors }
  }
  async preview(id: string, name: string) {
    const path = await this.location(id),
      j = await this.load(path, id)
    if (
      !Object.hasOwn(j.hashes, name) ||
      !Object.hasOwn(directoryFiles(j.record, j.history, path, j.revision, j.version).files, name)
    )
      throw Error('文件不属于本事务')
    const file = join(path, name)
    if ((await realpath(file)) !== file) throw Error('文件已被替换')
    return regular(file)
  }
}
