import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import type { AgentContextCompactionState } from '../../stores/agent-store'
import { AgentContextUsageControl, resolveCompactContextUsageTone } from './AgentComposerToolbar'

beforeAll(() => {
  vi.stubGlobal('React', React)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const IDLE_COMPACTION: AgentContextCompactionState = {
  status: 'idle',
  trigger: null,
  preTokens: null,
  postTokens: null,
  error: null,
  updatedAt: null,
}

function makeUsage(
  percentage: number,
  totalTokens: number,
  maxTokens = 258_000,
): AgentContextUsageSnapshot {
  return {
    model: 'gpt-5.3-codex',
    totalTokens,
    maxTokens,
    rawMaxTokens: maxTokens,
    percentage,
    categories: [],
    isAutoCompactEnabled: true,
    autoCompactThreshold: 220_000,
    capturedAt: 1,
  }
}

describe('AgentContextUsageControl compact 5-state presentation', () => {
  it('resolves normal, warning, critical, compacting, and unreported tones accurately', () => {
    expect(resolveCompactContextUsageTone(null, IDLE_COMPACTION)).toBe('unreported')
    expect(resolveCompactContextUsageTone(makeUsage(60, 156_000), IDLE_COMPACTION)).toBe('normal')
    expect(resolveCompactContextUsageTone(makeUsage(70, 180_600), IDLE_COMPACTION)).toBe('warning')
    expect(resolveCompactContextUsageTone(makeUsage(90, 232_200), IDLE_COMPACTION)).toBe('critical')
    expect(
      resolveCompactContextUsageTone(makeUsage(94, 243_000), {
        ...IDLE_COMPACTION,
        status: 'compacting',
        trigger: 'manual',
      }),
    ).toBe('compacting')
  })

  it('renders mini progress bar, percentage, compact token fraction, and caret in normal/warning states', () => {
    const normalHtml = renderToStaticMarkup(
      <AgentContextUsageControl
        open={false}
        onOpenChange={vi.fn()}
        compact
        contextUsage={makeUsage(60, 156_000)}
        contextCompaction={IDLE_COMPACTION}
        canCompact
        runtimeBinding={{ kind: 'codex' }}
        onCompactContext={vi.fn()}
      />,
    )
    expect(normalHtml).toContain('agent-chat-usage-button normal')
    expect(normalHtml).toContain('width:60%')
    expect(normalHtml).toContain('>60%<')
    expect(normalHtml).toContain('>156k/258k<')
    expect(normalHtml).toContain('agent-ctx-caret')

    const warningHtml = renderToStaticMarkup(
      <AgentContextUsageControl
        open={false}
        onOpenChange={vi.fn()}
        compact
        contextUsage={makeUsage(78, 201_000)}
        contextCompaction={IDLE_COMPACTION}
        canCompact
        runtimeBinding={{ kind: 'codex' }}
        onCompactContext={vi.fn()}
      />,
    )
    expect(warningHtml).toContain('agent-chat-usage-button warning')
    expect(warningHtml).toContain('>78%<')
    expect(warningHtml).toContain('>201k/258k<')
  })

  it('renders warning icon and 建议压缩 hint in critical (>=90%) state, plus compacting and unreported states', () => {
    const criticalHtml = renderToStaticMarkup(
      <AgentContextUsageControl
        open={false}
        onOpenChange={vi.fn()}
        compact
        contextUsage={makeUsage(94, 243_000)}
        contextCompaction={IDLE_COMPACTION}
        canCompact
        runtimeBinding={{ kind: 'codex' }}
        onCompactContext={vi.fn()}
      />,
    )
    expect(criticalHtml).toContain('agent-chat-usage-button critical')
    expect(criticalHtml).toContain('agent-ctx-warn-icon')
    expect(criticalHtml).toContain('>94%<')
    expect(criticalHtml).toContain('>建议压缩<')
    expect(criticalHtml).not.toContain('243k/258k')

    const compactingHtml = renderToStaticMarkup(
      <AgentContextUsageControl
        open={false}
        onOpenChange={vi.fn()}
        compact
        contextUsage={makeUsage(94, 243_000)}
        contextCompaction={{ ...IDLE_COMPACTION, status: 'compacting', trigger: 'manual' }}
        canCompact
        runtimeBinding={{ kind: 'codex' }}
        onCompactContext={vi.fn()}
      />,
    )
    expect(compactingHtml).toContain('agent-chat-usage-button compacting')
    expect(compactingHtml).toContain('agent-ctx-pulse-dot')
    expect(compactingHtml).toContain('>正在压缩上下文<')
    expect(compactingHtml).toContain('>压缩中<')

    const unreportedHtml = renderToStaticMarkup(
      <AgentContextUsageControl
        open={false}
        onOpenChange={vi.fn()}
        compact
        contextUsage={null}
        contextCompaction={IDLE_COMPACTION}
        canCompact={false}
        runtimeBinding={{ kind: 'codex' }}
        onCompactContext={vi.fn()}
      />,
    )
    expect(unreportedHtml).toContain('agent-chat-usage-button unreported')
    expect(unreportedHtml).toContain('>上下文待上报<')
    expect(unreportedHtml).toContain('>待上报<')
  })
})
