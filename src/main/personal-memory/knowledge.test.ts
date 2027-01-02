import { MemoryAgent } from './agent'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  address,
  knowledgeProjection,
  memoryRequest,
  knowledgeSummary,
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
        expect(next.public_endpoint_params).toEqual({ enabled: false })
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
function stubSync(handler: (url: string, init: RequestInit) => Promise<Response>) {
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    url.endsWith('/' + instance)
      ? ok({ id: instance, public_endpoint_params: { enabled: false } })
      : handler(url, init),
  )
}
it('recovers a lost upload, polls across restart and deletes the old version only when indexed', async () => {
  const note = await setup()
  const key = knowledgeKey(note)
  const nextKey = knowledgeKey({ ...note, version: 2 })
  const calls: string[] = []
  stubSync(async (url: string, init: RequestInit) => {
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
  stubSync(send)
  const done = run()
  await sent.promise
  await revoke()
  reply.resolve(ok({ key: knowledgeKey(note), id: 'old', status: 'completed' }))
  await done
  await run()
  expect(knowledgeView(await store.read())).toMatchObject({ removing: 1, pendingIds: [note.id] })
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
    stubSync(async (url: string, init: RequestInit) => {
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
  stubSync(send)
  await run()
  await run()
  expect(send).toHaveBeenCalledTimes(1)
  await store.update((s) => {
    delete s.knowledge.retryAt
  })
  stubSync(async () => {
    sync.stop()
    return ok([{ key: knowledgeKey(note), id: 'stopped', status: 'completed' }])
  })
  await run()
  expect((await store.read()).knowledge.copies[0].status).toBe('intent')
})
it('retains an index error through unrelated D1 revision churn', async () => {
  const note = await setup()
  stubSync(async () => {
    await store.update((s) => {
      s.revision++
      s.cloudflare.error = 'D1'
    })
    return ok({ key: knowledgeKey(note), id: 'bad', status: 'error' })
  })
  await run()
  expect(knowledgeView(await store.read())).toMatchObject({
    pendingIds: [note.id],
    failed: 1,
    error: expect.stringContaining('失败'),
  })
  expect((await store.read()).cloudflare.error).toBe('D1')
})
it('pauses uploads for exhausted storage but allows withdrawal', async () => {
  await setup()
  stubSync(async () => fail(507, 0))
  await run()
  expect((await store.read()).knowledge.writeBlockedMonth).toBe(utcMonth())
  await revoke()
  stubSync(async () => ok([]))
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
async function prepare(indexed = true) {
  if (indexed)
    await store.update((s) => {
      s.knowledge.copies = knowledgeProjection(s).map((e) => ({
        id: e.id,
        version: e.version,
        key: knowledgeKey(e),
        status: 'completed',
        at: 1,
      }))
    })
  const agent = new MemoryAgent(
    store,
    async (root) => root,
    () => true,
    undefined,
    () => client.knowledge(instance),
  )
  await agent.prepare(turn, 'session', '')
  agent.bindModuleEnabled(() => true)
  const revision = (await store.read()).revision
  return {
    test: (query = '结论', workspace = 'A', agentName: 'codex' | 'agy' = 'codex') =>
      agent.searchTest(
        { workspace, agent: agentName },
        query,
        revision,
        () => {},
        async () => {},
      ),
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
  const { search, test } = await prepare()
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
  const preview = await test()
  expect(preview).toMatchObject({
    cloud: 'ok',
    results: [
      { id: note.id, excerpt: note.text, via: 'both' },
      { id: valid.id, via: 'cloud' },
    ],
  })
  expect(JSON.stringify(preview)).not.toMatch(/恶意|secret|他项目|未授权/)
  expect(await store.read()).toMatchObject({ uses: [], sessions: {} })
  expect(await test('结论', 'B', 'agy')).toMatchObject({ cloud: 'disabled', results: [] })
  expect(send).toHaveBeenCalledOnce()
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
  const { search, test } = await prepare()
  await store.update((s) => {
    s.knowledge.usage = { month: utcMonth(), queries: 899 }
  })
  const send = vi.fn(async () => chunks())
  vi.stubGlobal('fetch', send)
  const results = await Promise.all([search(), test(), search()])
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
  await agent.confirmSent('other', other.run)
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
  await store.read()
})

it.each([
  { public_endpoint_params: { enabled: true } },
  { public_endpoint: true },
  { public_endpoint_enabled: true },
])('blocks public recovery and uploads but allows withdrawal %j', async (fields) => {
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) =>
    init.method === 'POST'
      ? fail(400, 7022)
      : ok({
          id: instance,
          cache: false,
          rewrite_query: false,
          reranking: false,
          index_method: { vector: true, keyword: true },
          indexing_options: { keyword_tokenizer: 'trigram', file_summary: false, use_ocr: false },
          custom_metadata: ['scope_workspace', 'scope_agent'].map((field_name) => ({
            field_name,
            data_type: 'text',
          })),
          ...fields,
        }),
  )
  await expect(client.knowledge(instance).create()).rejects.toThrow('公开端点')
  const e = await setup()
  const send = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith(instance)) return ok({ id: instance, ...fields })
    if (init.method === 'DELETE') return new Response(null, { status: 204 })
    return ok([{ id: 'existing', key: knowledgeKey(e) }])
  })
  vi.stubGlobal('fetch', send)
  await run()
  expect((await store.read()).knowledge.error).toContain('公开端点')
  expect(send).toHaveBeenCalledOnce()
  await revoke()
  await run()
  expect(send.mock.calls.at(-1)?.[1].method).toBe('DELETE')
  expect((await store.read()).knowledge.copies).toEqual([])
})
it('retains upload warnings and tolerates partial chunks', async () => {
  const e = await setup()
  stubSync(async () =>
    ok({
      id: 'item',
      key: knowledgeKey(e),
      status: 'completed',
      warnings: [{ code: 'custom_metadata_value_not_indexed' }],
    }),
  )
  await run()
  expect(knowledgeView(await store.read()).warning).toContain('上传警告')
  const { search } = await prepare(false)
  vi.stubGlobal('fetch', async () =>
    ok({
      chunks: [{}, null, { item: {} }, { item: { key: 5 } }, { item: { key: knowledgeKey(e) } }],
    }),
  )
  expect(await search('其他')).toMatchObject({ cloud: 'ok', results: [{ via: 'cloud', id: e.id }] })
})
it('does not transmit or charge unindexed or sensitive queries', async () => {
  const e = await setup()
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  const { search } = await prepare(false)
  expect(await search()).toMatchObject({ cloud: 'disabled', results: [{ id: e.id }] })
  const indexed = await prepare()
  expect(await indexed.test('token: abc')).toMatchObject({ cloud: 'disabled' })
  expect(await indexed.search('token: abc')).toMatchObject({
    cloud: 'disabled',
    note: expect.stringContaining('敏感'),
  })
  expect(send).not.toHaveBeenCalled()
  expect((await store.read()).knowledge.usage).toBeUndefined()
})

it('ranks Chinese titles and similar rewrites and supports deliberate separate saves', async () => {
  const { agent, search } = await prepare(false)
  const [extra, target] = await store.update((s) => {
    s.folders[0].search = true
    saveNote(s, { ...draft(s.folders[0].id, '周报先写结论'), title: '周报' }, '手写')
    saveNote(s, draft(s.folders[0].id, '周报要先写结论'), '手写')
    return s.entries
  })
  expect((await agent.prepare(turn, 'session', '')).prompt).toContain('personal_memory_search')
  expect(await search('我的周报应该怎么写')).toMatchObject({
    results: [{ id: target.id, folder: '未分类', scope: 'project' }, { id: extra.id }],
  })
  expect(await search(extra.id)).toMatchObject({ results: [{ id: extra.id }] })
  const save = (params: Record<string, unknown>) =>
    agent.execute('personal_memory_save', params, context)
  const input = { text: '周报要先写结论', scope: 'all' }
  expect(await save(input)).toMatchObject({
    saved: false,
    candidates: [{ id: extra.id }, { id: target.id }],
  })
  expect(await save({ ...input, forceNew: true })).toMatchObject({ saved: true, scope: 'all' })
  expect(
    await save({ id: target.id, version: 1, text: target.text, title: '周报格式' }),
  ).toMatchObject({ version: 2 })
  expect(await search(target.id)).toMatchObject({ results: [{ title: '周报格式' }] })
})
it('links a summarized save by ticket and restricts blind updates to the original project inbox', async () => {
  const { agent } = await prepare(false)
  const hidden = await store.update((s) => {
    const inbox = s.folders[0]
    s.folders.push(
      { ...inbox, id: crypto.randomUUID(), search: true, name: '写作' },
      { ...inbox, id: crypto.randomUUID(), name: '私人' },
    )
    saveNote(s, draft(s.folders[2].id, '私人'), 'Agent')
    saveNote(s, { ...draft(inbox.id, '其他项目'), workspace: 'B' }, 'Agent')
    saveNote(s, draft(inbox.id, '手写'), '手写')
    return s.entries
  })
  const p = await agent.prepare(turn, 'session', '记住，周报需要把结论放前面')
  const ticket = agent.review('session', 'run', 'A')!.ticket
  expect(p.prompt).toContain(ticket)
  expect(
    await agent.execute('personal_memory_propose', { text: '先写结论' }, context),
  ).toMatchObject({ ticket })
  const save = (params: Record<string, unknown>) =>
    agent.execute('personal_memory_save', params, context)
  await expect(save({ ticket: crypto.randomUUID(), text: '错误' })).rejects.toThrow('失效')
  expect(await save({ ticket, text: '周报先写结论' })).toMatchObject({
    searchable: false,
    searchableFolders: [{ name: '写作' }],
    note: expect.stringContaining('允许 Agent 搜索'),
  })
  expect(agent.review('session', 'run', 'A')).toBeUndefined()
  const { id, version } = (await store.read()).entries[0]
  await agent.prepare(turn, 'session', '')
  expect(await save({ id, version, title: '新标题', text: '先写结论' })).toMatchObject({
    saved: true,
    version: 2,
  })
  for (const id of [...hidden.map((e) => e.id), crypto.randomUUID()])
    await expect(save({ id, version, text: '改写' })).rejects.toThrow('条目不可用')
})

it('rechecks folder authorization after the instance privacy request', async () => {
  await setup()
  const sent = vi.fn(async (url: string) => {
    if (url.endsWith(instance)) {
      await revoke()
      return ok({ id: instance, public_endpoint_params: { enabled: false } })
    }
    return ok([])
  })
  vi.stubGlobal('fetch', sent)
  await run()
  expect(sent.mock.calls.some(([url]) => url.endsWith('/items'))).toBe(false)
  expect((await store.read()).knowledge.copies).toEqual([])
})
it('restricts test inputs, counts failed requests and omits stale receipts and session use', async () => {
  const note = await setup()
  const { test, agent } = await prepare()
  const input = { op: 'searchTest', query: '结论', workspace: 'A', agent: 'codex', revision: 1 }
  for (const extra of [
    { root: 'A' },
    { permission: 'full' },
    { query: ' ' },
    { query: 'x'.repeat(301) },
    { agent: 'all' },
    { instance },
  ])
    expect(memoryRequest.safeParse({ ...input, ...extra }).success).toBe(false)
  const send = vi.fn(async () => fail(503, 0))
  vi.stubGlobal('fetch', send)
  expect(await test()).toMatchObject({ cloud: 'offline', results: [{ via: 'local' }] })
  vi.stubGlobal('fetch', async () => chunks())
  expect(await test('xyz')).toMatchObject({ cloud: 'ok', results: [] })
  const state = await store.read()
  expect(state).toMatchObject({ uses: [], sessions: {}, knowledge: { usage: { queries: 2 } } })
  expect(knowledgeSummary(state).knowledgeItems).toEqual([
    { id: note.id, version: 1, state: 'indexed' },
  ])
  agent.bindModuleEnabled(() => false)
  await expect(test()).rejects.toThrow('未启用')
  agent.bindModuleEnabled(() => true)
  vi.stubGlobal('fetch', async () => {
    await revoke()
    return chunks(knowledgeKey(note))
  })
  await expect(test()).rejects.toThrow('已变化')
  expect(knowledgeSummary(await store.read()).knowledgeItems).toEqual([
    { id: note.id, version: 1, state: 'removing' },
  ])
})

it('rejects a matrix confirmation when an upload lands between polls without a revision change', async () => {
  const note = await setup()
  const view = await store.read()
  const empty = { copies: [], pending: [] }
  const impact = {
    entries: [{ id: note.id, version: note.version, enabled: true }],
    knowledgeReceipts: [],
    knowledgeItems: knowledgeSummary(view).knowledgeItems,
    github: empty,
    cloudflare: empty,
  }
  const input = {
    op: 'folder' as const,
    folder: { ...view.folders[0], knowledge: false },
    revision: view.revision,
    impact,
  }
  await store.update((s) => {
    s.knowledge.copies.push({
      id: note.id,
      version: note.version,
      status: 'completed',
      at: 1,
      key: knowledgeKey(note),
    })
  })
  const before = await readFile(file)
  await expect(store.update((s) => editLibrary(s, input))).rejects.toThrow('记忆已变化')
  expect(await readFile(file)).toEqual(before)
  expect(memoryRequest.safeParse(input).success).toBe(true)
  expect(memoryRequest.safeParse({ ...input, impact: { ...impact, text: 'extra' } }).success).toBe(
    false,
  )
  const { knowledgeReceipts, knowledgeItems } = knowledgeSummary(await store.read())
  const confirmed = memoryRequest.parse({
    ...input,
    impact: { ...impact, knowledgeReceipts, knowledgeItems },
  })
  await store.update((s) => editLibrary(s, confirmed))
  expect((await store.read()).folders[0].knowledge).toBe(false)
})

it.each([
  [429, 7069, 'monthly_limit'],
  [429, 7095, 'rate_limited'],
  [403, 0, 'permission'],
] as const)(
  'records %s/%s even if the test revision expires before delivery',
  async (status, code, cloud) => {
    await setup()
    const { test, search } = await prepare()
    const send = vi.fn(async () => {
      await store.update((s) => {
        s.revision++
      })
      return fail(status, code)
    })
    vi.stubGlobal('fetch', send)
    await expect(test()).rejects.toThrow('记忆已变化')
    expect(await search()).toMatchObject({ cloud })
    expect(send).toHaveBeenCalledTimes(1)
    expect((await store.read()).knowledge.usage?.queries).toBe(1)
  },
)

it.each(['same', 'account', 'instance'])(
  'records the failed tool request after run end only on its original target (%s)',
  async (change) => {
    await setup()
    const { agent, search } = await prepare()
    vi.stubGlobal('fetch', async () => {
      agent.end(turn.conversation, turn.run)
      await store.update((s) => {
        if (change === 'account') s.knowledge.account = 'd'.repeat(32)
        if (change === 'instance') s.knowledge.instance = 'studio-memory-' + 'e'.repeat(24)
      })
      return fail(429, 7069)
    })
    await expect(search()).rejects.toThrow('会话已结束')
    const state = await new MemoryStore(file).read()
    expect(state.knowledge.blockedMonth).toBe(change === 'same' ? utcMonth() : undefined)
    expect(state.sessions).toEqual({})
  },
)
