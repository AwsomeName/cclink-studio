import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { LocalSlotAdapter } from './local-slot-adapter'
import { ComputeSlotService } from './compute-slot-service'
import { LocalClaudeQuotaStore } from './local-claude-quota-store'

it('merges valid CLI windows, persists only quota facts, and tolerates corruption', () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-quota-'))
  try {
    const store = new LocalClaudeQuotaStore(dir)
    const changed = vi.fn()
    store.subscribe(changed)
    store.record({
      rateLimitType: 'five_hour',
      utilization: 0.12345,
      resetsAt: 1900000000,
      token: 'private',
    })
    store.record({
      unifiedWindows: { seven_day: { utilization: 1 }, five_hour: { utilization: -1 } },
    })
    store.record({ rateLimitType: 'overage', utilization: 0.2 })
    store.record({ rateLimitType: 'seven_day', utilization: NaN })
    expect(changed).toHaveBeenCalledTimes(2)
    expect(store.snapshot()).toEqual({
      five_hour: {
        usedPercent: 12.3,
        resetsAt: new Date(1900000000000).toISOString(),
        observedAt: expect.any(Number),
      },
      seven_day: { usedPercent: 100, resetsAt: null, observedAt: expect.any(Number) },
    })
    const path = join(dir, 'local-claude-quota.json')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(store.snapshot())
    expect(new LocalClaudeQuotaStore(dir).snapshot()).toEqual(store.snapshot())
    writeFileSync(path, '{')
    expect(new LocalClaudeQuotaStore(dir).snapshot()).toEqual({})
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('pushes an observed window before the first probe and unsubscribes on shutdown', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-quota-'))
  try {
    const store = new LocalClaudeQuotaStore(dir)
    const adapter = new LocalSlotAdapter(() => ({ apiKeyConfigured: false, provider: '' }), {
      subscription: store,
    })
    const probe = vi.spyOn(adapter, 'probeNode')
    const service = new ComputeSlotService([adapter], null, undefined, undefined, store)
    const changed = vi.fn()
    service.onChanged(changed)
    expect((await service.getBoard()).nodes[0].runtimes).toEqual([])
    store.record({ rateLimitType: 'five_hour', utilization: 0.1 })
    expect(changed).toHaveBeenCalledOnce()
    expect((await service.getBoard()).nodes[0]).toMatchObject({
      probedAt: null,
      observedAt: expect.any(Number),
      runtimes: [{ runtimeId: 'claude-local', accounts: [{ windows: [{ usedPercent: 10 }] }] }],
    })
    expect(probe).not.toHaveBeenCalled()
    await service.dispose()
    store.record({ rateLimitType: 'five_hour', utilization: 0.2 })
    expect(changed).toHaveBeenCalledOnce()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('refreshes once through the board, keeps in-flight conversation updates and persists only quota facts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-quota-'))
  const probe = vi.fn(
    async (): Promise<{ usage: unknown }> => ({
      usage: {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 100, resets_at: '2030-12-21T12:10:00+00:00' },
          seven_day: { utilization: 0.5, resets_at: null },
          seven_day_opus: { utilization: null },
          seven_day_sonnet: { utilization: 101 },
        },
        behaviors: { private: 'discard' },
      },
    }),
  )
  const store = new LocalClaudeQuotaStore(dir, probe)
  const other = (runtimeId: string) => async () => ({
    runtimeId,
    name: runtimeId,
    status: 'ready' as const,
    version: null,
    executionScope: 'studio-direct' as const,
    isolationNote: null,
    accounts: [],
    observedAt: 1,
    errorCode: null,
    detail: null,
  })
  const adapter = new LocalSlotAdapter(() => ({ apiKeyConfigured: true, provider: 'test' }), {
    codex: other('codex'),
    agy: other('antigravity'),
    subscription: store,
  })
  const service = new ComputeSlotService([adapter], null, undefined, undefined, store)
  try {
    await service.getBoard()
    expect(probe).not.toHaveBeenCalled()
    const [board] = await Promise.all([
      service.refresh('local'),
      service.refresh(undefined, 'this-machine'),
    ])
    expect(probe).toHaveBeenCalledOnce()
    const local = board.nodes[0].runtimes.filter((r) => r.runtimeId === 'claude-local')
    expect(local).toHaveLength(1)
    expect(local[0].status).toBe('exhausted')
    expect(local[0].accounts[0].windows.map((w) => w.usedPercent)).toEqual([100, 0.5])
    expect(store.snapshot().five_hour?.resetsAt).toBe('2030-12-21T12:10:00.000Z')
    const path = join(dir, 'local-claude-quota.json')
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(store.snapshot())
    expect(new LocalClaudeQuotaStore(dir).snapshot()).toEqual(store.snapshot())

    const controller = new AbortController()
    const pending = store.prepareRefresh(controller.signal)
    store.record({
      unifiedWindows: { five_hour: { utilization: 0.32 }, seven_day: { utilization: 0.42 } },
    })
    ;(await pending)()
    expect(store.snapshot().five_hour?.usedPercent).toBe(32)
    expect(store.snapshot().seven_day?.usedPercent).toBe(42)
    const apply = await store.prepareRefresh(controller.signal)
    controller.abort()
    apply()
    expect(store.snapshot().five_hour?.usedPercent).toBe(32)

    probe.mockResolvedValueOnce({ usage: { rate_limits_available: false } })
    const failed = (await service.refresh()).nodes[0]
    expect(failed.runtimes.find((r) => r.runtimeId === 'claude-local')).toMatchObject({
      status: 'probe-failed',
      accounts: [{ windows: [{ usedPercent: 32 }, { usedPercent: 42 }] }],
    })
    expect(failed.runtimes[0].status).toBe('ready')
    store.record({ rateLimitType: 'five_hour', utilization: 0.2 })
    expect(store.lastFailure()).toBeNull()
    expect(
      (await service.getBoard()).nodes[0].runtimes.at(-1)?.accounts[0].windows[0].usedPercent,
    ).toBe(20)
    expect(store.snapshot().seven_day).toMatchObject({ retained: true, usedPercent: 42 })
    expect(new LocalClaudeQuotaStore(dir).snapshot().seven_day).toBeUndefined()

    store.record({ rateLimitType: 'seven_day_opus', utilization: 1 })
    probe.mockResolvedValueOnce({
      usage: { rate_limits_available: true, rate_limits: { five_hour: { utilization: 23 } } },
    })
    const refreshed = (await service.refresh()).nodes[0].runtimes.at(-1)
    expect(refreshed?.status).toBe('ready')
    expect(refreshed?.accounts[0].windows.map((window) => window.usedPercent)).toEqual([23])
    expect(Object.keys(new LocalClaudeQuotaStore(dir).snapshot())).toEqual(['five_hour'])

    probe.mockRejectedValueOnce(new Error('private error'))
    const partial = (await service.refresh()).nodes[0]
    expect(partial.runtimes[0].status).toBe('ready')
    expect(partial.runtimes.at(-1)?.status).toBe('probe-failed')
    expect(JSON.stringify(partial)).not.toContain('private error')
  } finally {
    await service.dispose()
    rmSync(dir, { recursive: true, force: true })
  }
})
