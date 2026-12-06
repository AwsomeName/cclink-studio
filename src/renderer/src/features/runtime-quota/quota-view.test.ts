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
  quotaHeadline,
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

describe('quotaHeadline', () => {
  it('从未探测时显示未检查，不显示 0%', () => {
    const unprobed = board([node('local', [], { probedAt: null, status: 'not-probed' })])
    expect(quotaHeadline(unprobed, NOW)).toMatchObject({
      level: 'unchecked',
      label: '额度 · 未检查',
    })
    expect(quotaHeadline(null, NOW).label).toBe('额度 · 未检查')
  })

  it('取最高水位窗口，紧张和耗尽换前缀', () => {
    const value = board([
      node('local', [
        runtime('codex', 'Codex', [window(42)]),
        runtime('antigravity', 'Antigravity（agy）', [window(94)]),
      ]),
    ])
    expect(quotaHeadline(value, NOW)).toMatchObject({
      level: 'tight',
      label: '额度紧张 · agy 94%',
    })
    const exhausted = board([node('local', [runtime('claude-code', 'Claude Code', [window(100)])])])
    expect(quotaHeadline(exhausted, NOW).label).toBe('额度耗尽 · Claude 5h')
  })

  it('已过重置点的窗口不算当前水位；全部未知时显示未知', () => {
    const value = board([
      node('local', [
        runtime('codex', 'Codex', [
          window(99, { resetsAt: '2026-12-06T11:00:00Z' }),
          window(30, { periodType: 'weekly', label: '每周' }),
        ]),
      ]),
    ])
    expect(quotaHeadline(value, NOW).label).toBe('额度 · Codex 30%')
    const unknown = board([node('local', [runtime('codex', 'Codex', [window(null)])])])
    expect(quotaHeadline(unknown, NOW)).toMatchObject({ level: 'unknown', label: '额度 · 未知' })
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
    expect(sections.remote).toEqual({ online: 0, total: 1 })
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
