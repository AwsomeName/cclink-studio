// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsageGroup, UsageScope, UsageSnapshot } from '@shared/model-usage'
import { ModelUsageSettings } from './ModelUsageSettings'

const makeGroup = (
  name: string,
  calls: number,
  executions: number,
  tokens: UsageGroup['tokens'],
): UsageGroup => ({
  name,
  calls,
  tasks: 1,
  executions,
  callsWithoutTask: 0,
  failed: 0,
  interrupted: 0,
  unknownStatus: 0,
  retriedCalls: 0,
  callsWithUnknownRetry: 0,
  coverage: { complete: calls, partial: 0, none: 0 },
  tokens,
})

const makeScope = (calls = 9635): UsageScope => ({
  calls,
  executions: 1634,
  tasks: 4,
  failed: 22,
  interrupted: 1,
  unknownStatus: 0,
  retriedCalls: 13,
  callsWithoutTask: 9635,
  callsWithUnknownRetry: 8279,
  coverage: { complete: 9611, partial: 2, none: 22 },
  tokens: {
    input: { value: 25_679_633, missingCalls: 22 },
    output: { value: 4_593_564, missingCalls: 22 },
    cacheRead: { value: 818_525_393, missingCalls: 24 },
    cacheWrite: { value: 6_560_102, missingCalls: 24 },
    thinking: { value: 966_484, missingCalls: 24 },
  },
  peak5Hours: null,
  peak7Days: null,
  byWorkspace: [
    makeGroup('cclink-studio', 5812, 964, {
      input: { value: 15_400_000, missingCalls: 10 },
      output: { value: 2_810_000, missingCalls: 10 },
      cacheRead: { value: 512_000_000, missingCalls: 10 },
      cacheWrite: { value: 3_900_000, missingCalls: 10 },
      thinking: { value: 500_000, missingCalls: 10 },
    }),
  ],
  byCategory: [
    makeGroup('开发', 7210, 1180, {
      input: { value: 19_800_000, missingCalls: 10 },
      output: { value: 3_450_000, missingCalls: 10 },
      cacheRead: { value: 640_200_000, missingCalls: 10 },
      cacheWrite: { value: 5_100_000, missingCalls: 10 },
      thinking: { value: 700_000, missingCalls: 10 },
    }),
  ],
  byModel: [
    makeGroup('gpt-5.4', 6120, 1020, {
      input: { value: 16_200_000, missingCalls: 10 },
      output: { value: 2_920_000, missingCalls: 10 },
      cacheRead: { value: 580_100_000, missingCalls: 10 },
      cacheWrite: { value: 4_200_000, missingCalls: 10 },
      thinking: { value: 600_000, missingCalls: 10 },
    }),
  ],
  byDay: [
    makeGroup('2026-12-25', 412, 80, {
      input: { value: 1_120_000, missingCalls: 0 },
      output: { value: 248_000, missingCalls: 0 },
      cacheRead: { value: 34_200_000, missingCalls: 0 },
      cacheWrite: { value: 100_000, missingCalls: 0 },
      thinking: { value: 10_000, missingCalls: 0 },
    }),
  ],
  byDayModel: [{ date: '2026-12-25', model: 'gpt-5.4', knownTokens: 35_668_000 }],
})

const baseSnapshot: UsageSnapshot = {
  enabled: true,
  environmentDisabled: false,
  originId: 'origin-local',
  database: '/tmp/model-usage.db',
  earliest: '2026-11-19T01:00:00.000Z',
  latest: '2026-12-27T01:00:00.000Z',
  range: { from: '2026-11-27T16:00:00.000Z', to: '2026-12-27T16:00:00.000Z' },
  workspaces: ['cclink-studio'],
  models: ['gpt-5.4'],
  all: makeScope(),
  excludingDevelopment: makeScope(2425),
  activity: {
    from: '2025-12-27T16:00:00.000Z',
    to: '2026-12-27T16:00:00.000Z',
    all: makeScope().byDay,
    excludingDevelopment: [],
  },
  periods: [],
  runsWithoutCalls: 65,
  failedRuns: 11,
  unfinishedRuns: 0,
  mismatchedRuns: 0,
  lastError: null,
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', {
    modelUsage: {
      snapshot: vi.fn(async () => ({ success: true, value: baseSnapshot })),
      calls: vi.fn(async () => ({ success: true, value: { total: 1, records: [] } })),
      setEnabled: vi.fn(async () => ({ success: true, value: true })),
      backfill: vi.fn(async () => ({ success: true, value: null })),
      exportFile: vi.fn(async () => ({ success: true, value: null })),
      importFile: vi.fn(async () => ({ success: true, value: null })),
      classify: vi.fn(async () => ({ success: true, value: true })),
    },
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('ModelUsageSettings v2', () => {
  it('renders 4 KPI cards with cache-read share including cacheWrite, collapses normal coverage notes, and preserves smoke selectors', async () => {
    await act(async () => {
      root.render(<ModelUsageSettings />)
    })

    // 4 张 KPI 卡 + 含 cacheWrite 的 96.2% 缓存读占比 + .mu-counts 兼容
    expect(host.querySelectorAll('.mu-kpi-card')).toHaveLength(4)
    expect(host.textContent).toContain('占总输入 96.2%')
    expect(host.querySelector('.mu-counts')?.textContent).toBe('9,635 次调用')

    // 正常情况下无常驻黄色告警条，口径收进单行折叠条
    expect(host.querySelector('.mu-warning')).toBeNull()
    expect(host.querySelector('.mu-error-banner')).toBeNull()
    expect(host.querySelector('.mu-coverage-bar summary')?.textContent).toContain(
      '已记录调用 usage：完整 9,611 · 部分 2 · 无 usage 22',
    )

    // 快捷时间「近 30 天」高亮，切到「今日」后切换高亮
    const btn30 = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '近 30 天',
    )!
    const btnToday = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '今日',
    )!
    expect(btn30.getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      btnToday.click()
    })
    expect(btnToday.getAttribute('aria-pressed')).toBe('true')
    expect(btn30.getAttribute('aria-pressed')).toBe('false')

    // 汇总区 3 维度切换（工作空间 / 任务类别 / 模型）
    const catBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent?.trim() === '任务类别',
    )!
    await act(async () => {
      catBtn.click()
    })
    expect(host.textContent).toContain('7210')

    // 保留精确的自动记录 checkbox 与历史折叠标题
    const recInput = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    expect(recInput.checked).toBe(true)
    expect(host.textContent).toContain('历史数据、采集设置与费用')
  })

  it('shows strong error banner only on lastError and renders drilldown reset banner when drilling from chart', async () => {
    vi.stubGlobal('cclinkStudio', {
      modelUsage: {
        snapshot: vi.fn(async () => ({
          success: true,
          value: {
            ...baseSnapshot,
            lastError: { code: 'PARSE_ERR', timestamp: '2026-12-26T15:00:00.000Z' },
          },
        })),
        calls: vi.fn(async () => ({ success: true, value: { total: 1, records: [] } })),
        setEnabled: vi.fn(async () => ({ success: true, value: true })),
        backfill: vi.fn(async () => ({ success: true, value: null })),
        exportFile: vi.fn(async () => ({ success: true, value: null })),
        importFile: vi.fn(async () => ({ success: true, value: null })),
        classify: vi.fn(async () => ({ success: true, value: true })),
      },
    })

    await act(async () => {
      root.render(<ModelUsageSettings />)
    })

    expect(host.querySelector('.mu-error-banner')?.textContent).toContain('PARSE_ERR')

    // 点击趋势柱下钻到单日调用明细 -> 展示醒目下钻条与“返回整个范围”
    const barBtn = host.querySelector<HTMLButtonElement>('.mu-bar-hit')!
    await act(async () => {
      barBtn.click()
    })
    expect(host.querySelector('.mu-drill-banner')?.textContent).toContain('返回整个范围')

    const resetBtn = host.querySelector<HTMLButtonElement>('.mu-drill-banner button')!
    await act(async () => {
      resetBtn.click()
    })
    expect(host.querySelector('.mu-drill-banner')).toBeNull()
  })
})
