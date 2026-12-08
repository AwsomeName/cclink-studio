import { describe, expect, it } from 'vitest'
import {
  LocalSlotAdapter,
  localClaudeRuntime,
  parseAgyUsage,
  parseCodexRateLimits,
  validResetTime,
} from './local-slot-adapter'
import type { ComputeSlotRuntime } from '../../shared/compute-slots'

const AGY_OUTPUT = [
  'Gemini Models\tWeekly Limit Remaining\t91%\t2026-12-10T07:24:44Z',
  'Gemini Models\tFive Hour Limit Remaining\t88%\t2026-12-04T16:39:19Z',
  'Claude and GPT models\tWeekly Limit Remaining\t100%\t1970-01-01T00:00:00Z',
  'noise line',
].join('\n')

describe('parseAgyUsage', () => {
  it('把剩余百分比换算成已用，1970 重置时间记为未知', () => {
    const windows = parseAgyUsage(AGY_OUTPUT, 5)
    expect(windows).toHaveLength(3)
    expect(windows[0]).toMatchObject({
      scope: 'Gemini Models',
      periodType: 'weekly',
      usedPercent: 9,
      resetsAt: '2026-12-10T07:24:44.000Z',
      observedAt: 5,
    })
    expect(windows[1]).toMatchObject({ periodType: 'five_hour', usedPercent: 12 })
    expect(windows[2]).toMatchObject({ usedPercent: 0, resetsAt: null })
    expect(new Set(windows.map((window) => window.windowId)).size).toBe(3)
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
})
