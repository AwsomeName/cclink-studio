import { describe, expect, it } from 'vitest'
import {
  activeDatePreset,
  cacheReadShare,
  dateAt,
  dayCoverage,
  midnight,
  nextDate,
  periodKey,
  usageRange,
} from './usage-view'
import type { UsagePeriod, UsageTotals } from '@shared/model-usage'
it('uses Beijing boundaries across midnight and Monday weeks', () => {
  expect(dateAt(Date.parse('2026-11-05T16:00:00Z'))).toBe('2026-11-06')
  expect(nextDate('2026-10-31')).toBe('2026-11-01')
  expect(periodKey('2026-11-01', 'week')).toBe('2026-10-26')
})
describe('truthful activity coverage', () => {
  const span = (
    from: string,
    to: string,
    state: UsagePeriod['state'] = 'recording',
  ): UsagePeriod => ({ id: from, originId: 'local', from, to, state })
  it('does not turn missing history or a partially observed day into zero activity', () => {
    expect(dayCoverage('2026-11-05', [], 'local')).toBe('unrecorded')
    expect(
      dayCoverage('2026-11-05', [span('2026-11-05T04:00:00Z', '2026-11-05T05:00:00Z')], 'local'),
    ).toBe('partial')
  })
  it('unions overlapping periods, excludes other sources, and honors recording failures', () => {
    const from = new Date(midnight('2026-11-05')).toISOString(),
      to = new Date(midnight('2026-11-06')).toISOString()
    const full = span(from, to)
    expect(dayCoverage('2026-11-05', [full, full], 'local')).toBe('observed')
    expect(dayCoverage('2026-11-05', [{ ...full, originId: 'other' }], 'local')).toBe('unrecorded')
    expect(
      dayCoverage(
        '2026-11-05',
        [full, span('2026-11-05T04:00:00Z', '2026-11-05T05:00:00Z', 'degraded')],
        'local',
      ),
    ).toBe('partial')
  })
})

describe('cacheReadShare and activeDatePreset', () => {
  const mkTokens = (
    input: number | null,
    cacheRead: number | null,
    cacheWrite: number | null,
  ): UsageTotals['tokens'] => ({
    input: { value: input, missingCalls: 0 },
    output: { value: 100, missingCalls: 0 },
    cacheRead: { value: cacheRead, missingCalls: 0 },
    cacheWrite: { value: cacheWrite, missingCalls: 0 },
    thinking: { value: 0, missingCalls: 0 },
  })

  it('includes cacheWrite in denominator and returns null on missing or zero totals', () => {
    const share = cacheReadShare(mkTokens(25_679_633, 818_525_393, 6_560_102))
    expect(share).not.toBeNull()
    expect(share!.toFixed(1)).toBe('96.2')
    expect(cacheReadShare(mkTokens(0, 1_000_000, 100_000_000))!.toFixed(1)).toBe('1.0')
    expect(cacheReadShare(mkTokens(null, 100, 0))).toBeNull()
    expect(cacheReadShare(mkTokens(100, null, 0))).toBeNull()
    expect(cacheReadShare(mkTokens(0, 0, 0))).toBeNull()
    expect(cacheReadShare(mkTokens(100, 50, null))).toBeNull()
    expect(cacheReadShare(mkTokens(100, 0, 0))).toBe(0)
    expect(cacheReadShare(mkTokens(0, 10, 0))).toBe(100)
  })

  it('requires complete input components on usage-bearing calls while allowing shared none-usage calls', () => {
    const tokens = mkTokens(10, 20, 10)
    tokens.thinking.missingCalls = 1
    tokens.output.missingCalls = 1
    expect(cacheReadShare(tokens)).toBe(50)
    for (const key of ['input', 'cacheRead', 'cacheWrite'] as const) {
      expect(cacheReadShare({ ...tokens, [key]: { ...tokens[key], missingCalls: 1 } })).toBeNull()
    }
    // 22 次全缺失（coverage.none = 22）且三个输入字段恰好均只缺这 22 次时，占比严格来自同一调用集合
    const withSharedNone: UsageTotals['tokens'] = {
      input: { value: 25_679_633, missingCalls: 22 },
      output: { value: 4_593_564, missingCalls: 22 },
      cacheRead: { value: 818_525_393, missingCalls: 22 },
      cacheWrite: { value: 6_560_102, missingCalls: 22 },
      thinking: { value: 966_484, missingCalls: 24 },
    }
    expect(cacheReadShare(withSharedNone, 22)?.toFixed(1)).toBe('96.2')
    // 若任一输入字段在部分调用中额外缺失（> coverage.none），仍返回 null
    expect(
      cacheReadShare(
        { ...withSharedNone, cacheWrite: { ...withSharedNone.cacheWrite, missingCalls: 23 } },
        22,
      ),
    ).toBeNull()
  })

  it('validates the inclusive Beijing range before calling IPC', () => {
    expect(usageRange('2024-02-29', '2024-02-29')).toEqual({
      from: '2024-02-28T16:00:00.000Z',
      to: '2024-02-29T16:00:00.000Z',
    })
    expect(usageRange('2026-02-29', '2026-03-02')).toBeNull()
    expect(usageRange('', '2026-01-01')).toBeNull()
    expect(usageRange('2026-01-02', '2026-01-01')).toBeNull()
    expect(usageRange('2010-01-01', '2026-01-01')).toBeNull()
    expect(usageRange('9999-12-31', '9999-12-31')?.to).toBe('9999-12-31T16:00:00.000Z')
    expect(activeDatePreset('', '', '')).toBeNull()
    expect(activeDatePreset('2026-02-29', '2026-02-29', '2026-02-29')).toBeNull()
  })

  it('detects active date preset accurately', () => {
    const today = '2026-12-27'
    expect(activeDatePreset('2026-12-27', today, today)).toBe('today')
    expect(activeDatePreset('2026-12-21', today, today)).toBe('week')
    expect(activeDatePreset('2026-12-01', today, today)).toBe('month')
    expect(activeDatePreset('2026-11-28', today, today)).toBe('30')
    expect(activeDatePreset('2026-11-01', today, today)).toBeNull()
    expect(activeDatePreset('2026-11-28', '2026-12-26', today)).toBeNull()
  })
})
