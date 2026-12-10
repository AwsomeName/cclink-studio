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
      subscription: () => store.snapshot(),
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
