// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { CodexHostSessionSummary } from '@shared/codexhost-session'
import { useHandoffTimeline } from './HostHandoff'
import {
  enqueueCodexHostMessage,
  useCodexHostSessionStore as store,
} from './codexhost-session-store'

it('keeps history scoped to its edge, deduplicates paging, and reports only paused queues', async () => {
  const source: CodexHostSessionSummary = {
    id: 'a',
    title: 'same',
    harness: 'codex',
    createdAt: 1,
    updatedAt: 1,
    workspacePath: '/p',
    machineId: 'mac',
  }
  const target: CodexHostSessionSummary = {
    ...source,
    id: 'b',
    harness: 'claude-code',
    handoff: {
      sourceId: 'a',
      sourceHarness: 'codex',
      included: 2,
      omitted: 1,
      boundary: 3,
      createdAt: 4,
    },
  }
  const open = vi.fn()
  const page = (id: string) => ({
    success: true,
    value: { turns: [{ id, items: [], state: 'completed' }], before: 2 },
  })
  let release!: (result: ReturnType<typeof page>) => void
  const handoffHistory = vi
    .fn()
    .mockResolvedValueOnce(page('first'))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    .mockResolvedValue(page('fresh'))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { codexHostWorkspace: { handoffHistory } },
  })
  const root = createRoot(document.createElement('div'))
  let timeline: ReturnType<typeof useHandoffTimeline> = []
  function Timeline({ rows }: { rows: CodexHostSessionSummary[] }) {
    timeline = useHandoffTimeline(rows, 'b', true, open, (turns) =>
      turns.map(({ id }) => ({ kind: 'status', id, label: id })),
    )
    return null
  }
  const render = (rows: CodexHostSessionSummary[]) =>
    act(async () => root.render(<Timeline rows={rows} />))
  const status = (id: string) => {
    const item = timeline.find((row) => row.id === id)
    if (item?.kind !== 'status') throw Error(id)
    return item
  }
  try {
    enqueueCodexHostMessage('a', 'queued', [], undefined)
    await render([source, target, { ...target, id: 'sibling' }])
    expect(handoffHistory).toHaveBeenCalledTimes(1)
    expect(status('handoff:b').detail).toBe('带入 2 轮 · 省略 1 轮')
    act(() => store.getState().updateOutbox('a', (box) => ({ ...box, pauseReason: 'paused' })))
    expect(status('handoff:b').detail).toContain('原段暂停队列 1 条')
    act(() => status('handoff:b').action!.run())
    act(() => status('handoff:b-detail').action!.run())
    expect(open).toHaveBeenCalledWith('a')
    const more = status('handoff:b-more').action!.run
    act(() => {
      more()
      more()
    })
    expect(handoffHistory).toHaveBeenCalledTimes(2)
    await render([
      { ...source, id: 'c', archivedAt: 7 },
      { ...target, handoff: { ...target.handoff!, sourceId: 'c' } },
    ])
    await act(async () => release(page('obsolete')))
    expect(timeline.map(({ id }) => id)).toContain('fresh')
    expect(timeline.map(({ id }) => id)).not.toContain('obsolete')
    expect(status('handoff:b-detail').detail).toContain('已归档')
    await render([source, { ...target, handoffUnavailable: true }])
    expect(timeline).toEqual([])
  } finally {
    act(() => root.unmount())
    store.setState(store.getInitialState(), true)
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  }
})
