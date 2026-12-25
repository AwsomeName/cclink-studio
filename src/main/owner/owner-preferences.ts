import { effectiveWorkRuntime, type BotSettings } from '../../shared/owner/overrides'
import { constants } from 'node:fs'
import { lstat, mkdir, open, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  DEFAULT_WEB_LIMIT,
  DEFAULT_DESK_SLOT,
  deskSlot,
  defaultRuntimeFixed,
  defaultRuntimeOrder,
  ownerRuntimeFixed,
  ownerRuntimeOrder,
  OWNER_SLOT_NEEDS_STUDIO_TOOLS,
  ownerSlotKind,
  type OwnerRuntimeKind,
  type OwnerSlotId,
  type OwnerPreferenceUpdate,
  type OwnerPreferencesView,
  type OwnerRootPurpose,
  type OwnerWorkType,
} from '../../shared/ipc/owner-preferences'
import type { BotDefaultsDeclarativeSettings } from '../../shared/settings-declarative-schema'

const rootSchema = z.object({
  id: z.string().uuid(),
  purpose: z.literal('reference'),
  label: z.string().min(1).max(200),
  path: z.string().min(1),
  dev: z.number(),
  ino: z.number(),
  registeredAt: z.number(),
})
const fileSchema = z.object({
  version: z.literal(1),
  roots: z.array(rootSchema).max(32),
  sources: z.object({ github: z.boolean(), docs: z.boolean(), thirdParty: z.boolean() }),
  reminders: z.object({ topbarCount: z.boolean() }),
  deskSlot: deskSlot.optional(),
  runtimes: ownerRuntimeOrder.optional(),
  runtimeFixed: ownerRuntimeFixed.optional(),
  webLimit: z.number().int().min(1).max(200).optional(),
})
type Prefs = z.infer<typeof fileSchema>
/**
 * Files from before ADR 0053 may still hold save locations (`output` roots, `defaultParentId`).
 * Affairs now live in their project, so those entries are dropped when the file is read.
 */
const storedFile = fileSchema.extend({
  roots: z.array(rootSchema.extend({ purpose: z.enum(['reference', 'output']) })).max(32),
  defaultParentId: z.string().uuid().nullable().optional(),
})
const fromFile = (raw: unknown): Prefs => {
  const { defaultParentId: _parent, ...p } = storedFile.parse(raw)
  return fileSchema.parse({ ...p, roots: p.roots.filter((r) => r.purpose === 'reference') })
}
/**
 * This computer's slots are written as their runtime kind, the format older Studio versions read
 * (ADR 0043 §1): going back a version must not make Bot 全局默认 unreadable.
 */
function toFile(p: Prefs) {
  if (!p.runtimes) return p
  const kinds = (list: OwnerSlotId[]) => list.map((s) => ownerSlotKind(s) ?? s)
  return {
    ...p,
    runtimes: { coordinate: kinds(p.runtimes.coordinate), research: kinds(p.runtimes.research) },
  }
}
export type OwnerRootRecord = z.infer<typeof rootSchema>
const defaults = (): Prefs => ({
  version: 1,
  roots: [],
  sources: { github: true, docs: true, thirdParty: false },
  reminders: { topbarCount: true },
})
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

/**
 * Owner-wide defaults in `userData/owner-directories/preferences.json`, written only here.
 * Directories enter this registry only through the main-process system dialog. Registering a
 * reference directory never makes it readable; an output directory only allows creating new
 * affair subfolders inside it.
 */
export class OwnerPreferences {
  private tail: Promise<unknown> = Promise.resolve()
  private readonly changeListeners = new Set<() => void>()
  constructor(
    private readonly registry: string,
    private readonly pick: (purpose: OwnerRootPurpose) => Promise<string | undefined>,
    private readonly grantedAffairs: (dev: number, ino: number) => Promise<number>,
  ) {}

  onDidChange(listener: () => void): () => void {
    this.changeListeners.add(listener)
    return () => {
      this.changeListeners.delete(listener)
    }
  }

  private notifyChanged(): void {
    for (const listener of this.changeListeners) {
      try {
        listener()
      } catch (error) {
        console.warn('[OwnerPreferences] 变更监听器异常:', error)
      }
    }
  }
  private serial<T>(fn: () => Promise<T>) {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }
  private file() {
    return join(this.registry, 'preferences.json')
  }
  private async load(): Promise<Prefs> {
    try {
      const handle = await open(this.file(), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        return fromFile(JSON.parse(await handle.readFile('utf8')))
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (missing(e)) return defaults()
      throw Error('Bot 全局默认无法读取，已保留原文件：' + this.file())
    }
  }
  private async store(p: Prefs, notify = true) {
    await mkdir(this.registry, { recursive: true, mode: 0o700 })
    const tmp = join(dirname(this.file()), '.owner-prefs-' + randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(toFile(p)), { flag: 'wx', mode: 0o600 })
    try {
      await rename(tmp, this.file())
    } finally {
      await unlink(tmp).catch(() => {})
    }
    if (notify) this.notifyChanged()
  }
  private async check(root: OwnerRootRecord) {
    const stat = await lstat(root.path).catch((e) => {
      throw Error(missing(e) ? '目录不存在：' + root.path : String(e))
    })
    if (!stat.isDirectory() || stat.dev !== root.dev || stat.ino !== root.ino)
      throw Error('目录已移动或被替换：' + root.path)
    if ((await realpath(root.path)) !== root.path) throw Error('目录位置已改变：' + root.path)
  }
  private async view(p: Prefs): Promise<OwnerPreferencesView> {
    const roots: OwnerPreferencesView['roots'] = await Promise.all(
      p.roots.map(async (r) => {
        const base = {
          id: r.id,
          purpose: r.purpose,
          label: r.label,
          path: r.path,
          registeredAt: r.registeredAt,
          grantedAffairs: r.purpose === 'reference' ? await this.grantedAffairs(r.dev, r.ino) : 0,
        }
        try {
          await this.check(r)
          return base
        } catch (e) {
          return { ...base, error: e instanceof Error ? e.message : String(e) }
        }
      }),
    )
    return {
      roots,
      deskSlot: p.deskSlot ?? DEFAULT_DESK_SLOT,
      sources: p.sources,
      reminders: p.reminders,
      runtimes: p.runtimes ?? defaultRuntimeOrder(),
      runtimeFixed: p.runtimeFixed ?? defaultRuntimeFixed(),
      webLimit: p.webLimit ?? DEFAULT_WEB_LIMIT,
    }
  }

  async get() {
    return this.view(await this.load())
  }

  async deskSlot() {
    return (await this.load()).deskSlot ?? DEFAULT_DESK_SLOT
  }

  /** Slot order and fixed mode for a work type; read fresh for every new session. */
  async runtimeOrder(
    type: OwnerWorkType,
    override?: BotSettings['runtimeOverride'],
  ): Promise<{ slots: OwnerSlotId[]; fixed: boolean }> {
    const p = await this.load()
    return effectiveWorkRuntime(
      type,
      {
        slots: (p.runtimes ?? defaultRuntimeOrder())[type],
        fixed: (p.runtimeFixed ?? defaultRuntimeFixed())[type],
      },
      override,
    )
  }

  /** A registered reference directory, for granting it to one affair. */
  async reference(id: string) {
    const root = (await this.load()).roots.find((r) => r.id === id && r.purpose === 'reference')
    if (!root) throw Error('该目录未在 Bot 全局默认中登记')
    await this.check(root)
    return root
  }

  register(purpose: OwnerRootPurpose) {
    return this.serial(async () => {
      const p = await this.load()
      if (p.roots.length >= 32) throw Error('最多登记 32 个目录')
      const picked = await this.pick(purpose)
      if (!picked) return null
      const path = await realpath(picked)
      const stat = await lstat(path)
      if (!stat.isDirectory()) throw Error('请选择目录：' + path)
      if (path === sep) throw Error('不能登记整个磁盘根目录')
      const existing = p.roots.find(
        (r) => r.purpose === purpose && r.dev === stat.dev && r.ino === stat.ino,
      )
      const id = existing?.id ?? randomUUID()
      if (!existing)
        p.roots.push({
          id,
          purpose,
          label: basename(path) || path,
          path,
          dev: stat.dev,
          ino: stat.ino,
          registeredAt: Date.now(),
        })
      await this.store(p)
      console.log('[Owner] 已登记目录', { purpose, rootId: id })
      return this.view(p)
    })
  }

  remove(id: string) {
    return this.serial(async () => {
      const p = await this.load()
      p.roots = p.roots.filter((r) => r.id !== id)
      await this.store(p)
      return this.view(p)
    })
  }

  update(change: OwnerPreferenceUpdate) {
    return this.serial(async () => {
      const p = await this.load()
      if (change.deskSlot) p.deskSlot = deskSlot.parse(change.deskSlot)
      if (change.sources) p.sources = change.sources
      if (change.reminders) p.reminders = change.reminders
      if (change.runtimes) {
        // ADR 0043 §4: Bot work needs Studio tools, which only this computer's slots have.
        for (const slot of [...change.runtimes.coordinate, ...change.runtimes.research])
          if (!ownerSlotKind(slot)) throw Error(OWNER_SLOT_NEEDS_STUDIO_TOOLS)
        p.runtimes = change.runtimes
      }
      if (change.runtimeFixed) p.runtimeFixed = change.runtimeFixed
      if (change.webLimit) p.webLimit = change.webLimit
      await this.store(p)
      return this.view(p)
    })
  }

  async toDeclarativeSettings(): Promise<BotDefaultsDeclarativeSettings> {
    const p = await this.load()
    return {
      schemaVersion: 1,
      deskSlot: p.deskSlot ?? DEFAULT_DESK_SLOT,
      sources: { ...p.sources },
      reminders: { ...p.reminders },
      runtimes: structuredClone(p.runtimes ?? defaultRuntimeOrder()),
      runtimeFixed: structuredClone(p.runtimeFixed ?? defaultRuntimeFixed()),
      webLimit: p.webLimit ?? DEFAULT_WEB_LIMIT,
      roots: p.roots.map((root) => ({
        id: root.id,
        label: root.label,
        path: root.path,
      })),
    }
  }

  applyDeclarativeSettings(input: BotDefaultsDeclarativeSettings): Promise<boolean> {
    return this.serial(async () => {
      const p = await this.load()
      for (const slot of [...input.runtimes.coordinate, ...input.runtimes.research]) {
        if (!ownerSlotKind(slot)) throw Error(OWNER_SLOT_NEEDS_STUDIO_TOOLS)
      }
      const existingById = new Map(p.roots.map((root) => [root.id, root]))
      const nextRoots: OwnerRootRecord[] = input.roots.map((item) => {
        const existing = existingById.get(item.id)
        if (!existing || existing.path !== item.path) {
          throw Error('Bot 参考目录只能保留已通过系统选择器登记的目录或移除已有目录')
        }
        return {
          ...existing,
          label: item.label.trim() || basename(existing.path) || existing.path,
        }
      })

      const currentDeclarative: BotDefaultsDeclarativeSettings = {
        schemaVersion: 1,
        deskSlot: p.deskSlot ?? DEFAULT_DESK_SLOT,
        sources: { ...p.sources },
        reminders: { ...p.reminders },
        runtimes: structuredClone(p.runtimes ?? defaultRuntimeOrder()),
        runtimeFixed: structuredClone(p.runtimeFixed ?? defaultRuntimeFixed()),
        webLimit: p.webLimit ?? DEFAULT_WEB_LIMIT,
        roots: p.roots.map((root) => ({ id: root.id, label: root.label, path: root.path })),
      }
      if (JSON.stringify(currentDeclarative) === JSON.stringify(input)) {
        return false
      }

      const nextPrefs: Prefs = {
        version: 1,
        roots: nextRoots,
        deskSlot: deskSlot.parse(input.deskSlot),
        sources: { ...input.sources },
        reminders: { ...input.reminders },
        runtimes: structuredClone(input.runtimes),
        runtimeFixed: structuredClone(input.runtimeFixed),
        webLimit: input.webLimit,
      }
      await this.store(nextPrefs, false)
      return true
    })
  }
}

const runtimeTitle: Record<OwnerRuntimeKind, string> = {
  'claude-code': 'Claude Code · Studio 内置',
  codex: 'Codex · 本机',
  agy: 'Antigravity（agy）· 本机',
}
export const ownerSlotTitle = (slot: OwnerSlotId) => {
  const kind = ownerSlotKind(slot)
  return kind ? runtimeTitle[kind] : slot
}
const workTitle: Record<OwnerWorkType, string> = { coordinate: '统筹', research: '检索取证' }
/**
 * Which local runtimes to try, in order, for a new Bot session (ADR 0043). A slot pinned on the
 * affair, or a fixed work type, is tried alone: when it is not ready the step stops instead of
 * falling back. Slots Studio cannot run Bot work on are refused, never skipped silently.
 */
export function ownerRuntimePlan(
  type: OwnerWorkType,
  pref: { slots: readonly OwnerSlotId[]; fixed: boolean },
  pinned?: OwnerSlotId | null,
): { order: OwnerRuntimeKind[]; fixed: boolean; pinned: boolean; first: OwnerSlotId } {
  if (pinned) {
    const kind = ownerSlotKind(pinned)
    if (!kind) throw Error(OWNER_SLOT_NEEDS_STUDIO_TOOLS + '：' + pinned)
    return { order: [kind], fixed: true, pinned: true, first: pinned }
  }
  // A fixed first slot Studio cannot run Bot work on stops here; it is never skipped silently.
  if (pref.fixed && pref.slots[0] && !ownerSlotKind(pref.slots[0]))
    throw Error(OWNER_SLOT_NEEDS_STUDIO_TOOLS + '：' + pref.slots[0])
  const usable = pref.slots.filter((s) => ownerSlotKind(s))
  if (!usable.length) throw Error(workTitle[type] + '没有可用的算力位，请在 Bot 全局默认中重新选择')
  const order = usable.map((s) => ownerSlotKind(s)!)
  return pref.fixed
    ? { order: order.slice(0, 1), fixed: true, pinned: false, first: usable[0] }
    : { order, fixed: false, pinned: false, first: usable[0] }
}
/** Why a new session got this runtime, in the words shown on the roster. */
export function ownerRuntimeReason(
  type: OwnerWorkType,
  plan: { order: readonly OwnerRuntimeKind[]; fixed: boolean; pinned: boolean },
  chosen: OwnerRuntimeKind,
) {
  const first = plan.order[0]
  if (plan.pinned) return '这件交办指定' + workTitle[type] + '使用 ' + runtimeTitle[chosen]
  if (plan.fixed) return workTitle[type] + '固定使用 ' + runtimeTitle[chosen]
  return chosen === first
    ? workTitle[type] + '首选 ' + runtimeTitle[chosen]
    : workTitle[type] +
        '首选 ' +
        runtimeTitle[first] +
        ' 未就绪，按顺序改用 ' +
        runtimeTitle[chosen]
}
/** The error shown when a pinned or fixed slot is not ready; the step stops for the user. */
export function ownerFixedFailure(
  type: OwnerWorkType,
  plan: { pinned: boolean; first: OwnerSlotId },
  error: string,
) {
  return (
    (plan.pinned ? '这件交办指定' : workTitle[type] + '已固定') +
    '使用 ' +
    ownerSlotTitle(plan.first) +
    '，不回落到其他算力位。它现在不可用：' +
    error
  )
}
