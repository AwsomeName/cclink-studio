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

describe('CodexHostSlotAdapter.add', () => {
  async function adapterWith(fetchImpl: typeof fetch) {
    const root = await mkdtemp(join(tmpdir(), 'codexhost-slot-'))
    roots.push(root)
    const store = new CodexHostConnectionStore(root)
    return { store, adapter: new CodexHostSlotAdapter(store, fetchImpl) }
  }

  it('公网明文地址在发出令牌前就被拒绝', async () => {
    const fetchImpl = vi.fn()
    const { adapter, store } = await adapterWith(fetchImpl as unknown as typeof fetch)
    await expect(
      adapter.add({ name: 'x', origin: 'http://8.8.8.8:4310', token: TOKEN }),
    ).rejects.toThrow(/https/)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(store.list()).toEqual([])
  })

  it('令牌无效时不保存；验证通过才保存', async () => {
    const reject = vi.fn(async () => new Response('{}', { status: 401 }))
    const first = await adapterWith(reject as unknown as typeof fetch)
    await expect(
      first.adapter.add({ name: 'x', origin: 'http://127.0.0.1:4310', token: TOKEN }),
    ).rejects.toThrow('访问令牌无效')
    expect(first.store.list()).toEqual([])

    const accept = vi.fn(
      async () =>
        new Response(JSON.stringify({ version: '0.34.0', hostname: 'h', platform: 'darwin' }), {
          status: 200,
        }),
    )
    const second = await adapterWith(accept as unknown as typeof fetch)
    const nodeId = await second.adapter.add({
      name: 'x',
      origin: 'http://127.0.0.1:4310',
      token: TOKEN,
    })
    expect(nodeId).toMatch(/^codexhost:/)
    expect(await second.adapter.listNodes()).toEqual([
      expect.objectContaining({ nodeId, name: 'x', endpointSummary: '127.0.0.1:4310' }),
    ])
  })
})
