import { hostname } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import {
  LocalSlotAdapter,
  localClaudeRuntime,
  parseAgyUsage,
  parseCodexRateLimits,
  validResetTime,
} from './local-slot-adapter'
import { ComputeSlotService, RUN_SETTLED_REFRESH_INTERVAL_MS } from './compute-slot-service'
import type { ComputeSlotRuntime } from '../../shared/compute-slots'

const AGY_OUTPUT = [
  'Gemini Models\tWeekly Limit Remaining\t91%\t2026-12-10T07:24:44Z',
  'Gemini Models\tFive Hour Limit Remaining\t88%\t2026-12-04T16:39:19Z',
  'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
  'noise line',
].join('\n')

describe('parseAgyUsage', () => {
  it('把剩余百分比换算成已用，只保留 agy 自己的 Gemini 模型池', () => {
    const windows = parseAgyUsage(AGY_OUTPUT, 5)
    expect(windows).toHaveLength(2)
    expect(windows[0]).toMatchObject({
      scope: 'Gemini Models',
      periodType: 'weekly',
      usedPercent: 9,
      resetsAt: '2026-12-10T07:24:44.000Z',
      observedAt: 5,
    })
    expect(windows[1]).toMatchObject({ periodType: 'five_hour', usedPercent: 12 })
    expect(windows.some((window) => /claude|gpt/i.test(window.scope ?? ''))).toBe(false)
    expect(new Set(windows.map((window) => window.windowId)).size).toBe(2)
  })

  it('无法识别的输出返回空数组，不编造窗口', () => {
    expect(parseAgyUsage('Please sign in', 1)).toEqual([])
  })
})

describe('parseCodexRateLimits', () => {
  it('读取 primary/secondary，接受包裹层与秒级时间戳，缺失窗口跳过', () => {
    const windows = parseCodexRateLimits(
      {
        rateLimits: {
          primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1796400000 },
          secondary: null,
          planType: 'plus',
        },
      },
      1,
    )
    expect(windows).toEqual([
      {
        windowId: 'codex:-:five_hour:0',
        label: '5 小时',
        scope: null,
        periodType: 'five_hour',
        usedPercent: 42,
        resetsAt: new Date(1796400000 * 1000).toISOString(),
        observedAt: 1,
      },
    ])
  })

  it('越界百分比记为未知', () => {
    const [window] = parseCodexRateLimits(
      { primary: { usedPercent: 130, windowDurationMins: 10080 } },
      1,
    )
    expect(window).toMatchObject({ periodType: 'weekly', usedPercent: null, resetsAt: null })
  })
})

describe('validResetTime', () => {
  it('拒绝 1970 占位、空值和非法字符串', () => {
    expect(validResetTime('1970-01-01T00:00:00Z')).toBeNull()
    expect(validResetTime(0)).toBeNull()
    expect(validResetTime('not a date')).toBeNull()
    expect(validResetTime(undefined)).toBeNull()
    expect(validResetTime('2026-12-04T16:39:19Z')).toBe('2026-12-04T16:39:19.000Z')
  })
})

describe('localClaudeRuntime', () => {
  it('写明只用 Studio API Key、与订阅隔离，不显示订阅窗口', () => {
    const runtime = localClaudeRuntime({ apiKeyConfigured: true, provider: 'deepseek' }, 1)
    expect(runtime).toMatchObject({ status: 'quota-unknown', executionScope: 'studio-direct' })
    expect(runtime.isolationNote).toContain('与本机 Claude 订阅隔离')
    expect(runtime.accounts[0]).toMatchObject({
      authState: 'api-key',
      displayLabel: 'API Key（deepseek）',
      windows: [],
    })
    expect(localClaudeRuntime({ apiKeyConfigured: false, provider: 'anthropic' }, 1).status).toBe(
      'not-logged-in',
    )
  })
})

describe('LocalSlotAdapter', () => {
  it('列出本机系统名称不需要先探测本机运行时', async () => {
    const adapter = new LocalSlotAdapter(() => ({ apiKeyConfigured: false, provider: '' }))
    expect(await adapter.listNodes()).toMatchObject([
      { thisMachine: true, endpointSummary: hostname() },
    ])
  })

  const ready = (runtimeId: string): ComputeSlotRuntime => ({
    runtimeId,
    name: runtimeId,
    status: 'ready',
    version: null,
    executionScope: 'studio-direct',
    isolationNote: null,
    accounts: [],
    observedAt: 1,
    errorCode: null,
    detail: null,
  })

  it('只在收到窗口后列出本机 Claude，并保留模型范围', async () => {
    const sample = { usedPercent: 25, resetsAt: null, observedAt: 10 }
    const subscription = vi.fn(() => ({}))
    const adapter = new LocalSlotAdapter(() => ({ apiKeyConfigured: false, provider: '' }), {
      agy: async () => ready('antigravity'),
      codex: async () => ready('codex'),
      subscription: {
        snapshot: subscription,
        prepareRefresh: async () => () => {},
        lastFailure: () => null,
      },
    })
    const probe = async () =>
      (await adapter.probeNode('local', { signal: new AbortController().signal }))?.runtimes.find(
        (rt) => rt.runtimeId === 'claude-local',
      )
    expect(await probe()).toBeUndefined()
    subscription.mockReturnValue({
      five_hour: sample,
      seven_day: sample,
      seven_day_opus: sample,
      seven_day_sonnet: sample,
    })
    expect((await probe())?.accounts[0]).toMatchObject({
      authState: 'authenticated',
      displayLabel: '本机 Claude Code 登录',
      plan: null,
      windows: [
        { periodType: 'five_hour', label: '5 小时', scope: null },
        { periodType: 'weekly', label: '每周', scope: null },
        { periodType: 'weekly', scope: 'Opus' },
        { periodType: 'weekly', scope: 'Sonnet' },
      ],
    })
  })

  it('单个运行时探测抛错时节点降级为部分可用，其余结果保留', async () => {
    const adapter = new LocalSlotAdapter(
      () => ({ apiKeyConfigured: true, provider: 'anthropic' }),
      {
        agy: async () => ready('antigravity'),
        codex: async () => {
          throw new Error('boom')
        },
      },
      () => 10,
    )
    const node = await adapter.probeNode('local', { signal: new AbortController().signal })
    expect(node).toMatchObject({ status: 'degraded', online: true, errorCode: 'PARTIAL_FAILURE' })
    expect(node?.runtimes.map((runtime) => [runtime.runtimeId, runtime.status])).toEqual([
      ['codex', 'probe-failed'],
      ['antigravity', 'ready'],
      ['claude-code', 'quota-unknown'],
    ])
    expect(await adapter.probeNode('other', { signal: new AbortController().signal })).toBeNull()
  })

  it('探测被中止时抛错，交由服务保留上一次结果，而不是返回空的失败快照', async () => {
    const controller = new AbortController()
    const adapter = new LocalSlotAdapter(
      () => ({ apiKeyConfigured: true, provider: 'anthropic' }),
      {
        agy: async () => ready('antigravity'),
        codex: (signal) =>
          new Promise((_resolve, reject) =>
            signal.addEventListener('abort', () => reject(new Error('aborted'))),
          ),
      },
      () => 10,
    )
    const pending = adapter.probeNode('local', { signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow('已取消')
  })

  it('服务区分首次手动取消、全量刷新超时、带缓存超时与 Run 后重试', async () => {
    vi.useFakeTimers()
    const snapshot = {
      ...ready('codex'),
      accounts: [
        {
          ...localClaudeRuntime({ apiKeyConfigured: true, provider: 'test' }, 10).accounts[0],
          windows: parseCodexRateLimits({ primary: { usedPercent: 42 } }, 10),
        },
      ],
    }
    let stalled = true
    const codex = vi.fn(async (signal: AbortSignal) => {
      if (!stalled) return snapshot
      return new Promise<ComputeSlotRuntime>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      )
    })
    const adapter = new LocalSlotAdapter(() => ({ apiKeyConfigured: true, provider: 'test' }), {
      agy: async () => ready('antigravity'),
      codex,
    })
    const service = new ComputeSlotService([adapter], null)
    try {
      const cancelled = service.refresh('local')
      await vi.advanceTimersByTimeAsync(0)
      service.cancel('local')
      expect((await cancelled).nodes[0]).toMatchObject({ status: 'not-probed', probedAt: null })
      service.noteAgentRunSettled()
      await vi.advanceTimersByTimeAsync(0)
      expect(codex).toHaveBeenCalledTimes(1)

      const firstTimeout = service.refresh()
      await vi.advanceTimersByTimeAsync(20_000)
      const full = await firstTimeout
      expect(full.refreshedAt).toBe(Date.now())
      expect(full.nodes[0]).toMatchObject({
        status: 'timeout',
        errorCode: 'TIMEOUT',
        detail: '本机运行时额度探测超时',
        probedAt: Date.now(),
        observedAt: null,
      })
      stalled = false
      const observed = (await service.refresh('local')).nodes[0]
      stalled = true
      const interrupted = service.refresh('local')
      await vi.advanceTimersByTimeAsync(0)
      service.cancel('local')
      expect((await interrupted).nodes[0]).toEqual(observed)
      const withCache = service.refresh('local')
      await vi.advanceTimersByTimeAsync(20_000)
      const timedOut = (await withCache).nodes[0]
      expect(timedOut).toMatchObject({
        status: 'timeout',
        errorCode: 'TIMEOUT',
        probedAt: Date.now(),
        observedAt: observed.observedAt,
      })
      expect(timedOut.runtimes[0].accounts[0].windows[0].usedPercent).toBe(42)
      stalled = false
      service.noteAgentRunSettled()
      await vi.advanceTimersByTimeAsync(0)
      expect(codex).toHaveBeenCalledTimes(5)
      await vi.advanceTimersByTimeAsync(RUN_SETTLED_REFRESH_INTERVAL_MS)
      service.noteAgentRunSettled()
      await vi.advanceTimersByTimeAsync(0)
      expect(codex).toHaveBeenCalledTimes(6)
      expect((await service.getBoard()).nodes[0]).toMatchObject({
        status: 'online',
        errorCode: null,
      })
    } finally {
      await service.dispose()
      vi.useRealTimers()
    }
  })
})
