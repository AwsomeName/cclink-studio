import type { BotSettings } from '../../shared/owner/overrides'
import { resolveProjectedSymlinkTarget } from '../fs/projected-realpath'
import {
  deskRevision,
  projectSubdir,
  revisedAgreement,
  type DeskChanges,
  type BoardEdit,
} from '../../shared/owner/desk-revision'
import type { OwnerDeletion, OwnerProfile } from '../../shared/owner/profile'
import { affairStatus } from '../../shared/owner/affair-status'
import { withinDeskRoot, overlapsProtectedOwnerPath } from './owner-desk-files'
import { constants } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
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
  deliveryReceipt,
  PAUSED_OWNER_DISABLED,
  sameHome,
  homeKey,
  homeOrPersonal,
  type Affair,
  type AffairRecord,
  type PlanVersion,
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
import { evidenceSources, planSchema, type Plan } from '../../shared/owner/research'
import { applyAmendment, proposalProblem } from '../../shared/owner/amendment'
import { additions, directoryFiles, shortName } from './directory-files'

import { configurationFile, scheduleFile } from './affair-documents'

const journalSchema = z.object({
  deliveries: z
    .array(deliveryReceipt.omit({ file: true }).extend({ reportHash: z.string().length(64) }))
    .max(100)
    .optional(),
  delivering: z.boolean().optional(),
  deskRevision: deskRevision.optional(),
  boardEdits: z.number().optional(),
  originalDraft: z
    .object({ plan: planSchema, writable: z.array(projectSubdir).max(16) })
    .optional(),
  confirmedReceipt: z.object({ at: z.number(), ownerId: z.string() }).optional(),
  version: z.union([z.literal(1), z.literal(2)]),
  revision: z.number().int().positive(),
  pending: z.boolean(),
  record: affair,
  history: z.array(
    z.object({
      at: z.number(),
      text: z.string(),
      ownerApproval: z.literal(true).optional(),
      deskApproval: z.literal(true).optional(),
      receipt: z.object({ ownerId: z.string(), text: z.string() }).optional(),
    }),
  ),
  hashes: z.record(z.string(), z.string()),
})
type Journal = z.infer<typeof journalSchema>
const intentSchema = z.object({
  revision: z.number().int().positive(),
  record: affair,
  error: z.string().optional(),
  action: z.enum(['update', 'confirm', 'amend', 'close']).optional(),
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
type Mode = 'update' | 'confirm' | 'amend' | 'close'
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
function validateUpdate(a: AffairRecord, before?: AffairRecord, mode: Mode = 'update') {
  const r = a.research!
  if (before?.closedAt || (a.closedAt && mode !== 'close')) throw Error('已关闭的交办只读')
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
    r.docs.some((d) => !sources.includes(d.repo) && !prev?.docs.some((old) => same(old, d))) ||
    r.decisions?.some(
      (d, i) =>
        d.requests?.some((request) => !sources.includes(request.repo)) &&
        !same(prev?.decisions?.[i], d),
    )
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
function pauseAgreement(record: AffairRecord) {
  return {
    ownerId: record.ownerId,
    confirmed: record.confirmed,
    plan: record.research?.plan,
    writableSubdirs: record.writableSubdirs ?? [],
  }
}
// Removing a row moves the rows below it. Count it as one edit, just like inserting
// a row or changing its text or requirement. Plans have at most eight outcomes.
function draftEditCount(
  original: NonNullable<Journal['originalDraft']>,
  plan: Plan,
  writable: string[],
) {
  const before = original.plan.outcomes ?? []
  const after = plan.outcomes ?? []
  let distance = Array.from({ length: after.length + 1 }, (_, i) => i)
  for (const left of before) {
    const next = [distance[0] + 1]
    for (const [i, right] of after.entries()) {
      const changed = left.text !== right.text || left.required !== right.required
      next.push(Math.min(distance[i] + Number(changed), distance[i + 1] + 1, next[i] + 1))
    }
    distance = next
  }
  const directoryChanges = (left: string[], right: string[]) =>
    left.filter((key) => !right.includes(key)).length +
    right.filter((key) => !left.includes(key)).length
  return (
    distance[after.length] +
    Number(original.plan.web?.limit !== plan.web?.limit) +
    directoryChanges(original.writable, writable) +
    directoryChanges(
      (original.plan.folders ?? []).map((f) => f.key),
      (plan.folders ?? []).map((f) => f.key),
    )
  )
}
/** Only facts used by a board edit. Runtime receipts advance the journal independently. */
function planEditStamp(j: Journal) {
  const proposal = j.deskRevision
  return digest(
    JSON.stringify([
      j.record.id,
      pauseAgreement(j.record),
      homeKey(homeOrPersonal(j.record.workspaceHome)),
      j.record.paused ?? null,
      j.record.research?.proposal ?? null,
      proposal?.id ?? null,
      !!proposal && proposal.revision === j.revision,
    ]),
  )
}
function matchesVersion(j: Journal, expected: PlanVersion) {
  if (typeof expected === 'number') return j.revision === expected
  return expected.revision <= j.revision && expected.stamp === planEditStamp(j)
}
export class DeskRevisionNeedsPause extends Error {
  readonly title: string
  readonly expected: ReturnType<typeof pauseAgreement>
  constructor(record: AffairRecord) {
    super('owner_running：请先暂停「' + record.title + '」，待在途回合结束后再修订')
    this.title = record.title
    this.expected = pauseAgreement(record)
  }
  matches(record: AffairRecord) {
    return isDeepStrictEqual(pauseAgreement(record), this.expected)
  }
}

export function blocksOwnerDeletion(a: Affair) {
  const proposal = a.directory?.deskRevision
  return (
    !a.closedAt &&
    (!affairDelivered(a) ||
      !!a.research?.proposal ||
      (!!proposal &&
        proposal.revision === a.directory?.revision &&
        proposal.expiresAt > Date.now()))
  )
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
    private readonly deskPolicy?: {
      workActive(id: string): boolean
      sourceGrants?(id: string): Promise<{ id: string; label: string; error?: string }[]>
      privateRoots(): Promise<string[]>
    },
    private readonly ownerState?: { isDeleted(id: string): boolean; isActive(id: string): boolean },
    private readonly draftDefaults?: (ownerId: string) => Promise<BotSettings['affairOverride']>,
  ) {}
  private assertWritable(ownerId: string | null | undefined) {
    if (ownerId && this.ownerState?.isDeleted(ownerId)) throw Error('已删除 Bot 的交办只读')
  }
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
  private async bind(j: Journal, subdir?: string) {
    const a = j.record
    const parent = await this.parent?.()
    const base = parent?.path ?? join(await realpath(await this.personal()), 'Owner 事务')
    const parts = subdir ? projectSubdir.parse(subdir).split('/') : []
    const root = join(base, ...parts)
    if (subdir) {
      const protectedRoots = [this.registry, ...(await this.registeredFolders())]
      if (parent?.custom) protectedRoots.push(...((await this.deskPolicy?.privateRoots()) ?? []))
      if (protectedRoots.some((p) => withinDeskRoot(p, root)))
        throw Error('保存子目录位于受保护目录内')
    }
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
    await directory(base)
    let current = base
    for (const part of parts) {
      current = join(current, part)
      await directory(current)
    }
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
    // Old journals already have the verified report hash but predate delivery receipts.
    if (!j.deliveries && !j.pending && j.record.ownerId && j.record.research.report) {
      const { reportFile } = directoryFiles(j.record, j.history, path, j.revision, j.version)
      if (reportFile && j.hashes[reportFile]) j.deliveries = [this.delivery(j, j.record.updated)]
    }
    return j
  }
  private delivery(j: Journal, at: number) {
    return {
      ownerId: j.record.ownerId!,
      revision: j.revision,
      at,
      gaps: j.record.research?.report?.gaps?.length ?? 0,
      reportHash: digest(JSON.stringify(j.record.research!.report)),
    }
  }
  private view(path: string, j: Journal, error?: string): Affair {
    this.knownHomes.set(j.record.id, j.record.workspaceHome)
    const { reportFile, supersededFile, files } = directoryFiles(
      j.record,
      j.history,
      path,
      j.revision,
      j.version,
    )
    const reports = new Map<string, string>()
    if (supersededFile && j.hashes[supersededFile])
      reports.set(digest(JSON.stringify(j.record.research!.superseded)), supersededFile)
    if (reportFile && j.hashes[reportFile])
      reports.set(digest(JSON.stringify(j.record.research!.report)), reportFile)
    return {
      ...j.record,
      directory: {
        path,
        revision: j.revision,
        deliveries: j.deliveries?.map(({ reportHash, ...entry }) => ({
          ...entry,
          file: reports.get(reportHash),
        })),
        deskRevision: j.deskRevision,
        planEditStamp: planEditStamp(j),
        boardEdits: j.boardEdits,
        previousEditOnly: j.boardEdits && !j.originalDraft ? true : undefined,
        confirmedReceipt: j.pending || error ? undefined : j.confirmedReceipt,
        decisionReceipts: (j.pending || error ? [] : j.history)
          .flatMap((entry) => (entry.receipt ? [{ at: entry.at, ...entry.receipt }] : []))
          .slice(-100),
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
      const deliveries =
        reportFile && j.record.ownerId && j.delivering
          ? [
              ...(j.deliveries ?? []),
              this.delivery(j, Math.max(Date.now(), (j.deliveries?.at(-1)?.at ?? 0) + 1)),
            ].slice(-100)
          : j.deliveries
      const saved = { ...j, pending: false, delivering: undefined, deliveries, hashes }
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
    const previous = old?.record.research
    const current = record.research
    const decision =
      record.closedAt && !old?.record.closedAt
        ? '已结束事务'
        : previous?.proposal && !current?.proposal
          ? same(current?.plan, previous.proposal.plan)
            ? '已确认方案修订'
            : '已撤回方案修订'
          : undefined
    const history: Journal['history'] = [...(old?.history ?? []), ...additions(old?.record, record)]
    if (decision && record.ownerId)
      history.push({
        at: record.updated,
        text: decision,
        receipt: { ownerId: record.ownerId, text: decision },
      })
    const sameDraft =
      !record.confirmed &&
      previous?.phase === 'ready' &&
      current?.phase === 'ready' &&
      previous.draftQuestionId === current.draftQuestionId &&
      same(previous.plan, current.plan) &&
      same(old?.record.writableSubdirs ?? [], record.writableSubdirs ?? [])
    let proposal = old?.deskRevision
    if (
      record.closedAt ||
      old?.record.ownerId !== record.ownerId ||
      !sameHome(old?.record.workspaceHome, record.workspaceHome)
    )
      proposal = undefined
    else if (
      old &&
      proposal?.source === 'board' &&
      proposal.revision === old.revision &&
      same(pauseAgreement(old.record), pauseAgreement(record)) &&
      same(previous?.proposal, current?.proposal)
    ) {
      // A progress receipt (or the board's own safety pause) keeps this exact proposal actionable.
      proposal = { ...proposal, revision: old.revision + 1 }
    }
    return {
      version: 2,
      record,
      deliveries: old?.deliveries,
      boardEdits: sameDraft ? old?.boardEdits : undefined,
      originalDraft: sameDraft ? old?.originalDraft : undefined,
      confirmedReceipt:
        record.confirmed && !old?.record.confirmed && record.ownerId
          ? { at: record.updated, ownerId: record.ownerId }
          : old?.confirmedReceipt,
      delivering: !!record.research?.report && !old?.record.research?.report,
      deskRevision: proposal,
      revision: (old?.revision ?? 0) + 1,
      history,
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
    const defaults = revision === 0 && a.ownerId ? await this.draftDefaults?.(a.ownerId) : undefined
    return this.changeBinding(async () => {
      this.assertWritable(a.ownerId)
      if (!a.research) throw Error('当前仅支持调研事务目录')
      const record = affair.parse({ ...a, updated: Date.now() })
      directoryFiles(record, [], '', revision + 1)
      if (revision === 0) {
        if (a.ownerId && this.ownerState && !this.ownerState.isActive(a.ownerId))
          throw Error('指定的 Bot 不存在或已停用')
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
        record.writableSubdirs ??= defaults?.writableSubdirs
        const j = this.journal(record)
        if (Buffer.byteLength(JSON.stringify(j)) > 12 * 1024 * 1024)
          throw Error('事务记录已达到保存上限')
        return this.flush(await this.bind(j, defaults?.saveSubdir), j)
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
    this.assertWritable(intent.record.ownerId)
    if (intent.record.closedAt && intent.action !== 'close') throw Error('已关闭的交办只读')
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
  confirm(id: string, version: PlanVersion) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (!matchesVersion(j, version) || j.pending || (await this.intent(id)))
        throw Error('方案已变化，请核对当前版本')
      const record = j.record,
        r = record.research!
      if (j.deskRevision?.revision === j.revision && j.deskRevision.expiresAt > Date.now())
        throw Error('请先处理方案修订')
      if (record.confirmed || !r.plan || r.phase !== 'ready') throw Error('没有等待确认的调研约定')
      if (record.writableSubdirs?.length) {
        const home = await this.homes?.locate(homeOrPersonal(record.workspaceHome))
        if (!record.ownerId || !home?.path) throw Error('找不到负责 Bot 所在项目')
        await this.checkUnprotectedWrites(
          await resolveWritableSubdirs(home.path, record.writableSubdirs),
        )
      }
      record.confirmed = true
      record.updated = Date.now()
      r.phase = 'checking'
      r.chat = [...r.chat, { who: '你' as const, text: '确认目标和交付物，开始调研。' }].slice(-100)
      return this.stage(path, { revision: j.revision, record, action: 'confirm' })
    })
  }
  /** The user confirms the revised agreement waiting on the record; evidence already read stays. */
  amend(id: string, version: PlanVersion, accept = true) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (!matchesVersion(j, version) || j.pending || (await this.intent(id)))
        throw Error('方案已变化，请核对当前版本')
      const record = structuredClone(j.record)
      if (!record.confirmed || !record.research) throw Error('没有可确认的约定修订')
      record.updated = Date.now()
      if (!accept) {
        if (!record.research.proposal) throw Error('没有等待确认的方案修订')
        delete record.research.proposal
        record.research.log = [...record.research.log, '你暂不修订方案'].slice(-60)
        return this.stage(path, { revision: j.revision, record, action: 'update' })
      }
      applyAmendment(record.research, record.updated)
      record.issue = ''
      return this.stage(path, { revision: j.revision, record, action: 'amend' })
    })
  }
  async deskSummaries(ownerId: string, readRoots: readonly string[], id?: string, offset = 0) {
    const home = await this.checkOwner(ownerId)
    const roots = new Set(readRoots)
    if (id && !roots.has(await this.location(id).catch(() => '')))
      throw Error('名下没有这件可读取的交办')
    const affairs = id
      ? [await this.read(id).catch(() => undefined)]
      : (await this.serial(() => this.listRecords(undefined, roots))).items
    const mine = affairs
      .filter(
        (a): a is Affair =>
          !!a &&
          a.ownerId === ownerId &&
          sameHome(home, a.workspaceHome) &&
          !!a.directory &&
          !a.directory.error,
      )
      .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
    if (id && !mine.length) throw Error('名下没有这件可读取的交办')
    const items = mine.slice(offset, offset + 30).map((a) => {
      const [status, detail] = affairStatus(a, this.deskPolicy?.workActive(a.id))
      const directory = a.directory!
      const output =
        directory.reportFile ??
        directory.files
          .filter((file) => file.startsWith('交付物/') || file.startsWith('资料/'))
          .at(-1)
      return {
        id: a.id,
        title: a.title,
        revision: directory.revision,
        status: a.closedAt ? '已关闭' : a.paused ? '已暂停' : status,
        waitingFor: directory.deskRevision
          ? directory.deskRevision.revision !== directory.revision ||
            directory.deskRevision.expiresAt <= Date.now()
            ? '主聊天修订提议已失效，可重新提议或丢弃'
            : '采纳或拒绝主聊天修订提议'
          : (a.paused?.reason ??
            (status === '进行中' || status === '已交付' ? null : detail.slice(0, 400))),
        latestOutput: output ? join(directory.path, output) : null,
      }
    })
    return { items, nextOffset: offset + items.length < mine.length ? offset + items.length : null }
  }

  private async checkedDeskJournal(
    id: string,
    version: PlanVersion,
    ownerId: string,
    home: WorkspaceHome | undefined,
    readRoots?: readonly string[],
  ) {
    const unavailable = () => {
      throw Error('名下没有这件可修订的交办')
    }
    const path = await this.location(id).catch(unavailable)
    if (readRoots && !readRoots.includes(path)) unavailable()
    const j = await this.load(path, id).catch(unavailable)
    if (j.record.closedAt) throw Error('已关闭的交办只读')
    this.assertWritable(j.record.ownerId)
    if (j.record.ownerId !== ownerId || !home || !sameHome(home, j.record.workspaceHome))
      throw Error('名下没有这件可修订的交办')
    if (j.pending || (await this.intent(id)) || !matchesVersion(j, version))
      throw Error('交办版本已变化，请重新读取')
    return { path, j }
  }
  private async checkUnprotectedWrites(paths: string[]) {
    const protectedRoots = await Promise.all(
      [
        this.registry,
        ...(await this.registeredFolders()),
        ...((await this.deskPolicy?.privateRoots()) ?? []),
      ].map((path) => resolveProjectedSymlinkTarget(path)),
    )
    if (paths.some((path) => overlapsProtectedOwnerPath(protectedRoots, path)))
      throw Error('可写范围不能包含受保护的 Bot 档案、Studio 数据或交办目录')
  }
  private async checkDeskChanges(record: AffairRecord, changes: DeskChanges, source?: 'board') {
    const r = record.research!
    if (!r.plan || r.proposal) throw Error('请先完成当前约定草案或处理已有来源修订')
    const revised = revisedAgreement(r.plan, record.writableSubdirs ?? [], changes)
    if (changes.board?.folders?.length) {
      const grants = await this.deskPolicy?.sourceGrants?.(record.id)
      if (
        !changes.board.folders.every((f) =>
          grants?.some((g) => !g.error && 'folder:' + g.id === f.key && f.label === g.label),
        )
      )
        throw Error('只读目录授权已变化，请重新选择')
    }
    if (revised.writable.length) {
      const home = await this.homes?.locate(homeOrPersonal(record.workspaceHome))
      if (!home?.path || (home.status !== 'here' && home.status !== 'moved'))
        throw Error('找不到负责 Bot 所在项目')
      const paths = await resolveWritableSubdirs(home.path, revised.writable)
      if (changes.add?.length) {
        await this.checkUnprotectedWrites(
          changes.add.map((dir) => paths[revised.writable.indexOf(dir)]),
        )
      }
    }
    const boundaryChanged =
      r.plan.web?.limit !== revised.plan.web?.limit ||
      !same(r.plan.folders ?? [], revised.plan.folders ?? []) ||
      !same(record.writableSubdirs ?? [], revised.writable)
    if (
      (source !== 'board' || boundaryChanged) &&
      (this.deskPolicy?.workActive(record.id) ||
        (record.confirmed && !record.paused && r.phase !== 'done' && r.phase !== 'decide'))
    )
      throw new DeskRevisionNeedsPause(record)
    return revised
  }
  private async saveDeskJournal(path: string, j: Journal, agreementChanged: boolean) {
    // A pending suggestion is journal metadata. Adding or discarding it must not invalidate a
    // runtime receipt, change the live agreement, or rewrite any user-facing document.
    if (agreementChanged) {
      j.version = 2
      j.revision++
      j.pending = true
      j.record.updated = Date.now()
      directoryFiles(j.record, j.history, path, j.revision)
    }
    const body = JSON.stringify(j)
    if (Buffer.byteLength(body) > 12 * 1024 * 1024) throw Error('事务记录已达到保存上限')
    await atomic(join(path, '.owner.json'), body)
    return agreementChanged ? this.flush(path, j) : this.view(path, j)
  }
  async editPlan(id: string, revision: number, stamp: string, edit: BoardEdit) {
    const { ownerId } = await this.read(id)
    if (!ownerId) throw Error('请先指派 Bot')
    const home = await this.checkOwner(ownerId)
    return this.serial(async () => {
      const { path, j } = await this.checkedDeskJournal(id, { revision, stamp }, ownerId, home)
      const current = j.deskRevision
      if (
        current &&
        current.revision === j.revision &&
        current.expiresAt > Date.now() &&
        current.source !== 'board'
      )
        throw Error('请先处理 Bot 的修订')
      const r = j.record.research
      if (!r?.plan || (!j.record.confirmed && r.phase !== 'ready')) throw Error('方案尚未就绪')
      const previous =
        current?.source === 'board' &&
        current.revision === j.revision &&
        current.expiresAt > Date.now()
          ? current.changes
          : {}
      const { writable, ...fields } = edit
      const dirs = j.record.writableSubdirs ?? []
      const changes = { ...previous, board: { ...previous.board, ...fields } }
      if (writable) {
        changes.add = writable.filter((d) => !dirs.includes(d))
        changes.remove = dirs.filter((d) => !writable.includes(d))
      }
      if (!j.record.confirmed && this.deskPolicy?.workActive(id))
        throw Error('Bot 正在拟定方案，请等草稿更新后再修改')
      const revised = await this.checkDeskChanges(j.record, changes, 'board')
      if (j.record.confirmed) {
        j.deskRevision = {
          id: randomUUID(),
          source: 'board',
          revision: j.revision,
          expiresAt: Date.now() + 86400000,
          changes,
        }
        return this.saveDeskJournal(path, j, false)
      }
      // Old drafts may only have the last edit count. Never present that as a known baseline.
      if (!j.originalDraft && !j.boardEdits) j.originalDraft = { plan: r.plan, writable: dirs }
      r.plan = revised.plan
      j.record.writableSubdirs = revised.writable
      delete j.deskRevision
      j.boardEdits = j.originalDraft
        ? draftEditCount(j.originalDraft, revised.plan, revised.writable)
        : revised.rows.length
      return this.saveDeskJournal(path, j, true)
    })
  }
  async proposeDeskRevision(
    ownerId: string,
    id: string,
    revision: number,
    changes: DeskChanges,
    readRoots: readonly string[],
  ) {
    const home = await this.checkOwner(ownerId)
    return this.serial(async () => {
      const { path, j } = await this.checkedDeskJournal(id, revision, ownerId, home, readRoots)
      if (
        j.deskRevision &&
        j.deskRevision.expiresAt > Date.now() &&
        j.deskRevision.revision === j.revision
      )
        throw Error('请用户先处理当前修订提议')
      await this.checkDeskChanges(j.record, changes)
      j.deskRevision = deskRevision.parse({
        id: randomUUID(),
        revision,
        expiresAt: Date.now() + 86400000,
        changes,
      })
      return this.saveDeskJournal(path, j, false)
    })
  }
  async decideDeskRevision(id: string, proposalId: string, revision: PlanVersion, accept: boolean) {
    const { ownerId, workspaceHome } = await this.read(id)
    if (!ownerId) throw Error('交办尚未指派')
    const home = accept ? await this.checkOwner(ownerId) : homeOrPersonal(workspaceHome)
    return this.serial(async () => {
      const { path, j } = await this.checkedDeskJournal(id, revision, ownerId, home)
      const proposal = j.deskRevision
      if (!proposal || proposal.id !== proposalId) throw Error('修订提议已变化')
      if (accept) {
        if (proposal.revision !== j.revision || proposal.expiresAt <= Date.now())
          throw Error('修订提议已失效，请在主聊天重新提议')
        const revised = await this.checkDeskChanges(j.record, proposal.changes, proposal.source)
        const r = j.record.research!
        if (
          r.web &&
          proposal.changes.board?.webLimit !== undefined &&
          r.plan?.web?.limit !== revised.plan.web?.limit
        ) {
          r.web.extra = 0
          delete r.web.stopped
        }
        delete j.originalDraft
        delete j.boardEdits
        r.plan = revised.plan
        j.record.writableSubdirs = revised.writable
        const at = Date.now()
        const text =
          (proposal.source === 'board' ? '由看板修改、用户确认：' : '由主聊天提议、用户确认：') +
          revised.rows
            .map((row) => row.label + ' ' + (row.before || '无') + ' → ' + (row.after || '无'))
            .join('；')
        r.log = [...r.log, text].slice(-60)
        j.history.push({
          at,
          text,
          deskApproval: true,
          receipt: { ownerId, text: '已采纳方案修改' },
        })
        if (j.record.confirmed) {
          j.record.issue = ''
          const previousDispatch = r.decisions?.at(-1)
          const continuing =
            proposal.source === 'board' && !j.record.paused && this.deskPolicy?.workActive(id)
          if (!continuing && (previousDispatch?.workerTicket || previousDispatch?.workerRunId))
            previousDispatch.collectionClosed = true
          r.amendments = [
            ...(r.amendments ?? []),
            { at, kind: 'goal' as const, text: text.slice(0, 900) },
          ].slice(-20)
          if (r.report) r.superseded = r.report
          r.report = null
          r.draft = null
          delete r.block
          if (!continuing || r.phase !== 'reading') r.phase = 'checking'
        }
        r.chat = [
          ...r.chat,
          { who: '你' as const, text: ('已确认修订。' + (proposal.changes.note ?? '')).trim() },
        ].slice(-100)
      }
      if (!accept)
        j.history.push({
          at: Date.now(),
          text: '保留原方案',
          receipt: { ownerId, text: '已保留原方案' },
        })
      const resume = proposal.source === 'board' && j.record.paused?.reason === '看板修改方案'
      if (resume) j.record.paused = null
      delete j.deskRevision
      return this.saveDeskJournal(path, j, accept || resume)
    })
  }
  deletionGate(
    profile: OwnerProfile,
    profiles: OwnerProfile[],
    commit?: () => Promise<void>,
  ): Promise<OwnerDeletion> {
    return this.serial(async () => {
      const { items, errors } = await this.listRecords()
      if (errors.length) throw Error(errors.join('；'))
      const owned = items.filter((a) => a.ownerId === profile.id)
      const failure = owned.find((a) => a.directory?.error)
      if (failure) throw Error(failure.title + '：' + failure.directory!.error)
      const affairs = owned
        .filter(blocksOwnerDeletion)
        .map((a) => ({ id: a.id, title: a.title, revision: a.directory!.revision }))
      if (affairs.length)
        return {
          status: 'blocked',
          affairs,
          candidates: profiles
            .filter(
              (p) =>
                p.id !== profile.id &&
                p.status === 'active' &&
                sameHome(p.workspaceHome, profile.workspaceHome),
            )
            .map(({ id, name }) => ({ id, name })),
        }
      if (!commit) return { status: 'ready' }
      await commit()
      return { status: 'deleted' }
    })
  }
  closeOwned(id: string, ownerId: string, revision: number) {
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (
        j.record.ownerId !== ownerId ||
        j.revision !== revision ||
        j.pending ||
        (await this.intent(id))
      )
        throw Error('交办已变化，请重新查看')
      const now = Date.now()
      return this.stage(path, {
        revision,
        action: 'close',
        record: {
          ...j.record,
          closedAt: now,
          paused: { at: now, reason: '用户已关闭交办' },
          updated: now,
        },
      })
    })
  }
  /** Sets the primary responsible Owner: claiming a legacy affair, or (slice 1 P3) reassigning. */
  async assign(
    id: string,
    ownerId: string,
    revision: number,
    previous?: Pick<OwnerProfile, 'id' | 'workspaceHome'>,
  ) {
    const home = await this.checkOwner(ownerId)
    return this.changeBinding(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.revision !== revision || j.pending || (await this.intent(id)))
        throw Error('事务版本已变化，请重新查看')
      this.assertWritable(j.record.ownerId)
      if (j.record.closedAt) throw Error('已关闭的交办只读')
      if (previous && (j.record.ownerId !== previous.id || !sameHome(previous.workspaceHome, home)))
        throw new CrossWorkspaceReassignError()
      if (!sameHome(j.record.workspaceHome, home)) throw new CrossWorkspaceReassignError()
      if (j.record.ownerId === ownerId) return this.view(path, j)
      if (j.record.ownerId && this.deskRuns?.active(j.record.ownerId))
        throw new ActiveDeskGrant([j.record.ownerId])
      // Complete the durable reset before exposing the new owner (including after a crash).
      await this.forgetSessions?.(id)
      if (this.ownerState && !this.ownerState.isActive(ownerId))
        throw Error('指定的 Bot 不存在或已停用')
      const record = { ...structuredClone(j.record), ownerId, updated: Date.now() }
      return this.stage(path, { revision, record, action: 'update' })
    })
  }
  /**
   * Pauses (reason given) or resumes (null) the Owner on this affair. A user action, so it applies
   * to the latest saved version instead of failing on a version race.
   */
  async setPaused(
    id: string,
    reason: string | null,
    expected?: DeskRevisionNeedsPause['expected'],
    version?: PlanVersion,
  ) {
    const resuming = reason === null ? await this.read(id) : undefined
    const ownerHome = resuming ? await this.checkOwner(resuming.ownerId) : undefined
    return this.serial(async () => {
      const path = await this.location(id)
      const j = await this.load(path, id)
      if (j.record.closedAt || (version !== undefined && !matchesVersion(j, version)))
        throw Error('交办已关闭或版本已变化')
      if (expected && !isDeepStrictEqual(pauseAgreement(j.record), expected))
        throw Error('等待暂停确认时交办已变化，请重新读取')
      if (j.pending || (await this.intent(id))) throw Error('事务待保存，请先重试保存')
      if (
        resuming &&
        (resuming.ownerId !== j.record.ownerId || !sameHome(ownerHome, j.record.workspaceHome))
      )
        throw Error('请先指派给交办所在项目的 Bot')
      if (
        resuming &&
        j.deskRevision?.source === 'board' &&
        j.deskRevision.revision === j.revision &&
        j.deskRevision.expiresAt > Date.now()
      )
        throw Error('请先处理方案修订')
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
  async deskFolders(ownerId: string) {
    const home = await this.checkOwner(ownerId)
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
        const roots =
          a.ownerId === ownerId && sameHome(home, a.workspaceHome) && !a.directory.error
            ? readRoots
            : deniedRoots
        roots.push(a.directory.path)
      }
      return { readRoots, deniedRoots }
    })
  }

  private async listRecords(
    unavailable?: (id: string) => Promise<void>,
    roots?: ReadonlySet<string>,
  ) {
    const items: Affair[] = [],
      errors: string[] = []
    const ids = await readdir(this.registry).catch((e) => {
      if (missing(e)) return []
      throw e
    })
    for (const id of ids.filter((id) => z.string().uuid().safeParse(id).success)) {
      try {
        if (roots && !roots.has((await this.binding(id)).path)) continue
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
