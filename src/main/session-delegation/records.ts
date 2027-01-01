import { DelegationRefusal } from './delegation'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { join, dirname } from 'node:path'
import { link, open, readFile, rename, unlink, lstat } from 'node:fs/promises'
import { z } from 'zod'
import { ordinaryAgentChat } from '../../shared/agent-handoff'

const chat = z.string().max(512).refine(ordinaryAgentChat)
const relation = z.strictObject({ parent: chat, child: chat, turn: z.string().min(1).max(512) })
const wake = z.strictObject({
  parent: chat,
  child: z.string().min(1).max(512),
  turn: z.string().min(1).max(512),
  origin: z.enum(['local', 'codexhost']),
  outcome: z.enum([
    'pending',
    'claimed',
    'read',
    'takeover',
    'notified',
    'delivered',
    'restart',
    'failed',
  ]),
})
const v1 = z.strictObject({
  version: z.literal(1),
  relations: z.array(relation),
  wakes: z.array(wake).default([]),
})
const relationV2 = relation.extend({ source: z.enum(['created', 'legacy']) })
const member = wake.pick({ origin: true, child: true, turn: true }).extend({
  kind: z.enum(['delegated', 'observed']),
})
const batch = z.strictObject({
  parent: chat,
  members: z.array(member).min(1),
  group: z.string().uuid().optional(),
})
const watchV2 = member.extend({
  parent: chat,
  id: z.string().uuid(),
  group: z.string().uuid().optional(),
  generation: z.number().int().positive(),
  at: z.number().int().nonnegative().optional(),
  resumeRun: z.string().max(512).optional(),
  outcome: z.enum([
    ...wake.shape.outcome.options,
    'resuming',
    'resume-unknown',
    'unwatched',
    'disabled',
    'lost',
    'resumed',
    'dismissed',
  ]),
})
export type WatchRecord = z.infer<typeof watchV2>
export type Outcome = WatchRecord['outcome']
type WatchKey = Pick<WatchRecord, 'parent' | 'origin' | 'child' | 'turn'>
export const watchKey = (w: WatchKey) => JSON.stringify([w.parent, w.origin, w.child, w.turn])
const limit = 500
const protectedStates = new Set<Outcome>([
  'pending',
  'claimed',
  'restart',
  'resuming',
  'resume-unknown',
])
const reactivatable = new Set<Outcome>(['unwatched', 'takeover', 'disabled'])
const v2 = z.strictObject({
  version: z.literal(2),
  relations: z.array(relationV2),
  wakes: z
    .array(watchV2)
    .max(limit)
    .refine(
      (rows) =>
        new Set(rows.map(watchKey)).size === rows.length &&
        new Set(rows.map((w) => w.id)).size === rows.length,
    ),
})
type Data = z.infer<typeof v2>
type Relation = z.infer<typeof relationV2>

function migrate(old: z.infer<typeof v1>): Data {
  // Apply the v1 restart rule before evicting history. The complete original
  // (including any excess rows) must be backed up before the first write.
  const history = old.wakes.map((w) => ({
    ...w,
    outcome: protectedStates.has(w.outcome) ? 'lost' : w.outcome,
  }))
  if (history.length > limit)
    console.info('[SessionDelegation]', {
      outcome: 'v1-history-trimmed',
      count: history.length - limit,
    })
  return v2.parse({
    version: 2,
    relations: old.relations.map((r) => ({ ...r, source: 'legacy' })),
    wakes: history.slice(-limit).map((w) => ({
      ...w,
      id: randomUUID(),
      kind: 'delegated',
      generation: 1,
    })),
  })
}

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
async function withTemporaryFile(
  base: string,
  bytes: Buffer,
  publish: (tmp: string) => Promise<'renamed' | void>,
) {
  const tmp = base + '.' + randomUUID() + '.tmp'
  const handle = await open(tmp, 'wx', 0o600)
  let renamed = false
  try {
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    renamed = (await publish(tmp)) === 'renamed'
  } finally {
    // The v2 rename consumes the temporary name, the backup hard link does not.
    if (!renamed) await unlink(tmp)
  }
}

async function backupV1(file: string, original: Buffer) {
  const hash = digest(original)
  const base = join(dirname(file), 'session-delegation.v1')
  await withTemporaryFile(base, original, async (tmp) => {
    if (digest(await readFile(tmp)) !== hash) throw Error('备份校验失败')
    for (const target of [base + '.bak', base + '.' + hash.slice(0, 8) + '.bak']) {
      try {
        await link(tmp, target)
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        const info = await lstat(target)
        if (
          info.isFile() &&
          (process.platform === 'win32' || (info.mode & 0o777) === 0o600) &&
          digest(await readFile(target)) === hash
        )
          return
      }
    }
    throw Error('备份冲突')
  })
}

function updateRows(
  data: Data,
  matches: (row: WatchRecord) => boolean,
  from: readonly Outcome[],
  to: Outcome,
) {
  const updated: WatchRecord[] = []
  for (const w of data.wakes) {
    if (!from.includes(w.outcome) || w.outcome === to || !matches(w)) continue
    w.outcome = to
    if (!['resuming', 'resume-unknown', 'resumed'].includes(to)) delete w.resumeRun
    updated.push(w)
  }
  return updated
}

function disableRows(data: Data, origin: WatchRecord['origin']) {
  return updateRows(data, (w) => w.origin === origin, [...protectedStates], 'disabled')
}

function checkPeer(parent: string, child: string) {
  if (!ordinaryAgentChat(parent) || !ordinaryAgentChat(child))
    throw new DelegationRefusal('special-session', '禁止委派 Bot 托管、主聊天、交办或专用工作会话')
  if (parent === child) throw new DelegationRefusal('cycle', '不能以自己为目标')
}

function checkDirection(relations: Relation[], parent: string, child: string) {
  checkPeer(parent, child)
  const parents = new Map(relations.map((r) => [r.child, r.parent]))
  const seen = new Set<string>()
  for (let id = parents.get(parent); id; id = parents.get(id)) {
    if (id === child) throw new DelegationRefusal('cycle', '不能中断上级会话或形成创建环')
    if (seen.has(id)) break
    seen.add(id)
  }
}

// The root is level one. Admission is serialized with the durable update.
function checkNewChild(relations: Relation[], parent: string, child: string) {
  checkDirection(relations, parent, child)
  if (relations.some((r) => r.child === child))
    throw new DelegationRefusal('stale', '目标已有创建关系')
  const parents = new Map(relations.map((r) => [r.child, r.parent]))
  parents.set(child, parent)
  for (const id of parents.keys()) {
    let level = 1
    for (let at = parents.get(id); at; at = parents.get(at))
      if (++level > 3) throw new DelegationRefusal('depth', '委派最多 3 层')
  }
}

export class DelegationRecords {
  private data: Data = { version: 2, relations: [], wakes: [] }
  private queue = Promise.resolve()
  private loaded?: Promise<void>
  private original?: Buffer
  private diskHash?: string
  // A failed disable must precede any later re-registration, even when the
  // module was immediately re-enabled. Only the write queue touches this set.
  private readonly pendingDisables = new Set<WatchRecord['origin']>()
  constructor(
    private readonly file?: string,
    private readonly succeeded?: (parent: string, runId: string) => boolean,
  ) {}
  load() {
    return (this.loaded ??= this.restore())
  }
  private async restore() {
    if (!this.file) return
    try {
      const bytes = await readFile(this.file)
      const input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
      this.diskHash = digest(bytes)
      if (input?.version === 1) {
        this.data = migrate(v1.parse(input))
        this.original = bytes
        return
      }
      this.data = v2.parse(input)
      // Records are evidence, never startup jobs.
      for (const w of this.data.wakes) {
        if (w.outcome === 'pending') w.outcome = 'restart'
        else if (w.outcome === 'claimed') w.outcome = 'lost'
        else if (w.outcome === 'resuming')
          w.outcome =
            w.resumeRun && this.succeeded?.(w.parent, w.resumeRun) ? 'resumed' : 'resume-unknown'
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw Error('委派记录不可读，已暂停委派')
    }
  }
  private async persist(file: string, next: Data) {
    if (this.original) {
      try {
        await backupV1(file, this.original)
      } catch {
        throw Error('委派记录 v1 备份失败，未写入新记录')
      }
    }
    const bytes = Buffer.from(JSON.stringify(next))
    try {
      await withTemporaryFile(file, bytes, async (tmp) => {
        const current = await readFile(file).catch((error) => {
          if (error.code !== 'ENOENT') throw error
          return undefined
        })
        if ((current && digest(current)) !== this.diskHash) throw Error('外部修改')
        await rename(tmp, file)
        return 'renamed' as const
      })
      this.diskHash = digest(bytes)
      this.original = undefined
    } catch {
      throw Error('委派记录写入失败，请检查文件是否变化或磁盘空间是否充足')
    }
  }
  private change<T>(update: (draft: Data) => T, disable?: WatchRecord['origin']) {
    const task = this.queue.then(async () => {
      await this.load()
      const draft = structuredClone(this.data)
      for (const origin of this.pendingDisables) disableRows(draft, origin)
      if (disable) this.pendingDisables.add(disable)
      const result = update(draft)
      if (!isDeepStrictEqual(draft, this.data)) {
        const next = v2.parse(draft)
        if (this.file) await this.persist(this.file, next)
        this.data = next
      }
      this.pendingDisables.clear()
      return structuredClone(result)
    })
    this.queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  async trackBatch(input: z.infer<typeof batch>) {
    const { parent, members, group } = batch.parse(input)
    return this.change((d) => {
      const targets = new Map(members.map((m) => [watchKey({ parent, ...m }), m]))
      const index = new Map(d.wakes.map((w) => [watchKey(w), w]))
      const added: WatchRecord[] = [],
        existing: WatchRecord[] = [],
        reactivated: WatchRecord[] = []
      const active = d.wakes.filter(
        (w) => w.group && (w.outcome === 'pending' || w.outcome === 'claimed'),
      )
      const overlap = active.find((w) => targets.has(watchKey(w)) || w.group === group)
      if (overlap) {
        const original = active.filter((w) => w.group === overlap.group)
        if (
          !group ||
          original.length !== targets.size ||
          original.some((w) => !targets.has(watchKey(w))) ||
          active.some((w) => w.group === group && w.group !== overlap.group)
        )
          throw new DelegationRefusal(
            'overlap',
            '与已登记组重叠，请先解除原组盯防：' +
              original
                .filter((w) => w.parent === parent)
                .map((w) => w.child)
                .join('、'),
          )
        return { added, existing: original, reactivated }
      }
      for (const [key, m] of targets) {
        const row = index.get(key)
        if (!row) {
          added.push({
            ...m,
            parent,
            id: randomUUID(),
            generation: 1,
            at: Date.now(),
            outcome: 'pending',
            ...(group ? { group } : {}),
          })
        } else if (reactivatable.has(row.outcome)) {
          row.generation++
          row.outcome = 'pending'
          row.kind = m.kind
          row.at = Date.now()
          if (group) row.group = group
          else delete row.group
          reactivated.push(row)
        } else {
          if (group && row.outcome === 'pending') row.group = group
          existing.push(row)
        }
      }
      const excess = d.wakes.length + added.length - limit
      if (excess > 0) {
        const evict = d.wakes
          .filter((w) => !protectedStates.has(w.outcome) && !targets.has(watchKey(w)))
          .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
          .slice(0, excess)
        if (evict.length < excess)
          throw new DelegationRefusal('capacity', '委派记录已满，请先处理未完成的续接')
        const removed = new Set(evict)
        d.wakes = d.wakes.filter((w) => !removed.has(w))
      }
      d.wakes.push(...added)
      return { added, existing, reactivated }
    })
  }
  async interrupted(parent: string) {
    await this.load()
    await this.queue
    return structuredClone(
      this.data.wakes.filter(
        (w) => w.parent === parent && (w.outcome === 'restart' || w.outcome === 'resume-unknown'),
      ),
    )
  }

  dismiss(parent: string, ids: readonly string[], check: () => void) {
    const selected = new Set(ids)
    return this.change((d) => {
      check()
      const matches = (w: WatchRecord) => w.parent === parent && selected.has(w.id)
      const eligible = d.wakes.filter(
        (w) => matches(w) && (w.outcome === 'restart' || w.outcome === 'resume-unknown'),
      )
      if (!eligible.length || eligible.length !== ids.length) return false
      updateRows(d, matches, ['restart', 'resume-unknown'], 'dismissed')
      return true
    })
  }

  claimResume(parent: string, ids: readonly string[], runId: string, check: () => void) {
    const selected = new Set(ids)
    return this.change((d) => {
      check()
      const rows = updateRows(
        d,
        (w) => w.parent === parent && w.origin === 'local' && selected.has(w.id),
        ['restart'],
        'resuming',
      )
      if (!rows.length || rows.length !== ids.length)
        throw new DelegationRefusal('stale', '委派记录已变化，请重新核对')
      for (const row of rows) row.resumeRun = runId
      return rows
    })
  }

  settleResume(
    parent: string,
    ids: readonly string[],
    runId: string,
    to: 'restart' | 'resumed' | 'resume-unknown',
  ) {
    const selected = new Set(ids)
    return this.change((d) =>
      updateRows(
        d,
        (w) => w.parent === parent && selected.has(w.id) && w.resumeRun === runId,
        ['resuming'],
        to,
      ),
    )
  }

  removeResumptions(parent: string) {
    return this.change((d) => {
      d.wakes = d.wakes.filter(
        (row) =>
          row.parent !== parent || !['restart', 'resume-unknown', 'resuming'].includes(row.outcome),
      )
    })
  }
  transition(
    ids: readonly string[],
    from: readonly Outcome[],
    to: Outcome,
    generation?: number | ReadonlyMap<string, number>,
    current?: () => boolean,
  ) {
    const selected = new Set(ids)
    const allowed = [...from]
    const expected = typeof generation === 'object' ? new Map(generation) : generation
    return this.change((d) =>
      updateRows(
        d,
        (w) =>
          selected.has(w.id) &&
          (current?.() ?? true) &&
          (expected === undefined ||
            w.generation === (typeof expected === 'number' ? expected : expected.get(w.id))),
        allowed,
        to,
      ),
    )
  }
  consume(key: WatchKey, generation?: number) {
    const target = watchKey(key)
    return this.change((d) =>
      updateRows(
        d,
        (w) => watchKey(w) === target && (generation === undefined || w.generation === generation),
        ['pending', 'restart', 'resume-unknown'],
        'read',
      ),
    )
  }
  disable(origin: WatchRecord['origin']) {
    return this.change((d) => disableRows(d, origin), origin)
  }
  flush() {
    return this.queue
  }
  async assertNewChild(parent: string) {
    await this.load()
    checkNewChild(this.data.relations, parent, 'agent-' + randomUUID())
  }
  async assertPeer(parent: string, child: string) {
    checkPeer(parent, child)
    await this.load()
  }
  async assertInterruptTarget(parent: string, child: string) {
    await this.load()
    checkDirection(this.data.relations, parent, child)
  }
  // Only a complete path of actual creations qualifies for free supervision.
  isCreatedDescendant(parent: string, child: string) {
    const parents = new Map(this.data.relations.map((r) => [r.child, r]))
    const seen = new Set<string>()
    for (let edge = parents.get(child); edge; edge = parents.get(edge.parent)) {
      if (edge.source !== 'created' || seen.has(edge.child)) return false
      if (edge.parent === parent) return true
      seen.add(edge.child)
    }
    return false
  }
  // The coordinator loads records before run events are wired.
  knownParent(child: string) {
    return this.data.relations.find((r) => r.child === child)?.parent
  }
  async parentOf(child: string) {
    await this.load()
    return this.knownParent(child)
  }
  async children(parent: string) {
    await this.load()
    return this.data.relations
      .filter((r) => r.parent === parent)
      .reverse()
      .map((r) => r.child)
  }
  async reserve(input: z.infer<typeof relation>) {
    checkPeer(input.parent, input.child)
    const created = relationV2.parse({ ...input, source: 'created' })
    await this.change((d) => {
      checkNewChild(d.relations, created.parent, created.child)
      d.relations.push(created)
    })
    return () =>
      this.change((d) => {
        const index = d.relations.findIndex(
          (r) => r.child === created.child && r.turn === created.turn,
        )
        if (index >= 0) d.relations.splice(index, 1)
      })
  }
}
