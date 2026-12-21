import { describe, expect, it, vi } from 'vitest'
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
} from '@shared/compute-slots'
import {
  effectiveRuntimeStatus,
  isHiddenByDefault,
} from '../../components/settings/compute-slots/compute-slots-view'
import {
  compareWindowsByUrgency,
  formatQuotaBucket,
  formatQuotaWindowLabel,
  formatResetParts,
  isThisMachineRefreshing,
  localHostRow,
  localPaygClaudeProvider,
  popoverSections,
  quotaLevel,
  quotaStatusSummary,
  remoteQuotaSummary,
  representativeWindow,
  runtimeQuotaLine,
} from './quota-view'

import { QuotaStatusItem, cancelThisMachine } from './QuotaStatusItem'
import * as quotaStore from './runtime-quota-store'

const { useRuntimeQuotaStore } = quotaStore
const NOW = Date.parse('2026-12-06T12:00:00Z')

function window(
  used: number | null,
  overrides: Partial<ComputeSlotQuotaWindow> = {},
): ComputeSlotQuotaWindow {
  return {
    windowId: `w-${used}-${overrides.periodType ?? 'five_hour'}`,
    label: '5 小时',
    scope: null,
    periodType: 'five_hour',
    usedPercent: used,
    resetsAt: '2026-12-06T15:00:00Z',
    observedAt: NOW,
    ...overrides,
  }
}

const afterMinutes = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString()

function timedWindow(
  periodType: ComputeSlotQuotaWindow['periodType'],
  used: number,
  minutes: number | null,
): ComputeSlotQuotaWindow {
  return window(used, { periodType, resetsAt: minutes === null ? null : afterMinutes(minutes) })
}

function runtime(
  runtimeId: string,
  name: string,
  windows: ComputeSlotQuotaWindow[],
  overrides: Partial<ComputeSlotRuntime> = {},
): ComputeSlotRuntime {
  return {
    runtimeId,
    name,
    status: 'ready',
    version: null,
    executionScope: 'studio-direct',
    isolationNote: null,
    accounts: [
      {
        accountId: runtimeId,
        authState: 'authenticated',
        displayLabel: 'zh****@x.com',
        plan: null,
        windows,
        balance: null,
        observedAt: NOW,
      },
    ],
    observedAt: NOW,
    errorCode: null,
    detail: null,
    ...overrides,
  }
}

function node(
  nodeId: string,
  runtimes: ComputeSlotRuntime[],
  overrides: Partial<ComputeSlotNode> = {},
): ComputeSlotNode {
  return {
    source: nodeId === 'local' ? 'local' : 'codexhost',
    nodeId,
    name: nodeId,
    online: true,
    status: 'online',
    observedAt: NOW,
    probedAt: NOW,
    endpointSummary: '',
    thisMachine: true,
    platform: null,
    sourceVersion: null,
    capabilities: {
      canRename: false,
      canRemove: false,
      canUpdateAuth: false,
      reportsAccounts: true,
      reportsQuotas: true,
    },
    runtimes,
    errorCode: null,
    detail: null,
    diagnostics: [],
    ...overrides,
  }
}

const board = (nodes: ComputeSlotNode[]): ComputeSlotBoard => ({
  nodes,
  sources: [],
  refreshedAt: null,
})

describe('quotaLevel', () => {
  it('本机与远端都显示已返回的额度，保持安装状态和机器隔离', () => {
    const local = runtime('claude-local', '本机 Claude', [window(14)], { status: 'not-installed' })
    const remote = runtime('claude-code', 'Claude Code', [window(57)], { status: 'not-installed' })
    const host = node('codexhost:far', [remote], { thisMachine: false })
    const snapshot = board([node('local', [local]), host])
    const summary = quotaStatusSummary(snapshot, NOW)
    expect(summary.segments[0].used).toBe(14)
    expect(summary.remote.segment?.used).toBe(57)
    expect(popoverSections(snapshot).localRuntimes).toEqual([local])
    expect(summary.remote.hosts[0].runtimes).toEqual([remote])
    expect(isHiddenByDefault(remote)).toBe(false)
    expect(remote.status).toBe('not-installed')
    expect(remoteQuotaSummary([{ ...host, runtimes: [] }], NOW).segment).toBeUndefined()
    const previous = runtime('claude-code', 'Claude Code', [window(100, { retained: true })], {
      status: 'probe-failed',
    })
    const partial = remoteQuotaSummary([{ ...host, runtimes: [previous] }], NOW)
    expect(partial.segment).toBeUndefined()
    expect(partial.hosts[0].tight).toBe(false)
  })
  it('80/90/100 分界，null 为未知', () => {
    expect(quotaLevel(null)).toBe('unknown')
    expect(quotaLevel(79)).toBe('ok')
    expect(quotaLevel(80)).toBe('high')
    expect(quotaLevel(90)).toBe('tight')
    expect(quotaLevel(100)).toBe('exhausted')
  })
})

describe('representativeWindow', () => {
  const day = 24 * 60
  it.each([
    [85, 10, 60, 5 * day, 'weekly'],
    [85, 180, 60, 5 * day, 'five_hour'],
    [92, 25, 60, 5 * day, 'five_hour'],
    [92, 8, 60, 5 * day, 'weekly'],
    [92, 8, 20, 5 * day, 'five_hour'],
    [75, 60, 1, 7 * day - 60, 'five_hour'],
    [100, 12, 100, 4 * day, 'weekly'],
    [40, null, 55, null, 'weekly'],
    [90, 15, 89, 7 * day, 'weekly'],
    [90, 16, 89, 7 * day, 'five_hour'],
  ] as const)('5h %i%%（%s 分钟）对周 %i%%（%s 分钟）选 %s', (a, aTime, b, bTime, period) => {
    const windows = [timedWindow('five_hour', a, aTime), timedWindow('weekly', b, bTime)]
    for (const pair of [windows, windows.slice().reverse()]) {
      expect(representativeWindow(runtime('codex', 'Codex', pair), NOW)?.periodType).toBe(period)
    }
  })

  it('没有有效重置时间或周期时采用 r=0.5，80% 的分数夹在 55 和 57 之间', () => {
    for (const sample of [
      timedWindow('weekly', 80, null),
      window(80, { resetsAt: 'invalid' }),
      timedWindow('unknown', 80, 5),
    ]) {
      expect(compareWindowsByUrgency(sample, timedWindow('five_hour', 55, 300), NOW)).toBeLessThan(
        0,
      )
      expect(
        compareWindowsByUrgency(sample, timedWindow('five_hour', 57, 300), NOW),
      ).toBeGreaterThan(0)
    }
  })

  it('耗尽优先；已知锁定时间优先，均未知时长周期优先', () => {
    const ordered = [
      timedWindow('five_hour', 100, 1),
      timedWindow('monthly', 100, null),
      timedWindow('seven_day', 100, null),
      timedWindow('five_hour', 100, null),
      timedWindow('weekly', 99, null),
    ]
    expect(
      ordered
        .slice()
        .reverse()
        .sort((a, b) => compareWindowsByUrgency(a, b, NOW)),
    ).toEqual(ordered)
  })

  it('两个已知耗尽窗口同时解锁时平手', () => {
    expect(
      compareWindowsByUrgency(
        timedWindow('weekly', 100, 15),
        timedWindow('five_hour', 100, 15),
        NOW,
      ),
    ).toBe(0)
  })

  it('56.00、56.28、56.64 三窗口满足反对称与传递性，六种输入排列选出同一代表', () => {
    const a = timedWindow('five_hour', 80, 150)
    const b = timedWindow('five_hour', 70, 202)
    const c = timedWindow('five_hour', 60, 272)
    const compare = (x: ComputeSlotQuotaWindow, y: ComputeSlotQuotaWindow) =>
      compareWindowsByUrgency(x, y, NOW)
    for (const [x, y] of [
      [c, a],
      [a, b],
      [c, b],
    ]) {
      expect(compare(x, x)).toBe(0)
      expect(compare(x, y)).toBeLessThan(0)
      expect(compare(y, x)).toBeGreaterThan(0)
    }
    for (const list of [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ]) {
      expect(representativeWindow(runtime('codex', 'Codex', list), NOW)).toBe(c)
      expect(list.slice().sort(compare)).toEqual([c, a, b])
    }
  })

  it('同层同一半分区间内按百分比、短周期、近重置点依次打破平手', () => {
    // The longer window scores 56.2, only 0.2 more than the five-hour window.
    expect(
      compareWindowsByUrgency(
        timedWindow('five_hour', 80, 150),
        timedWindow('weekly', 56.2, 7 * day),
        NOW,
      ),
    ).toBeLessThan(0)
    expect(
      compareWindowsByUrgency(
        timedWindow('five_hour', 80, 150),
        timedWindow('weekly', 80, 3.5 * day),
        NOW,
      ),
    ).toBeLessThan(0)
    expect(
      compareWindowsByUrgency(
        timedWindow('five_hour', 80, 150),
        timedWindow('five_hour', 80, 151),
        NOW,
      ),
    ).toBeLessThan(0)
  })

  it('过期、刚到重置点和空百分比的窗口均跳过', () => {
    const current = window(3)
    const invalid = [timedWindow('weekly', 100, -1), timedWindow('five_hour', 100, 0), window(null)]
    expect(representativeWindow(runtime('codex', 'Codex', [...invalid, current]), NOW)).toBe(
      current,
    )
    expect(representativeWindow(runtime('codex', 'Codex', invalid), NOW)).toBeNull()
  })
})

describe('quotaStatusSummary', () => {
  it('从未探测时显示未检查，不显示 0%', () => {
    const unprobed = board([node('local', [], { probedAt: null, status: 'not-probed' })])
    expect(quotaStatusSummary(unprobed, NOW)).toMatchObject({
      mode: 'unchecked',
      label: '额度 · 未检查',
    })
    expect(quotaStatusSummary(null, NOW).label).toBe('额度 · 未检查')
  })

  it('本机 Claude 与本机 CodexHost 的 Claude 只占一个底栏段，排在 Codex、agy 之后', () => {
    const value = board([
      node('local', [
        runtime('claude-local', '本机 Claude', [window(22)]),
        runtime('antigravity', 'Antigravity（agy）', [window(1)]),
        runtime('codex', 'Codex', [window(5)]),
      ]),
      node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(24)])]),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.segments.map((s) => `${s.runtimeId} ${s.text}`)).toEqual([
      'codex 5h5%',
      'antigravity 5h1%',
      'claude-local 5h22%',
    ])
    expect(summary.overflow).toBe(0)
  })

  it('本机 Claude 只剩过期值时改用本机 CodexHost 的当前值；都没有当前值时显示待刷新', () => {
    const stale = window(100, { resetsAt: '2026-12-06T11:00:00Z' })
    const local = node('local', [runtime('claude-local', '本机 Claude', [stale])])
    const near = node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(30)])])
    const viaHost = quotaStatusSummary(board([local, near]), NOW).segments
    expect(viaHost).toHaveLength(1)
    expect(viaHost[0]).toMatchObject({ text: '5h30%', viaLocalHost: true })
    const alone = quotaStatusSummary(board([local]), NOW).segments
    expect(alone[0]).toMatchObject({ text: '待刷新', short: '待刷', level: 'none' })
  })

  it('固定顺序并排本机订阅运行时并排除 api-key 按量运行时，数字带周期', () => {
    const value = board([
      node('local', [
        runtime('claude-code', 'Claude Code', [], {
          status: 'quota-unknown',
          accounts: [
            {
              accountId: 'k',
              authState: 'api-key',
              displayLabel: 'API Key（deepseek）',
              plan: null,
              windows: [],
              balance: null,
              observedAt: NOW,
            },
          ],
        }),
        runtime('antigravity', 'Antigravity（agy）', [
          window(8, { periodType: 'weekly', label: '每周' }),
          window(0),
        ]),
        runtime('codex', 'Codex', [window(6, { periodType: 'weekly', label: '每周' })]),
        runtime('grok', 'Grok', [], { status: 'not-installed' }),
      ]),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.mode).toBe('segments')
    expect(summary.segments.map((s) => `${s.shortName} ${s.text}`)).toEqual([
      'Codex 周6%',
      'agy 周8%',
    ])
    expect(summary.primary?.shortName).toBe('agy')
    expect(summary.overflow).toBe(0)
  })

  it('本机只有按量运行时或无任何订阅运行时时显示「订阅额度 · 未接入」占位', () => {
    const paygOnly = board([
      node('local', [
        runtime('claude-code', 'Claude Code', [], {
          status: 'quota-unknown',
          isolationNote: '按量隔离',
          accounts: [
            {
              accountId: 'claude-code',
              authState: 'api-key',
              displayLabel: 'API Key（deepseek）',
              plan: '按量计费',
              windows: [],
              balance: null,
              observedAt: NOW,
            },
          ],
        }),
        runtime('codex', 'Codex', [], { status: 'not-installed', accounts: [] }),
      ]),
    ])
    expect(quotaStatusSummary(paygOnly, NOW)).toMatchObject({
      mode: 'no-subscription',
      segments: [],
      label: '订阅额度 · 未接入',
    })

    const unconfiguredDirectClaude = board([
      node('local', [
        runtime('claude-code', 'Claude Code', [], {
          status: 'not-logged-in',
          isolationNote: '只用 Studio 设置里的 API Key',
          accounts: [],
        }),
      ]),
    ])
    expect(quotaStatusSummary(unconfiguredDirectClaude, NOW)).toMatchObject({
      mode: 'no-subscription',
      segments: [],
      label: '订阅额度 · 未接入',
    })
  })

  it('内置按量 Claude 被排除时，本机已连接的 CodexHost Claude 订阅仍可出现在状态栏', () => {
    const value = board([
      node('local', [
        runtime('claude-code', 'Claude Code', [], {
          status: 'quota-unknown',
          accounts: [
            {
              accountId: 'k',
              authState: 'api-key',
              displayLabel: 'API Key（deepseek）',
              plan: '按量计费',
              windows: [],
              balance: null,
              observedAt: NOW,
            },
          ],
        }),
      ]),
      node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(35)])]),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.mode).toBe('segments')
    expect(summary.segments).toHaveLength(1)
    expect(summary.segments[0]).toMatchObject({
      runtimeId: 'claude-code',
      shortName: 'Claude',
      text: '5h35%',
      viaLocalHost: true,
    })
  })

  it('同分同百分比时短周期优先；已过重置点的不算，只剩旧值时显示待刷新', () => {
    const value = board([
      node('local', [
        runtime('codex', 'Codex', [window(0, { periodType: 'weekly', label: '每周' }), window(0)]),
        runtime('antigravity', 'agy', [window(99, { resetsAt: '2026-12-06T11:00:00Z' })]),
      ]),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.segments.map((s) => s.text)).toEqual(['5h0%', '待刷新'])
  })

  it('本机无窗口的 Claude 用本机 CodexHost 的订阅值补位，远端只计数', () => {
    const value = board([
      node('local', [runtime('claude-code', 'Claude Code', [], { accounts: [] })]),
      node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(100)])]),
      node('codexhost:far', [], { thisMachine: false, online: false }),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.segments[0]).toMatchObject({
      text: '5h100%',
      level: 'exhausted',
      viaLocalHost: true,
      resetShort: '3h0m',
    })
    expect(summary.remote).toMatchObject({ online: 0, total: 1, issue: true })
  })

  it('第四个运行时的 tier 2 告警优先占槽，最终按固定序显示', () => {
    const value = board([
      node('local', [
        runtime('codex', 'Codex', [window(10)]),
        runtime('antigravity', 'agy', [window(20)]),
        runtime('claude-code', 'Claude Code', [window(30)]),
        runtime('pi', 'Pi', [window(95)]),
      ]),
    ])
    const summary = quotaStatusSummary(value, NOW)
    expect(summary.segments.map((s) => s.shortName)).toEqual(['Codex', 'agy', 'Pi'])
    expect(summary.overflow).toBe(1)
    expect(summary.primary?.level).toBe('tight')
  })

  it('多个运行时耗尽时仅主段带倒计时，其余时长仍可在 tooltip 查看', () => {
    const summary = quotaStatusSummary(
      board([
        node('local', [
          runtime('codex', 'Codex', [timedWindow('five_hour', 100, 12)]),
          runtime('antigravity', 'agy', [timedWindow('weekly', 100, 4 * 1440)]),
          runtime('claude-code', 'Claude Code', [timedWindow('monthly', 100, null)]),
        ]),
      ]),
      NOW,
    )
    expect(summary.primary).toMatchObject({ runtimeId: 'antigravity', resetShort: '4d0h' })
    expect(summary.segments.map((s) => s.resetShort)).toEqual([null, '4d0h', null])
    expect(summary.segments[0].title).toContain('12m 后重置')
  })

  it('第四个运行时将在 15 分钟内重置时按固定顺序折叠，窄窗仍选全体最迫切的一项', () => {
    const summary = quotaStatusSummary(
      board([
        node('local', [
          runtime('pi', 'Pi', [timedWindow('five_hour', 99, 15)]),
          runtime('claude-code', 'Claude Code', [window(1)]),
          runtime('antigravity', 'agy', [window(2)]),
          runtime('codex', 'Codex', [window(3)]),
        ]),
      ]),
      NOW,
    )
    expect(summary.segments.map((s) => s.runtimeId)).toEqual([
      'codex',
      'antigravity',
      'claude-code',
    ])
    expect(summary.overflow).toBe(1)
    expect(summary.primary?.runtimeId).toBe('pi')
  })

  it('四个告警争三个槽时按迫切分取舍，再按运行时固定序展示', () => {
    const summary = quotaStatusSummary(
      board([
        node('local', [
          runtime('codex', 'Codex', [timedWindow('five_hour', 91, 300)]),
          runtime('antigravity', 'agy', [timedWindow('five_hour', 99, 20)]),
          runtime('claude-code', 'Claude Code', [timedWindow('five_hour', 100, 10)]),
          runtime('pi', 'Pi', [timedWindow('five_hour', 95, 300)]),
        ]),
      ]),
      NOW,
    )
    expect(summary.segments.map((s) => s.runtimeId)).toEqual(['codex', 'claude-code', 'pi'])
    expect(summary.primary?.runtimeId).toBe('claude-code')
  })

  it('本机多个 CodexHost 补位共用迫切度排序，并保留实际选中来源', () => {
    const summary = quotaStatusSummary(
      board([
        node('local', [runtime('codex', 'Codex', [])]),
        node('codexhost:a', [runtime('codex', 'Codex', [timedWindow('five_hour', 85, 10)])]),
        node('codexhost:b', [runtime('codex', 'Codex', [timedWindow('weekly', 60, 5 * 1440)])]),
      ]),
      NOW,
    )
    expect(summary.primary).toMatchObject({ viaLocalHost: true, text: '周60%', period: '周' })
    expect(summary.primary?.title).toContain('codexhost:b')
  })

  it.each([
    ['待刷新', '待刷', runtime('pi', 'Pi', [timedWindow('five_hour', 100, 0)])],
    ['失败', '!', runtime('pi', 'Pi', [], { status: 'probe-failed' })],
    ['未知', '—', runtime('pi', 'Pi', [window(null)])],
    ['未登录', '未登录', runtime('pi', 'Pi', [], { status: 'not-logged-in' })],
  ] as const)('非数值状态 %s 显示 %s，保留完整原因且不填百分比', (full, short, item) => {
    const summary = quotaStatusSummary(
      board([node('local', [runtime('codex', 'Codex', [window(1)]), item])]),
      NOW,
    )
    const segment = summary.segments[1]
    expect(segment).toMatchObject({
      level: 'none',
      text: full,
      short,
      period: '',
      used: null,
      resetShort: null,
    })
    expect(segment.title).not.toMatch(/0%|100%/)
    expect(summary.label).toContain(full)
  })

  it('任意运行时的 api-key 账户都从状态栏段中排除', () => {
    const paygPi = runtime('pi', 'Pi', [], {
      accounts: [{ ...runtime('pi', 'Pi', []).accounts[0], authState: 'api-key' }],
    })
    const summary = quotaStatusSummary(
      board([node('local', [runtime('codex', 'Codex', [window(1)]), paygPi])]),
      NOW,
    )
    expect(summary.segments.map((s) => s.runtimeId)).toEqual(['codex'])
  })

  it('同机离线宿主保留的旧窗口和异机窗口都不能覆盖本机读数', () => {
    const staleHost = node(
      'codexhost:near',
      [runtime('codex', 'Codex', [window(100)], { status: 'node-offline' })],
      { online: false },
    )
    const far = node('codexhost:far', [runtime('codex', 'Codex', [window(99)])], {
      thisMachine: false,
    })
    const direct = node('local', [runtime('codex', 'Codex', [], { status: 'not-logged-in' })])
    expect(quotaStatusSummary(board([direct, staleHost, far]), NOW).primary).toMatchObject({
      short: '未登录',
      viaLocalHost: false,
    })
    const goodHost = {
      ...staleHost,
      online: true,
      runtimes: [runtime('codex', 'Codex', [window(100)])],
    }
    const directValue = node('local', [runtime('codex', 'Codex', [window(1)])])
    expect(quotaStatusSummary(board([directValue, goodHost]), NOW).primary).toMatchObject({
      used: 1,
      viaLocalHost: false,
    })
  })

  it('全部未知时显示未知', () => {
    const unknown = board([node('local', [runtime('codex', 'Codex', [window(null)])])])
    expect(quotaStatusSummary(unknown, NOW)).toMatchObject({
      mode: 'unknown',
      label: '额度 · 未知',
    })
  })
})

describe('formatQuotaBucket & formatResetParts', () => {
  it('集中本地化 agy 桶名，保留原始英文于 title，未知桶名原样显示', () => {
    const shared = formatQuotaBucket('Claude and GPT models')
    expect(shared.label).toBe('Claude / GPT 共用池')
    expect(shared.title).toContain(
      'agy 订阅中 Claude 与 GPT 模型共用这一份额度，与 Claude 订阅无关',
    )
    expect(shared.title).toContain('Claude and GPT models')

    expect(formatQuotaBucket('Gemini Models')).toEqual({
      label: 'Gemini 模型池',
      title: 'Gemini Models',
    })
    expect(formatQuotaBucket('Gemini models')).toEqual({
      label: 'Gemini 模型池',
      title: 'Gemini models',
    })
    expect(formatQuotaBucket('Imagen Models')).toEqual({
      label: 'Imagen Models',
      title: 'Imagen Models',
    })

    const scoped = formatQuotaWindowLabel(
      window(20, { scope: 'Claude and GPT models', label: 'Claude and GPT models · 5 小时' }),
    )
    expect(scoped.label).toBe('Claude / GPT 共用池')
    expect(scoped.hasScope).toBe(true)
    expect(scoped.title).toContain('与 Claude 订阅无关')
  })

  it('resetsAt 有值正常显示；为空且 0% 显示未使用提示；为空且 >0% 不显示重置行', () => {
    expect(formatResetParts('2026-12-06T15:00:00Z', NOW, 20)).toMatchObject({
      countdown: '3h0m 后重置',
      stale: false,
    })
    expect(formatResetParts('2026-12-06T11:00:00Z', NOW, 20)).toMatchObject({
      countdown: '已过重置点 · 待刷新',
      stale: true,
    })
    expect(formatResetParts(null, NOW, 0)).toEqual({
      countdown: '未使用（首次调用后开始计时）',
      clock: null,
      stale: false,
    })
    expect(formatResetParts(null, NOW, 14)).toBeNull()
    expect(formatResetParts(null, NOW)).toEqual({
      countdown: '重置时间未知',
      clock: null,
      stale: false,
    })
  })
})

describe('effectiveRuntimeStatus', () => {
  it('满额窗口全部过了重置点就不再算已耗尽', () => {
    const past = '2026-12-06T11:00:00Z'
    const exhausted = (windows: ComputeSlotQuotaWindow[]) =>
      runtime('claude-local', '本机 Claude', windows, { status: 'exhausted' })
    expect(effectiveRuntimeStatus(exhausted([window(100)]), NOW)).toBe('exhausted')
    expect(effectiveRuntimeStatus(exhausted([window(100, { resetsAt: null })]), NOW)).toBe(
      'exhausted',
    )
    expect(
      effectiveRuntimeStatus(
        exhausted([
          window(100, { resetsAt: past }),
          window(40, { periodType: 'weekly', label: '每周' }),
        ]),
        NOW,
      ),
    ).toBe('ready')
    expect(effectiveRuntimeStatus(exhausted([window(100, { resetsAt: past })]), NOW)).toBe(
      'quota-unknown',
    )
    expect(effectiveRuntimeStatus(runtime('codex', 'Codex', [window(10)]), NOW)).toBe('ready')
  })
})

describe('runtimeQuotaLine', () => {
  it('只读本机节点的缓存，没观测过就返回 null', () => {
    const value = board([
      node('local', [
        runtime('codex', 'Codex', [
          window(42),
          window(86, { periodType: 'weekly', label: '每周' }),
        ]),
      ]),
    ])
    expect(runtimeQuotaLine(value, 'codex', NOW)).toEqual({ text: '每周已用 86%', level: 'high' })
    expect(runtimeQuotaLine(value, 'claude-code', NOW)).toBeNull()
    expect(runtimeQuotaLine(null, 'codex', NOW)).toBeNull()
  })
})

describe('popoverSections', () => {
  it('排除按量运行时；Studio 自己没有 Claude 订阅时，本机 CodexHost 的 Claude 作为独有项显示，重复的 Codex 折叠', () => {
    const paygClaude = runtime('claude-code', 'Claude Code', [], {
      status: 'quota-unknown',
      accounts: [
        {
          accountId: 'claude-code',
          authState: 'api-key',
          displayLabel: 'API Key（deepseek）',
          plan: '按量计费',
          windows: [],
          balance: null,
          observedAt: NOW,
        },
      ],
    })
    const value = board([
      node('local', [runtime('codex', 'Codex', []), runtime('antigravity', 'agy', []), paygClaude]),
      node('codexhost:near', [
        runtime('codex', 'Codex', []),
        runtime('pi', 'Pi', []),
        runtime('claude-code', 'Claude Code', [window(10)]),
        runtime('grok', 'Grok', [], { status: 'not-installed' }),
      ]),
      node('codexhost:far', [], { thisMachine: false, online: false }),
    ])
    const sections = popoverSections(value)
    expect(sections.localRuntimes.map((item) => item.runtimeId)).toEqual(['codex', 'antigravity'])
    expect(sections.hasLocalHost).toBe(true)
    expect(sections.hosts[0].unique.map((item) => item.runtimeId)).toEqual(['pi', 'claude-code'])
    expect(sections.hosts[0].duplicates.map((item) => item.runtimeId)).toEqual(['codex'])
    expect(sections.remote).toMatchObject({ online: 0, total: 1 })
    expect(localPaygClaudeProvider(value)).toBe('deepseek')
  })

  it('本机 Claude 与本机 CodexHost 的 Claude 是同一份订阅：只占一张主卡，另一份折叠；未观测到窗口的不显示', () => {
    const local = node('local', [runtime('claude-local', '本机 Claude', [window(22)])])
    const near = node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(24)])])
    const signedOut = node('codexhost:signed-out', [
      runtime('claude-code', 'Claude Code', [], { status: 'not-logged-in', accounts: [] }),
    ])
    const merged = popoverSections(board([local, near]))
    expect(merged.localRuntimes.map((item) => item.runtimeId)).toEqual(['claude-local'])
    expect(merged.hosts[0].unique).toEqual([])
    expect(merged.hosts[0].duplicates.map((item) => item.runtimeId)).toEqual(['claude-code'])
    expect(popoverSections(board([node('local', []), signedOut])).hosts).toEqual([])
  })
})

describe('本机刷新与取消的范围', () => {
  const local = node('local', [], { status: 'probing' })
  const near = node('codexhost:near', [], { status: 'probing' })
  const far = node('codexhost:far', [], { status: 'probing', thisMachine: false })
  it('全量只剩远端时允许刷新本机；独立远端刷新也不点亮本机按钮', () => {
    for (const busy of [new Set(['*']), new Set([far.nodeId])]) {
      expect(isThisMachineRefreshing(board([far]), busy)).toBe(false)
      expect(isThisMachineRefreshing(board([local, far]), busy)).toBe(true)
    }
    expect(isThisMachineRefreshing(null, new Set(['this-machine']))).toBe(true)
  })
  it.each(['*', 'this-machine'])(
    '取消 %s 时只取消实际开始的本机探针，覆盖迟到的快照和排队的宿主',
    (scope) => {
      const previous = useRuntimeQuotaStore.getState()
      const cancel = vi.fn()
      useRuntimeQuotaStore.setState({ board: null, busy: new Set([scope]), cancel })
      const stop = cancelThisMachine()
      try {
        expect(cancel).not.toHaveBeenCalled()
        useRuntimeQuotaStore.setState({ board: board([far, local]) })
        useRuntimeQuotaStore.setState({ board: board([far, local, near]) })
        expect(cancel.mock.calls).toEqual([['local'], ['codexhost:near']])
        useRuntimeQuotaStore.setState({ busy: new Set() })
        useRuntimeQuotaStore.setState({
          board: board([node('codexhost:next', [], { status: 'probing' })]),
          busy: new Set([scope]),
        })
        expect(cancel).toHaveBeenCalledTimes(2)
      } finally {
        stop()
        useRuntimeQuotaStore.setState(previous)
      }
    },
  )
})

describe('底栏错误提示', () => {
  it.each([
    [false, null],
    [true, null],
    [true, '读取额度失败'],
  ] as const)('刷新在途仍显示错误；有缓存=%s，IPC 错误=%s', (cached, error) => {
    const run = runtime('codex', 'Codex', [window(42, { resetsAt: null })])
    const local = node('local', cached ? [run] : [], {
      status: error ? 'online' : 'timeout',
      online: !!error,
      errorCode: error ? null : 'TIMEOUT',
      detail: error ? null : '本机额度探测超时',
    })
    const state = {
      ...useRuntimeQuotaStore.getState(),
      error,
      board: board([local]),
      busy: new Set(['this-machine']),
    }
    const hook = vi
      .spyOn(quotaStore, 'useRuntimeQuotaStore')
      .mockImplementation((selector) => selector(state))
    vi.stubGlobal('React', React)
    try {
      const html = renderToStaticMarkup(React.createElement(QuotaStatusItem))
      const reason = error ?? '本机额度探测超时'
      expect(html.match(/title="运行时额度[^"]*"/)?.[0]).toContain(`刷新失败：${reason}`)
      expect(html.match(/aria-label="[^"]*刷新失败[^"]*"/)?.[0]).toContain(`刷新失败：${reason}`)
      expect(html).toContain('aria-busy="true"')
      if (cached) {
        expect(html).toContain('42%')
        expect(html).toContain('rq-warn-mark')
      } else {
        expect(html).toContain('rq-mode-failed')
      }
    } finally {
      hook.mockRestore()
      vi.unstubAllGlobals()
    }
  })
})

describe('remote quota capsule', () => {
  const host = (id: string, used: number | null, overrides: Partial<ComputeSlotNode> = {}) =>
    node(id, [runtime('codex', 'Codex', [window(used)])], { thisMachine: false, ...overrides })
  it('omits local nodes and picks the most urgent live remote window', () => {
    expect(remoteQuotaSummary([node('local', [])], NOW).total).toBe(0)
    const normal = host('first', 42)
    expect(remoteQuotaSummary([normal], NOW).text).toBe('5h42%')
    const offline = host('offline', 100, { online: false, status: 'timeout' })
    expect(remoteQuotaSummary([normal, host('second', 93), offline], NOW)).toMatchObject({
      total: 3,
      text: '5h93%',
      alert: true,
      issue: true,
    })
    expect(remoteQuotaSummary([offline], NOW)).toMatchObject({ text: '离线', alert: false })
  })
  it('warns on live failures and tight windows independently of the selected runtime', () => {
    const broken = runtime('agy', 'agy', [], { status: 'probe-failed' })
    const local = node('local', [runtime('codex', 'Codex', [window(20)])])
    const loopback = node('loopback', [runtime('claude', 'Claude', [window(93)])])
    expect(localHostRow(board([local, loopback]), NOW, false)).toMatchObject({
      segment: { used: 93 },
      warning: { text: '93%', danger: false },
    })
    expect(localHostRow(board([local]), NOW, true).warning?.text).toBe('失败')
    const failedHost = host('remote', null, { runtimes: [broken] })
    expect(remoteQuotaSummary([failedHost], NOW).hosts[0].warning?.danger).toBe(true)
    expect(remoteQuotaSummary([{ ...failedHost, online: false }], NOW).hosts[0].warning).toBeNull()
    expect(remoteQuotaSummary([host('expired', 100)], NOW + 86400000).hosts[0].warning).toBeNull()
  })
  it('opens the same host that supplies the capsule across urgency tiers', () => {
    const small = host('small', 30)
    const medium = host('medium', 64)
    const repair = host('repair', null, { online: false, status: 'auth-failed' })
    const tight = host('tight', 92)
    for (const [hosts, id, text] of [
      [[small, medium], 'medium', '5h64%'],
      [[small, medium, repair], 'repair', '鉴权!'],
      [[repair, tight, medium], 'tight', '5h92%'],
    ] as const) {
      const summary = remoteQuotaSummary([...hosts], NOW)
      expect(summary.text).toBe(text)
      expect(summary.hosts[0].node.nodeId).toBe(id)
    }
  })
  it.each([
    ['auth-failed', '鉴权!'],
    ['incompatible', '鉴权!'],
    ['probing', '检查…'],
    ['not-probed', '未查'],
  ] as const)('maps %s to %s', (status, text) => {
    expect(
      remoteQuotaSummary(
        [
          host('one', 95, {
            online: false,
            status,
            probedAt: status === 'not-probed' ? null : NOW,
          }),
        ],
        NOW,
      ).text,
    ).toBe(text)
  })
  it('keeps unknown and expired values distinct and follows the busy key', () => {
    expect(remoteQuotaSummary([host('one', null)], NOW).text).toBe('—')
    expect(remoteQuotaSummary([host('one', null)], NOW, new Set(['one'])).text).toBe('检查…')
    expect(remoteQuotaSummary([host('one', 76)], NOW + 86400000).text).toBe('待刷')
  })
})
