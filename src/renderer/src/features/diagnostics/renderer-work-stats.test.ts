import { describe, expect, it } from 'vitest'
import { parseRendererLagWindowInput } from '@shared/runtime-lag'
import { drainRendererWork, recordRendererWork } from './renderer-work-stats'

describe('renderer work stats', () => {
  it('按 key 累计次数、耗时和数量，取走后清零', () => {
    recordRendererWork('agent-stream:flush', 12.34, 40)
    recordRendererWork('agent-stream:flush', 30, 5)
    recordRendererWork('workspace-section:agentConversations', 50, 2048)
    recordRendererWork('bad', Number.NaN, 1)

    const stats = drainRendererWork()
    expect(stats).toEqual([
      {
        key: 'workspace-section:agentConversations',
        count: 1,
        totalMs: 50,
        maxMs: 50,
        units: 2048,
        maxUnits: 2048,
      },
      { key: 'agent-stream:flush', count: 2, totalMs: 42.3, maxMs: 30, units: 45, maxUnits: 40 },
    ])
    expect(drainRendererWork()).toEqual([])
  })

  it('主进程只接受有界的工作统计', () => {
    const base = {
      windowStart: 1,
      source: 'loaf',
      longFrameCount: 0,
      longFrameTotalMs: 0,
      longFrameMaxMs: 0,
      blockingMs: 0,
      scriptMs: 0,
      renderMs: 0,
      topScripts: [],
      jsHeapMb: null,
    }
    expect(parseRendererLagWindowInput(base).work).toBeUndefined()
    expect(() => parseRendererLagWindowInput({ ...base, work: 'x' })).toThrow()
    expect(() =>
      parseRendererLagWindowInput({
        ...base,
        work: [{ key: 'a', count: -1, totalMs: 0, maxMs: 0, units: 0, maxUnits: 0 }],
      }),
    ).toThrow()
    const parsed = parseRendererLagWindowInput({
      ...base,
      work: Array.from({ length: 30 }, (_, index) => ({
        key: `k${index}`.repeat(200),
        count: 1,
        totalMs: 1,
        maxMs: 1,
        units: 0,
        maxUnits: 0,
      })),
    })
    expect(parsed.work).toHaveLength(12)
    expect(parsed.work?.[0]?.key.length).toBe(200)
  })
})
