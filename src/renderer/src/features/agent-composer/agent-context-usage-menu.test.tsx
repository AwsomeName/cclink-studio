// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentContextUsageSnapshot } from '@shared/agent-protocol'
import { AgentContextUsageControl, IDLE_COMPACTION } from './AgentComposerToolbar'

let root: Root
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  root = createRoot(document.body.appendChild(document.createElement('div')))
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const focus = () => document.querySelector('input[placeholder="可选：指定要保留的重点"]')
const usage = (
  percentage: number,
  totalTokens: number,
  maxTokens = 258_000,
): AgentContextUsageSnapshot => ({
  model: 'gpt',
  totalTokens,
  maxTokens,
  rawMaxTokens: maxTokens,
  percentage,
  categories: [],
  isAutoCompactEnabled: true,
  autoCompactThreshold: null,
  capturedAt: 1,
})

it('explains why compaction is unavailable and only offers what the runtime supports', () => {
  const render = (props: Partial<React.ComponentProps<typeof AgentContextUsageControl>>) => {
    act(() =>
      root.render(
        <AgentContextUsageControl
          open
          onOpenChange={vi.fn()}
          contextUsage={usage(86, 223_000)}
          contextCompaction={IDLE_COMPACTION}
          canCompact
          runtimeBinding={{ kind: 'codex' }}
          onCompactContext={vi.fn()}
          {...props}
        />,
      ),
    )
    return document.body.textContent ?? ''
  }
  expect(render({})).toContain('压缩上下文')
  expect(focus()).toBeNull()
  render({ runtimeBinding: { kind: 'claude-local' } })
  expect(focus()).not.toBeNull()
  expect(render({ canCompact: false, running: true })).toContain('当前回复结束后可用')
  expect(
    render({ canCompact: false, runtimeBinding: { kind: 'acp', implementationId: 'agy' } }),
  ).toContain('当前 Agent 暂不支持手动压缩')
  expect(
    render({
      contextCompaction: {
        ...IDLE_COMPACTION,
        status: 'completed',
        trigger: 'manual',
        preTokens: 223_000,
        postTokens: 31_000,
        updatedAt: 1,
      },
    }),
  ).toContain('上下文已压缩：223k → 31k')
  const remote = render({
    onCompactContext: undefined,
    canCompact: false,
    contextUsage: { ...usage(41, 0, 0), isAutoCompactEnabled: null },
  })
  expect(remote).toContain('41%')
  expect(remote).not.toContain('压缩')
  expect(remote).not.toContain('0/0')
})
