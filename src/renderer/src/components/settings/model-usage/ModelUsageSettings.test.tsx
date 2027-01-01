// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UsageGroup, UsageScope, UsageSnapshot } from '@shared/model-usage'
import { WebSearchUsageSection } from './web-search-usage'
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
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-27T12:00:00Z'))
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('ModelUsageSettings v2', () => {
  it('renders 4 KPI cards without an incomplete cache share, collapses normal coverage notes, and preserves smoke selectors', async () => {
    await act(async () => {
      root.render(<ModelUsageSettings />)
    })

    // 不同字段缺失次数不一，不能用已知合计代替完整输入。
    expect(host.querySelectorAll('.mu-kpi-card')).toHaveLength(4)
    expect(host.textContent).not.toContain('占总输入')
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

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const api = () => vi.mocked(window.cclinkStudio.modelUsage, true)
const button = (label: string) =>
  Array.from(host.querySelectorAll('button')).find((item) => item.textContent?.trim() === label)!
const click = async (label: string) => act(async () => button(label).click())
const change = async (label: string, value: string) => {
  const element = host.querySelector<HTMLInputElement | HTMLSelectElement>(
    `[aria-label="${label}"]`,
  )!
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(
      element,
      value,
    )
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const renderUsage = () => act(async () => root.render(<ModelUsageSettings />))
const page = (total: number) => ({ success: true as const, value: { total, records: [] } })
const fail = { success: false as const, error: { message: '写入失败', code: 'IO' } }

describe('model usage filters and requests', () => {
  it('keeps the chosen preset at coincident boundaries and rolls it at Beijing midnight', async () => {
    vi.setSystemTime(new Date('2026-11-30T15:59:59Z'))
    await renderUsage()
    expect(button('近 30 天').getAttribute('aria-pressed')).toBe('true')
    await click('本周')
    expect(button('本周').getAttribute('aria-pressed')).toBe('true')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
    })
    expect(api().snapshot).toHaveBeenLastCalledWith({
      from: '2026-11-29T16:00:00.000Z',
      to: '2026-12-01T16:00:00.000Z',
    })
    await click('本月')
    expect(button('本月').getAttribute('aria-pressed')).toBe('true')
    expect(button('今日').getAttribute('aria-pressed')).toBe('false')
  })

  it('stops all reads on empty dates, then restores a valid range', async () => {
    await renderUsage()
    await click('调用明细与分类')
    await change('开始日期', '')
    expect(host.textContent).toContain('请选择有效日期')
    expect(host.textContent).not.toContain('正在读取')
    expect(host.querySelector('.mu-counts')).toBeNull()
    expect(button('导出 CSV').disabled).toBe(true)
    expect(button('刷新').disabled).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16000)
    })
    expect(api().snapshot).toHaveBeenCalledTimes(1)
    expect(api().calls).toHaveBeenCalledTimes(1)
    await change('开始日期', '2026-12-25')
    expect(api().calls).toHaveBeenLastCalledWith(
      {
        from: '2026-12-24T16:00:00.000Z',
        to: '2026-12-27T16:00:00.000Z',
      },
      0,
      false,
    )
  })

  it('provides one Tab stop per chart, with arrow navigation and focus after drilldown', async () => {
    await renderUsage()
    for (const [selector, step] of [
      ['.mu-calendar button', 7],
      ['.mu-bar-hit', 1],
    ] as const) {
      const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>(selector))
      expect(buttons.filter((item) => item.tabIndex === 0)).toEqual([buttons.at(-1)])
      await act(async () => {
        buttons.at(-1)!.focus()
        buttons
          .at(-1)!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
      })
      expect(document.activeElement).toBe(buttons.at(-1 - step))
      expect(buttons.at(-1 - step)?.tabIndex).toBe(0)
    }
    await act(async () => (document.activeElement as HTMLButtonElement).click())
    expect(document.activeElement).toBe(host.querySelector('.mu-drill-banner'))
  })

  it('clears drilldown and offset in the same request as each filter change', async () => {
    api().calls.mockResolvedValue(page(55))
    await renderUsage()
    await change('柱状图粒度', 'week')
    await act(async () => host.querySelector<HTMLButtonElement>('.mu-bar-hit')!.click())
    expect(host.querySelector('.mu-drill-banner')?.textContent).toContain(
      '2026-11-28 至 2026-11-29',
    )
    expect(api().calls).toHaveBeenLastCalledWith(
      {
        from: '2026-11-27T16:00:00.000Z',
        to: '2026-11-29T16:00:00.000Z',
      },
      0,
      false,
    )
    await click('下一页')
    expect(host.textContent).toContain('显示 51—55')
    api().calls.mockClear()
    await change('模型筛选', 'gpt-5.4')
    expect(host.querySelector('.mu-drill-banner')).toBeNull()
    expect(api().calls).toHaveBeenCalledTimes(1)
    expect(api().calls).toHaveBeenCalledWith({ ...baseSnapshot.range, model: 'gpt-5.4' }, 0, false)
    await click('下一页')
    api().calls.mockClear()
    await click('排除开发')
    expect(api().calls).toHaveBeenCalledTimes(1)
    expect(api().calls).toHaveBeenCalledWith({ ...baseSnapshot.range, model: 'gpt-5.4' }, 0, true)
  })

  it('recovers an out-of-range page and keeps a detail failure visible across snapshot refresh', async () => {
    api().calls.mockResolvedValue(page(51))
    await renderUsage()
    await click('调用明细与分类')
    await click('下一页')
    api().calls.mockResolvedValue(page(50))
    await click('刷新')
    expect(api().calls).toHaveBeenLastCalledWith(baseSnapshot.range, 0, false)
    expect(host.textContent).toContain('显示 1—50')
    api().calls.mockResolvedValueOnce(fail)
    await click('刷新')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    expect(host.querySelector('.mu-calls-wrap [role="alert"]')?.textContent).toContain('写入失败')
    expect(host.textContent).not.toContain('正在读取明细')
    api().calls.mockResolvedValue(page(0))
    await click('重试')
    expect(host.textContent).toContain('暂无调用明细')
    expect(host.textContent).not.toContain('写入失败')
  })

  it('discards stale reads after a filter change and after unmount', async () => {
    const late = deferred<Awaited<ReturnType<typeof window.cclinkStudio.modelUsage.snapshot>>>()
    api().snapshot.mockReturnValueOnce(late.promise)
    await renderUsage()
    await click('今日')
    await act(async () => late.resolve(fail))
    expect(host.textContent).not.toContain('写入失败')
    const pending =
      deferred<Awaited<ReturnType<typeof window.cclinkStudio.modelUsage.setEnabled>>>()
    api().setEnabled.mockReturnValueOnce(pending.promise)
    await act(async () => host.querySelector<HTMLInputElement>('[type=checkbox]')!.click())
    await act(async () => root.render(null))
    await act(async () => pending.resolve({ success: true, value: null }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30000)
    })
    expect(api().snapshot).toHaveBeenCalledTimes(2)
  })

  it('keeps optimistic recording through an old poll, rolls back on failure and retains the error', async () => {
    await renderUsage()
    const toggle = host.querySelector<HTMLInputElement>('[type=checkbox]')!
    const poll = deferred<Awaited<ReturnType<typeof window.cclinkStudio.modelUsage.snapshot>>>()
    api().snapshot.mockReturnValueOnce(poll.promise)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    const pending = deferred<typeof fail>()
    api().setEnabled.mockReturnValueOnce(pending.promise)
    await act(async () => toggle.click())
    expect(toggle.disabled).toBe(true)
    await act(async () => poll.resolve({ success: true, value: baseSnapshot }))
    expect(toggle.checked).toBe(false)
    await act(async () => pending.resolve(fail))
    expect(toggle.checked).toBe(true)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000)
    })
    expect(host.textContent).toContain('写入失败')
    api().snapshot.mockResolvedValueOnce({
      success: true,
      value: { ...baseSnapshot, enabled: false },
    })
    await act(async () => toggle.click())
    expect(toggle.checked).toBe(false)
    expect(host.textContent).toContain('采集设置已保存')
  })

  it('uses filtered groups and legends, keeps export scoped and unlocks after backfill errors', async () => {
    const filtered = {
      ...makeScope(0),
      byWorkspace: [],
      byCategory: [],
      byModel: [],
      byDay: [],
      byDayModel: [],
    }
    api().snapshot.mockResolvedValue({
      success: true,
      value: { ...baseSnapshot, excludingDevelopment: filtered },
    })
    await renderUsage()
    await click('按模型')
    await click('排除开发')
    expect(host.querySelector('.mu-bars')?.innerHTML).not.toContain('NaN')
    expect(host.textContent).toContain('暂无工作空间记录')
    expect(host.querySelectorAll('.mu-legend')[1].textContent).not.toContain('gpt-5.4')
    await click('任务类别')
    expect(host.textContent).toContain('暂无任务类别记录')
    await click('模型')
    expect(host.textContent).toContain('暂无模型记录')
    await click('导出 JSON')
    expect(api().exportFile).toHaveBeenCalledWith({
      query: baseSnapshot.range,
      format: 'json',
      excludeDevelopment: true,
    })
    expect(host.textContent).toContain('已取消')
    expect(api().snapshot).toHaveBeenCalledTimes(1)
    await click('选择日志目录')
    expect(api().snapshot).toHaveBeenCalledTimes(1)
    api().backfill.mockRejectedValueOnce(new Error('回填失败'))
    await click('回填 Studio 历史')
    expect(host.textContent).toContain('回填失败')
    expect(button('刷新').disabled).toBe(false)
    expect(host.textContent).not.toContain('已取消')
  })
})

it('focuses the search anchor and isolates historical, current and late month responses', async () => {
  const usage = (month: string, search: number) => ({
    month,
    search,
    fetch: 0,
    failed: 0,
    bySource: {},
  })
  const status = (month: string) => ({
    success: true,
    data: { enabled: false, monthlyLimit: 5000, usage: usage(month, 3655) },
  })
  const getStatus = vi.fn(async () => status('2026-12'))
  const stale = deferred<unknown>()
  const getUsage = vi
    .fn()
    .mockReturnValueOnce(stale.promise)
    .mockResolvedValueOnce({ success: true, data: usage('2026-10', 0) })
    .mockResolvedValueOnce({ success: true, data: usage('2026-09', 52) })
  vi.stubGlobal('cclinkStudio', { modelUsage: api(), webSearch: { getStatus, getUsage } })
  const settings = vi.fn()
  await act(async () =>
    root.render(
      <>
        <ModelUsageSettings />
        <WebSearchUsageSection onOpenSettings={settings} />
      </>,
    ),
  )
  const section = host.querySelector<HTMLElement>('.web-search-usage')!
  section.scrollIntoView = vi.fn()
  await click('联网搜索用量 ↓')
  expect(document.activeElement).toBe(section)
  expect(section.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  expect(section.textContent).toContain('本月 3,655 / 5,000 次上限')
  await change('联网搜索月份', '2026-11')
  expect(section.textContent).toContain('正在读取用量')
  await change('联网搜索月份', '2026-10')
  expect(section.textContent).toContain('所选月份暂无')
  await change('联网搜索月份', '2026-09')
  expect(section.querySelector('tbody')?.textContent).toContain('DeepSeek52')
  expect(section.textContent).not.toContain('次上限')
  await change('联网搜索月份', '2026-12')
  await act(async () => stale.resolve({ success: true, data: usage('2026-11', 100) }))
  expect(section.textContent).toContain('本月 3,655 / 5,000 次上限')
  expect(getUsage).toHaveBeenCalledTimes(3)
  getStatus.mockResolvedValue(status('2027-01'))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30000)
  })
  expect(section.querySelector('input')?.value).toBe('2027-01')
  await click('设置上限')
  expect(settings).toHaveBeenCalledOnce()
})

it('ranks model trend legend by known tokens descending instead of alphabetically, and hides empty search provider table', async () => {
  const mkModel = (name: string, inputTokens: number) =>
    makeGroup(name, 10, 2, {
      input: { value: inputTokens, missingCalls: 0 },
      output: { value: 0, missingCalls: 0 },
      cacheRead: { value: 0, missingCalls: 0 },
      cacheWrite: { value: 0, missingCalls: 0 },
      thinking: { value: 0, missingCalls: 0 },
    })
  const byModel = [
    mkModel('anthropic / claude-a', 100),
    mkModel('anthropic / claude-b', 200),
    mkModel('anthropic / claude-c', 300),
    mkModel('anthropic / claude-d', 400),
    mkModel('anthropic / claude-e', 500),
    mkModel('openai / gpt-5.4', 9_000_000),
  ]
  api().snapshot.mockResolvedValue({
    success: true,
    value: {
      ...baseSnapshot,
      all: {
        ...makeScope(),
        byModel,
        byDayModel: [
          { date: '2026-12-25', model: 'openai / gpt-5.4', knownTokens: 9_000_000 },
          { date: '2026-12-25', model: 'anthropic / claude-a', knownTokens: 100 },
        ],
      },
    },
  })
  const getStatus = vi.fn(async () => ({
    success: true,
    data: {
      enabled: true,
      monthlyLimit: 5000,
      usage: { month: '2026-12', search: 0, fetch: 0, failed: 0, bySource: {} },
    },
  }))
  vi.stubGlobal('cclinkStudio', {
    modelUsage: api(),
    webSearch: { getStatus, getUsage: vi.fn() },
  })
  await act(async () =>
    root.render(
      <>
        <ModelUsageSettings />
        <WebSearchUsageSection onOpenSettings={vi.fn()} />
      </>,
    ),
  )
  await click('按模型')
  const legendText = host.querySelectorAll('.mu-legend')[1].textContent ?? ''
  expect(legendText).toContain('openai / gpt-5.4')
  expect(legendText).toContain('其他模型')
  expect(legendText).not.toContain('anthropic / claude-a')
  expect(host.querySelector('.web-search-usage table')).toBeNull()
})

it('shows actual cross counts, isolates legacy remainder and toggles source totals', async () => {
  const usage = {
    month: '2027-01',
    search: 14,
    fetch: 5,
    failed: 0,
    bySource: { techdaily: { search: 12, fetch: 4 }, codex: { search: 2, fetch: 1 } },
    bySourceAndProvider: {
      techdaily: { you: { search: 7, fetch: 1 }, deepseek: { search: 3, fetch: 2 } },
    },
  }
  const getStatus = vi.fn(async () => ({
    success: true,
    data: { enabled: true, monthlyLimit: 100, usage },
  }))
  vi.stubGlobal('cclinkStudio', {
    webSearch: {
      getStatus,
      getUsage: vi.fn(async () => ({
        success: true,
        data: { ...usage, month: '2026-12', bySourceAndProvider: undefined },
      })),
    },
  })
  await act(async () => root.render(<WebSearchUsageSection onOpenSettings={vi.fn()} />))
  const rows = () =>
    Array.from(host.querySelectorAll('table[aria-label="联网搜索来源用量"] tbody tr'), (tr) =>
      Array.from(tr.querySelectorAll('td'), (td) => td.textContent),
    )
  expect(rows()[0]).toEqual(['科技日报', '7 / 1', '—', '—', '—', '3 / 2', '2 / 1', '12', '4'])
  expect(rows()[1].slice(-3)).toEqual(['2 / 1', '2', '1'])
  await click('仅按来源汇总')
  expect(rows()[0]).toEqual(['科技日报', '12', '4'])
  await change('联网搜索月份', '2026-12')
  await click('交叉明细')
  expect(rows()[0]).toEqual(['科技日报', '—', '—', '—', '—', '—', '12 / 4', '12', '4'])
})
