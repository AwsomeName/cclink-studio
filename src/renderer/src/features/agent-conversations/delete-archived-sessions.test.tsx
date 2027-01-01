// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { archiveRetentionMs, type ArchivedConversationInfo } from '@shared/ipc/workspace-state'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../../components/common/Toast'
import { setWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { createAgentConversationState, type AgentConversationState } from './conversation-state'
import {
  archivePreview,
  archivedIds,
  captureArchiveScope,
  deleteArchivedSessions,
  inspectArchives,
  stopArchiveDeletion,
} from './delete-archived-sessions'
import { DeleteArchivedSessionsButton } from './delete-archived-sessions-button'

const a = localWorkspaceRef('/a')
const b = localWorkspaceRef('/b')
const now = Date.now()
const old = now - archiveRetentionMs - 1
const info = new Map<string, ArchivedConversationInfo>()
const inspect = vi.fn((_generation: number, owner: string, ids: string[]) =>
  Promise.resolve(owner === 'local:a' ? ids.flatMap((id) => info.get(id) ?? []) : []),
)
const remove = vi.fn(async (id: string) => {
  const conversations = { ...useAgentStore.getState().conversations }
  delete conversations[id]
  useAgentStore.setState({ conversations })
})

function seed(...rows: (Partial<AgentConversationState> & { id: string })[]) {
  const conversations = rows.map((row) => ({
    ...createAgentConversationState(row.id, { workspaceRef: a }),
    title: row.id,
    archivedAt: old,
    ...row,
  }))
  for (const row of rows) info.set(row.id, { id: row.id, bytes: 25 })
  useAgentStore.setState({
    conversations: Object.fromEntries(conversations.map((c) => [c.id, c])),
    conversationOrder: rows.map((c) => c.id),
    deleteConversation: remove,
  })
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useWorkspaceStore.getState().commitActiveWorkspace(a)
  setWorkspaceStateOwnerKey('local:a')
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: {
      workspaceState: {
        inspectArchived: inspect,
        setSection: vi.fn(async () => ({ success: true })),
      },
    },
  })
})
afterEach(() => {
  Reflect.deleteProperty(window, 'cclinkStudio')
  setWorkspaceStateOwnerKey(null)
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  useToastStore.getState().dismiss()
  info.clear()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('uses strictly more than 30 days, excludes busy sessions, references and other workspace or owner rows', async () => {
  seed(
    { id: 'old' },
    { id: 'boundary', archivedAt: old + 1 },
    { id: 'young', archivedAt: now - 1 },
    { id: 'parent' },
    { id: 'child', delegationParentId: 'parent', archivedAt: null },
    { id: 'affair' },
    { id: 'bot' },
    { id: 'busy', loading: true },
    { id: 'waiting' },
    { id: 'other', runtime: createAgentConversationState('other', { workspaceRef: b }).runtime },
    { id: 'source', hubSource: 'other' },
    { id: 'foreign' },
  )
  info.delete('foreign')
  info.set('affair', { id: 'affair', bytes: null, blocked: 'affair' })
  info.set('bot', { id: 'bot', bytes: null, blocked: 'bot' })
  useAgentStore.setState({ pendingConfirmations: [{ conversationId: 'waiting' } as never] })
  const scope = captureArchiveScope()!
  const rows = archivePreview(scope, await inspectArchives(scope, archivedIds(scope)), now)
  expect(rows.map((r) => r.id)).toEqual([
    'old',
    'boundary',
    'young',
    'parent',
    'affair',
    'bot',
    'busy',
    'waiting',
  ])
  expect(rows.filter((r) => !r.reason).map((r) => r.id)).toEqual(['old'])
  expect(rows.map((r) => r.reason).join()).toMatch(/未归档子会话.*交办.*Bot.*运行中.*待确认/)
  setWorkspaceStateOwnerKey('local:b')
  expect(archivePreview(scope, info)).toEqual([])
  await deleteArchivedSessions(scope, rows, vi.fn())
  expect(remove).not.toHaveBeenCalled()
})

it('rejects a confirmation assembled for another workspace or owner even with the same id', async () => {
  seed({ id: 'same' })
  const scope = captureArchiveScope()!
  const rows = archivePreview(scope, info)
  for (const patch of [{ owner: 'local:b' }, { workspaceKey: '/b' }]) {
    await expect(
      deleteArchivedSessions(
        scope,
        rows.map((r) => ({ ...r, ...patch })),
        vi.fn(),
      ),
    ).rejects.toThrow('项目或用户已切换')
  }
  expect(remove).not.toHaveBeenCalled()
})

it('keeps an open tab until confirmed deletion and leaves the other workspace alone', async () => {
  seed({ id: 'same' })
  const scope = captureArchiveScope()!
  const closeTab = vi.fn()
  useTabStore.setState({
    closeTab,
    tabs: [a, b].map(
      (workspaceRef) =>
        ({
          id: workspaceRef.path,
          workspaceRef,
          type: 'conversation',
          conversation: { sessionId: 'same' },
        }) as never,
    ),
  })
  const rows = archivePreview(scope, info)
  remove.mockRejectedValueOnce(Error('失败'))
  await deleteArchivedSessions(scope, rows, vi.fn())
  expect(closeTab).not.toHaveBeenCalled()
  await deleteArchivedSessions(scope, rows, vi.fn())
  expect(closeTab).toHaveBeenCalledExactlyOnceWith('/a')
})

it('rechecks ownership, age and references after confirmation', async () => {
  seed({ id: 'restored' }, { id: 'again' }, { id: 'affair' }, { id: 'moved' }, { id: 'foreign' })
  const scope = captureArchiveScope()!
  const rows = archivePreview(scope, info)
  seed(
    { id: 'restored', archivedAt: null },
    { id: 'again', archivedAt: now },
    { id: 'affair' },
    { id: 'moved', runtime: createAgentConversationState('moved', { workspaceRef: b }).runtime },
    { id: 'foreign' },
  )
  info.delete('foreign')
  info.set('affair', { id: 'affair', bytes: null, blocked: 'affair' })
  const { results } = await deleteArchivedSessions(scope, rows, vi.fn())
  expect(results.map((r) => r.reason).join()).toMatch(/已恢复.*重新归档.*交办.*归属.*归属/)
  expect(remove).not.toHaveBeenCalled()
})

it('orders descendants first, keeps a failed child’s parent, continues and retries only failures', async () => {
  seed(
    { id: 'p' },
    { id: 'c', delegationParentId: 'p' },
    { id: 'g', delegationParentId: 'c' },
    { id: 'sibling' },
  )
  remove.mockRejectedValueOnce(Error('磁盘写入失败'))
  const scope = captureArchiveScope()!
  const { results } = await deleteArchivedSessions(scope, archivePreview(scope, info), vi.fn())
  expect(results.map((r) => r.status)).toEqual(['failed', 'skipped', 'skipped', 'deleted'])
  const failures = results.filter((r) => r.status === 'failed').map((r) => r.item)
  await deleteArchivedSessions(scope, failures, vi.fn())
  expect(remove.mock.calls.map(([id]) => id)).toEqual(['g', 'sibling', 'g'])
  await deleteArchivedSessions(scope, archivePreview(scope, info), vi.fn())
  expect(remove.mock.calls.slice(-2).map(([id]) => id)).toEqual(['c', 'p'])
})

it.each(['workspace', 'owner', 'shutdown'])(
  'stops after the current write on %s',
  async (change) => {
    seed({ id: 'one' }, { id: 'two' })
    const scope = captureArchiveScope()!
    remove.mockImplementationOnce(async () => {
      if (change === 'workspace') useWorkspaceStore.getState().commitActiveWorkspace(b)
      if (change === 'owner') setWorkspaceStateOwnerKey('local:b')
      if (change === 'shutdown') stopArchiveDeletion()
    })
    expect(
      (await deleteArchivedSessions(scope, archivePreview(scope, info), vi.fn())).stopped,
    ).toBe(true)
    expect(remove).toHaveBeenCalledTimes(1)
    expect(useToastStore.getState().message).toContain('已删除 1 个，未处理 1 个')
  },
)

it('hides both remote transports and empty archives, disables recent archives and leaves open tabs unchecked', async () => {
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    for (const transport of ['codexhost', 'cclink'] as const) {
      const remote = remoteWorkspaceRef(
        { endpointId: 'e', workspaceId: 'p', path: '/a' },
        transport,
      )
      act(() => useWorkspaceStore.getState().commitActiveWorkspace(remote))
      await act(async () => root.render(<DeleteArchivedSessionsButton workspace={remote} />))
      expect(host.textContent).toBe('')
    }
    await act(async () => {
      useWorkspaceStore.getState().commitActiveWorkspace(a)
      root.render(<DeleteArchivedSessionsButton workspace={a} />)
    })
    expect(host.textContent).toBe('')
    await act(async () => seed({ id: 'recent', archivedAt: now - 86400000 }))
    expect(host.querySelector('button')?.disabled).toBe(true)
    expect(host.firstElementChild?.getAttribute('title')).toContain('还差 29 天')
    await act(async () => {
      seed({ id: 'open' }, { id: 'unknown' })
      info.set('unknown', { id: 'unknown', bytes: null })
      useTabStore.setState({
        tabs: [
          {
            type: 'conversation',
            workspaceRef: a,
            conversation: { sessionId: 'open' },
            id: 'tab',
          } as never,
        ],
      })
    })
    await act(async () => host.querySelector('button')!.click())
    const dlg = document.querySelector('dialog')!
    expect(dlg.textContent).toContain('占用 未知')
    expect(dlg.textContent).toContain('永久删除 1 个会话')
    expect(dlg.querySelector('input')?.checked).toBe(false)
    await act(async () => dlg.querySelector<HTMLButtonElement>('.archive-delete-confirm')!.click())
    expect(remove.mock.calls.map(([id]) => id)).toEqual(['unknown'])
  } finally {
    act(() => root.unmount())
  }
})

it('protects ancestors of a recent child and keeps the parent when an eligible child is unchecked', async () => {
  seed(
    { id: 'top' },
    { id: 'p', delegationParentId: 'top' },
    { id: 'child', delegationParentId: 'p', archivedAt: now },
  )
  const scope = captureArchiveScope()!
  expect(archivePreview(scope, info).every((row) => !!row.reason)).toBe(true)
  seed({ id: 'p' }, { id: 'child', delegationParentId: 'p' })
  const parent = archivePreview(scope, info).filter((row) => row.id === 'p')
  const batch = await deleteArchivedSessions(scope, parent, vi.fn())
  expect(batch.results).toMatchObject([{ status: 'skipped', reason: '仍有子会话未删除' }])
  expect(remove).not.toHaveBeenCalled()
})

it.each(['source', 'page'])(
  'counts a failed started write and stops even after switching %s back',
  async (change) => {
    useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo/a' })
    seed({ id: 'one', hubSource: 'repo/a' }, { id: 'two', hubSource: 'repo/a' })
    const scope = captureArchiveScope()!
    remove.mockImplementationOnce(async () => {
      useAppPageStore.setState(
        change === 'source' ? { hubSource: 'repo/b' } : { page: 'workbench' },
      )
      useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo/a' })
      throw Error('write failed')
    })
    const batch = await deleteArchivedSessions(scope, archivePreview(scope, info), vi.fn())
    expect(batch).toMatchObject({ stopped: true, results: [{ status: 'failed' }] })
    expect(useToastStore.getState().message).toContain(
      '已删除 0 个，未处理 1 个，已跳过 0 个，失败 1 个',
    )
    expect(scope.busy()).toBe(false)
  },
)

it('stops a pending inspection on quit and releases the scope even when confirmation fails', async () => {
  seed({ id: 'one' }, { id: 'two' })
  const scope = captureArchiveScope()!
  const rows = archivePreview(scope, info)
  await expect(
    deleteArchivedSessions(scope, [{ ...rows[0]!, source: 'foreign' }], vi.fn()),
  ).rejects.toThrow('已切换')
  expect(scope.busy()).toBe(false)
  inspect.mockImplementationOnce(async () => {
    stopArchiveDeletion()
    throw Error('closed')
  })
  expect(await deleteArchivedSessions(scope, rows, vi.fn())).toEqual({ results: [], stopped: true })
  expect(remove).not.toHaveBeenCalled()
  expect(scope.busy()).toBe(false)
})

it('sends the guard alone and retains the visible row after a main-process rejection', async () => {
  seed({ id: 'one' }, { id: 'dirty' })
  useAgentStore.setState({ deleteConversation: useAgentStore.getInitialState().deleteConversation })
  const scope = captureArchiveScope()!
  const rows = archivePreview(scope, info).slice(0, 1)
  const write = vi.mocked(window.cclinkStudio.workspaceState.setSection)
  write.mockResolvedValueOnce({ success: false, error: '项目或归档状态已变化' })
  const { results } = await deleteArchivedSessions(scope, rows, vi.fn())
  expect(results[0]?.status).toBe('skipped')
  expect(useAgentStore.getState().conversations.one).toBeDefined()
  const call = write.mock.calls.find((args) => args[4]?.conversationHistoryMutation)!
  expect(call[2]).toMatchObject({ conversations: {}, conversationOrder: ['dirty'] })
  expect(Object.keys((call[2] as { conversations: object }).conversations)).toEqual([])
  expect(call[4]?.conversationHistoryMutation).toMatchObject({
    expectedGeneration: scope.generation,
    expectedArchivedAt: old,
    expectedHubSource: null,
  })
})

it('does not rerender the archive entry or re-inspect on an unrelated stream update', async () => {
  seed({ id: 'one' }, { id: 'stream', archivedAt: null, loading: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = vi.fn()
  try {
    await act(async () =>
      root.render(
        <React.Profiler id="entry" onRender={render}>
          <DeleteArchivedSessionsButton workspace={a} />
        </React.Profiler>,
      ),
    )
    expect(host.textContent).toContain('归档（1）')
    render.mockClear()
    inspect.mockClear()
    await act(async () => {
      const { conversations } = useAgentStore.getState()
      useAgentStore.setState({
        conversations: {
          ...conversations,
          stream: { ...conversations.stream!, updatedAt: now + 10 },
        },
      })
    })
    expect(inspect).not.toHaveBeenCalled()
    expect(render).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
  }
})

it('does not remove or replay a new owner’s same-id conversation after the previous owner’s write', async () => {
  seed({ id: 'one' })
  useAgentStore.setState({ deleteConversation: useAgentStore.getInitialState().deleteConversation })
  const scope = captureArchiveScope()!
  const write = vi.mocked(window.cclinkStudio.workspaceState.setSection)
  write.mockImplementationOnce(async () => {
    setWorkspaceStateOwnerKey('local:b')
    seed({ id: 'one', title: 'new owner' })
    return { success: true }
  })
  const batch = await deleteArchivedSessions(scope, archivePreview(scope, info), vi.fn())
  expect(batch).toMatchObject({ stopped: true, results: [{ status: 'deleted' }] })
  expect(useAgentStore.getState().conversations.one?.title).toBe('new owner')
  expect(write.mock.calls.some((args) => args[3] === 'local:b')).toBe(false)
})
