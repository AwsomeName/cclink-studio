import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexHostConnectionStore } from './codexhost-connection-store'
import { CodexHostSlotAdapter, mapCodexHostSnapshot, mapErrorCode } from './codexhost-slot-adapter'

const roots: string[] = []
const TOKEN = 'k'.repeat(32)
const DESCRIPTOR = {
  nodeId: 'codexhost:abc',
  name: '书房 Mac',
  endpointSummary: '192.168.1.20:4310',
  thisMachine: false,
  capabilities: {
    canRename: true,
    canRemove: true,
    canUpdateAuth: true,
    reportsAccounts: true,
    reportsQuotas: true,
  },
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('mapCodexHostSnapshot', () => {
  it('agy 两个账号的同名池独立计算，不把一个账号的耗尽算到另一个账号', () => {
    const node = mapCodexHostSnapshot(DESCRIPTOR, {
      observedAt: 100,
      machine: { version: '0.34.0', hostname: 'study', platform: 'darwin' },
      runtimes: [{ harnessId: 'antigravity', name: 'Antigravity CLI', status: 'ready' }],
      accounts: [100, 12].map((usedPercent) => ({
        harnessId: 'antigravity',
        harnessName: 'Antigravity CLI',
        windows: [
          {
            label: 'Claude and GPT models · 5-hour window',
            periodType: 'five_hour' as const,
            usedPercent,
            resetsAt: null,
          },
        ],
      })),
      errors: [],
    })
    expect(node.runtimes[0].status).toBe('ready')
  })

  it('账号接口失败只保留本机上次的对应窗口，成功返回空列表、换机和鉴权失败都不沿用', () => {
    const base = {
      observedAt: 10,
      machine: { hostname: 'host', version: '1', platform: 'darwin' },
      runtimes: [{ harnessId: 'claude-code', name: 'Claude', status: 'ready' as const }],
      accounts: [],
      errors: [],
    }
    const prior = mapCodexHostSnapshot(DESCRIPTOR, {
      ...base,
      accounts: [
        {
          harnessId: 'claude-code',
          harnessName: 'Claude',
          windows: [{ label: '5h', periodType: 'five_hour', usedPercent: 64, resetsAt: null }],
        },
      ],
    })
    const error = { step: 'accounts' as const, code: 'timeout', message: 'timeout' }
    const failed = { ...base, observedAt: 50, errors: [error] }
    const snapshot = mapCodexHostSnapshot(DESCRIPTOR, failed, prior)
    expect(snapshot.runtimes[0]).toMatchObject({
      observedAt: 10,
      status: 'probe-failed',
      accounts: [{ windows: [{ observedAt: 10, usedPercent: 64, retained: true }] }],
    })
    expect(prior.runtimes[0].accounts[0].windows[0].retained).toBeUndefined()
    expect(mapCodexHostSnapshot(DESCRIPTOR, base, snapshot).runtimes[0].accounts).toEqual([])
    expect(
      mapCodexHostSnapshot({ ...DESCRIPTOR, nodeId: 'codexhost:other' }, failed, prior).runtimes[0]
        .accounts,
    ).toEqual([])
    expect(
      mapCodexHostSnapshot(DESCRIPTOR, { ...failed, errors: [{ ...error, code: 'auth' }] }, prior)
        .runtimes[0].accounts,
    ).toEqual([])
  })

  it('把账号挂到运行时下，生成稳定 windowId，标为仅经宿主', () => {
    const node = mapCodexHostSnapshot(DESCRIPTOR, {
      observedAt: 100,
      machine: { version: '0.34.0', hostname: 'study', platform: 'darwin' },
      runtimes: [
        { harnessId: 'antigravity', name: 'Antigravity CLI', status: 'ready' },
        { harnessId: 'claude-code', name: 'Claude Code', status: 'not-installed' },
        { harnessId: 'codex', name: 'Codex', status: 'ready' },
        { harnessId: 'pi', name: 'Pi', status: 'error', detail: 'crashed' },
      ],
      accounts: [
        {
          harnessId: 'codex',
          harnessName: 'Codex',
          label: 'liuchangcs@gmail.com',
          plan: 'prolite',
          windows: [{ label: '额度', periodType: 'seven_day', usedPercent: 59, resetsAt: null }],
        },
        {
          harnessId: 'antigravity',
          harnessName: 'Antigravity CLI',
          email: 'zhangsan@gmail.com',
          windows: [
            {
              label: 'Gemini · 5h',
              scope: 'Gemini Models',
              periodType: 'five_hour',
              usedPercent: 8,
              resetsAt: null,
            },
            {
              label: 'Claude and GPT models · 5-hour window',
              periodType: 'five_hour',
              usedPercent: 100,
              resetsAt: null,
            },
          ],
        },
        {
          harnessId: 'kimi-code',
          harnessName: 'Kimi Code',
          windows: [{ label: 'Weekly', periodType: 'weekly', usedPercent: 100, resetsAt: null }],
        },
      ],
      errors: [],
    })
    expect(node).toMatchObject({ status: 'online', online: true, sourceVersion: '0.34.0' })
    expect(node.endpointSummary).toBe('192.168.1.20:4310 · study')
    const byId = Object.fromEntries(node.runtimes.map((runtime) => [runtime.runtimeId, runtime]))
    expect(byId['antigravity']).toMatchObject({ status: 'ready', executionScope: 'host-mediated' })
    expect(byId['antigravity'].accounts[0]).toMatchObject({ displayLabel: 'zh****an@gmail.com' })
    expect(byId['antigravity'].accounts[0].windows[0].windowId).toBe(
      'antigravity:Gemini Models:five_hour:0',
    )
    // 缺 scope 时从 label 提取池名；仅共用池耗尽，整体仍 ready
    expect(byId['antigravity'].accounts[0].windows[1]).toMatchObject({
      scope: 'Claude and GPT models',
      windowId: 'antigravity:Claude and GPT models:five_hour:1',
    })
    expect(byId['claude-code'].status).toBe('not-installed')
    expect(byId['codex'].accounts[0]).toMatchObject({
      displayLabel: 'li****cs@gmail.com',
      plan: 'Pro 5x',
    })
    expect(byId['pi']).toMatchObject({ status: 'probe-failed', detail: 'crashed' })
    // Account reported for an agent the host did not list: kept, never shown as ready.
    expect(byId['kimi-code']).toMatchObject({ status: 'unknown', name: 'Kimi Code' })
    expect(byId['kimi-code'].accounts[0].windows[0].usedPercent).toBe(100)
  })

  it('连不上时按约定映射节点状态与错误码；部分失败记 PARTIAL_FAILURE', () => {
    const offline = mapCodexHostSnapshot(DESCRIPTOR, {
      observedAt: 1,
      machine: null,
      runtimes: [],
      accounts: [],
      errors: [{ step: 'manifest', code: 'auth', message: '访问令牌无效或已被重新生成' }],
    })
    expect(offline).toMatchObject({
      status: 'auth-failed',
      errorCode: 'AUTH_FAILED',
      online: false,
      observedAt: null,
    })
    const partial = mapCodexHostSnapshot(DESCRIPTOR, {
      observedAt: 1,
      machine: { version: '1', hostname: 'h', platform: 'linux' },
      runtimes: [],
      accounts: [],
      errors: [{ step: 'accounts', code: 'incompatible', message: 'old' }],
    })
    expect(partial).toMatchObject({ status: 'degraded', errorCode: 'PARTIAL_FAILURE' })
    expect(partial.diagnostics).toEqual([
      { step: 'accounts', errorCode: 'INCOMPATIBLE', detail: 'old' },
    ])
  })

  it('Web 可达但所有 Host 请求都未就绪时不标为在线', () => {
    const snapshot = {
      observedAt: 1,
      machine: { version: '1', hostname: 'host', platform: 'linux' },
      runtimes: [],
      accounts: [],
      errors: (['accounts', 'runtimes', 'codex-account'] as const).map((step) => ({
        step,
        code: 'not-ready',
        message: '尚未就绪',
      })),
    }
    expect(mapCodexHostSnapshot(DESCRIPTOR, snapshot)).toMatchObject({
      online: false,
      status: 'not-ready',
      errorCode: 'NOT_READY',
      observedAt: null,
      detail: '尚未就绪',
    })
    expect(
      mapCodexHostSnapshot(DESCRIPTOR, { ...snapshot, errors: snapshot.errors.slice(1) }),
    ).toMatchObject({ online: true, status: 'degraded' })
  })

  it('错误码映射与对齐表一致', () => {
    expect(
      [
        'unreachable',
        'timeout',
        'not-ready',
        'auth',
        'incompatible',
        'cancelled',
        'protocol',
        'remote-error',
      ].map(mapErrorCode),
    ).toEqual([
      'UNREACHABLE',
      'TIMEOUT',
      'NOT_READY',
      'AUTH_FAILED',
      'INCOMPATIBLE',
      'CANCELLED',
      'PROBE_PARSE_FAILED',
      'UNKNOWN',
    ])
  })
})

describe('CodexHostSlotAdapter add / update', () => {
  async function adapterWith(fetchImpl: typeof fetch, platform: NodeJS.Platform = 'darwin') {
    const root = await mkdtemp(join(tmpdir(), 'codexhost-slot-'))
    roots.push(root)
    const store = new CodexHostConnectionStore(root)
    return { store, adapter: new CodexHostSlotAdapter(store, fetchImpl, Date.now, platform) }
  }
  const manifest = (hostname: string, nodeId?: string) =>
    vi.fn(
      async () =>
        new Response(JSON.stringify({ version: '0.35.1', hostname, platform: 'darwin', nodeId }), {
          status: 200,
        }),
    )
  const paste = (text: string) => ({ connection: { kind: 'paste' as const, text } })
  const LAN_LINK = `http://192.168.1.20:4400/#token=${TOKEN}`

  it('拒绝探测写回不同身份，不查询另一台机器的额度', async () => {
    const fetchImpl = manifest('Study-Mac', 'node-2')
    const { adapter, store } = await adapterWith(fetchImpl)
    const { id } = store.add({
      name: 'Mac',
      token: TOKEN,
      origin: 'http://192.168.1.20:4400',
      remoteNodeId: 'node-1',
    })
    const node = await adapter.probeNode('codexhost:' + id, {
      signal: new AbortController().signal,
    })
    expect(node?.status).toBe('incompatible')
    expect(store.get(id)?.remoteNodeId).toBe('node-1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it('测试连接只读，保存复用已核验的 manifest', async () => {
    const fetchImpl = manifest('Study-Mac', 'node-1')
    const { adapter, store } = await adapterWith(fetchImpl)
    const input = paste(LAN_LINK)
    const verified = await adapter.verifyInput(input.connection, new AbortController().signal)
    expect(store.list()).toEqual([])
    expect(verified.ok).toBe(true)
    if (!verified.ok) throw new Error('verification failed')
    expect(await adapter.add(input, undefined, verified.manifest)).toMatchObject({
      status: 'saved',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('公网明文地址在发出令牌前就被拒绝，什么都不保存', async () => {
    const fetchImpl = vi.fn()
    const { adapter, store } = await adapterWith(fetchImpl as unknown as typeof fetch)
    const result = await adapter.add(paste(`http://8.8.8.8:4400/#token=${TOKEN}`))
    expect(result).toMatchObject({ status: 'failed', failure: { code: 'input' } })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(store.list()).toEqual([])
  })

  it('粘贴整条链接即可添加；名称留空时用对方主机名，并记住设备标识', async () => {
    const fetchImpl = manifest('Study-Mac', 'node-1')
    const { adapter, store } = await adapterWith(fetchImpl as unknown as typeof fetch)
    const result = await adapter.add(paste(LAN_LINK))
    expect(result.status).toBe('saved')
    const [call] = fetchImpl.mock.calls as unknown as [string, RequestInit][]
    expect(call[0]).toBe('http://192.168.1.20:4400/api/peer/v1/manifest')
    expect(JSON.stringify(call[0])).not.toContain(TOKEN)
    expect(store.list()).toEqual([expect.objectContaining({ name: 'Study-Mac' })])
    expect(store.findByRemoteNodeId('node-1')?.origin).toBe('http://192.168.1.20:4400')
  })

  it('本机令牌跨机被拒（401 正文）与令牌失效分开报告，均不保存', async () => {
    const local = vi.fn(
      async () =>
        new Response(
          'authentication required\nA local token only works through a direct connection to the Web service on its original local port.',
          { status: 401 },
        ),
    )
    const first = await adapterWith(local as unknown as typeof fetch)
    expect(await first.adapter.add(paste(LAN_LINK))).toMatchObject({
      status: 'failed',
      failure: { code: 'local-token-rejected', host: '192.168.1.20:4400' },
    })
    expect(first.store.list()).toEqual([])

    const stale = vi.fn(async () => new Response('authentication required', { status: 401 }))
    const second = await adapterWith(stale as unknown as typeof fetch)
    expect(await second.adapter.add(paste(LAN_LINK))).toMatchObject({
      status: 'failed',
      failure: { code: 'auth' },
    })
  })

  it('429 报告限流秒数；局域网连不上时在 macOS 提示本地网络权限', async () => {
    const limited = vi.fn(async () => new Response('', { status: 429 }))
    const first = await adapterWith(limited as unknown as typeof fetch)
    expect(await first.adapter.add(paste(LAN_LINK))).toMatchObject({
      status: 'failed',
      failure: { code: 'rate-limited', retryAfterSec: 60 },
    })

    const blocked = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'EHOSTUNREACH' } })
    })
    const mac = await adapterWith(blocked as unknown as typeof fetch, 'darwin')
    expect(await mac.adapter.add(paste(LAN_LINK))).toMatchObject({
      status: 'failed',
      failure: { code: 'unreachable', networkCode: 'EHOSTUNREACH', localNetworkHint: true },
    })
    const linux = await adapterWith(blocked as unknown as typeof fetch, 'linux')
    expect(await linux.adapter.add(paste(LAN_LINK))).toMatchObject({
      failure: { localNetworkHint: false },
    })
  })

  it('同一台电脑换了地址（设备标识相同）不新建卡片，返回 duplicate', async () => {
    const fetchImpl = manifest('Study-Mac', 'node-1')
    const { adapter, store } = await adapterWith(fetchImpl as unknown as typeof fetch)
    await adapter.add({ ...paste(LAN_LINK), name: '书房 Mac' })
    const result = await adapter.add(paste(`https://study.r.chost.dev/#token=${'n'.repeat(43)}`))
    expect(result).toMatchObject({
      status: 'duplicate',
      existing: { name: '书房 Mac', host: '192.168.1.20:4400', thisMachine: false },
      incoming: { hostname: 'Study-Mac', host: 'study.r.chost.dev', originKind: 'https' },
    })
    expect(store.list()).toHaveLength(1)
  })

  it('更新连接：先验证再覆盖；另一台电脑的链接被拒，原配置不动', async () => {
    const study = manifest('Study-Mac', 'node-1')
    const { adapter, store } = await adapterWith(study as unknown as typeof fetch)
    const added = await adapter.add(paste(LAN_LINK))
    if (added.status !== 'saved') throw new Error('add failed')
    const newLink = `https://study.r.chost.dev/#token=${'n'.repeat(43)}`
    expect(await adapter.updateConnection(added.nodeId, paste(newLink).connection)).toEqual({
      status: 'saved',
      nodeId: added.nodeId,
    })
    expect(store.list()[0]).toMatchObject({ origin: 'https://study.r.chost.dev' })

    const office = await adapterWith(manifest('Office-Linux', 'node-2') as unknown as typeof fetch)
    const officeStore = office.store
    officeStore.add({
      name: '书房 Mac',
      origin: 'http://192.168.1.20:4400',
      token: TOKEN,
      remoteNodeId: 'node-1',
    })
    const id = `codexhost:${officeStore.list()[0].id}`
    expect(await office.adapter.updateConnection(id, paste(newLink).connection)).toEqual({
      status: 'other-machine',
      expectedName: '书房 Mac',
      incomingHostname: 'Office-Linux',
    })
    expect(officeStore.list()[0]).toMatchObject({ origin: 'http://192.168.1.20:4400' })
  })
})
