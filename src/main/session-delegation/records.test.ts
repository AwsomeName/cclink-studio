import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile, link, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { AgentRuntimeStateStore } from '../agent/agent-runtime-state-store'
import { ResumeAttempt } from './restart-resume'
import { DelegationRecords, type WatchRecord } from './records'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, link: vi.fn(fs.link), rename: vi.fn(fs.rename) }
})
const parent = 'agent-1-source',
  child = 'agent-2-child'
const member = (turn: string) => ({
  child,
  turn,
  origin: 'local' as const,
  kind: 'delegated' as const,
})
const track = (records: DelegationRecords, ...turns: string[]) =>
  records.trackBatch({ parent, members: turns.map(member) })
const name = 'session-delegation.json',
  backup = 'session-delegation.v1.bak'
const legacy =
  JSON.stringify(
    {
      version: 1,
      relations: [{ parent, child, turn: 'old' }],
      wakes: ['pending', 'claimed', 'restart', 'read'].map((outcome) => ({
        parent,
        child,
        turn: outcome,
        origin: 'local',
        outcome,
      })),
    },
    null,
    2,
  ) + '\n'
async function onDisk(test: (file: string, dir: string) => Promise<void>, content = legacy) {
  const dir = await mkdtemp(join(tmpdir(), 'studio-records-'))
  try {
    const file = join(dir, name)
    await writeFile(file, content)
    await test(file, dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' })
  }
}
async function disk(file: string) {
  return JSON.parse(await readFile(file, 'utf8')) as { version: number; wakes: WatchRecord[] }
}

it('reads v1 without writing until the first actual change and serializes concurrent upgrades', () =>
  onDisk(async (file, dir) => {
    const r = new DelegationRecords(file)
    expect(await r.children(parent)).toEqual([child])
    await expect(r.assertInterruptTarget(child, parent)).rejects.toMatchObject({ reason: 'cycle' })
    const rows = await track(r, 'pending', 'claimed', 'restart', 'read')
    expect(rows.existing.map((w) => w.outcome)).toEqual(['lost', 'lost', 'lost', 'read'])
    expect(await r.transition([rows.existing[0].id], ['pending'], 'read')).toEqual([])
    expect(await readdir(dir)).toEqual([name])
    expect(await readFile(file, 'utf8')).toBe(legacy)
    await Promise.all([track(r, 'one'), track(r, 'two')])
    const result = await disk(file)
    expect(result).toMatchObject({ version: 2, relations: [{ parent, child, source: 'legacy' }] })
    expect(result.wakes.map((w) => w.outcome)).toEqual([
      'lost',
      'lost',
      'lost',
      'read',
      'pending',
      'pending',
    ])
    expect(result.wakes.every((w) => w.generation === 1 && w.kind === 'delegated')).toBe(true)
    expect(new Set(result.wakes.map((w) => w.id)).size).toBe(6)
    expect(await readFile(join(dir, backup))).toEqual(Buffer.from(legacy))
    expect((await stat(join(dir, backup))).mode & 0o777).toBe(0o600)
    expect((await readdir(dir)).sort()).toEqual([name, backup].sort())
  }))
it.each(['', 'unrelated', legacy])('preserves existing backup bytes (case %#)', (content) =>
  onDisk(async (file, dir) => {
    await writeFile(join(dir, backup), content, { mode: 0o600 })
    await track(new DelegationRecords(file), 'next')
    expect(await readFile(join(dir, backup), 'utf8')).toBe(content)
    const alternate =
      'session-delegation.v1.' +
      createHash('sha256').update(legacy).digest('hex').slice(0, 8) +
      '.bak'
    if (content !== legacy) expect(await readFile(join(dir, alternate), 'utf8')).toBe(legacy)
    expect(await readdir(dir)).toHaveLength(content === legacy ? 2 : 3)
  }),
)
it.each(['interrupted', 'ENOSPC', 'rename'])(
  'keeps v1 and the in-memory draft intact after %s',
  (failure) =>
    onDisk(async (file, dir) => {
      const records = new DelegationRecords(file)
      const error = Object.assign(Error('private path'), {
        code: failure === 'ENOSPC' ? 'ENOSPC' : 'EIO',
      })
      if (failure === 'rename') vi.mocked(rename).mockRejectedValueOnce(error)
      else vi.mocked(link).mockRejectedValueOnce(error)
      await expect(track(records, 'new')).rejects.toThrow(
        failure === 'rename' ? '写入失败' : '备份失败',
      )
      expect(await readFile(file, 'utf8')).toBe(legacy)
      expect((await readdir(dir)).every((entry) => entry === name || entry === backup)).toBe(true)
      expect((await track(records, 'new')).added).toHaveLength(1)
      expect(await readFile(join(dir, backup), 'utf8')).toBe(legacy)
    }),
)
it.each([
  '{',
  '{"version":3}',
  '{"version":1,"relations":[],"extra":1}',
  '{"version":2,"relations":[],"wakes":[{}]}',
])('never overwrites malformed or unknown records (case %#)', (content) =>
  onDisk(async (file, dir) => {
    const r = new DelegationRecords(file)
    await expect(r.load()).rejects.toThrow('不可读')
    await expect(track(r, 'new')).rejects.toThrow('不可读')
    expect(await readFile(file, 'utf8')).toBe(content)
    expect(await readdir(dir)).toEqual([name])
  }, content),
)
it('detects external file changes after loading', () =>
  onDisk(async (file) => {
    const r = new DelegationRecords(file)
    await r.load()
    await writeFile(file, '{"version":99}')
    await expect(track(r, 'new')).rejects.toThrow('写入失败')
    expect(await readFile(file, 'utf8')).toBe('{"version":99}')
  }))

it('protects all 500 outstanding rows, including restart, and evicts only the oldest settled row', async () => {
  const r = new DelegationRecords()
  const turns = Array.from({ length: 500 }, (_, i) => String(i))
  const { added } = await track(r, ...turns)
  for (const [i, outcome] of (
    ['claimed', 'restart', 'resuming', 'resume-unknown'] as const
  ).entries())
    await r.transition([added[i].id], ['pending'], outcome)
  await expect(track(r, '501')).rejects.toMatchObject({ reason: 'capacity' })
  expect((await track(r, ...turns)).existing.map((w) => w.id)).toEqual(added.map((w) => w.id))
  await r.transition([added[4].id, added[5].id], ['pending'], 'delivered')
  await expect(track(r, 'a', 'b', 'c')).rejects.toMatchObject({ reason: 'capacity' })
  expect((await track(r, 'a')).added).toHaveLength(1)
  expect(
    await r.transition(
      added.slice(4, 6).map((w) => w.id),
      ['delivered'],
      'dismissed',
    ),
  ).toMatchObject([{ turn: '5' }])
  expect((await track(r, '1')).existing[0].outcome).toBe('restart')
})
it('merges ungrouped members atomically, reuses identical groups and refuses partial overlap', async () => {
  const r = new DelegationRecords()
  const first = (await track(r, 'a')).added[0]
  const group = randomUUID()
  const members = [member('a'), member('b')]
  const merged = await r.trackBatch({ parent, members, group })
  expect(merged).toMatchObject({
    existing: [{ id: first.id, group }],
    added: [{ turn: 'b', group }],
  })
  expect(
    (await r.trackBatch({ parent, members: [...members].reverse(), group: randomUUID() })).existing,
  ).toMatchObject([{ group }, { group }])
  await expect(track(r, 'a')).rejects.toMatchObject({ reason: 'overlap' })
  await expect(
    r.trackBatch({ parent, members: [member('c'), member('a')], group: randomUUID() }),
  ).rejects.toMatchObject({ reason: 'overlap' })
  await expect(track(r, 'c', '')).rejects.toThrow()
  expect((await track(r, 'c', 'c')).added).toHaveLength(1)
})
it.each(['unwatched', 'takeover', 'disabled'] as const)(
  'reactivates %s with a new generation and rejects old callbacks',
  async (outcome) => {
    const r = new DelegationRecords()
    const [row] = (await track(r, 'a')).added
    await r.transition([row.id], ['pending'], outcome)
    expect(await track(r, 'a')).toMatchObject({
      reactivated: [{ id: row.id, generation: 2, outcome: 'pending' }],
    })
    expect(await r.transition([row.id], ['pending'], 'claimed', 1)).toEqual([])
    expect(await r.transition([row.id], ['pending'], 'claimed', 2)).toHaveLength(1)
    expect(await r.transition([row.id], ['pending'], 'read')).toEqual([])
  },
)
it.each([true, false])(
  'only one of read/claim wins, independently per parent, origin and turn (read first %s)',
  async (readFirst) => {
    const r = new DelegationRecords()
    const [a, b] = (await track(r, 'a', 'b')).added
    const other = (await r.trackBatch({ parent: 'agent-3-peer', members: [member('a')] })).added[0]
    const remote = (
      await r.trackBatch({ parent, members: [{ ...member('a'), origin: 'codexhost' }] })
    ).added[0]
    const read = () => r.consume(a),
      claim = () => r.transition([a.id], ['pending'], 'claimed')
    const [win, lose] = await Promise.all(readFirst ? [read(), claim()] : [claim(), read()])
    expect(win).toMatchObject([{ id: a.id, outcome: readFirst ? 'read' : 'claimed' }])
    expect(lose).toEqual([])
    for (const row of [b, other, remote])
      expect(await r.consume(row)).toMatchObject([{ id: row.id }])
    expect((await track(r, 'b')).existing[0].outcome).toBe('read')
  },
)
it('restores pending and uncertain rows without replay and releases them on an exact terminal read', () => {
  const outcomes = [
    'pending',
    'claimed',
    'restart',
    'resuming',
    'resuming',
    'resuming',
    'resume-unknown',
    'disabled',
  ]
  const wakes = outcomes.map((outcome, i) => ({
    ...member(String(i)),
    parent,
    id: randomUUID(),
    outcome,
    generation: 1,
    ...(i >= 3 && i <= 6 ? { resumeRun: 'r' + i } : {}),
  }))
  const content = JSON.stringify({ version: 2, relations: [], wakes })
  return onDisk(async (file) => {
    const r = new DelegationRecords(
      file,
      (id, run) => id === parent && (run === 'r3' || run === 'r6'),
    )
    const { existing } = await track(r, '0', '1', '2', '3', '4', '5', '6')
    expect(existing.map((w) => w.outcome)).toEqual([
      'restart',
      'lost',
      'restart',
      'resumed',
      'resume-unknown',
      'resume-unknown',
      'resume-unknown',
    ])
    expect(await readFile(file, 'utf8')).toBe(content)
    for (const i of [0, 4]) expect(await r.consume(wakes[i])).toMatchObject([{ outcome: 'read' }])
    expect((await disk(file)).wakes[4]).not.toHaveProperty('resumeRun')
    expect((await track(r, '7')).reactivated).toMatchObject([{ generation: 2 }])
  }, content)
})

it('settles oversized v1 history before pruning and backs up every byte before eviction', async () => {
  const wakes = Array.from({ length: 503 }, (_, i) => ({
    parent,
    child,
    turn: String(i),
    origin: 'local',
    outcome: ['pending', 'restart', 'claimed'][i % 3],
  }))
  const raw = JSON.stringify({ version: 1, relations: [], wakes })
  await onDisk(async (file, dir) => {
    const records = new DelegationRecords(file)
    await records.load()
    expect(await readdir(dir)).toEqual([name])
    vi.mocked(link).mockRejectedValueOnce(Object.assign(Error(), { code: 'ENOSPC' }))
    await expect(track(records, 'new')).rejects.toThrow('备份失败')
    expect(await readFile(file, 'utf8')).toBe(raw)
    const history = await track(records, ...wakes.slice(-500).map((w) => w.turn))
    expect(history.existing).toHaveLength(500)
    expect(history.existing.every((w) => w.outcome === 'lost')).toBe(true)
    expect(await readdir(dir)).toEqual([name])
    await track(records, 'new')
    expect(await readFile(join(dir, backup), 'utf8')).toBe(raw)
    const rows = (await disk(file)).wakes
    expect(rows).toHaveLength(500)
    expect(rows[0].turn).toBe('4')
    expect(rows.at(-1)).toMatchObject({ turn: 'new', outcome: 'pending' })
  }, raw)
})

it('rolls back a failed v2 batch including merges and generation changes', () =>
  onDisk(async (file) => {
    const records = new DelegationRecords(file)
    const { added } = await track(records, 'a', 'b')
    await records.transition([added[1].id], ['pending'], 'disabled')
    const before = await readFile(file)
    const input = { parent, members: ['a', 'b', 'c'].map(member), group: randomUUID() }
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(Error(), { code: 'ENOSPC' }))
    await expect(records.trackBatch(input)).rejects.toThrow('写入失败')
    expect(await readFile(file)).toEqual(before)
    expect(await records.trackBatch(input)).toMatchObject({
      existing: [{ id: added[0].id, group: input.group }],
      reactivated: [{ id: added[1].id, generation: 2 }],
      added: [{ turn: 'c' }],
    })
  }))

it('keeps disable ordered before a rapid reactivation even after transient write failure', () =>
  onDisk(async (file) => {
    const r = new DelegationRecords(file)
    const {
      added: [row],
    } = await track(r, 'a')
    expect((await disk(file)).wakes.at(-1)).toMatchObject({ outcome: 'pending', generation: 1 })
    vi.mocked(rename).mockRejectedValueOnce(Object.assign(Error(), { code: 'ENOSPC' }))
    const disabled = r.disable('local')
    const next = track(r, 'a')
    await expect(disabled).rejects.toThrow('写入失败')
    expect(await next).toMatchObject({ reactivated: [{ id: row.id, generation: 2 }] })
    expect((await disk(file)).wakes.at(-1)).toMatchObject({ outcome: 'pending', generation: 2 })
    expect(await r.transition([row.id], ['pending'], 'failed', 1)).toEqual([])
  }))

it('freezes queued batch inputs and conditional guards when submitted', async () => {
  const r = new DelegationRecords()
  const members = [member('original')]
  const result = r.trackBatch({ parent, members })
  members[0].turn = 'replacement'
  const {
    added: [row],
  } = await result
  expect(row.turn).toBe('original')
  const generations = new Map([[row.id, 2]])
  const stale = r.transition([row.id], ['pending'], 'claimed', generations)
  generations.set(row.id, 1)
  expect(await stale).toEqual([])
})

it.skipIf(process.platform === 'win32')(
  'never relies on a world-readable copy as the v1 backup',
  () =>
    onDisk(async (file, dir) => {
      const target = join(dir, backup)
      await writeFile(target, legacy, { mode: 0o644 })
      const { chmod } = await import('node:fs/promises')
      await chmod(target, 0o644)
      await track(new DelegationRecords(file), 'new')
      const alternate = join(
        dir,
        'session-delegation.v1.' +
          createHash('sha256').update(legacy).digest('hex').slice(0, 8) +
          '.bak',
      )
      expect((await stat(alternate)).mode & 0o777).toBe(0o600)
      expect(await readFile(alternate, 'utf8')).toBe(legacy)
      expect(await readFile(target, 'utf8')).toBe(legacy)
    }),
)

it('preserves legacy links and writes only creations, even across follow-ups and rollback', () =>
  onDisk(async (file) => {
    const records = new DelegationRecords(file)
    const sibling = 'agent-3-sibling'
    await records.assertPeer(child, parent)
    expect(records.isCreatedDescendant(parent, child)).toBe(false)
    const undo = await records.reserve({ parent, child: sibling, turn: 'new' })
    const before = await readFile(file, 'utf8')
    expect(JSON.parse(before).relations).toEqual([
      { parent, child, turn: 'old', source: 'legacy' },
      { parent, child: sibling, turn: 'new', source: 'created' },
    ])
    expect(records.isCreatedDescendant(parent, sibling)).toBe(true)
    await records.assertPeer(sibling, child)
    await expect(
      records.reserve({ parent: child, child: sibling, turn: 'replacement' }),
    ).rejects.toMatchObject({ reason: 'stale' })
    expect(await readFile(file, 'utf8')).toBe(before)
    expect(await records.children(parent)).toEqual([sibling, child])
    await undo()
    await undo()
    expect(await records.children(parent)).toEqual([child])
    expect(await new DelegationRecords(file).parentOf(child)).toBe(parent)
  }))

it('counts only creation edges as depth and permits peer follow-ups', async () => {
  const r = new DelegationRecords()
  const [a, b, c, d, e] = [1, 2, 3, 4, 5].map((n) => 'agent-' + n + '-chat')
  await r.reserve({ parent: a, child: b, turn: 'b' })
  await r.reserve({ parent: c, child: d, turn: 'd' })
  await r.assertPeer(b, c)
  await r.assertPeer(e, c)
  await r.assertPeer(d, a)
  await r.assertPeer(d, e)
  const last = 'agent-6-last'
  await r.reserve({ parent: d, child: last, turn: 'last' })
  expect(r.isCreatedDescendant(c, last)).toBe(true)
  await expect(r.assertNewChild(last)).rejects.toMatchObject({ reason: 'depth' })
  await expect(r.assertInterruptTarget(d, c)).rejects.toMatchObject({ reason: 'cycle' })
  await r.assertInterruptTarget(d, a)
  for (const id of [a, 'bot-worker-1']) {
    await expect(r.assertPeer(a, id)).rejects.toThrow()
    await expect(r.assertInterruptTarget(a, id)).rejects.toThrow()
  }
})

it('retains legacy and created ancestry across restart without promoting a follow-up', () =>
  onDisk(async (file) => {
    const r = new DelegationRecords(file)
    const grandchild = 'agent-3-grandchild'
    const sibling = 'agent-4-sibling'
    await r.reserve({ parent: child, child: grandchild, turn: 'third' })
    await r.reserve({ parent, child: sibling, turn: 'other' })
    const cousin = 'agent-5-cousin'
    await r.reserve({ parent: sibling, child: cousin, turn: 'cousin' })
    await r.assertPeer(sibling, child)
    const restored = new DelegationRecords(file)
    await restored.load()
    expect(await restored.parentOf(child)).toBe(parent)
    expect(await restored.parentOf(sibling)).toBe(parent)
    await expect(restored.assertNewChild(grandchild)).rejects.toMatchObject({ reason: 'depth' })
    for (const id of [parent, child]) {
      await expect(restored.assertInterruptTarget(grandchild, id)).rejects.toMatchObject({
        reason: 'cycle',
      })
      await restored.assertPeer(grandchild, id)
    }
    await restored.assertInterruptTarget(child, sibling)
    await restored.assertInterruptTarget(grandchild, cousin)
    await expect(restored.assertInterruptTarget(child, child)).rejects.toMatchObject({
      reason: 'cycle',
    })
    expect(restored.isCreatedDescendant(parent, grandchild)).toBe(false)
    expect(restored.isCreatedDescendant(parent, cousin)).toBe(true)
  }))

it('permanently frees only the deleted parent’s resumptions, across origins and repeated deletion', () =>
  onDisk(
    async (file) => {
      const records = new DelegationRecords(file)
      const { added } = await track(records, 'restart', 'resume-unknown', 'resuming', 'active')
      for (const row of added.slice(0, 3))
        await records.transition([row.id], ['pending'], row.turn as WatchRecord['outcome'])
      const other = 'agent-3-other'
      const {
        added: [remote],
      } = await records.trackBatch({
        parent,
        members: [{ ...member('remote'), origin: 'codexhost' }],
      })
      await records.transition([remote.id], ['pending'], 'restart')
      const {
        added: [sibling],
      } = await records.trackBatch({ parent: other, members: [member('restart')] })
      await records.transition([sibling.id], ['pending'], 'restart')
      await Promise.all([records.removeResumptions(parent), records.removeResumptions(parent)])
      expect((await disk(file)).wakes.map((w) => w.turn)).toEqual(['active', 'restart'])
      expect(await records.children(parent)).toEqual([child])
    },
    JSON.stringify({
      version: 2,
      relations: [{ parent, child, turn: 'original', source: 'created' }],
      wakes: [],
    }),
  ))

it('claims all or none by parent and record id, and ignores stale settlements and dismissals', async () => {
  const r = new DelegationRecords()
  const {
    added: [a, b],
  } = await track(r, 'a', 'b')
  const check = () => {}
  await r.transition([a.id], ['pending'], 'restart')
  await expect(r.claimResume(parent, [a.id, b.id], 'r', check)).rejects.toThrow('变化')
  await expect(r.claimResume('agent-3-other', [a.id], 'r', check)).rejects.toThrow('变化')
  await r.dismiss('agent-3-other', [a.id], check)
  expect(await r.interrupted(parent)).toMatchObject([{ id: a.id }])
  await r.transition([b.id], ['pending'], 'restart')
  const results = await Promise.allSettled(
    ['r', 'other'].map((run) => r.claimResume(parent, [a.id, b.id], run, check)),
  )
  expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
  expect(await r.settleResume(parent, [a.id, b.id], 'other', 'resumed')).toEqual([])
  await r.dismiss(parent, [a.id], check)
  await r.settleResume(parent, [a.id], 'r', 'resume-unknown')
  await r.settleResume(parent, [b.id], 'r', 'restart')
  const rows = await r.interrupted(parent)
  expect(rows).toMatchObject([
    { id: a.id, outcome: 'resume-unknown', resumeRun: 'r' },
    { id: b.id, outcome: 'restart' },
  ])
  expect(rows[1]).not.toHaveProperty('resumeRun')
  await r.dismiss(parent, [a.id], check)
  expect(await r.interrupted(parent)).toMatchObject([{ id: b.id }])
})

it.each(['claimed-resume', 'registered', 'received', 'before-settlement', 'evicted', 'succeeded'])(
  'recovers a crash at %s without retrying a reserved message',
  (stage) =>
    onDisk(
      async (file) => {
        const r = new DelegationRecords(file)
        const {
          added: [row],
        } = await track(r, 'turn')
        await r.transition([row.id], ['pending'], 'restart')
        const rows = await r.claimResume(parent, [row.id], 'resume', () => {})
        const state = new AgentRuntimeStateStore()
        const input = { conversationId: parent, runId: 'resume', workspaceKey: '/demo' }
        if (stage !== 'claimed-resume') await state.beginRun(input)
        if (stage !== 'claimed-resume' && stage !== 'registered') {
          const attempt = new ResumeAttempt(parent, input.runId, rows, () => {})
          attempt.dispatch('codex', input as never)
          attempt.event({ ...input, type: 'system', data: { subtype: 'supplement_ready' } })
          expect((await attempt.result).outcome).toBe('resumed')
          if (stage !== 'received')
            await state.finishRun(
              parent,
              input.runId,
              stage === 'before-settlement' ? 'failed' : 'succeeded',
            )
        }
        if (stage === 'evicted') {
          for (let i = 0; i < 500; i++) {
            const runId = 'later-' + i
            await state.beginRun({ ...input, runId })
            await state.finishRun(parent, runId, 'succeeded')
          }
          expect(state.getRun(parent, input.runId)).toBeNull()
        }
        const restored = new DelegationRecords(
          file,
          (id, run) => state.getRun(id, run)?.status === 'succeeded',
        )
        const { existing } = await track(restored, 'turn')
        expect(existing).toMatchObject([
          { id: row.id, outcome: stage === 'succeeded' ? 'resumed' : 'resume-unknown' },
        ])
        await expect(restored.claimResume(parent, [row.id], 'retry', () => {})).rejects.toThrow()
      },
      JSON.stringify({ version: 2, relations: [], wakes: [] }),
    ),
)

it('drains a settlement queued after shutdown started during the claim write', () =>
  onDisk(
    async (file) => {
      const { fixture } = await import('./local-test-fixture')
      const { open, c, state } = await fixture(file)
      await state.finishRun(c.id, c.runId, 'succeeded')
      await state.beginRun({ conversationId: child, runId: 'turn', workspaceKey: c.path })
      await state.finishRun(child, 'turn', 'succeeded')
      const {
        added: [row],
      } = await track(open.records, 'turn')
      await open.records.transition([row.id], ['pending'], 'restart')
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
      let frozen!: Promise<void>
      const order: string[] = []
      vi.mocked(rename)
        .mockImplementationOnce(async (from, to) => {
          frozen = open.wake.suspend().then(() => {
            order.push('frozen')
          })
          await actual.rename(from, to)
        })
        .mockImplementationOnce(async (from, to) => {
          await actual.rename(from, to)
          order.push('settled')
        })
      const submit = vi.fn()
      const result = await open.wake.resumptions.send(
        { ...c, check: () => {} },
        'resume',
        { operationId: 'op', ids: [row.id] },
        submit,
      )
      await frozen
      expect(result.success).toBe(false)
      expect(submit).not.toHaveBeenCalled()
      expect((await disk(file)).wakes[0].outcome).toBe('restart')
      expect(order).toEqual(['settled', 'frozen'])
      open.dispose()
    },
    JSON.stringify({ version: 2, relations: [], wakes: [] }),
  ))
