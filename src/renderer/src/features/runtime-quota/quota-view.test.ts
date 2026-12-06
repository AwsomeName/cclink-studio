import { describe, expect, it } from 'vitest'
import type {
  ComputeSlotBoard,
  ComputeSlotNode,
  ComputeSlotQuotaWindow,
  ComputeSlotRuntime,
} from '@shared/compute-slots'
import {
  claudeSubscriptionHint,
  popoverSections,
  formatResetParts,
  quotaStatusSummary,
  quotaLevel,
  runtimeQuotaLine,
} from './quota-view'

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
  it('80/90/100 分界，null 为未知', () => {
    expect(quotaLevel(null)).toBe('unknown')
    expect(quotaLevel(79)).toBe('ok')
    expect(quotaLevel(80)).toBe('high')
    expect(quotaLevel(90)).toBe('tight')
    expect(quotaLevel(100)).toBe('exhausted')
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

  it('固定顺序并排本机运行时，数字带周期，无数值的写原因不写 0%', () => {
    const value = board([
      node('local', [
        runtime('claude-code', 'Claude Code', [], {
          status: 'quota-unknown',
          accounts: [
            {
              accountId: 'k',
              authState: 'api-key',
              displayLabel: 'API Key',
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
      'Claude 按量',
    ])
    expect(summary.segments[2]).toMatchObject({ level: 'none', used: null })
    expect(summary.segments[summary.primary].shortName).toBe('agy')
    expect(summary.overflow).toBe(0)
  })

  it('同百分比时短周期优先；已过重置点的不算，只剩旧值时显示待刷新', () => {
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
    expect(summary.remote).toEqual({ online: 0, total: 1, issue: true })
  })

  it('超过 3 个时折叠成 +N，但 90% 以上的不会被藏起来', () => {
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
    expect(summary.segments[summary.primary].level).toBe('tight')
  })

  it('全部未知时显示未知', () => {
    const unknown = board([node('local', [runtime('codex', 'Codex', [window(null)])])])
    expect(quotaStatusSummary(unknown, NOW)).toMatchObject({
      mode: 'unknown',
      label: '额度 · 未知',
    })
  })
})

describe('formatResetParts', () => {
  it('倒计时和时刻分开，过了重置点标待刷新', () => {
    expect(formatResetParts('2026-12-06T15:00:00Z', NOW)).toMatchObject({
      countdown: '3h0m 后重置',
      stale: false,
    })
    expect(formatResetParts('2026-12-06T11:00:00Z', NOW).stale).toBe(true)
    expect(formatResetParts(null, NOW)).toEqual({
      countdown: '重置时间未知',
      clock: null,
      stale: false,
    })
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
  it('本机 CodexHost 的 Claude 排前面，和本机重复的 Codex/agy 折叠，远端只计数', () => {
    const value = board([
      node('local', [runtime('codex', 'Codex', []), runtime('antigravity', 'agy', [])]),
      node('codexhost:near', [
        runtime('codex', 'Codex', []),
        runtime('pi', 'Pi', []),
        runtime('claude-code', 'Claude Code', [window(10)]),
        runtime('grok', 'Grok', [], { status: 'not-installed' }),
      ]),
      node('codexhost:far', [], { thisMachine: false, online: false }),
    ])
    const sections = popoverSections(value)
    expect(sections.hosts[0].unique.map((item) => item.runtimeId)).toEqual(['claude-code', 'pi'])
    expect(sections.hosts[0].duplicates.map((item) => item.runtimeId)).toEqual(['codex'])
    expect(sections.remote).toMatchObject({ online: 0, total: 1 })
  })
})

describe('claudeSubscriptionHint', () => {
  it('按真实情况说明本机 Claude 订阅额度在哪、为什么看不到', () => {
    const candidate = { origin: 'http://127.0.0.1:4400', version: '0.35.1', existingNodeId: null }
    expect(claudeSubscriptionHint(board([node('local', [])]), candidate)).toMatchObject({
      action: 'import',
    })
    expect(claudeSubscriptionHint(board([node('local', [])]), null).text).toContain('codexhost web')
    const notInstalled = board([
      node('local', []),
      node('codexhost:near', [
        runtime('claude-code', 'Claude Code', [], { status: 'not-installed', accounts: [] }),
      ]),
    ])
    expect(claudeSubscriptionHint(notInstalled, null).text).toContain('没找到独立安装的 claude')
    const observed = board([
      node('local', []),
      node('codexhost:near', [runtime('claude-code', 'Claude Code', [window(10)])]),
    ])
    expect(claudeSubscriptionHint(observed, null).text).toContain('见下方')
  })
})
