// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { RunningWork } from './RunningWork'

const fixture = vi.hoisted(() => ({
  conversations: {},
  items: [],
  workspace: { kind: 'global' },
  open: vi.fn(async (ref) => ref),
  tab: vi.fn(),
}))
vi.mock('../../stores/agent-store', () => ({ useAgentStore: () => fixture.conversations }))
vi.mock('../../stores/workspace-store', () => ({ useWorkspaceStore: () => 1 }))
vi.mock('../../stores/tab-store', () => ({
  useTabStore: { getState: () => ({ openTab: fixture.tab }) },
}))
vi.mock('../../features/workspace-open/workspace-open-controller', () => ({
  openWorkspaceRef: fixture.open,
}))
vi.mock('../../features/agent-conversations/conversation-workbench', () => ({
  openConversationInWorkbench: vi.fn(),
}))
vi.mock('../../features/owner/owner-attention', () => ({
  useOwnerAttention: () => ({ ...fixture, owners: [], bots: [] }),
}))
vi.mock('../../features/owner/use-affair-selection', () => ({ useAffairSelection: () => ({}) }))
vi.mock('../../features/context-actions/context-menu-store', () => ({
  useContextMenuStore: { getState: () => ({ open: false }) },
}))
vi.mock('../../utils/workspace-state', () => ({ getWorkspaceStateOwnerKey: () => null }))

it('counts before opening, coalesces changes, ignores a failure and visits the next occurrence', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const off = vi.fn()
  const onChanged = vi.fn((_listener: () => void) => off)
  let updatedAt = '2026-12-01'
  const getSnapshot = vi.fn(async () => ({
    success: true,
    data: {
      affairs: [
        { id: 'a', title: '文章', status: 'failed', kind: 'article-publishing', updatedAt },
      ],
    },
  }))
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      backgroundWork: async () => ({ success: true, ...(await getSnapshot()).data }),
      listLocalWorkspaces: async () => [{ workspacePath: '/tmp/项目' }],
    },
    scheduledTasks: { inspect: async () => ({ success: true, tasks: [] }), onChanged },
    webAffairs: { getSnapshot, onChanged },
  })
  const el = document.createElement('div')
  document.body.appendChild(el)
  const root = createRoot(el)
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  try {
    act(() => root.render(<RunningWork />))
    await advance(0)
    const trigger = el.querySelector('button')!
    expect(trigger.title).toBe('后台工作 · 1 失败')
    act(() => trigger.click())
    expect(document.querySelector('small')?.title).toBe('/tmp/项目')
    act(() => document.querySelector<HTMLButtonElement>('.work-ignore')!.click())
    expect(trigger.title).toBe('后台工作')
    expect(document.body.textContent).toContain('没有需要处理的事')
    expect(localStorage.getItem('cclink.background-work.ignored.v1')).toContain(updatedAt)
    updatedAt = '2026-12-02'
    for (const [notify] of onChanged.mock.calls) notify()
    await advance(1999)
    expect(getSnapshot).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(getSnapshot).toHaveBeenCalledTimes(2)
    expect(trigger.title).toBe('后台工作 · 1 失败')
    await act(async () => document.querySelector<HTMLButtonElement>('.work-visit')!.click())
    expect(fixture.open).toHaveBeenCalledWith({ kind: 'local', path: '/tmp/项目' })
    expect(fixture.tab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'article-publishing', articlePublishing: { affairId: 'a' } }),
    )
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  } finally {
    act(() => root.unmount())
    el.remove()
    localStorage.removeItem('cclink.background-work.ignored.v1')
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
  expect(off).toHaveBeenCalledTimes(2)
})
