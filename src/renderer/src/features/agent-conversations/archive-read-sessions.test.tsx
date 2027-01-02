// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  localWorkspaceRef,
  remoteWorkspaceRef,
  workspaceRefKey,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { captureActiveWorkspaceTarget, useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import * as codex from '../codexhost-workspace/codexhost-session-store'
import { CodexHostSessionsList } from '../codexhost-workspace/codexhost-session-list'
import { CclinkSessionsList } from '../cclink-remote/cclink-session-list'
import { LocalSessionsList } from './local-session-sidebar'
import { ProjectSessionsDock } from './project-sessions-dock'
import { sessionPinKey } from './session-pins'
import { archiveReadSessions } from './archive-read-sessions'
import { offerBatchArchiveUndo } from '../context-actions/domains/session-archive'

const ref = { endpointId: 'machine', workspaceId: 'project', path: '/project' }
const localWorkspace = localWorkspaceRef('/workspace')
const hostWorkspace = remoteWorkspaceRef(ref, 'codexhost')
const cclinkWorkspace = remoteWorkspaceRef(ref, 'cclink')
const hostKey = workspaceRefKey(hostWorkspace)!

type LocalConversation = ReturnType<typeof useAgentStore.getState>['conversations'][string]

let root: Root
let host: HTMLDivElement

const bySelector = <T extends HTMLElement = HTMLButtonElement>(selector: string) =>
  host.querySelector<T>(selector)

const click = async (selector: string) =>
  act(async () => {
    bySelector(selector)!.click()
  })

function seedLocal(
  activeConversationId: string,
  ...items: (Partial<LocalConversation> & { id: string })[]
) {
  const { conversations, activeConversationId: initialId } = useAgentStore.getInitialState()
  const base = conversations[initialId]
  const runtime = { ...base.runtime, workspaceRef: localWorkspace }
  useAgentStore.setState({
    activeConversationId,
    conversationOrder: items.map((item) => item.id),
    conversations: Object.fromEntries(
      items.map((item) => [item.id, { ...base, messages: [], runtime, ...item }]),
    ),
  })
}

function mountDock(workspace: WorkspaceRef, defaultExpanded = true) {
  useWorkspaceStore.getState().commitActiveWorkspace(workspace)
  act(() => {
    root.render(
      <ProjectSessionsDock
        workspace={workspace}
        defaultExpanded={defaultExpanded}
        revealChatLayout={vi.fn()}
      />,
    )
  })
}

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(codex, 'startCodexHostSessionSync').mockImplementation(() => {})
  useUIStore.setState({ leftSessionsExpanded: true })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useAppPageStore.setState(useAppPageStore.getInitialState(), true)
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  codex.useCodexHostSessionStore.setState(codex.useCodexHostSessionStore.getInitialState(), true)
  useToastStore.getState().dismiss()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('archive read sessions', () => {
  it('places the archive-read button before search, archives only read unpinned inactive local sessions, and supports batch undo', async () => {
    const archivedIds: string[] = []
    const restoredIds: string[] = []
    seedLocal(
      'active-read',
      { id: 'active-read', title: '当前已读', createdAt: 10, updatedAt: 10 },
      { id: 'read-1', title: '已读一', createdAt: 20, updatedAt: 20 },
      { id: 'read-2', title: '已读二', createdAt: 30, updatedAt: 30 },
      { id: 'pinned-read', title: '置顶已读', updatedAt: 40 },
      {
        id: 'unread',
        title: '未读完成',
        updatedAt: 50,
        runStatus: 'completed',
        lastRunEventAt: 50,
        viewedCompletionAt: 0,
      },
      { id: 'running', title: '运行中', updatedAt: 60, loading: true, activeRunId: 'run-1' },
      { id: 'waiting', title: '待确认', updatedAt: 70 },
      { id: 'already-archived', title: '早归档', updatedAt: 80, archivedAt: 80 },
    )
    useAgentStore.setState({
      pendingConfirmations: [
        {
          id: 'req-1',
          conversationId: 'waiting',
          toolName: 'edit',
          summary: [],
          riskLevel: 'write',
        },
      ],
      archiveConversation: vi.fn(async (id: string) => {
        archivedIds.push(id)
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: 999 },
          },
        }))
      }),
      restoreArchivedConversation: vi.fn(async (id: string) => {
        restoredIds.push(id)
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: null },
          },
        }))
      }),
    })
    useUIStore.setState({
      sessionPins: { [sessionPinKey(localWorkspace, 'pinned-read')]: 1 },
    })
    mountDock(localWorkspace)

    const headerButtons = Array.from(host.querySelectorAll('header > button'))
    const archiveIdx = headerButtons.findIndex((btn) => btn.classList.contains('dock-archive-read'))
    const searchIdx = headerButtons.findIndex(
      (btn) => btn.getAttribute('aria-label') === '搜索项目会话',
    )
    expect(archiveIdx).toBeGreaterThan(0)
    expect(archiveIdx).toBe(searchIdx - 1)

    const btn = bySelector('.dock-archive-read')!
    expect(btn.disabled).toBe(false)
    expect(btn.getAttribute('aria-label')).toBe('一键归档会话（2 个）')

    await click('.dock-archive-read')
    expect(archivedIds).toEqual(['read-2', 'read-1'])
    expect(useToastStore.getState().message).toBe('已归档 2 个会话')
    expect(useToastStore.getState().action?.label).toBe('撤销')
    expect(bySelector('.dock-archive-read')!.disabled).toBe(true)

    await act(async () => {
      useToastStore.getState().action!.run()
      await Promise.resolve()
    })
    expect(restoredIds).toEqual(['read-1', 'read-2'])
    expect(bySelector('.dock-archive-read')!.disabled).toBe(false)
  })

  it('archives unread finished tasks and unread sessions from before today, and nothing that still matters', async () => {
    const today = new Date().setHours(0, 0, 0, 0)
    const unread = {
      runStatus: 'completed' as const,
      lastRunEventAt: today + 5,
      viewedCompletionAt: 0,
    }
    const running = { loading: true, activeRunId: 'run' }
    seedLocal(
      'current',
      { id: 'current', createdAt: today - 9 },
      { id: 'today-unread', createdAt: today, ...unread },
      { id: 'old-unread', createdAt: today - 1, ...unread },
      { id: 'old-running', createdAt: today - 2, ...running },
      { id: 'old-pinned', createdAt: today - 3, ...unread },
      { id: 'pinned-task', createdAt: today + 1, delegationParentId: 'old-pinned', ...unread },
      { id: 'old-parent', createdAt: today - 4, ...unread },
      { id: 'done-task', createdAt: today + 2, delegationParentId: 'old-parent', ...unread },
      { id: 'busy-task', createdAt: today + 3, delegationParentId: 'old-parent', ...running },
      { id: 'orphan-task', createdAt: today + 4, delegationParentId: 'gone', ...unread },
    )
    const setArchived = (id: string, archivedAt: number | null) =>
      useAgentStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [id]: { ...state.conversations[id], archivedAt },
        },
      }))
    useAgentStore.setState({
      archiveConversation: vi.fn(async (id: string) => setArchived(id, 999)),
      restoreArchivedConversation: vi.fn(async (id: string) => setArchived(id, null)),
    })
    useUIStore.setState({ sessionPins: { [sessionPinKey(localWorkspace, 'old-pinned')]: 1 } })
    mountDock(localWorkspace)
    const archived = () =>
      Object.values(useAgentStore.getState().conversations)
        .filter((item) => item.archivedAt)
        .map((item) => item.id)
        .sort()

    await click('.dock-archive-read')
    expect(archived()).toEqual(['done-task', 'old-unread', 'orphan-task', 'pinned-task'])
    expect(useToastStore.getState().message).toBe('已归档 4 个会话')
    await act(async () => {
      useToastStore.getState().action!.run()
    })
    expect(archived()).toEqual([])
    expect(useAgentStore.getState().conversations['old-unread'].viewedCompletionAt).toBe(0)
  })

  it('archives today’s unread test sessions by title mark, but not running, pinned or unmarked ones', async () => {
    const today = new Date().setHours(0, 0, 0, 0)
    const unread = {
      createdAt: today,
      runStatus: 'completed' as const,
      lastRunEventAt: today + 5,
      viewedCompletionAt: 0,
    }
    const title = '[测试任务] 0.3.70 · e6d94504'
    seedLocal(
      'current',
      { id: 'current' },
      { id: 'test', ...unread, title },
      { id: 'probe', ...unread, title: '[链路探针]权限' },
      { id: 'mention', ...unread, title: '看看 [测试任务] 为什么失败' },
      { id: 'running', createdAt: today, title, loading: true, activeRunId: 'run' },
      { id: 'pinned', ...unread, title },
    )
    useAgentStore.setState({
      archiveConversation: vi.fn(async (id: string) =>
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: 999 },
          },
        })),
      ),
    })
    useUIStore.setState({ sessionPins: { [sessionPinKey(localWorkspace, 'pinned')]: 1 } })
    mountDock(localWorkspace)
    await click('.dock-archive-read')
    expect(
      Object.values(useAgentStore.getState().conversations)
        .filter((item) => item.archivedAt)
        .map((item) => item.id)
        .sort(),
    ).toEqual(['probe', 'test'])
  })

  it('archives a parent separately, keeps today’s independent unread task and restores old marks on undo', async () => {
    const today = new Date().setHours(0, 0, 0, 0)
    const unread = {
      delegationParentId: 'parent',
      runStatus: 'completed' as const,
      lastRunEventAt: today + 5,
      viewedCompletionAt: 0,
      createdAt: today,
    }
    seedLocal(
      'active',
      { id: 'active' },
      { id: 'parent' },
      { id: 'kept', ...unread },
      { id: 'ordinary', ...unread },
      { id: 'old', ...unread, createdAt: today - 1 },
    )
    const key = (id: string) => sessionPinKey(localWorkspace, id)
    useUIStore.getState().setIndependentSessions([key('kept'), key('old')], 42)
    mountDock(localWorkspace)
    await click('.dock-archive-read')
    const archived = () =>
      Object.values(useAgentStore.getState().conversations)
        .filter((c) => c.archivedAt)
        .map((c) => c.id)
        .sort()
    expect(archived()).toEqual(['old', 'ordinary', 'parent'])
    expect(useUIStore.getState().independentSessions).toEqual({ [key('kept')]: 42 })
    await act(async () => {
      useToastStore.getState().action!.run()
    })
    expect(archived()).toEqual([])
    expect(useUIStore.getState().independentSessions[key('old')]).toBe(42)
    expect(bySelector('[data-conversation-id="old"]')?.closest('.depth-1')).toBeNull()
  })

  it('rechecks an unread delegation promoted after selection before writing', async () => {
    const now = Date.now()
    seedLocal(
      'p',
      { id: 'p' },
      {
        id: 'task',
        delegationParentId: 'p',
        createdAt: now,
        runStatus: 'completed',
        lastRunEventAt: now,
        viewedCompletionAt: 0,
      },
    )
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    const target = {
      kind: 'thread' as const,
      workspaceKey: localWorkspace.path,
      conversationId: 'task',
    }
    useUIStore.getState().setIndependentSessions([sessionPinKey(localWorkspace, 'task')], now)
    expect(await archiveReadSessions([target])).toEqual({ archived: 0, failed: 0 })
    expect(useAgentStore.getState().conversations.task.archivedAt).toBeFalsy()
  })

  it('hides the button when the dock is collapsed', () => {
    seedLocal('', { id: 'read-1', title: '已读一', updatedAt: 20 })
    useUIStore.setState({ leftSessionsExpanded: false })
    mountDock(localWorkspace, false)
    expect(bySelector('.dock-archive-read')).toBeNull()
  })

  it('archives CodexHost delegated groups children-first, keeps busy and pinned groups, and restores root-first on undo', async () => {
    const baseThread = {
      machineId: ref.endpointId,
      workspacePath: ref.path,
      createdAt: 1,
      updatedAt: 2,
      harness: 'codex',
    }
    const sessions = [
      { ...baseThread, id: 'root-ok', title: '已读父会话', createdAt: 10 },
      {
        ...baseThread,
        id: 'child-ok',
        title: '已读子会话',
        createdAt: 11,
        delegation: { parentId: 'root-ok' },
      },
      { ...baseThread, id: 'root-busy-child', title: '含运行中子的父会话', createdAt: 20 },
      {
        ...baseThread,
        id: 'child-busy',
        title: '运行中子会话',
        createdAt: 21,
        delegation: { parentId: 'root-busy-child' },
      },
      { ...baseThread, id: 'pinned-host', title: '置顶主机会话', createdAt: 30 },
    ]
    const readActivity = {
      state: 'completed' as const,
      turnId: 't-read',
      waiting: false,
      preview: '',
    }
    const updateOrder: Array<{ sessionId: string; archived?: boolean }> = []
    codex.useCodexHostSessionStore.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      activities: {
        'root-ok': readActivity,
        'child-ok': readActivity,
        'root-busy-child': readActivity,
        'child-busy': { state: 'running', turnId: 't-run', waiting: false, preview: '' },
        'pinned-host': readActivity,
      },
      seenTurns: {
        'root-ok': 't-read',
        'child-ok': 't-read',
        'root-busy-child': 't-read',
        'pinned-host': 't-read',
      },
      updateSession: vi.fn(async (input) => {
        updateOrder.push({ sessionId: input.sessionId, archived: input.archived })
        codex.useCodexHostSessionStore.setState((state) => {
          const entry = state.workspaces[hostKey]
          return {
            workspaces: {
              ...state.workspaces,
              [hostKey]: {
                ...entry,
                data: {
                  ...entry.data!,
                  sessions: entry.data!.sessions.map((item) =>
                    item.id === input.sessionId
                      ? { ...item, archivedAt: input.archived ? 555 : undefined }
                      : item,
                  ),
                },
              },
            },
          }
        })
      }),
      workspaces: {
        [hostKey]: {
          selectedSessionId: null,
          data: { link: 'online', machineName: 'm', chatEnabled: true, sessions },
        },
      },
    })
    useUIStore.setState({
      sessionPins: { [sessionPinKey(hostWorkspace, 'pinned-host')]: 1 },
    })
    mountDock(hostWorkspace)

    expect(bySelector('.dock-archive-read')!.getAttribute('aria-label')).toBe(
      '一键归档会话（2 个）',
    )
    await click('.dock-archive-read')
    // Child archived before root so it is never orphaned.
    expect(updateOrder).toEqual([
      { sessionId: 'child-ok', archived: true },
      { sessionId: 'root-ok', archived: true },
    ])
    expect(useToastStore.getState().message).toBe('已归档 2 个会话')

    await act(async () => {
      useToastStore.getState().action!.run()
      await Promise.resolve()
    })
    // Root restored before child.
    expect(updateOrder.slice(2)).toEqual([
      { sessionId: 'root-ok', archived: false },
      { sessionId: 'child-ok', archived: false },
    ])
  })

  it.each(['read', 'unread', 'running', 'failed'])(
    'archives L3 before L2 and L1, protecting ancestors when L3 is %s',
    async (status) => {
      const store = codex.useCodexHostSessionStore
      const sessions = ['root', 'child', 'deep'].map((id, index, ids) => ({
        machineId: ref.endpointId,
        workspacePath: ref.path,
        harness: 'codex',
        title: id,
        id,
        createdAt: 10 - index,
        updatedAt: 10,
        delegation: index ? { parentId: ids[index - 1] } : undefined,
      }))
      const read = { state: 'completed' as const, turnId: 'seen', waiting: false, preview: '' }
      const attempts: string[] = []
      store.setState({
        loadWorkspace: vi.fn(),
        loadSession: vi.fn(),
        workspaces: {
          [hostKey]: {
            selectedSessionId: null,
            data: { link: 'online', machineName: 'm', chatEnabled: true, sessions },
          },
        },
        activities: {
          root: read,
          child: read,
          deep: status === 'running' ? { ...read, state: 'running' } : read,
        },
        seenTurns: { root: 'seen', child: 'seen', deep: status === 'unread' ? 'old' : 'seen' },
        updateSession: async ({ sessionId }) => {
          attempts.push(sessionId)
          if (status === 'failed' && sessionId === 'deep') throw new Error('archive failed')
          const entry = store.getState().workspaces[hostKey]!
          const updated = entry.data!.sessions.map((item) =>
            item.id === sessionId ? { ...item, archivedAt: 555 } : item,
          )
          store.setState({
            workspaces: { [hostKey]: { ...entry, data: { ...entry.data!, sessions: updated } } },
          })
        },
      })
      mountDock(hostWorkspace)
      // An unread result does not keep finished delegated work.
      const blocked = status === 'running'
      expect(bySelector('.dock-archive-read')!.disabled).toBe(blocked)
      await click('.dock-archive-read')
      expect(attempts).toEqual(
        blocked ? [] : status === 'failed' ? ['deep'] : ['deep', 'child', 'root'],
      )
    },
  )

  function mountFourLevels(fail?: string) {
    const store = codex.useCodexHostSessionStore
    const base = {
      machineId: ref.endpointId,
      workspacePath: ref.path,
      createdAt: 10,
      updatedAt: 10,
      harness: 'codex',
    }
    const sessions = [
      { ...base, id: 'r', title: '主会话' },
      { ...base, id: 'c', title: '子任务', delegation: { parentId: 'r' } },
      { ...base, id: 'old', title: '孙任务原段', delegation: { parentId: 'c' } },
      {
        ...base,
        id: 'g',
        title: '孙任务当前段',
        handoff: {
          sourceId: 'old',
          sourceHarness: 'codex',
          createdAt: 20,
          included: 1,
          boundary: 1,
          omitted: 0,
        },
      },
      { ...base, id: 'd', title: '第四层', delegation: { parentId: 'old' } },
    ]
    const read = { state: 'completed' as const, turnId: 'seen', waiting: false, preview: '' }
    const calls: string[] = []
    const changeStamp = (id: string, stamp?: number) => {
      const entry = store.getState().workspaces[hostKey]!
      const updated = entry.data!.sessions.map((item) =>
        item.id === id ? { ...item, archivedAt: stamp } : item,
      )
      store.setState({
        workspaces: { [hostKey]: { ...entry, data: { ...entry.data!, sessions: updated } } },
      })
    }
    store.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      workspaces: {
        [hostKey]: {
          selectedSessionId: null,
          data: { link: 'online', machineName: 'm', chatEnabled: true, sessions },
        },
      },
      activities: Object.fromEntries(sessions.map(({ id }) => [id, read])),
      seenTurns: Object.fromEntries(sessions.map(({ id }) => [id, 'seen'])),
      updateSession: async ({ sessionId, archived }) => {
        const call = (archived ? '+' : '-') + sessionId
        calls.push(call)
        if (call === fail) throw new Error('write failed')
        changeStamp(sessionId, archived ? 100 + calls.length : undefined)
      },
    })
    mountDock(hostWorkspace)
    const undo = async () =>
      act(async () => {
        useToastStore.getState().action!.run()
      })
    return { calls, changeStamp, undo, store }
  }

  it.each([undefined, '+g'])(
    'restores all independent handoff marks on undo or rollback (%s)',
    async (fail) => {
      const { calls, undo } = mountFourLevels(fail)
      const keys = ['old', 'g'].map((id) => sessionPinKey(hostWorkspace, id))
      act(() => useUIStore.getState().setIndependentSessions(keys, 33))
      await click('.dock-archive-read')
      expect(calls).toContain('+old')
      expect(calls).toContain('+g')
      if (!fail) {
        expect(useUIStore.getState().independentSessions).toEqual({})
        await undo()
      }
      expect(calls).toContain('-old')
      expect(keys.map((key) => useUIStore.getState().independentSessions[key])).toEqual([33, 33])
      expect(bySelector('[data-conversation-id="g"]')?.closest('.depth-1')).toBeNull()
    },
  )

  it('archives four levels postorder and restores parents first, leaving pre-archived segments alone', async () => {
    const { calls, changeStamp, undo } = mountFourLevels()
    act(() => changeStamp('old', 70))
    await click('.dock-archive-read')
    expect(calls).toEqual(['+d', '+g', '+c', '+r'])
    await undo()
    expect(calls.slice(4)).toEqual(['-r', '-c', '-g', '-d'])
  })

  it('rolls back partial handoffs, leaves ancestors alone and offers undo for successful descendants', async () => {
    const { calls, undo } = mountFourLevels('+g')
    await click('.dock-archive-read')
    expect(calls).toEqual(['+d', '+old', '+g', '-old'])
    await undo()
    expect(calls.at(-1)).toBe('-d')
  })

  it('stops between handoff writes when the continuation becomes pinned', async () => {
    const { calls, store, undo } = mountFourLevels()
    const pin = sessionPinKey(hostWorkspace, 'g')
    const write = store.getState().updateSession
    act(() =>
      store.setState({
        updateSession: async (input) => {
          await write(input)
          if (input.sessionId === 'old' && input.archived)
            useUIStore.getState().setSessionPin(pin, 12)
        },
      }),
    )
    await click('.dock-archive-read')
    expect(calls).toEqual(['+d', '+old', '-old'])
    await undo()
    expect(calls.at(-1)).toBe('-d')
    expect(useUIStore.getState().sessionPins[pin]).toBe(12)
  })

  it.each(['failed parent', 'changed segment'])(
    'does not restore orphaned descendants after a %s on undo',
    async (reason) => {
      const { calls, changeStamp, undo } = mountFourLevels(
        reason === 'failed parent' ? '-c' : undefined,
      )
      await click('.dock-archive-read')
      expect(calls).toEqual(['+d', '+old', '+g', '+c', '+r'])
      if (reason === 'changed segment') act(() => changeStamp('old', 900))
      await undo()
      expect(calls.slice(5)).toEqual(['-r', '-c'])
      expect(useToastStore.getState().message).toContain('恢复失败')
    },
  )

  it('keeps ancestors of an old pin, pending segment or active tab even during search', async () => {
    const { calls, store } = mountFourLevels()
    const pin = sessionPinKey(hostWorkspace, 'old')
    act(() => useUIStore.getState().setSessionPin(pin, 8))
    await click('[aria-label="搜索项目会话"]')
    const input = bySelector('.dock-search input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        '第四层',
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    // Only the finished task below the pinned one can go.
    expect(bySelector('.dock-archive-read')!.getAttribute('aria-label')).toContain('1 个')
    expect(useUIStore.getState().sessionPins[pin]).toBe(8)
    act(() => {
      useUIStore.getState().setSessionPin(pin, null)
      store.setState({ pendingActions: { old: { kind: 'submit' } } })
    })
    expect(bySelector('.dock-archive-read')!.getAttribute('aria-label')).toContain('1 个')
    act(() => store.setState({ pendingActions: {} }))
    expect(bySelector('.dock-archive-read')!.getAttribute('aria-label')).toContain('4 个')
    act(() =>
      useTabStore.setState({
        activeTabId: 'tab',
        tabs: [
          {
            id: 'tab',
            type: 'remote-conversation',
            title: 'fourth',
            icon: '',
            workspaceRef: hostWorkspace,
            remoteConversation: { sessionId: 'd' },
          },
        ],
      }),
    )
    expect(bySelector('.dock-archive-read')!.disabled).toBe(true)
    await click('.dock-archive-read')
    expect(calls).toEqual([])
  })

  it('does not archive a CodexHost root when archiving its child fails, and reports partial failure cleanly', async () => {
    const baseThread = {
      machineId: ref.endpointId,
      workspacePath: ref.path,
      createdAt: 1,
      updatedAt: 2,
      harness: 'codex',
    }
    const sessions = [
      { ...baseThread, id: 'solo', title: '单独已读', createdAt: 30 },
      { ...baseThread, id: 'parent', title: '父会话', createdAt: 10 },
      {
        ...baseThread,
        id: 'failing-child',
        title: '失败子会话',
        createdAt: 11,
        delegation: { parentId: 'parent' },
      },
    ]
    const readActivity = {
      state: 'completed' as const,
      turnId: 't-read',
      waiting: false,
      preview: '',
    }
    const attempted: string[] = []
    codex.useCodexHostSessionStore.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      activities: {
        solo: readActivity,
        parent: readActivity,
        'failing-child': readActivity,
      },
      seenTurns: {
        solo: 't-read',
        parent: 't-read',
        'failing-child': 't-read',
      },
      updateSession: vi.fn(async (input) => {
        attempted.push(input.sessionId)
        if (input.sessionId === 'failing-child') throw new Error('网络中断')
        codex.useCodexHostSessionStore.setState((state) => {
          const entry = state.workspaces[hostKey]
          return {
            workspaces: {
              ...state.workspaces,
              [hostKey]: {
                ...entry,
                data: {
                  ...entry.data!,
                  sessions: entry.data!.sessions.map((item) =>
                    item.id === input.sessionId
                      ? { ...item, archivedAt: input.archived ? 777 : undefined }
                      : item,
                  ),
                },
              },
            },
          }
        })
      }),
      workspaces: {
        [hostKey]: {
          selectedSessionId: null,
          data: { link: 'online', machineName: 'm', chatEnabled: true, sessions },
        },
      },
    })
    mountDock(hostWorkspace)
    await click('.dock-archive-read')

    expect(attempted).toEqual(['solo', 'failing-child'])
    expect(useToastStore.getState().message).toBe('已归档 1 个会话，1 个归档失败')
    expect(useToastStore.getState().type).toBe('warning')
  })

  it('archives idle read CCLink sessions in both dock and right-hand list and supports undo', async () => {
    const makeRemote = (id: string, status: 'idle' | 'active' | 'archived' = 'idle') => ({
      id,
      name: id,
      workspaceId: ref.workspaceId,
      workspacePath: ref.path,
      serverId: ref.endpointId,
      status,
      createdAt: 1,
      updatedAt: 2,
      messageCount: 1,
      contextUsage: 0,
    })
    const setSessionArchived = vi.fn(async (id: string, archived: boolean) => {
      useCclinkStore.setState((state) => ({
        sessions: state.sessions.map((item) =>
          item.id === id
            ? { ...item, status: archived ? 'archived' : 'idle', updatedAt: 100 }
            : item,
        ),
      }))
      return true
    })
    useCclinkStore.setState({
      selectedSessionId: 'selected',
      setSessionArchived,
      sessions: [
        makeRemote('selected'),
        makeRemote('idle-read'),
        makeRemote('pinned-remote'),
        makeRemote('running-remote', 'active'),
        makeRemote('archived-remote', 'archived'),
      ],
    })
    useUIStore.setState({
      sessionPins: { [sessionPinKey(cclinkWorkspace, 'pinned-remote')]: 1 },
    })
    useWorkspaceStore.getState().commitActiveWorkspace(cclinkWorkspace)

    act(() => {
      root.render(<CclinkSessionsList workspaceRef={cclinkWorkspace} />)
    })
    const rightBtn = bySelector('.agent-list-archive-read')!
    expect(rightBtn.disabled).toBe(false)
    expect(rightBtn.getAttribute('aria-label')).toBe('一键归档会话（1 个）')

    await click('.agent-list-archive-read')
    expect(setSessionArchived).toHaveBeenCalledWith('idle-read', true)
    expect(useToastStore.getState().message).toBe('已归档 1 个会话')

    await act(async () => {
      useToastStore.getState().action!.run()
      await Promise.resolve()
    })
    expect(setSessionArchived).toHaveBeenCalledWith('idle-read', false)
  })

  it('stops archiving remaining sessions if the workspace switches mid-batch', async () => {
    const archived: string[] = []
    seedLocal(
      '',
      { id: 'first', title: '一', updatedAt: 10 },
      { id: 'second', title: '二', updatedAt: 20 },
    )
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    useAgentStore.setState({
      archiveConversation: vi.fn(async (id: string) => {
        archived.push(id)
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: 123 },
          },
        }))
        // Switch away after the first archive completes.
        useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/other'))
      }),
    })
    const key = workspaceRefKey(localWorkspace)!
    const result = await archiveReadSessions([
      { kind: 'thread', workspaceKey: key, conversationId: 'first' },
      { kind: 'thread', workspaceKey: key, conversationId: 'second' },
    ])
    expect(archived).toEqual(['first'])
    expect(result).toEqual({ archived: 1, failed: 0 })
  })

  it('renders the shared archive-read button in LocalSessionsList and CodexHostSessionsList', () => {
    seedLocal('', { id: 'read-a', title: '甲', updatedAt: 10 })
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    act(() => root.render(<LocalSessionsList workspaceRef={localWorkspace} />))
    expect(bySelector('.agent-list-archive-read')!.disabled).toBe(false)

    codex.useCodexHostSessionStore.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      workspaces: {
        [hostKey]: {
          selectedSessionId: 'h1',
          data: {
            link: 'online',
            machineName: 'm',
            chatEnabled: true,
            sessions: [
              {
                id: 'h1',
                title: '当前',
                machineId: ref.endpointId,
                workspacePath: ref.path,
                createdAt: 1,
                updatedAt: 2,
                harness: 'codex',
              },
            ],
          },
        },
      },
    })
    act(() => {
      useWorkspaceStore.getState().commitActiveWorkspace(hostWorkspace)
      root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />)
    })
    expect(bySelector('.agent-list-archive-read')!.disabled).toBe(true)
  })

  it('skips CodexHost sessions with pending actions or newly arrived delegated children mid-batch', async () => {
    const baseThread = {
      machineId: ref.endpointId,
      workspacePath: ref.path,
      createdAt: 1,
      updatedAt: 2,
      harness: 'codex',
    }
    const sessions = [
      { ...baseThread, id: 'submitting', title: '发送中', createdAt: 30 },
      { ...baseThread, id: 'first', title: '第一个', createdAt: 20 },
      { ...baseThread, id: 'parent', title: '父会话', createdAt: 10 },
    ]
    const readActivity = {
      state: 'completed' as const,
      turnId: 't-read',
      waiting: false,
      preview: '',
    }
    const archived: string[] = []
    codex.useCodexHostSessionStore.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      activities: {
        submitting: readActivity,
        first: readActivity,
        parent: readActivity,
      },
      seenTurns: {
        submitting: 't-read',
        first: 't-read',
        parent: 't-read',
      },
      pendingActions: { submitting: { kind: 'submit' } },
      updateSession: vi.fn(async (input) => {
        archived.push(input.sessionId)
        codex.useCodexHostSessionStore.setState((state) => {
          const entry = state.workspaces[hostKey]
          const next = entry.data!.sessions.map((item) =>
            item.id === input.sessionId ? { ...item, archivedAt: 888 } : item,
          )
          // A new delegated child arrives under `parent` while `first` is archiving.
          if (input.sessionId === 'first') {
            next.push({
              ...baseThread,
              id: 'late-child',
              title: '新派生子任务',
              createdAt: 40,
              delegation: { parentId: 'parent' },
            } as (typeof next)[number])
          }
          return {
            workspaces: {
              ...state.workspaces,
              [hostKey]: { ...entry, data: { ...entry.data!, sessions: next } },
            },
          }
        })
      }),
      workspaces: {
        [hostKey]: {
          selectedSessionId: null,
          data: { link: 'online', machineName: 'm', chatEnabled: true, sessions },
        },
      },
    })
    mountDock(hostWorkspace)
    await click('.dock-archive-read')
    expect(archived).toEqual(['first'])
    expect(useToastStore.getState().message).toBe('已归档 1 个会话')
  })

  it('stops archiving and suppresses stale toast when switching Project Hub source mid-batch', async () => {
    const archived: string[] = []
    seedLocal(
      '',
      { id: 'hub-1', title: '一', createdAt: 20, updatedAt: 20, hubSource: 'repo/a' },
      { id: 'hub-2', title: '二', createdAt: 10, updatedAt: 10, hubSource: 'repo/a' },
    )
    useAppPageStore.setState({ page: 'project-hub', hubSource: 'repo/a' })
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    useAgentStore.setState({
      archiveConversation: vi.fn(async (id: string) => {
        archived.push(id)
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: 321 },
          },
        }))
        useAppPageStore.setState({ hubSource: 'repo/b' })
      }),
    })
    const key = workspaceRefKey(localWorkspace)!
    const result = await archiveReadSessions([
      { kind: 'thread', workspaceKey: key, conversationId: 'hub-1' },
      { kind: 'thread', workspaceKey: key, conversationId: 'hub-2' },
    ])
    expect(archived).toEqual(['hub-1'])
    expect(result).toEqual({ archived: 1, failed: 0 })
    expect(useToastStore.getState().visible).toBe(false)
  })

  it('keeps left dock and right list buttons disabled in sync while archiving is in flight', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    seedLocal('', { id: 'slow', title: '慢归档', createdAt: 10, updatedAt: 10 })
    useAgentStore.setState({
      archiveConversation: vi.fn(async (id: string) => {
        await gate
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: { ...state.conversations[id], archivedAt: 654 },
          },
        }))
      }),
    })
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    act(() => {
      root.render(
        <>
          <ProjectSessionsDock
            workspace={localWorkspace}
            defaultExpanded
            revealChatLayout={vi.fn()}
          />
          <LocalSessionsList workspaceRef={localWorkspace} />
        </>,
      )
    })
    expect(bySelector('.dock-archive-read')!.disabled).toBe(false)
    expect(bySelector('.agent-list-archive-read')!.disabled).toBe(false)

    act(() => {
      bySelector('.dock-archive-read')!.click()
    })
    expect(bySelector('.dock-archive-read')!.disabled).toBe(true)
    expect(bySelector('.agent-list-archive-read')!.disabled).toBe(true)
    expect(bySelector('.agent-list-archive-read')!.getAttribute('aria-label')).toBe('正在归档会话…')

    await act(async () => {
      release()
      await Promise.resolve()
    })
    expect(useToastStore.getState().message).toBe('已归档 1 个会话')
  })

  it('reports tab reopen failure separately without counting a restored session as failed', async () => {
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspace)
    const workspace = captureActiveWorkspaceTarget()
    offerBatchArchiveUndo(
      workspace,
      [
        {
          restore: async () => {},
          reopen: () => {
            throw new Error('会话已恢复，标签页未重新打开')
          },
        },
      ],
      { closedTabs: true },
    )
    expect(useToastStore.getState().message).toBe('已归档 1 个会话并关闭关联标签页')
    await act(async () => {
      useToastStore.getState().action!.run()
      await Promise.resolve()
    })
    expect(useToastStore.getState().message).toBe('已恢复 1 个会话，1 个关联标签页未重新打开')
    expect(useToastStore.getState().type).toBe('warning')
  })

  it('skips CodexHost sessions whose activity is not loaded yet or still running while offline', async () => {
    const baseThread = {
      machineId: ref.endpointId,
      workspacePath: ref.path,
      createdAt: 1,
      updatedAt: 2,
      harness: 'codex',
    }
    const readActivity = {
      state: 'completed' as const,
      turnId: 't-read',
      waiting: false,
      preview: '',
    }
    const sessions = [
      { ...baseThread, id: 'unloaded', title: '未加载活动', createdAt: 10 },
      { ...baseThread, id: 'root-unloaded-child', title: '子项未加载父会话', createdAt: 20 },
      {
        ...baseThread,
        id: 'unloaded-child',
        title: '未加载子会话',
        createdAt: 21,
        delegation: { parentId: 'root-unloaded-child' },
      },
      { ...baseThread, id: 'offline-running', title: '离线前运行中', createdAt: 30 },
      { ...baseThread, id: 'old-seg', title: '旧段离线运行中', createdAt: 35 },
      {
        ...baseThread,
        id: 'new-seg',
        title: '新段已读',
        createdAt: 36,
        handoff: {
          sourceId: 'old-seg',
          sourceHarness: 'codex',
          boundary: 1,
          included: 1,
          omitted: 0,
          createdAt: 36,
        },
      },
      { ...baseThread, id: 'loaded-read', title: '已确认已读', createdAt: 40 },
    ]
    const archived: string[] = []
    codex.useCodexHostSessionStore.setState({
      loadWorkspace: vi.fn(),
      loadSession: vi.fn(),
      links: { [ref.endpointId]: 'offline' },
      activities: {
        'root-unloaded-child': readActivity,
        'offline-running': { state: 'running', turnId: 't-run', waiting: false, preview: '' },
        'old-seg': { state: 'waiting-approval', turnId: 't-wait', waiting: true, preview: '' },
        'new-seg': readActivity,
        'loaded-read': readActivity,
      },
      seenTurns: {
        'root-unloaded-child': 't-read',
        'new-seg': 't-read',
        'loaded-read': 't-read',
      },
      updateSession: vi.fn(async (input) => {
        archived.push(input.sessionId)
        codex.useCodexHostSessionStore.setState((state) => {
          const entry = state.workspaces[hostKey]
          return {
            workspaces: {
              ...state.workspaces,
              [hostKey]: {
                ...entry,
                data: {
                  ...entry.data!,
                  sessions: entry.data!.sessions.map((item) =>
                    item.id === input.sessionId ? { ...item, archivedAt: 999 } : item,
                  ),
                },
              },
            },
          }
        })
      }),
      workspaces: {
        [hostKey]: {
          selectedSessionId: null,
          data: { link: 'offline', machineName: 'm', chatEnabled: true, sessions },
        },
      },
    })
    mountDock(hostWorkspace)

    expect(bySelector('.dock-archive-read')!.getAttribute('aria-label')).toBe(
      '一键归档会话（1 个）',
    )
    await click('.dock-archive-read')
    expect(archived).toEqual(['loaded-read'])

    // Direct execution also skips targets whose activity is missing or running/waiting while offline.
    let direct = { archived: -1, failed: -1 }
    await act(async () => {
      direct = await archiveReadSessions([
        { kind: 'codexhost-thread', workspaceKey: hostKey, sessionId: 'unloaded' },
        { kind: 'codexhost-thread', workspaceKey: hostKey, sessionId: 'offline-running' },
        { kind: 'codexhost-thread', workspaceKey: hostKey, sessionId: 'new-seg' },
      ])
    })
    expect(direct).toEqual({ archived: 0, failed: 0 })
    expect(archived).toEqual(['loaded-read'])
  })
})
