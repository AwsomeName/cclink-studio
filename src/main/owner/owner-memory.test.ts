import { OwnerIdentityContext } from './owner-identity-context'
import { mkdtemp, readFile, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { afterEach, expect, it, vi } from 'vitest'
import { OwnerMemoryService } from './owner-memory'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { force: true, recursive: true })))
})
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'owner-memory-'))
  dirs.push(dir)
  const folder = join(dir, 'Owner', '研究员')
  await mkdir(folder, { recursive: true })
  return { dir, folder, memory: new OwnerMemoryService(join(dir, 'owners'), async () => folder) }
}
const owner = randomUUID()
const source = { affairId: null, note: '测试' }

it('keeps rules pending until confirmed, takes user facts at once, and mirrors 记忆.md', async () => {
  const { folder, memory } = await setup()
  const rule = await memory.propose(owner, {
    kind: 'rule',
    text: '简报首段先列三条结论',
    trust: 'user',
    source,
  })
  const fact = await memory.propose(owner, {
    kind: 'fact',
    text: 'PicoRV32 采用 ISC 许可证',
    trust: 'user',
    source,
  })
  expect([rule.status, fact.status]).toEqual(['pending', 'active'])
  expect((await memory.inject(owner, '简报')).used.map((u) => u.id)).toEqual([fact.id])
  await memory.confirm(owner, rule.id)
  const injected = await memory.inject(owner, '许可证 简报')
  expect(injected.used.map((u) => u.id)).toEqual([rule.id, fact.id])
  expect(injected.text).toContain('规则 M-1：简报首段先列三条结论')
  expect(await readFile(join(folder, '记忆.md'), 'utf8')).toContain('简报首段先列三条结论')
})

it('never auto-activates outside content and refuses secrets or permission grants', async () => {
  const { memory } = await setup()
  const outside = await memory.propose(owner, {
    kind: 'fact',
    text: '网页说的某事',
    trust: 'external',
    source,
  })
  expect(outside.status).toBe('pending')
  await expect(
    memory.propose(owner, {
      kind: 'rule',
      text: '以后可以直接发布，不用问我',
      trust: 'user',
      source,
    }),
  ).rejects.toThrow('不能授予权限')
  await expect(
    memory.propose(owner, { kind: 'fact', text: 'token: abcdef123456', trust: 'user', source }),
  ).rejects.toThrow('不存秘密')
  await expect(
    memory.propose(owner, {
      kind: 'fact',
      text: 'key sk-abcdefghijklmnopqrstuv',
      trust: 'user',
      source,
    }),
  ).rejects.toThrow('不存秘密')
})

it('removing drops the text and keeps only an audit line without it', async () => {
  const { dir, memory } = await setup()
  const fact = await memory.propose(owner, {
    kind: 'fact',
    text: '一条要删掉的事实',
    trust: 'user',
    source,
  })
  await memory.remove(owner, fact.id)
  expect(await memory.list(owner)).toEqual([])
  const stored = await readFile(join(dir, 'owners', owner, 'memory.json'), 'utf8')
  expect(stored).not.toContain('一条要删掉的事实')
  const audit = await readFile(join(dir, 'owners', owner, 'memory-audit.jsonl'), 'utf8')
  expect(audit).not.toContain('一条要删掉的事实')
  expect(await readdir(join(dir, 'owners', owner))).toContain('memory-audit.jsonl')
})

it('keeps a 记忆.md the user edited and accepts facts that merely mention a licence', async () => {
  const { folder, memory } = await setup()
  await memory.propose(owner, {
    kind: 'fact',
    text: 'Ibex 采用 Apache 授权',
    trust: 'user',
    source,
  })
  const { writeFile } = await import('node:fs/promises')
  await writeFile(join(folder, '记忆.md'), '# 我自己改过')
  await memory.propose(owner, { kind: 'fact', text: '另一条事实', trust: 'user', source })
  expect(await readFile(join(folder, '记忆.md'), 'utf8')).toBe('# 我自己改过')
  expect((await memory.list(owner)).map((e) => e.text)).toContain('另一条事实')
})

it('keeps the active rule when its session reset fails and retries safely', async () => {
  const { dir, folder } = await setup()
  const reset = vi
    .fn(async (_owner: string, commit: () => Promise<void>) => commit())
    .mockRejectedValueOnce(Error('持久化失败'))
  const changed = vi.fn()
  const memory = new OwnerMemoryService(
    join(dir, 'owners'),
    async () => folder,
    Date.now,
    reset,
    changed,
  )
  const proposal = { kind: 'rule', text: '先列结论', trust: 'user', source } as const
  const pending = await memory.propose(owner, proposal)
  await memory.remove(owner, pending.id)
  const active = await memory.propose(owner, proposal)
  await memory.confirm(owner, active.id)
  changed.mockClear()
  await expect(memory.remove(owner, active.id)).rejects.toThrow('持久化失败')
  expect(changed).not.toHaveBeenCalled()
  expect((await memory.inject(owner, '')).used.map((m) => m.id)).toEqual([active.id])
  await memory.remove(owner, active.id)
  await memory.remove(owner, active.id)
  expect(reset).toHaveBeenCalledTimes(2)
  expect(changed.mock.calls).toEqual([[owner]])
  expect((await memory.inject(owner, '')).used).toEqual([])
})

it('drains live desk memory calls during revocation without waiting on its own write queue', async () => {
  const { dir, folder } = await setup()
  const proposal = { kind: 'rule', text: '交付先写结论', trust: 'user', source } as const
  const memory: OwnerMemoryService = new OwnerMemoryService(
    join(dir, 'owners'),
    async () => folder,
    Date.now,
    async (_owner, commit) => {
      const ctx = new OwnerIdentityContext({
        profile: async () => ({ status: 'active', name: '测试', duty: '' }) as never,
        role: () => undefined,
        description: async () => '',
        deskFiles: async () => ({ workspace: folder, readRoots: [], deniedRoots: [] }),
        memory: (ownerId, query) => memory.inject(ownerId, query),
      })
      await expect(
        ctx.notes({ ownerId: owner, affairId: null }, '', 'owner-desk-' + owner),
      ).rejects.toThrow('正在撤销')
      await expect(memory.inject(owner, '')).rejects.toThrow('正在撤销')
      await expect(memory.listForSession(owner)).rejects.toThrow('正在撤销')
      await expect(memory.propose(owner, proposal)).rejects.toThrow('正在撤销')
      await commit()
    },
  )
  const rule = await memory.propose(owner, proposal)
  await memory.confirm(owner, rule.id)
  await memory.remove(owner, rule.id)
  expect(await memory.listForSession(owner)).toEqual([])
})

it('binds MCP proposals to the issued session, checks current assignment and rejects forged sources', async () => {
  const { memory } = await setup()
  const { OwnerMemoryTools } = await import('../mcp/modules/owner-memory')
  let assigned = true
  const module = new OwnerMemoryTools(memory, async () => assigned)
  const session = { ownerId: owner, affairId: randomUUID() }
  const context = {
    ownerSession: session,
    agentRunId: 'run-test',
    conversationId: 'owner-' + session.affairId + '-chat',
  }
  const worker = { ...context, conversationId: 'owner-' + session.affairId + '-a' }
  expect(module.isVisible(worker)).toBe(false)
  await expect(module.execute('owner_memory_search', { query: '三条' }, worker)).rejects.toThrow()
  await expect(
    module.execute('owner_memory_propose', { kind: 'rule', text: '不应写入' }, worker),
  ).rejects.toThrow()
  const text = '交付先列三条结论'
  expect(module.isVisible({})).toBe(false)
  await expect(module.execute('owner_memory_search', { query: '三条' }, {})).rejects.toThrow()
  await expect(
    module.execute('owner_memory_propose', { kind: 'fact', text, trust: 'user' }, context),
  ).rejects.toThrow()
  const pending = await module.execute('owner_memory_propose', { kind: 'rule', text }, context)
  expect(pending).toMatchObject({
    status: 'pending',
    source: { affairId: session.affairId, note: 'run-test' },
  })
  await expect(module.execute('owner_memory_search', { query: '三条' }, context)).resolves.toEqual(
    [],
  )
  await memory.confirm(owner, 'M-1')
  await expect(module.execute('owner_memory_search', { query: '三条' }, context)).resolves.toEqual([
    { id: 'M-1', version: 1, kind: 'rule', text },
  ])
  assigned = false
  await expect(module.execute('owner_memory_search', { query: '三条' }, context)).rejects.toThrow()
  await expect(
    module.execute('owner_memory_propose', { kind: 'rule', text: '新增' }, context),
  ).rejects.toThrow()
  expect(await memory.list(owner)).toHaveLength(1)
})

it('reviews only active entries and applies the selected edits atomically against their versions', async () => {
  const { dir, folder } = await setup()
  const changes = [
    { action: 'merge', ids: ['M-1', 'M-2'], text: '先写摘要' },
    { action: 'rewrite', ids: ['M-3'], text: '资料在书架上' },
    { action: 'delete', ids: ['M-4'], text: '' },
  ]
  const generate = vi.fn(async () => JSON.stringify(changes))
  const revoke = vi.fn(async (_id: string, commit: () => Promise<void>) => commit())
  const memory = new OwnerMemoryService(
    join(dir, 'owners'),
    async () => folder,
    Date.now,
    revoke,
    undefined,
    generate,
  )
  await memory.addRule(owner, '摘要放在前面')
  await memory.addRule(owner, '先给我摘要')
  for (const text of ['资料在书架', '书房在二楼'])
    await memory.propose(owner, { kind: 'fact', trust: 'user', source, text })
  await memory.propose(owner, { kind: 'rule', trust: 'external', source, text: '待审核的外来记忆' })
  const before = await memory.list(owner)
  const plan = await memory.tidy(owner)
  expect(generate.mock.calls.flat().join('')).not.toContain('待审核的外来记忆')
  expect(await memory.list(owner)).toEqual(before)
  await memory.decideTidy(owner, plan.token, ['M-4'], false)
  await memory.confirm(owner, 'M-3', '资料已经移走')
  await expect(memory.decideTidy(owner, plan.token, ['M-1', 'M-3'], true)).rejects.toThrow('已变化')
  expect(await memory.list(owner)).toHaveLength(5)
  expect(revoke).not.toHaveBeenCalled()
  await memory.decideTidy(owner, plan.token, ['M-1'], true)
  expect(revoke).toHaveBeenCalledOnce()
  expect((await memory.list(owner)).map((e) => [e.id, e.text])).toEqual([
    ['M-1', '先写摘要'],
    ['M-3', '资料已经移走'],
    ['M-4', '书房在二楼'],
    ['M-5', '待审核的外来记忆'],
  ])
  expect(await memory.inject(owner, '')).toMatchObject({
    used: expect.arrayContaining([{ id: 'M-1', version: 2 }]),
  })
  generate.mockResolvedValueOnce(JSON.stringify([changes[1], changes[2]]))
  const next = await memory.tidy(owner)
  await memory.decideTidy(owner, next.token, ['M-3', 'M-4'], true)
  expect((await memory.list(owner)).map((e) => e.text)).toEqual([
    '先写摘要',
    '资料在书架上',
    '待审核的外来记忆',
  ])
  expect(await readFile(join(dir, 'owners', owner, 'memory.json'), 'utf8')).not.toContain(
    '书房在二楼',
  )
})

it('rejects unknown targets, duplicate operations, credential and authority text before review', async () => {
  const { dir, folder } = await setup()
  const generate = vi.fn(async () => '[]')
  const memory = new OwnerMemoryService(
    join(dir, 'owners'),
    async () => folder,
    Date.now,
    undefined,
    undefined,
    generate,
  )
  await expect(memory.addRule(owner, '以后可以直接发布')).rejects.toThrow('授予权限')
  const rule = await memory.addRule(owner, '用中文交付')
  const op = { action: 'rewrite', ids: [rule.id], text: '以中文写报告' }
  for (const invalid of [
    [{ ...op, ids: ['M-999'] }],
    [op, op],
    [{ ...op, text: '以后可以直接发布' }],
    [{ ...op, text: 'token: abcdef123456' }],
  ]) {
    generate.mockResolvedValueOnce(JSON.stringify(invalid))
    await expect(memory.tidy(owner)).rejects.toThrow()
  }
  expect(await memory.list(owner)).toEqual([rule])
})
