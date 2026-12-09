import { constants } from 'node:fs'
import { appendFile, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  memoryEntry,
  memoryProposal,
  memoryRejection,
  type MemoryEntry,
  type MemoryInjection,
  type MemoryProposal,
} from '../../shared/owner/memory'

const fileSchema = z.object({
  version: z.literal(1),
  entries: z.array(memoryEntry).max(2000),
  /** Hash of the last 记忆.md Studio wrote; a different file on disk means the user edited it. */
  mirrorHash: z.string().optional(),
})
type MemoryFile = z.infer<typeof fileSchema>
const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT'
/** Injection budget in characters (about 1.5K + 2K tokens of Chinese text, ADR 0040 §4). */
const RULE_BUDGET = 1500
const FACT_BUDGET = 2000
const MAX_FACTS = 8

export class OwnerMemoryRevocationError extends Error {}

/**
 * The single writer of Owner memory (ADR 0040). Entries live in
 * `userData/owners/<ownerId>/memory.json` with an append-only `memory-audit.jsonl`; a readable copy
 * `记忆.md` is regenerated in the Owner's folder after every change. Models only propose; rules wait
 * for the user, facts from the user's own conversation take effect and can be removed.
 */
export class OwnerMemoryService {
  // A removal may drain a live backend. Its pending memory calls must never wait on that removal.
  private readonly removals = new Map<string, Promise<void>>()
  private tail: Promise<unknown> = Promise.resolve()
  constructor(
    private readonly dir: string,
    /** The Owner's readable folder (我的空间/Owner/<名字>), for 记忆.md. */
    private readonly folder: (ownerId: string) => Promise<string>,
    private readonly now: () => number = Date.now,
    private readonly forgetRuleSessions?: (
      ownerId: string,
      commit: () => Promise<void>,
    ) => Promise<void>,
    private readonly changed?: (ownerId: string) => void,
  ) {}
  private serial<T>(fn: () => Promise<T>) {
    const job = this.tail.then(fn, fn)
    this.tail = job.catch(() => {})
    return job
  }
  private file(ownerId: string) {
    if (!/^[0-9a-f-]{36}$/i.test(ownerId)) throw Error('无效的 Bot')
    return join(this.dir, ownerId, 'memory.json')
  }
  private async load(ownerId: string): Promise<MemoryFile> {
    try {
      const handle = await open(this.file(ownerId), constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        return fileSchema.parse(JSON.parse(await handle.readFile('utf8')))
      } finally {
        await handle.close()
      }
    } catch (e) {
      if (missing(e)) return { version: 1, entries: [] }
      throw Error('记忆文件无法读取，已保留原文件：' + this.file(ownerId))
    }
  }
  private async writeAtomic(ownerId: string, data: MemoryFile) {
    const dir = join(this.dir, ownerId)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = join(dir, '.memory-' + randomUUID() + '.tmp')
    await writeFile(tmp, JSON.stringify(fileSchema.parse(data)), { flag: 'wx', mode: 0o600 })
    try {
      await rename(tmp, this.file(ownerId))
    } finally {
      await unlink(tmp).catch(() => {})
    }
  }
  private async store(ownerId: string, next: MemoryFile, audit: Record<string, unknown>) {
    // Callers rebuild the entry list; keep the hash of the last 记忆.md Studio wrote.
    const data = { ...next, mirrorHash: next.mirrorHash ?? (await this.load(ownerId)).mirrorHash }
    await this.writeAtomic(ownerId, data)
    await appendFile(
      join(this.dir, ownerId, 'memory-audit.jsonl'),
      JSON.stringify({ at: this.now(), ...audit }) + '\n',
      { mode: 0o600 },
    )
    const mirrored = await this.mirror(ownerId, data).catch((e) => {
      console.warn('[OwnerMemory] 记忆.md 未更新', e)
      return null
    })
    if (mirrored && mirrored !== data.mirrorHash)
      await this.writeAtomic(ownerId, { ...data, mirrorHash: mirrored })
    this.changed?.(ownerId)
  }
  /** The readable copy; the user reads it, Studio's records stay in userData. */
  private async mirror(ownerId: string, data: MemoryFile): Promise<string | null> {
    const active = data.entries.filter((e) => e.status === 'active')
    const line = (e: MemoryEntry) =>
      '- ' + e.text + '（' + e.id + '，' + new Date(e.createdAt).toISOString().slice(0, 10) + '）'
    const body = [
      '# 记忆',
      '',
      '> 由 Studio 根据你确认过的内容生成，改动请在 Bot 看板的“记忆”页进行；这里的内容不授予任何权限。',
      '',
      '## 规则',
      '',
      ...active.filter((e) => e.kind === 'rule').map(line),
      '',
      '## 事实',
      '',
      ...active.filter((e) => e.kind === 'fact').map(line),
      '',
    ].join('\n')
    const path = join(await this.folder(ownerId), '记忆.md')
    const hash = (text: string) => createHash('sha256').update(text).digest('hex')
    const onDisk = await readFile(path, 'utf8').catch(() => null)
    // A copy you edited is kept; Studio's records stay authoritative and the page says so.
    if (onDisk !== null && data.mirrorHash && hash(onDisk) !== data.mirrorHash) {
      console.warn('[OwnerMemory] 记忆.md 被手动修改过，未覆盖：' + path)
      return null
    }
    await writeFile(path, body)
    return hash(body)
  }

  list(ownerId: string): Promise<MemoryEntry[]> {
    return this.serial(async () =>
      (await this.load(ownerId)).entries.filter((e) => e.status !== 'removed'),
    )
  }
  private assertSessionAvailable(ownerId: string) {
    if (this.removals.has(ownerId))
      throw new OwnerMemoryRevocationError('正在撤销记忆，请在本轮结束后重试')
  }
  async listForSession(ownerId: string): Promise<MemoryEntry[]> {
    this.assertSessionAvailable(ownerId)
    return this.list(ownerId)
  }
  /** A model's proposal. Rules and anything from outside content wait for the user. */
  async propose(ownerId: string, proposal: MemoryProposal): Promise<MemoryEntry> {
    this.assertSessionAvailable(ownerId)
    return this.serial(async () => {
      const p = memoryProposal.parse(proposal)
      const rejected = memoryRejection(p.text)
      if (rejected) throw Error(rejected)
      const data = await this.load(ownerId)
      const same = data.entries.find(
        (e) => e.status !== 'removed' && e.kind === p.kind && e.text === p.text,
      )
      if (same) return same
      const at = this.now()
      const next = 1 + data.entries.reduce((n, e) => Math.max(n, Number(e.id.slice(2)) || 0), 0)
      const entry = memoryEntry.parse({
        id: 'M-' + next,
        kind: p.kind,
        text: p.text,
        status: p.kind === 'fact' && p.trust === 'user' ? 'active' : 'pending',
        trust: p.trust,
        source: p.source,
        version: 1,
        createdAt: at,
        updatedAt: at,
      })
      await this.store(
        ownerId,
        { version: 1, entries: [...data.entries, entry] },
        { op: 'propose', id: entry.id, kind: entry.kind, status: entry.status, trust: entry.trust },
      )
      return entry
    })
  }
  /** The user confirms a pending entry, optionally with their own wording. */
  confirm(ownerId: string, id: string, text?: string): Promise<MemoryEntry> {
    return this.serial(async () => {
      const data = await this.load(ownerId)
      const e = data.entries.find((x) => x.id === id && x.status !== 'removed')
      if (!e) throw Error('这条记忆已不存在')
      const wording = text?.trim() ? text.trim().slice(0, 300) : e.text
      const rejected = memoryRejection(wording)
      if (rejected) throw Error(rejected)
      const next = {
        ...e,
        text: wording,
        status: 'active' as const,
        trust: 'user' as const,
        version: wording === e.text ? e.version : e.version + 1,
        updatedAt: this.now(),
      }
      await this.store(
        ownerId,
        { version: 1, entries: data.entries.map((x) => (x.id === id ? next : x)) },
        { op: 'confirm', id, version: next.version },
      )
      return next
    })
  }
  /** Removing really drops the text; the audit keeps only that it was removed. */
  async remove(ownerId: string, id: string): Promise<void> {
    const removal = this.serial(async () => {
      const data = await this.load(ownerId)
      const entry = data.entries.find((x) => x.id === id)
      if (!entry || entry.status === 'removed') return
      const commit = () =>
        this.store(
          ownerId,
          {
            version: 1,
            entries: data.entries.map((x) =>
              x.id === id
                ? { ...x, text: '', status: 'removed' as const, updatedAt: this.now() }
                : x,
            ),
          },
          { op: 'remove', id },
        )
      if (entry.kind === 'rule' && entry.status === 'active' && this.forgetRuleSessions)
        await this.forgetRuleSessions(ownerId, commit)
      else await commit()
    })
    this.removals.set(ownerId, removal)
    try {
      await removal
    } finally {
      if (this.removals.get(ownerId) === removal) this.removals.delete(ownerId)
    }
  }
  /**
   * What goes into an Owner turn: every active rule, then the facts that share the most words with
   * the query, within budget. Returned ids and versions are recorded with the run.
   */
  async inject(ownerId: string, query: string): Promise<MemoryInjection> {
    this.assertSessionAvailable(ownerId)
    return this.serial(async () => {
      const active = (await this.load(ownerId)).entries.filter((e) => e.status === 'active')
      const used: MemoryInjection['used'] = []
      const lines: string[] = []
      let rules = 0
      for (const e of active
        .filter((x) => x.kind === 'rule')
        .sort((a, b) => b.updatedAt - a.updatedAt)) {
        if (rules + e.text.length > RULE_BUDGET) break
        rules += e.text.length
        lines.push('规则 ' + e.id + '：' + e.text)
        used.push({ id: e.id, version: e.version })
      }
      const words = new Set(query.match(/[\p{Script=Han}]{2}|[A-Za-z0-9]{3,}/gu) ?? [])
      const score = (t: string) => [...words].reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0)
      let facts = 0
      for (const e of active
        .filter((x) => x.kind === 'fact')
        .map((e) => ({ e, s: score(e.text) }))
        .sort((a, b) => b.s - a.s || b.e.updatedAt - a.e.updatedAt)
        .slice(0, MAX_FACTS)
        .map((x) => x.e)) {
        if (facts + e.text.length > FACT_BUDGET) break
        facts += e.text.length
        lines.push('事实 ' + e.id + '：' + e.text)
        used.push({ id: e.id, version: e.version })
      }
      return { text: lines.join('\n'), used }
    })
  }
}
