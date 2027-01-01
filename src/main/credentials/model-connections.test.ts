import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { CredentialService } from './credential-service'
import { PlaintextCredentialStore } from './plaintext-credential-store'
import { ModelConnections } from './model-connections'
import { WebSearchService } from '../web-search/web-search-service'
import {
  selectionOf,
  connectionActionSchema,
  type NewBinding,
} from '../../shared/model-connections'
import { WEB_SEARCH_OWN_CREDENTIAL_ID } from '../../shared/web-search/web-search-types'
import { OPEN_CODE_KEY } from '../../shared/opencode'
import { openClaudeConnection } from '../agent-core/backends/claude-connection'
import { openResponsesEndpoint } from '../agent-core/backends/opencode-openai'
vi.mock('electron', () => ({ app: {}, shell: {}, clipboard: {} }))
let dir: string, credentials: CredentialService, registry: ModelConnections, web: WebSearchService
const realFetch = global.fetch
const copyText = vi.fn()
const service = async (own = false, custom = false) => {
  credentials = new CredentialService(new PlaintextCredentialStore(join(dir, 'credentials.json')), {
    userDataPath: dir,
    copyText,
  })
  await credentials.load()
  registry = new ModelConnections(
    credentials,
    () => ({
      provider: 'deepseek',
      apiFormat: 'anthropic',
      apiBaseUrl: custom ? 'https://third.party/anthropic' : 'https://api.deepseek.com/anthropic',
      modelName: 'deepseek-flash',
    }),
    () => ({ action: 'select', model: 'gpt-5.4', effort: 'high' }),
  )
  credentials.connections = registry
  web = new WebSearchService({
    statePath: join(dir, 'web.json'),
    resolveAgentKey: () => null,
    resolveOwnKey: () => null,
  })
  await web.load()
  if (own)
    await web.saveSettings({
      enabled: true,
      keySource: 'own',
      monthlyLimit: 17,
      resultCount: 5,
      backends: { claudeCode: false, codex: true, owner: false },
    })
  registry.attachSearch(web)
}
const seed = async (id: string, key: string) =>
  credentials.setCredential({
    id,
    kind: 'api-key',
    fields: { apiKey: key, ...(id === OPEN_CODE_KEY ? { models: 'gpt-5.4' } : {}) },
  })
const get = () => registry.status()
const account = () => get().items.find((i) => i.label === '主账户')!
const link = () =>
  registry.action({
    action: 'bind',
    version: get().version,
    id: account().id,
    consumer: 'opencode',
    model: 'deepseek-flash',
    preferred: true,
  })
beforeEach(async () => {
  copyText.mockReset()
  dir = await mkdtemp(join(tmpdir(), 'model-keys-'))
  await service()
  await seed('agent:default', 'fixture-secret')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: [{ id: 'deepseek-flash' }] })),
  )
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(dir, { recursive: true, force: true })
})
it('copies only the selected legacy API key without migrating, exposing or verifying it', async () => {
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'fixture-search')
  await seed(OPEN_CODE_KEY, 'fixture-openai')
  const state = get()
  const before = await readFile(join(dir, 'credentials.json'), 'utf8')
  for (const [label, key] of [
    ['主账户', 'fixture-secret'],
    ['搜索专用', 'fixture-search'],
    ['OpenAI 项目', 'fixture-openai'],
  ]) {
    const id = state.items.find((i) => i.label === label)!.id
    const result = await registry.action({ action: 'copy', id, version: state.version })
    expect(copyText).toHaveBeenLastCalledWith(key)
    expect(result).toEqual(state)
    expect(JSON.stringify(result)).not.toContain('fixture-')
  }
  expect(copyText).toHaveBeenCalledTimes(3)
  expect(await readFile(join(dir, 'credentials.json'), 'utf8')).toBe(before)
  expect(global.fetch).not.toHaveBeenCalled()
})
it('rejects stale or absent targets and redacts clipboard failures for stored connections', async () => {
  await link()
  const request = { action: 'copy' as const, id: account().id, version: get().version }
  await registry.action({ ...request, action: 'replace', key: 'rotated-key' })
  await expect(registry.action(request)).rejects.toThrow('更新')
  const current = { ...request, version: get().version }
  await expect(registry.action({ ...current, id: 'agent:connection:absent' })).rejects.toThrow(
    '不存在',
  )
  expect(copyText).not.toHaveBeenCalled()
  copyText.mockImplementationOnce((text) => {
    throw Error(text)
  })
  await expect(registry.action(current)).rejects.toThrow(/^复制密钥失败，请检查剪贴板权限后重试$/)
  await registry.action(current)
  expect(copyText).toHaveBeenLastCalledWith('rotated-key')
})
it('adopts a legacy key only on edit, retains original preferences, and restores one secret after restart', async () => {
  await seed(OPEN_CODE_KEY, 'fixture-openai')
  await seed('git:github', 'unrelated-fixture')
  expect(registry.preferred('opencode')?.effort).toBe('high')
  expect(get().items.length).toBe(2)
  expect(global.fetch).not.toHaveBeenCalled()
  const before = await readFile(join(dir, 'credentials.json'), 'utf8')
  expect(before).toContain('agent:default')
  const v = get().version
  await link()
  expect(JSON.stringify(get())).not.toContain('fixture-secret')
  expect(
    (await readFile(join(dir, 'credentials.json'), 'utf8')).split('fixture-secret'),
  ).toHaveLength(2)
  await service()
  expect(credentials.resolveCredential('git:github')?.apiKey).toBe('unrelated-fixture')
  expect(registry.preferred('opencode')?.provider).toBe('deepseek')
  expect(account().bindings.search).toBeTruthy()
  expect(get().items.find((c) => c.provider === 'openai')?.bindings.opencode?.effort).toBe('high')
  await expect(registry.action({ action: 'remove', id: account().id, version: v })).rejects.toThrow(
    '更新',
  )
})
it('keeps a dedicated search account and an unrelated custom API isolated', async () => {
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'only-search')
  await service(true)
  await link()
  expect(web.getStatus()).toMatchObject({ state: 'ready', monthlyLimit: 17 })
  expect(account().bindings.search).toBeUndefined()
  await registry.action({ action: 'remove', id: account().id, version: get().version })
  expect(web.getStatus().state).toBe('ready')
  await seed('agent:default', 'custom')
  await service(false, true)
  expect(account()).toBeUndefined()
  expect(credentials.resolveCredential('agent:default')?.apiKey).toBe('custom')
})
it('rejects substitutions, in-flight removal, invalid rotation and use after revocation', async () => {
  await link()
  const item = account()
  const selected = selectionOf(item, 'opencode')
  const lease = registry.acquire('opencode', selected)
  await expect(
    registry.action({ action: 'remove', version: get().version, id: item.id }),
  ).rejects.toThrow('正在使用')
  lease.release()
  expect(() => registry.acquire('claude', selected)).toThrow()
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }))
  await expect(
    registry.action({ action: 'replace', version: get().version, id: item.id, key: 'invalid' }),
  ).rejects.toThrow('拒绝')
  expect(registry.resolve('opencode', selected).key).toBe('fixture-secret')
  await registry.action({
    action: 'unlink',
    id: item.id,
    version: get().version,
    consumer: 'opencode',
  })
  expect(() => registry.resolve('opencode', selected)).toThrow()
  expect(registry.preferred('claude')).toBeDefined()
  expect(
    connectionActionSchema.safeParse({
      action: 'add',
      key: 'abc',
      version: get().version,
      provider: 'deepseek',
      label: 'test',
      baseURL: 'https://other.invalid',
    }).success,
  ).toBe(false)
})
it('confines Claude to the selected host and model without passing its key to the SDK', async () => {
  const conn = await openClaudeConnection(
    { registry, selection: selectionOf(account(), 'claude'), label: 'test' },
    new AbortController().signal,
  )
  try {
    expect(conn.token).not.toContain('fixture')
    const send = (path: string, token: string) =>
      realFetch(conn.url + path, {
        method: 'POST',
        headers: { 'x-api-key': token },
        body: JSON.stringify({ model: 'other', messages: [] }),
      })
    expect((await send('/v1/messages', 'wrong')).status).toBe(403)
    expect((await send('/v1/other', conn.token)).status).toBe(403)
    expect((await send('/v1/messages?beta=true', conn.token)).status).toBe(200)
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.deepseek.com/anthropic/v1/messages',
      expect.objectContaining({
        body: expect.stringContaining('deepseek-flash'),
        headers: expect.objectContaining({ authorization: 'Bearer fixture-secret' }),
      }),
    )
  } finally {
    conn.close()
  }
})
it('checks Go before inference, blocks unknown quota and never reroutes to wallet models', async () => {
  const endpoint = await openResponsesEndpoint(
    {
      executable: '',
      home: '',
      version: '2.6.4',
      provider: 'opencode-go',
      model: 'deepseek-v4-pro',
      effort: 'default',
      sessionTag: 'session',
      key: () => 'go-test',
      release: () => {},
    },
    new Set(['studio_a']),
    new AbortController().signal,
    () => {},
  )
  try {
    const r = await realFetch(endpoint.url + '/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + endpoint.token },
      body: JSON.stringify({
        model: 'deepseek-v4-pro',
        stream: true,
        messages: [],
        tools: [{ type: 'function', function: { name: 'studio_a' } }],
      }),
    })
    expect(r.status).toBe(400)
    expect(global.fetch).toHaveBeenCalledExactlyOnceWith(
      'https://opencode.ai/inference/go/v1/usage',
      expect.anything(),
    )
  } finally {
    endpoint.close()
  }
})

it('keeps search disabled after switching accounts until a fresh two-step verification succeeds', async () => {
  await service(true)
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'own')
  const input = {
    keySource: 'own' as const,
    enabled: true,
    monthlyLimit: 17,
    resultCount: 5 as const,
    backends: { claudeCode: false, codex: true, owner: false },
  }
  await registry.action({
    action: 'bind',
    version: get().version,
    id: account().id,
    consumer: 'search',
    preferred: true,
  })
  expect(web.getStatus()).toMatchObject({
    state: 'disabled',
    monthlyLimit: 17,
    backends: input.backends,
  })
  await expect(web.saveSettings(input)).rejects.toThrow('先验证')
  expect(credentials.resolveCredential('agent:connection:legacy-search')?.apiKey).toBe('own')
  await service()
  expect(web.getStatus().enabled).toBe(false)
  expect(account().bindings.search).toBeTruthy()
})

it('does not redirect old sessions when the preferred provider changes or the key rotates', async () => {
  await link()
  const original = selectionOf(account(), 'opencode')
  vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'gpt-5.4' }] }))
  await registry.action({
    action: 'add',
    provider: 'openai',
    label: 'project',
    key: 'project-key',
    version: get().version,
  })
  const other = get().items.find((c) => c.provider === 'openai')!
  await registry.action({
    action: 'bind',
    id: other.id,
    consumer: 'opencode',
    version: get().version,
    preferred: true,
  })
  expect(registry.preferred('opencode')?.provider).toBe('openai')
  expect(registry.resolve('opencode', original).key).toBe('fixture-secret')
  vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'deepseek-flash' }] }))
  await registry.action({
    action: 'replace',
    id: original.id,
    version: get().version,
    key: 'rotated',
  })
  expect(() => registry.resolve('opencode', original)).toThrow('已保留历史')
  expect(registry.preferred('opencode')?.provider).toBe('openai')
  expect(registry.resolve('claude', selectionOf(account(), 'claude')).key).toBe('rotated')
})

it.skipIf(process.env.STUDIO_BUNDLED_CLAUDE_SMOKE !== '1')(
  'runs the bundled Claude SDK against a DeepSeek Messages fixture with a legacy key',
  async () => {
    const { ClaudeRuntimeManager } = await import('../agent/claude-runtime-manager')
    const { testClaudeModelConnection } = await import('../agent/claude-model-connection-test')
    const runtime = await new ClaudeRuntimeManager({
      bundledRoot: join(process.cwd(), '.agent-runtime-staging'),
    }).initialize({ source: 'bundled' })
    const selection = selectionOf(account(), 'claude')
    const finish = vi.fn()
    const createUsageObserver = vi.fn(() => ({ observe: vi.fn(), finish }))
    const seen: string[] = []
    vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
      if (new Headers(opts.headers).get('authorization') !== 'Bearer fixture-secret')
        throw Error('wrong credential')
      seen.push(url)
      const body = JSON.parse(String(opts.body))
      if (body.model !== selection.model) throw Error('wrong model')
      if (url.endsWith('count_tokens')) return Response.json({ input_tokens: 2 })
      const message = {
        id: 'msg_studio',
        type: 'message',
        role: 'assistant',
        content: [],
        model: selection.model,
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 2, output_tokens: 1 },
      }
      const text = 'CCLINK_CONNECTION_OK'
      if (!body.stream)
        return Response.json({
          ...message,
          content: [{ type: 'text', text }],
          stop_reason: 'end_turn',
        })
      const events = [
        { type: 'message_start', message },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 3 },
        },
        { type: 'message_stop' },
      ]
      return new Response(
        events.map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    })
    const result = await testClaudeModelConnection({
      runtime,
      apiFormat: 'anthropic',
      managed: { registry, selection, label: 'fixture' },
      apiKey: 'studio-managed-connection',
      apiBaseUrl: 'https://api.deepseek.com/anthropic',
      createUsageObserver,
      modelName: selection.model,
      claudeConfigDir: join(dir, 'claude'),
      timeoutMs: 90000,
    })
    expect(result).toMatchObject({ success: true })
    expect(seen).toContain('https://api.deepseek.com/anthropic/v1/messages')
    expect(createUsageObserver).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'api.deepseek.com' }),
    )
    expect(finish).toHaveBeenCalledWith('succeeded')
    expect(registry.busy).toBe(false)
  },
  155000,
)

it('keeps the existing Claude model when granting OpenCode access to a different model', async () => {
  const legacy = selectionOf(account(), 'claude')
  vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'deepseek-v4-pro' }] }))
  await registry.action({
    action: 'bind',
    id: legacy.id,
    version: get().version,
    consumer: 'opencode',
    preferred: false,
    model: 'deepseek-v4-pro',
  })
  await service()
  expect(registry.resolve('claude', legacy).key).toBe('fixture-secret')
  expect(registry.preferred('opencode')).toBeUndefined()
  expect(selectionOf(account(), 'opencode').model).toBe('deepseek-v4-pro')
})

it('keeps concurrent OpenCode work valid when changing only Claude access', async () => {
  await link()
  const selected = selectionOf(account(), 'opencode')
  const lease = registry.acquire('opencode', selected)
  try {
    const id = selected.id
    await registry.action({ action: 'unlink', consumer: 'claude', id, version: get().version })
    vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'deepseek-v4-pro' }] }))
    await registry.action({
      action: 'bind',
      consumer: 'claude',
      id,
      version: get().version,
      preferred: true,
      model: 'deepseek-v4-pro',
    })
    expect(lease.key()).toBe('fixture-secret')
    await expect(
      registry.action({ action: 'unlink', consumer: 'opencode', id, version: get().version }),
    ).rejects.toThrow('正在使用')
    await expect(credentials.clearAll()).rejects.toThrow('正在使用')
  } finally {
    lease.release()
  }
  await service()
  expect(registry.resolve('opencode', selected).key).toBe('fixture-secret')
})

it('rejects a late key check during an uncommitted search change', async () => {
  await link()
  const id = account().id,
    version = get().version
  let finish!: (response: Response) => void
  vi.stubGlobal(
    'fetch',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve
      }),
  )
  const pending = registry.action({ action: 'replace', id, version, key: 'replacement' })
  let resume!: () => void
  const pause = new Promise<void>((resolve) => {
    resume = resolve
  })
  const disable = web.disableConnection.bind(web)
  vi.spyOn(web, 'disableConnection').mockImplementationOnce(async (...args) => {
    await pause
    await disable(...args)
  })
  const unlink = registry.action({ action: 'unlink', consumer: 'search', id, version })
  finish(Response.json({ data: [{ id: 'deepseek-flash' }] }))
  try {
    await expect(pending).rejects.toThrow('正在更新')
  } finally {
    resume()
    await unlink
  }
  expect(account().bindings.search).toBeUndefined()
  expect(registry.resolve('opencode', selectionOf(account(), 'opencode')).key).toBe(
    'fixture-secret',
  )
})

it('clears search authorization along with credentials and preserves limits across restarts', async () => {
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'search-fixture')
  await service(true)
  expect(web.getStatus().state).toBe('ready')
  await credentials.clearAll()
  await service()
  expect(web.getStatus()).toMatchObject({
    enabled: false,
    state: 'disabled',
    monthlyLimit: 17,
    backends: { codex: true, owner: false },
  })
  expect(get().items).toHaveLength(0)
})

it('keeps newly saved legacy credentials distinct from a migrated account after unlink', async () => {
  await link()
  const old = selectionOf(account(), 'opencode')
  await registry.action({
    action: 'unlink',
    consumer: 'claude',
    id: old.id,
    version: get().version,
  })
  await seed('agent:default', 'second-secret')
  const next = registry.preferred('claude')!
  expect(next?.id).toBeDefined()
  expect(next.id).not.toBe(old.id)
  await registry.action({ action: 'rename', id: next.id, label: '新账户', version: get().version })
  await service()
  expect(registry.resolve('claude', next).key).toBe('second-secret')
  expect(registry.resolve('opencode', old).key).toBe('fixture-secret')
  expect(
    get()
      .items.filter((i) => i.bindings.search)
      .map((i) => i.id),
  ).toEqual([old.id])
})

it('restores the original search account after a failed credential write', async () => {
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'search-fixture')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(null, { status: 429 })),
  )
  await service(true)
  await expect(web.search({ query: 'fixture' }, { source: 'codex' })).rejects.toMatchObject({
    status: 429,
  })
  const save = vi
    .spyOn(PlaintextCredentialStore.prototype, 'save')
    .mockImplementationOnce(async () => {
      expect(web.activeRequests).toBeGreaterThan(0)
      expect(web.getStatus().state).toBe('missing-key')
      await expect(web.provider({ id: 'you', action: 'verify', keyless: true })).rejects.toThrow(
        '请等待',
      )
      throw Error('write failed')
    })
  try {
    await expect(credentials.clearAll()).rejects.toThrow('write failed')
    expect(web.getStatus().state).toBe('cooldown')
    expect(get().busy).toBe(false)
    await service()
    expect(web.getStatus()).toMatchObject({ enabled: true, state: 'ready', monthlyLimit: 17 })
    expect(credentials.resolveCredential(WEB_SEARCH_OWN_CREDENTIAL_ID)?.apiKey).toBe(
      'search-fixture',
    )
  } finally {
    save.mockRestore()
  }
})

it('resets legacy search access without deleting migrated provider accounts', async () => {
  await registry.resetLegacyClaude()
  expect(get().items).toHaveLength(0)
  await seed('agent:default', 'fixture-secret')
  expect(account().bindings.search).toBeUndefined()
  await link()
  const current = selectionOf(account(), 'opencode')
  await registry.resetLegacyClaude()
  expect(registry.resolve('opencode', current).key).toBe('fixture-secret')
})

it('allows clearing malformed connection metadata without resolving the broken search binding', async () => {
  await seed('agent:connection:damaged', 'fixture-damaged')
  expect(get).toThrow('连接记录异常')
  await credentials.clearAll()
  expect(get().items).toHaveLength(0)
  expect(web.getStatus().state).toBe('disabled')
})

it('does not transfer the default to a different billing account without explicit consent', async () => {
  await link()
  const old = selectionOf(account(), 'opencode')
  await registry.action({
    action: 'add',
    version: get().version,
    provider: 'deepseek',
    key: 'second-key',
    label: '备用',
  })
  const other = get().items.find((i) => i.label === '备用')!
  await registry.action({
    action: 'bind',
    id: other.id,
    consumer: 'opencode',
    preferred: false,
    version: get().version,
  })
  await service()
  expect(registry.preferred('opencode')).toBeUndefined()
  expect(() => registry.resolve('opencode', old)).toThrow()
  expect(registry.preferred('claude')?.id).toBe(old.id)
  await registry.action({
    action: 'bind',
    id: other.id,
    consumer: 'opencode',
    preferred: true,
    version: get().version,
  })
  expect(registry.preferred('opencode')?.id).toBe(other.id)
})

it('rejects a damaged restored selection when the account has no binding for that consumer', () => {
  const selected = selectionOf(account(), 'claude')
  const damaged = JSON.parse(JSON.stringify({ ...selected, generation: undefined }))
  expect(() => registry.resolve('opencode', damaged)).toThrow('连接已变更')
})

const add = (
  provider: 'deepseek' | 'openai' | 'opencode-go' | 'anthropic',
  bindings?: NewBinding[],
  key = 'new-key',
  label = '新密钥',
) =>
  registry.action({
    action: 'add',
    provider,
    label,
    key,
    version: get().version,
    ...(bindings ? { bindings } : {}),
  })
const added = () => get().items.find((i) => i.label === '新密钥')!

it('stores and enables a single-purpose key with one provider check', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ data: [{ id: 'gpt-5.4' }] })),
  )
  await add('openai', [{ consumer: 'opencode', preferred: true }])
  expect(global.fetch).toHaveBeenCalledTimes(1)
  await service()
  expect(added().bindings).toEqual({
    opencode: {
      model: 'gpt-5.4',
      effort: 'default',
      preferred: true,
      generation: expect.any(String),
    },
  })
  expect(registry.preferred('opencode')?.id).toBe(added().id)
  expect(registry.resolve('opencode', selectionOf(added(), 'opencode')).key).toBe('new-key')
})

it('keeps the previous add behaviour when no bindings are given', async () => {
  await link()
  const before = account()
  await add('deepseek')
  expect(added().bindings).toEqual({})
  expect(account()).toEqual(before)
})

it('enables several DeepSeek consumers at once and takes over their existing key', async () => {
  await link()
  await add('deepseek', [
    { consumer: 'claude', preferred: true },
    { consumer: 'opencode', preferred: false },
  ])
  expect(added().bindings).toMatchObject({
    claude: { model: 'deepseek-flash', preferred: true },
    opencode: { model: 'deepseek-flash', preferred: false },
  })
  // Search was not requested, so it stays on the original key.
  expect(Object.keys(account().bindings)).toEqual(['search'])
})

it('moves only the requested default across providers and keeps the old connection usable', async () => {
  await link()
  const old = selectionOf(account(), 'opencode')
  vi.stubGlobal('fetch', async () => Response.json({ data: [{ id: 'gpt-5.4' }] }))
  await add('openai', [{ consumer: 'opencode' }])
  expect(registry.preferred('opencode')?.id).toBe(old.id)
  await add('openai', [{ consumer: 'opencode', preferred: true }], 'third-key', '第三把')
  expect(registry.preferred('opencode')?.id).toBe(get().items.find((i) => i.label === '第三把')!.id)
  expect(added().bindings).toEqual({})
  expect(registry.resolve('opencode', old).key).toBe('fixture-secret')
  expect(registry.preferred('claude')?.id).toBe(old.id)
})

it('points search at the new key but requires a fresh verification', async () => {
  await seed(WEB_SEARCH_OWN_CREDENTIAL_ID, 'search-fixture')
  await service(true)
  expect(web.getStatus().state).toBe('ready')
  await add('deepseek', [{ consumer: 'search' }])
  expect(added().bindings.search).toMatchObject({ model: 'search', preferred: true })
  expect(get().items.filter((i) => i.bindings.search)).toHaveLength(1)
  expect(web.getStatus()).toMatchObject({ enabled: false, state: 'disabled', monthlyLimit: 17 })
})

it('leaves stored credentials untouched when any requested binding is refused', async () => {
  await link()
  const before = await readFile(join(dir, 'credentials.json'), 'utf8')
  const refused = async (message: string, ...args: Parameters<typeof add>) => {
    await expect(add(...args)).rejects.toThrow(message)
    expect(await readFile(join(dir, 'credentials.json'), 'utf8')).toBe(before)
  }
  vi.mocked(global.fetch).mockClear()
  await refused('不支持目标用途', 'openai', [{ consumer: 'claude' }])
  await refused('重复', 'deepseek', [{ consumer: 'opencode' }, { consumer: 'opencode' }])
  const lease = registry.acquire('opencode', selectionOf(account(), 'opencode'))
  await refused('正在使用', 'deepseek', [{ consumer: 'claude' }, { consumer: 'opencode' }])
  lease.release()
  const active = vi.spyOn(web, 'activeRequests', 'get').mockReturnValue(1)
  await refused('联网搜索正在使用', 'deepseek', [{ consumer: 'search' }])
  active.mockRestore()
  expect(global.fetch).not.toHaveBeenCalled()
  // The first binding is valid here. The second must still prevent a partial save.
  await refused('不可用', 'deepseek', [
    { consumer: 'claude' },
    { consumer: 'opencode', model: 'missing-model' },
  ])
  vi.stubGlobal('fetch', async () => new Response(null, { status: 401 }))
  await refused('拒绝', 'deepseek', [{ consumer: 'opencode' }])
})

it('refuses a takeover when work starts on the old key during verification', async () => {
  await link()
  const selected = selectionOf(account(), 'opencode')
  let finish!: (response: Response) => void
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (finish = resolve)))
  const pending = add('deepseek', [{ consumer: 'opencode', preferred: true }])
  const lease = registry.acquire('opencode', selected)
  finish(Response.json({ data: [{ id: 'deepseek-flash' }] }))
  await expect(pending).rejects.toThrow('正在使用')
  expect(lease.key()).toBe('fixture-secret')
  expect(added()).toBeUndefined()
  lease.release()
})

it('validates the optional binding list at the IPC boundary', () => {
  const base = {
    action: 'add',
    key: 'abc',
    version: get().version,
    provider: 'deepseek',
    label: 't',
  }
  const ok = (bindings?: unknown) =>
    connectionActionSchema.safeParse({ ...base, ...(bindings ? { bindings } : {}) }).success
  expect(ok()).toBe(true)
  expect(ok([{ consumer: 'opencode', preferred: true }])).toBe(true)
  expect(ok([{ consumer: 'codex' }])).toBe(false)
  expect(ok([{ consumer: 'opencode', generation: 'x' }])).toBe(false)
  expect(ok(Array(4).fill({ consumer: 'opencode' }))).toBe(false)
})
