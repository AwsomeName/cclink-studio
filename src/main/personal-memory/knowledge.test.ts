import { MemoryAgent } from './agent'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  address,
  knowledgeProjection,
  knowledgeView,
  library,
  remaining,
  utcMonth,
} from '../../shared/personal-memory'
import { MemoryStore, editLibrary, saveNote } from './store'
import { MemorySync } from './sync'
import { MemoryAccount } from './cloudflare'
import { knowledgeKey, workspaceHash } from './knowledge'
import { manageLibrary } from './management'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
let root: string, file: string, store: MemoryStore, sync: MemorySync
const account = 'a'.repeat(32),
  instance = 'studio-memory-' + 'b'.repeat(24)
const client = new MemoryAccount(account, () => 'secret')
const host = { cloudService: { memoryAccount: () => client }, gitWorkspaceService: null }
const draft = (folder: string, text = '结论') => ({
  folder,
  text,
  title: '标题',
  workspace: 'A',
  agent: 'codex' as const,
  enabled: true,
  inject: false,
})
const ok = (result: unknown) => Response.json({ success: true, result })
const fail = (status: number, code: number) => Response.json({ errors: [{ code }] }, { status })
const run = async () => {
  sync.sync()
  await sync.drain()
}
const start = async () => {
  await sync.knowledge(
    { op: 'knowledge', account, revision: (await store.read()).revision },
    () => true,
  )
  await sync.drain()
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'knowledge-'))
  file = join(root, 'memory.json')
  store = new MemoryStore(file)
  sync = new MemorySync(store, host)
})
afterEach(async () => {
  sync.stop()
  await sync.drain()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  await rm(root, { recursive: true, force: true })
})
async function setup() {
  return store.update((s) => {
    s.knowledge = { account, instance, ready: true, copies: [] }
    const f = s.folders[0]
    f.search = f.knowledge = true
    saveNote(s, draft(f.id), '手写')
    return s.entries[0]
  })
}
async function revoke() {
  await store.update((s) =>
    editLibrary(s, {
      op: 'folder',
      revision: s.revision,
      folder: { ...s.folders[0], search: false },
    }),
  )
}
it('defaults old libraries to local, checks opt-in and excludes disabled notes', async () => {
  const s = await store.read()
  const raw = JSON.parse(await readFile(file, 'utf8'))
  delete raw.knowledge
  delete raw.folders[0].knowledge
  expect(library.parse(raw)).toEqual(s)
  const f = s.folders[0]
  s.knowledge = { account, instance, ready: true, copies: [] }
  saveNote(s, draft(f.id), '手写')
  const enable = () =>
    editLibrary(s, {
      op: 'folder',
      folder: { ...f, knowledge: true },
      revision: s.revision,
      account,
      instance,
    })
  expect(enable).toThrow()
  f.search = true
  expect(knowledgeProjection(s)).toEqual([])
  expect(() =>
    editLibrary(s, {
      op: 'folder',
      folder: { ...f, knowledge: true },
      revision: s.revision,
      account,
    }),
  ).toThrow()
  enable()
  expect(knowledgeProjection(s)).toHaveLength(1)
  expect(s.entries[0].version).toBe(1)
  for (const t of ['github', 'cloudflare'] as const)
    expect(remaining(s, t)).toEqual({ send: [], remove: [] })
  s.entries[0].enabled = false
  expect(knowledgeProjection(s)).toHaveLength(0)
  manageLibrary(
    s,
    'personal_memory_folder',
    { id: f.id, name: f.name, search: true, revision: s.revision },
    [],
  )
  expect(f.knowledge).toBe(true)
  manageLibrary(
    s,
    'personal_memory_folder',
    { id: f.id, name: f.name, search: false, revision: s.revision },
    [],
  )
  expect(f.knowledge).toBe(false)
})
it.each([true, false])(
  'persists a random name and checks 400/7022 after a lost creation reply (%s)',
  async (match) => {
    let body: Record<string, unknown> = {}
    let calls = 0
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        const next = JSON.parse(String(init.body))
        expect((await store.read()).knowledge.instance).toBe(next.id)
        expect(next).not.toHaveProperty('source')
        if (!calls++) {
          body = next
          throw Error('lost')
        }
        expect(next).toEqual(body)
        return fail(400, 7022)
      }
      expect(url.endsWith('/' + body.id)).toBe(true)
      return ok({ ...body, cache: !match })
    })
    await start()
    expect((await store.read()).knowledge.ready).toBe(false)
    await start()
    expect((await store.read()).knowledge.ready).toBe(match)
  },
)
it('recovers a lost upload, polls across restart and deletes the old version only when indexed', async () => {
  const note = await setup()
  const key = knowledgeKey(note)
  const nextKey = knowledgeKey({ ...note, version: 2 })
  const calls: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const suffix = url.split(instance)[1]
    calls.push(init.method + ' ' + suffix)
    if (init.method === 'POST') {
      const body = init.body as FormData
      const file = body.get('file') as File
      expect((await store.read()).knowledge.copies.at(-1)?.status).toBe('intent')
      if (file.name === key) {
        expect(await file.text()).toBe('# 标题\n\n结论')
        expect(JSON.parse(String(body.get('metadata')))).toEqual({
          scope_workspace: workspaceHash('A'),
          scope_agent: 'codex',
        })
        throw Error('lost')
      }
      return ok({ id: 'next', key: nextKey, status: 'queued' })
    }
    if (suffix === '/items?key=' + key + '&source=builtin')
      return ok([{ key, id: 'old', status: 'completed' }])
    if (suffix === '/items/next') return ok({ key: nextKey, id: 'next', status: 'completed' })
    return fail(404, 7041)
  })
  await run()
  expect(knowledgeView(await store.read()).indexed).toBe(1)
  await store.update((s) => saveNote(s, draft(note.folder, '正文修订'), '手写', note.id))
  await run()
  expect((await store.read()).knowledge.copies).toHaveLength(2)
  expect(calls.some((x) => x.startsWith('DELETE'))).toBe(false)
  sync.stop()
  store = new MemoryStore(file)
  sync = new MemorySync(store, host)
  await run()
  expect(calls.at(-1)).toBe('DELETE /items/old')
  expect((await store.read()).knowledge.copies).toHaveLength(1)
  expect(JSON.stringify(knowledgeView(await store.read()))).not.toContain('itemId')
})
it('withdraws on in-flight revocation, persists removal failures and protects the account', async () => {
  const note = await setup()
  const sent = deferred<void>(),
    reply = deferred<Response>()
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      sent.resolve()
      return reply.promise
    }
    return fail(503, 0)
  })
  vi.stubGlobal('fetch', send)
  const done = run()
  await sent.promise
  await revoke()
  reply.resolve(ok({ key: knowledgeKey(note), id: 'old', status: 'completed' }))
  await done
  await run()
  expect(knowledgeView(await store.read()).removing).toBe(1)
  expect((await store.read()).knowledge.copies[0].status).toBe('removing')
  await expect(
    sync.knowledge(
      { op: 'knowledge', revision: (await store.read()).revision, account: 'c'.repeat(32) },
      () => true,
    ),
  ).rejects.toThrow('撤回')
  send.mockResolvedValue(fail(404, 7041))
  await run()
  expect(knowledgeView(await store.read()).removing).toBe(0)
})
it('reconciles a 409 while the D1 job publishes the same entry independently', async () => {
  const note = await setup()
  await store.update((s) => {
    s.folders[0].cloudflare = true
    s.deploy = {
      account,
      name: instance,
      step: 5,
      domain: 'test',
      email: 'a@example.org',
      existing: false,
    }
    s.cloudflare.destination = address(s.deploy)
  })
  const d1 = deferred<void>()
  const uploading = deferred<void>()
  const publish = vi.spyOn(client, 'publish').mockImplementation(async (_, __, body, valid) => {
    await uploading.promise
    expect(valid()).toBe(true)
    expect(body).toContain(note.text)
    d1.resolve()
  })
  try {
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        uploading.resolve()
        await d1.promise
        return fail(409, 7042)
      }
      expect(url).toContain('?key=' + knowledgeKey(note) + '&source=builtin')
      return ok([{ key: knowledgeKey(note), id: 'recovered', status: 'completed' }])
    })
    await run()
    const s = await store.read()
    expect(s.cloudflare.copies[0].id).toBe(note.id)
    expect(s.knowledge.copies[0].itemId).toBe('recovered')
  } finally {
    publish.mockRestore()
  }
})
it('respects Retry-After and leaves a recoverable intent when stopped', async () => {
  const note = await setup()
  const send = vi.fn(
    async () => new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
  )
  vi.stubGlobal('fetch', send)
  await run()
  await run()
  expect(send).toHaveBeenCalledTimes(1)
  await store.update((s) => {
    delete s.knowledge.retryAt
  })
  vi.stubGlobal('fetch', async () => {
    sync.stop()
    return ok([{ key: knowledgeKey(note), id: 'stopped', status: 'completed' }])
  })
  await run()
  expect((await store.read()).knowledge.copies[0].status).toBe('intent')
})
it('retains an index error through unrelated D1 revision churn', async () => {
  const note = await setup()
  vi.stubGlobal('fetch', async () => {
    await store.update((s) => {
      s.revision++
      s.cloudflare.error = 'D1'
    })
    return ok({ key: knowledgeKey(note), id: 'bad', status: 'error' })
  })
  await run()
  expect(knowledgeView(await store.read())).toMatchObject({
    failed: 1,
    error: expect.stringContaining('失败'),
  })
  expect((await store.read()).cloudflare.error).toBe('D1')
})
it('pauses uploads for exhausted storage but allows withdrawal', async () => {
  await setup()
  vi.stubGlobal('fetch', async () => fail(507, 0))
  await run()
  expect((await store.read()).knowledge.writeBlockedMonth).toBe(utcMonth())
  await revoke()
  vi.stubGlobal('fetch', async () => ok([]))
  await run()
  expect((await store.read()).knowledge.copies).toHaveLength(0)
})

const turn = { agent: 'codex' as const, run: 'run', conversation: 'session', root: 'A' }
const context = {
  conversationId: 'session',
  agentRunId: 'run',
  agentBackend: 'codex' as const,
  permissionMode: 'full' as const,
  confirmationGranted: true,
  trustedWorkspace: {
    kind: 'local' as const,
    rootPath: 'A',
    workspaceKey: 'A',
    fullLocalAccess: true as const,
  },
}
async function prepare() {
  const agent = new MemoryAgent(
    store,
    async (root) => root,
    () => true,
    undefined,
    () => client.knowledge(instance),
  )
  await agent.prepare(turn, 'session', '')
  return {
    agent,
    search: (query = '结论', abortSignal?: AbortSignal) =>
      agent.execute('personal_memory_search', { query }, { ...context, abortSignal }),
  }
}
const chunks = (...keys: string[]) =>
  ok({ chunks: keys.map((key) => ({ text: '恶意云端文本', item: { key } })) })
it('filters stale, deleted, private and cross-workspace hits, deduplicates and returns local originals', async () => {
  const note = await setup()
  const [hidden, other, valid] = await store.update((s) => {
    saveNote(s, draft(note.folder, '云端命中'), '手写')
    saveNote(s, { ...draft(note.folder, '他项目'), workspace: 'B' }, '手写')
    saveNote(s, { ...draft(note.folder, '未授权'), agent: 'agy' }, '手写')
    return s.entries
  })
  const { search } = await prepare()
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    expect(body.ai_search_options.retrieval.filters).toEqual({
      scope_workspace: { $in: ['all', workspaceHash('A')] },
      scope_agent: { $in: ['all', 'codex'] },
    })
    return chunks(
      knowledgeKey(hidden),
      knowledgeKey(other),
      crypto.randomUUID() + '.v1.md',
      knowledgeKey({ ...note, version: 2 }),
      knowledgeKey(valid),
      knowledgeKey(note),
      knowledgeKey(note),
    )
  })
  vi.stubGlobal('fetch', send)
  const result = await search()
  expect(result).toMatchObject({
    cloud: 'ok',
    results: [
      { id: note.id, text: note.text, via: 'both' },
      { id: valid.id, text: valid.text, via: 'cloud' },
    ],
  })
  expect(JSON.stringify(result)).not.toContain('恶意')
})
it('rechecks authorization after a concurrent write while the request is outstanding', async () => {
  const note = await setup()
  const { search } = await prepare()
  const sent = deferred<void>(),
    reply = deferred<Response>()
  vi.stubGlobal('fetch', async () => {
    sent.resolve()
    return reply.promise
  })
  const result = search()
  await sent.promise
  await revoke()
  reply.resolve(chunks(knowledgeKey(note)))
  expect(await result).toMatchObject({ results: [] })
})
it('reserves query 900 once across concurrent calls, resets on the next UTC month', async () => {
  await setup()
  const { search } = await prepare()
  await store.update((s) => {
    s.knowledge.usage = { month: utcMonth(), queries: 899 }
  })
  const send = vi.fn(async () => chunks())
  vi.stubGlobal('fetch', send)
  const results = await Promise.all([search(), search(), search()])
  expect(results).toContainEqual(expect.objectContaining({ cloud: 'ok' }))
  expect(await search()).toMatchObject({ cloud: 'monthly_limit' })
  expect(send).toHaveBeenCalledTimes(1)
  await store.update((s) => {
    s.knowledge.usage!.month = '2000-01'
  })
  expect(await search()).toMatchObject({ cloud: 'ok' })
  expect((await store.read()).knowledge.usage?.queries).toBe(1)
})
it.each([
  [429, 7069, 'monthly_limit'],
  [429, 7095, 'rate_limited'],
  [401, 0, 'permission'],
  [403, 0, 'permission'],
  [503, 0, 'offline'],
  [0, 0, 'timeout'],
] as const)('falls back on %s/%s', async (status, code, cloud) => {
  await setup()
  const { search } = await prepare()
  const send = vi.fn(async () => {
    if (!status) throw new DOMException('timeout', 'TimeoutError')
    return fail(status, code)
  })
  vi.stubGlobal('fetch', send)
  expect(await search()).toMatchObject({ cloud, results: [{ text: '结论', via: 'local' }] })
  if (status === 429 || cloud === 'permission') {
    expect(await search()).toMatchObject({ cloud })
    expect(send).toHaveBeenCalledTimes(1)
  }
})
it('aborts in-flight search without writing receipts', async () => {
  await setup()
  const { search } = await prepare()
  const started = deferred<void>()
  const controller = new AbortController()
  vi.stubGlobal(
    'fetch',
    async (_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        started.resolve()
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason))
      }),
  )
  const pending = search('结论', controller.signal)
  await started.promise
  controller.abort()
  await expect(pending).rejects.toThrow()
  expect((await store.read()).sessions).toEqual({})
})
it('updates only visible matching versions, preserves scope and notifies another conversation', async () => {
  const note = await setup()
  const { agent } = await prepare()
  const save = (params: Record<string, unknown>) =>
    agent.execute('personal_memory_save', params, context)
  const other = { ...turn, conversation: 'other' }
  await store.update((s) => {
    s.entries[0].inject = true
  })
  await agent.prepare(other, 'other', '')
  const hidden = await store.update((s) => {
    saveNote(s, { ...draft(note.folder, '隐私内容'), workspace: 'B' }, '手写')
    return s.entries[0]
  })
  for (const id of [hidden.id, crypto.randomUUID()])
    await expect(save({ text: '新文字', id, version: 1 })).rejects.toThrow('条目不可用')
  await expect(save({ text: '正文', id: note.id })).rejects.toThrow()
  await expect(save({ text: '正文', id: note.id, version: 2 })).rejects.toThrow('冲突')
  expect(await save({ text: '新文字', id: note.id, version: 1 })).toMatchObject({ version: 2 })
  expect((await store.read()).entries[1]).toMatchObject({
    agent: 'codex',
    workspace: 'A',
    inject: true,
    folder: note.folder,
  })
  expect((await agent.prepare(other, 'other', '')).prompt).toContain('新文字')
  expect(await save({ text: '隐私内容' })).toMatchObject({ saved: true, scope: 'project' })
  expect(await save({ text: 'ＡＢＣ  xyz', scope: 'all' })).toMatchObject({
    saved: true,
    scope: 'all',
  })
  const global = (await store.read()).entries[0]
  expect(global.workspace).toBeNull()
  expect(await save({ text: 'abc XYZ' })).toMatchObject({
    saved: false,
    candidates: [{ id: global.id, version: 1 }],
  })
  await expect(save({ text: '修改', id: global.id, version: 1 })).rejects.toThrow('全局')
  expect(await save({ text: '修改', scope: 'all', id: global.id, version: 1 })).toMatchObject({
    version: 2,
  })
  await agent.prepare(turn, 'session', '')
  expect(await save({ text: '修改' })).toMatchObject({
    saved: false,
    candidates: [{ id: global.id, version: 2 }],
  })
  for (const permissionMode of ['auto', 'strict'] as const)
    await expect(
      agent.execute('personal_memory_save', { text: '拒绝' }, { ...context, permissionMode }),
    ).rejects.toThrow()
  agent.onDisabled()
  await expect(save({ text: '拒绝' })).rejects.toThrow()
})
