// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import {
  localWorkspaceRef,
  remoteWorkspaceRef,
  workspaceRefKey,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useUIStore } from '../../stores/ui-store'
import * as codex from '../codexhost-workspace/codexhost-session-store'
import { createCodexHostThreadContextCommands } from '../context-actions/domains/codexhost-thread-context-actions'
import { ContextMenuHost } from '../context-actions/ContextMenuHost'
import { useRegisterContextActions } from '../context-actions/use-register-context-actions'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { remoteAgentComposerKey } from '../cclink-remote/remote-message-queue-state'
import { useAgentStore } from '../../stores/agent-store'
import { CodexHostSessionsList } from '../codexhost-workspace/codexhost-session-list'
import { RemoteSessionsSidebar } from '../cclink-remote/RemoteSessionsSidebar'
import { LocalSessionsList } from './local-session-sidebar'
import { useSessionGroupExpansion } from './session-group-view'
import { ProjectSessionsDock } from './project-sessions-dock'
import { sessionPinKey } from './session-pins'

const ref = { endpointId: 'machine', workspaceId: 'project', path: '/project' }
let root: Root
let host: HTMLDivElement
const reveal = vi.fn()
const bySelector = <T extends HTMLElement = HTMLButtonElement>(selector: string) =>
  host.querySelector<T>(selector)!
const click = async (selector: string) =>
  act(async () => {
    bySelector(selector).click()
  })
const menu = () => Array.from(host.querySelectorAll('[role=menuitem]'), (item) => item.textContent)
const remote = {
  id: 'one',
  name: '远程会话',
  workspaceId: ref.workspaceId,
  workspacePath: ref.path,
  serverId: ref.endpointId,
  status: 'idle' as const,
  createdAt: 1,
  updatedAt: 2,
  messageCount: 0,
  contextUsage: 0,
}
const hostThread = {
  id: 'one',
  title: '主机会话',
  machineId: ref.endpointId,
  workspacePath: ref.path,
  createdAt: 1,
  updatedAt: 2,
  harness: 'codex',
}
const hostWorkspace = remoteWorkspaceRef(ref, 'codexhost')
const key = workspaceRefKey(hostWorkspace)!
function mount(workspace: WorkspaceRef) {
  useWorkspaceStore.getState().commitActiveWorkspace(workspace)
  function App() {
    useRegisterContextActions()
    return (
      <>
        <ProjectSessionsDock workspace={workspace} defaultExpanded revealChatLayout={reveal} />
        <ContextMenuHost />
      </>
    )
  }
  act(() => root.render(<App />))
}
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(codex, 'startCodexHostSessionSync').mockImplementation(() => {})
  codex.useCodexHostSessionStore.setState({
    loadWorkspace: vi.fn(),
    loadSession: vi.fn(),
    workspaces: {
      [key]: {
        selectedSessionId: null,
        data: { link: 'online', machineName: 'm', chatEnabled: true, sessions: [hostThread] },
      },
    },
  })
  useUIStore.setState({ leftSessionsExpanded: true })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  useContextMenuStore.getState().hide('execute')
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  codex.useCodexHostSessionStore.setState(codex.useCodexHostSessionStore.getInitialState(), true)
  useToastStore.getState().dismiss()
  useSessionGroupExpansion.setState({ expanded: {} })
  reveal.mockClear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it('renders only this CCLink project, disables archive and delete during a run, and keeps running until a remote event', async () => {
  const stopAgentRun = vi.fn().mockResolvedValue(true)
  useCclinkStore.setState({
    stopAgentRun,
    sessions: [remote, { ...remote, serverId: 'other', id: 'other' }],
  })
  mount(remoteWorkspaceRef(ref))
  expect(host.querySelectorAll('.dock-session-row')).toHaveLength(1)
  expect(bySelector('.dock-recover')).toBeNull()
  await click('.dock-more')
  expect(menu()).toEqual(['打开会话', '置顶会话', '在中间标签页打开', '归档会话', '删除远程会话'])
  expect(useContextMenuStore.getState().rowAnchor?.element).toBe(bySelector('.dock-session-row'))
  act(() => useCclinkStore.setState({ sessions: [{ ...remote, status: 'active' }] }))
  expect(bySelector('[role=menu]')).toBeNull()
  expect(bySelector('.dock-stop')).toBeNull()
  expect(bySelector('.dock-more .dock-track.running')).toBeTruthy()
  expect(bySelector('.dock-group').textContent).toBe('更早')
  await click('.dock-more')
  expect(stopAgentRun).not.toHaveBeenCalled()
  expect(menu().at(-1)).toBe('停止运行')
  expect(
    Array.from(
      host.querySelectorAll('[role=menuitem][aria-disabled=true]'),
      (item) => item.textContent,
    ),
  ).toEqual(['归档会话请先结束本轮任务', '删除远程会话请先结束本轮任务'])
  await click('[data-context-action="remote-thread.stop"]')
  expect(stopAgentRun).toHaveBeenCalledWith(remoteWorkspaceRef(ref), 'one')
  expect(bySelector('.dock-more .dock-track.running')).toBeTruthy()
  act(() => useCclinkStore.setState({ sessions: [remote] }))
  expect(bySelector('.dock-more .dock-time')).toBeTruthy()
  expect(bySelector('.dock-group').textContent).toBe('更早')
})
/** Date headings and session ids, in the order the dock shows them. */
const layout = () =>
  Array.from(
    host.querySelectorAll<HTMLElement>('.dock-group, .dock-session-open'),
    (item) => item.dataset.conversationId ?? item.textContent,
  )
const daysAgo = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return date.setHours(0, 0, 0, 0)
}

it('keeps CCLink rows under their date heading through a run, and promotes a sent message', () => {
  const workspace = remoteWorkspaceRef(ref)
  const today = { ...remote, id: 'today', createdAt: daysAgo(0) }
  const old = { ...remote, id: 'old', createdAt: daysAgo(1) }
  const pinned = { ...remote, id: 'pinned' }
  useUIStore.setState({ sessionPins: { [sessionPinKey(workspace, 'pinned')]: 1 } })
  useCclinkStore.setState({ sessions: [old, today, pinned] })
  mount(workspace)
  const before = ['置顶1', 'pinned', '今天', 'today', '昨天', 'old']
  expect(layout()).toEqual(before)
  const update = (status: 'active' | 'idle') =>
    act(() =>
      useCclinkStore.setState({
        sessions: [{ ...old, status, updatedAt: Date.now() }, { ...today, status }, pinned],
      }),
    )
  update('active')
  expect(host.querySelectorAll('.dock-track.running')).toHaveLength(2)
  expect(layout()).toEqual(before)
  update('idle')
  expect(layout()).toEqual(before)
  act(() =>
    useCclinkStore.setState({
      messages: {
        [remoteAgentComposerKey(workspace, 'old')]: [
          { type: 'user', id: 'u', content: '继续', timestamp: daysAgo(0) + 1 },
        ],
      },
    }),
  )
  expect(layout()).toEqual(['置顶1', 'pinned', '今天', 'old', 'today'])
})

it('orders CodexHost rows by the last user turn, even when a later read misses it', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  const today = { ...hostThread, id: 'today', createdAt: daysAgo(0) }
  const old = { ...hostThread, id: 'old', createdAt: daysAgo(1), updatedAt: Date.now() }
  const read = vi.fn()
  vi.stubGlobal('cclinkStudio', { codexHostWorkspace: { readSession: read } })
  store.setState({
    workspaces: { [key]: { ...entry, data: { ...entry.data!, sessions: [old, today] } } },
  })
  mount(hostWorkspace)
  expect(layout()).toEqual(['今天', 'today', '昨天', 'old'])
  const land = (turn: object) => {
    read.mockResolvedValueOnce({
      success: true,
      value: { session: old, link: 'online', interactions: [], turns: [turn] },
    })
    return act(async () => store.getState().refreshActivity('old'))
  }
  const reply = { kind: 'assistant', id: 'a', text: '回复' }
  await land({ id: 't1', state: 'running', startedAt: daysAgo(0) + 1, items: [reply] })
  expect(layout()).toEqual(['今天', 'today', '昨天', 'old'])
  const user = { kind: 'user', id: 'u', text: '继续' }
  await land({ id: 't2', state: 'running', startedAt: daysAgo(0) + 2, items: [user] })
  expect(layout()).toEqual(['今天', 'old', 'today'])
  await land({ id: 't3', state: 'completed', startedAt: daysAgo(0) + 3, items: [reply] })
  expect(layout()).toEqual(['今天', 'old', 'today'])
  expect(store.getState().activities.old.lastUserAt).toBe(daysAgo(0) + 2)
})

it('shows the sort time on idle rows in both sidebars, and the result time while unread', () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  const times = { createdAt: Date.now() - 3 * 3_600_000, updatedAt: Date.now() }
  store.setState({
    workspaces: {
      [key]: { ...entry, data: { ...entry.data!, sessions: [{ ...hostThread, ...times }] } },
    },
  })
  mount(hostWorkspace)
  const open = bySelector('.dock-session-open')
  expect(open.title).toContain('3 小时前')
  expect(open.getAttribute('aria-label')).toContain('3 小时前')

  const agent = useAgentStore.getState()
  const base = agent.conversations[agent.activeConversationId]
  const showLists = (changes: Partial<typeof base> = {}) =>
    act(() =>
      root.render(
        <>
          <LocalSessionsList
            {...agent}
            workspaceRef={hostWorkspace}
            sessionGroups={{
              current: [{ ...base, messages: [], ...times, ...changes }],
              closed: [],
            }}
            tabs={[]}
            closeTab={vi.fn()}
            revealConversation={reveal}
          />
          <CodexHostSessionsList workspaceRef={hostWorkspace} />
        </>,
      ),
    )
  const shown = () =>
    Array.from(host.querySelectorAll('.session-sidebar-row-time'), (item) => item.textContent)
  showLists()
  expect(shown()).toEqual(['3 小时前', '3 小时前'])
  act(() =>
    store.setState({
      activities: { one: { state: 'completed', turnId: 'new', waiting: false, preview: '结果' } },
    }),
  )
  showLists({ runStatus: 'completed', lastRunEventAt: times.updatedAt })
  expect(shown()).toEqual(['刚刚', '刚刚'])
})

it('orders archives by last update in the right-hand lists, as the dock does', async () => {
  const workspace = remoteWorkspaceRef(ref)
  // Creation order is the opposite of update order.
  const early = { createdAt: daysAgo(3), updatedAt: daysAgo(0) }
  const late = { createdAt: daysAgo(2), updatedAt: daysAgo(1) }
  const ids = () =>
    Array.from(
      host.querySelectorAll<HTMLElement>('[data-conversation-id]'),
      (item) => item.dataset.conversationId,
    )
  useCclinkStore.setState({
    sessions: [
      { ...remote, ...late, id: 'late', status: 'archived' },
      { ...remote, ...early, id: 'early', status: 'archived' },
    ],
  })
  mount(workspace)
  await click('.dock-filters [aria-label="已归档 2"]')
  expect(ids()).toEqual(['early', 'late'])
  act(() => root.render(<RemoteSessionsSidebar workspaceRef={workspace} />))
  await click('.remote-sessions-filter')
  expect(ids()).toEqual(['early', 'late'])

  const agent = useAgentStore.getState()
  const base = agent.conversations[agent.activeConversationId]
  act(() =>
    root.render(
      <LocalSessionsList
        {...agent}
        workspaceRef={workspace}
        archivedOnly
        sessionGroups={{
          current: [],
          closed: [
            { ...base, ...late, id: 'late', archivedAt: late.updatedAt },
            { ...base, ...early, id: 'early', archivedAt: early.updatedAt },
          ],
        }}
        tabs={[]}
        closeTab={vi.fn()}
        revealConversation={reveal}
      />,
    ),
  )
  expect(ids()).toEqual(['early', 'late'])
})

it('keeps the CodexHost result unread until the matching turn is viewed', async () => {
  const store = codex.useCodexHostSessionStore
  const yesterday = new Date()
  yesterday.setDate(yesterday.getDate() - 1)
  yesterday.setHours(14, 30, 0, 0)
  const entry = store.getState().workspaces[key]
  store.setState({
    workspaces: {
      [key]: {
        ...entry,
        data: { ...entry.data!, sessions: [{ ...hostThread, updatedAt: yesterday.getTime() }] },
      },
    },
    activities: { one: { state: 'completed', turnId: 'new', waiting: false, preview: '结果' } },
  })
  mount(hostWorkspace)
  await click('.dock-session-open')
  expect(bySelector('.dock-session-open').getAttribute('aria-label')).toContain(
    '结果未查看 · 昨天 14:30',
  )
  expect(bySelector('.dock-track.completed').textContent).toBe('未读')
  act(() => store.getState().markSeen('one', 'new'))
  expect(bySelector('.dock-track.completed')).toBeNull()
  expect(bySelector('.dock-time')).toBeTruthy()
})

it('labels a CodexHost session that waits for confirmation, until it is answered', () => {
  const store = codex.useCodexHostSessionStore
  const activity = { turnId: 'turn', preview: '' }
  store.setState({
    activities: { one: { ...activity, state: 'waiting-approval', waiting: true } },
  })
  mount(hostWorkspace)
  expect(bySelector('.dock-track.waiting').textContent).toBe('待确认')
  expect(bySelector('.dock-track.waiting i')).toBeTruthy()
  expect(bySelector('.dock-more').title).toContain('待确认')
  act(() =>
    store.setState({ activities: { one: { ...activity, state: 'running', waiting: false } } }),
  )
  expect(bySelector('.dock-track.waiting')).toBeNull()
  expect(bySelector('.dock-track.running').textContent).toBe('')
})

it('shows a handed-off conversation as one row and takes all of it along', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  const next = {
    ...hostThread,
    id: 'two',
    harness: 'claude-code' as const,
    handoff: {
      sourceId: 'one',
      sourceHarness: 'codex' as const,
      createdAt: 3,
      included: 1,
      boundary: 1,
      omitted: 0,
    },
  }
  store.setState({
    workspaces: {
      [key]: { ...entry, data: { ...entry.data!, sessions: [hostThread, next] } },
    },
    activities: { two: { state: 'waiting-question', turnId: 't', waiting: true, preview: '' } },
  })
  mount(hostWorkspace)
  expect(host.querySelectorAll('.dock-session-row')).toHaveLength(1)
  expect(bySelector('.dock-session-open').dataset.conversationId).toBe('two')
  expect(bySelector('.dock-session-open').title).toContain('接手 Codex → Claude Code')
  expect(bySelector('.dock-track.waiting')).toBeTruthy()
  expect(bySelector('.dock-heading span').textContent).toBe('1')
  // An older pin sits on the first segment: the row shows and clears it.
  act(() => {
    store.setState({ activities: {} })
    useUIStore.getState().setSessionPin(sessionPinKey(hostWorkspace, 'one'), 5)
  })
  expect(bySelector('.dock-pin')).toBeTruthy()
  await click('.dock-more')
  expect(menu()).toContain('取消置顶')
  await click('[data-context-action="codexhost-thread.pin"]')
  expect(bySelector('.dock-pin')).toBeNull()
  const calls: string[] = []
  act(() =>
    store.setState({
      updateSession: async ({ sessionId, archived }) => {
        calls.push(sessionId)
        const now = store.getState().workspaces[key]!
        const sessions = now.data!.sessions.map((item) =>
          item.id === sessionId ? { ...item, archivedAt: archived ? 9 : undefined } : item,
        )
        store.setState({ workspaces: { [key]: { ...now, data: { ...now.data!, sessions } } } })
      },
    }),
  )
  await click('.dock-more')
  await click('[data-context-action="codexhost-thread.archive"]')
  expect(calls).toEqual(['one', 'two'])
  expect(host.querySelectorAll('.dock-session-row')).toHaveLength(0)
  await click('.dock-filters [aria-label="已归档 1"]')
  await click('.dock-session-open')
  expect(calls).toEqual(['one', 'two', 'two', 'one'])
  expect(host.querySelectorAll('.dock-session-row')).toHaveLength(1)
})

it('hangs delegated sessions below their parent in the dock and the right-hand list', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  const task = (id: string, title: string, parentId: string) => ({
    ...hostThread,
    id,
    title,
    harness: 'claude-code' as const,
    delegation: { parentId },
  })
  store.setState({
    workspaces: {
      [key]: {
        ...entry,
        data: {
          ...entry.data!,
          sessions: [
            hostThread,
            task('task', '子任务', 'one'),
            { ...task('deep', '孙任务', 'task'), harness: 'antigravity' },
            task('lost', '孤儿', 'gone'),
          ],
        },
      },
    },
  })
  mount(hostWorkspace)
  const titles = () =>
    Array.from(host.querySelectorAll('.dock-session-title'), (item) => item.textContent)
  expect(titles()).toEqual(expect.arrayContaining(['主机会话', '孤儿']))
  expect(titles()).toHaveLength(2)
  expect(bySelector('.session-origin-tag').textContent).toBe('派生')
  expect(bySelector('.session-group-summary').textContent).toBe('2 派生')
  // Folded or not, an approval below is never missed.
  const wait = { state: 'waiting-approval' as const, turnId: 't', waiting: true, preview: '' }
  act(() => store.setState({ activities: { deep: wait } }))
  expect(titles()).toHaveLength(4)
  expect(bySelector('.session-group-children .session-via-tag').textContent).toBe('↳ Claude')
  await click('.session-group-caret')
  expect(bySelector('.session-group-summary.waiting').textContent).toBe('1 待确认')
  // Waiting sessions add no filter of their own.
  expect(Array.from(host.querySelectorAll('.dock-filters button'), (b) => b.textContent)).toEqual([
    '全部',
    '归档0',
  ])
  // A match deep in a folded group still shows below its root.
  await click('[aria-label="搜索项目会话"]')
  const search = bySelector<HTMLInputElement>('.dock-search input')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
      search,
      '孙任务',
    )
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(titles()).toEqual(['主机会话', '孙任务'])
  await click('[aria-label="退出搜索"]')
  act(() => root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />))
  expect(host.querySelectorAll('.session-sidebar-row')).toHaveLength(2)
  await click('.session-group-caret')
  expect(host.querySelectorAll('.session-group-children .session-sidebar-row')).toHaveLength(2)
  expect(bySelector('.session-group-children .session-harness-tag').textContent).toBeTruthy()
})

it('shows no activity on an archived session', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  store.setState({
    workspaces: {
      [key]: { ...entry, data: { ...entry.data!, sessions: [{ ...hostThread, archivedAt: 3 }] } },
    },
    activities: { one: { state: 'waiting-approval', turnId: 't', waiting: true, preview: '' } },
  })
  mount(hostWorkspace)
  await click('.dock-filters [aria-label="已归档 1"]')
  expect(bySelector('.dock-track')).toBeNull()
  expect(bySelector('.dock-time')).toBeTruthy()
  expect(bySelector('.dock-more').title).toContain('已归档')
  expect(bySelector('.dock-more').title).not.toContain('待确认')
})

it('shows the same CCLink status in the dock and the right-hand list', () => {
  const workspace = remoteWorkspaceRef(ref)
  const id = remoteAgentComposerKey(workspace, 'one')
  const queue = {
    ref: workspace,
    sessionId: 'one',
    items: [],
    pauseReason: null,
    dispatchId: null,
    awaitingCompletion: true,
  }
  const approval = {
    type: 'agentTool' as const,
    id: 'tool',
    timestamp: 1,
    tool: {
      id: 'tool',
      name: 'edit',
      state: 'pending' as const,
      requiresApproval: true,
      requestId: 'request',
    },
  }
  const show = (changes: Partial<ReturnType<typeof useCclinkStore.getState>>) => {
    act(() => useCclinkStore.setState({ messages: {}, remoteMessageQueues: {}, ...changes }))
    mount(workspace)
    const track = bySelector('.dock-track')
    const dock = track && [track.className, track.textContent]
    act(() => root.render(<RemoteSessionsSidebar workspaceRef={workspace} />))
    const status = bySelector('.session-sidebar-status').className.split(' ').at(-1)
    return { dock, right: [status, bySelector('.remote-session-meta').textContent] }
  }
  const waiting = {
    dock: ['dock-track waiting', '待确认'],
    right: ['running', '待确认 · 0 条'],
  }
  const running = { dock: ['dock-track running', ''], right: ['running', '运行中 · 0 条'] }
  const active = [{ ...remote, status: 'active' as const }]
  expect(show({ sessions: active, messages: { [id]: [approval] } })).toEqual(waiting)
  expect(show({ sessions: active })).toEqual(running)
  // Sent, but the remote has not reported the run yet.
  expect(show({ sessions: [remote], remoteMessageQueues: { [id]: queue } })).toEqual(running)
  expect(bySelector('.remote-session-actions [title="停止远端任务"]')).toBeNull()
  expect(show({ sessions: [remote] })).toEqual({ dock: null, right: ['idle', '空闲 · 0 条'] })
})

it('labels a local session that waits for confirmation, until it is answered', () => {
  const initial = useAgentStore.getState()
  try {
    const workspace = localWorkspaceRef('/workspace')
    const base = initial.conversations[initial.activeConversationId]
    const id = initial.createConversation({ runtime: { ...base.runtime, workspaceRef: workspace } })
    const request = {
      id: 'request',
      conversationId: id,
      toolName: 'edit',
      summary: [],
      riskLevel: 'write' as const,
    }
    useAgentStore.setState({ pendingConfirmations: [request] })
    mount(workspace)
    expect(bySelector('.dock-track.waiting').textContent).toBe('待确认')
    expect(bySelector('.dock-more').title).toContain('待确认')
    act(() => useAgentStore.setState({ pendingConfirmations: [] }))
    expect(bySelector('.dock-track')).toBeNull()
    expect(bySelector('.dock-time')).toBeTruthy()
  } finally {
    act(() => useAgentStore.setState(initial, true))
  }
})

it('uses the same row menu and inline editor on CodexHost, without local-only commands', async () => {
  const updateSession = vi.fn().mockResolvedValue(undefined)
  codex.useCodexHostSessionStore.setState({ updateSession })
  mount(hostWorkspace)
  await click('.dock-more')
  expect(menu()).toEqual(['打开会话', '置顶会话', '重命名F2', '归档会话'])
  const rename = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=menuitem]')).find(
    (item) => item.textContent === '重命名F2',
  )!
  await act(async () => rename.click())
  const input = bySelector<HTMLInputElement>('.dock-session-row input')
  expect(input.value).toBe(hostThread.title)
  input.value = '新标题'
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(updateSession).toHaveBeenCalledWith({ sessionId: 'one', title: '新标题' })
  await click('.dock-session-open')
  expect(codex.useCodexHostSessionStore.getState().workspaces[key].selectedSessionId).toBe('one')
  expect(reveal).toHaveBeenCalledOnce()
})
it('keeps a newer CodexHost selection when restoring an archived thread takes time', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  let done!: () => void
  store.setState({
    workspaces: {
      [key]: {
        ...entry,
        data: {
          ...entry.data!,
          sessions: [
            { ...hostThread, archivedAt: 3 },
            { ...hostThread, id: 'two' },
          ],
        },
      },
    },
    updateSession: () =>
      new Promise<void>((resolve) => {
        done = resolve
      }),
  })
  mount(hostWorkspace)
  await click('.dock-filters [aria-label="已归档 1"]')
  await click('.dock-session-open')
  act(() => store.getState().select(hostWorkspace, 'two'))
  await act(async () => done())
  expect(store.getState().workspaces[key].selectedSessionId).toBe('two')
  expect(reveal).not.toHaveBeenCalled()
})

it.each(['cclink', 'codexhost'] as const)(
  'pins %s locally without selecting, dropping unloaded pins, or changing the remote session',
  async (transport) => {
    const workspace = remoteWorkspaceRef(ref, transport)
    const kind = transport === 'cclink' ? 'remote-thread' : 'codexhost-thread'
    const setSessionArchived = vi.fn()
    const updateSession = vi.fn()
    useCclinkStore.setState({ sessions: [remote], setSessionArchived })
    codex.useCodexHostSessionStore.setState({ updateSession })
    mount(workspace)
    await click('.dock-more')
    await click('[data-context-action="' + kind + '.pin"]')
    expect(bySelector('.dock-pin')).toBeTruthy()
    expect(bySelector('.dock-group').textContent).toBe('置顶1')
    expect(reveal).not.toHaveBeenCalled()
    expect(useCclinkStore.getState().selectedSessionId).toBeFalsy()
    expect(codex.useCodexHostSessionStore.getState().workspaces[key].selectedSessionId).toBeNull()
    const saved = useUIStore.getState().sessionPins
    const entry = codex.useCodexHostSessionStore.getState().workspaces[key]
    const load = (present: boolean) =>
      act(() => {
        useCclinkStore.setState({ sessions: present ? [remote] : [] })
        codex.useCodexHostSessionStore.setState({
          workspaces: {
            [key]: { ...entry, data: { ...entry.data!, sessions: present ? [hostThread] : [] } },
          },
        })
      })
    load(false)
    expect(bySelector('.dock-session-row')).toBeNull()
    expect(useUIStore.getState().sessionPins).toEqual(saved)
    load(true)
    expect(bySelector('.dock-pin')).toBeTruthy()
    await click('.dock-more')
    expect(menu()[1]).toBe('取消置顶')
    await click('[data-context-action="' + kind + '.pin"]')
    expect(bySelector('.dock-pin')).toBeNull()
    expect(setSessionArchived).not.toHaveBeenCalled()
    expect(updateSession).not.toHaveBeenCalled()
  },
)

function showArchived(archived: boolean) {
  const entry = codex.useCodexHostSessionStore.getState().workspaces[key]

  useCclinkStore.setState({
    sessions: [{ ...remote, status: archived ? 'archived' : 'idle' }],
  })
  codex.useCodexHostSessionStore.setState({
    workspaces: {
      [key]: {
        ...entry,
        data: {
          ...entry.data!,
          sessions: [archived ? { ...hostThread, archivedAt: 10 } : hostThread],
        },
      },
    },
  })
}

it.each(['cclink', 'codexhost'] as const)(
  'restores the original %s pin only on archive undo',
  async (transport) => {
    const workspace = remoteWorkspaceRef(ref, transport)
    const kind = transport === 'cclink' ? 'remote-thread' : 'codexhost-thread'
    let finish!: () => void
    const receipt = new Promise<void>((resolve) => {
      finish = resolve
    })
    useCclinkStore.setState({
      sessions: [remote],
      setSessionArchived: async (_, archived) => {
        showArchived(archived)
        if (archived) await receipt
        return true
      },
    })
    codex.useCodexHostSessionStore.setState({
      updateSession: async ({ archived }) => {
        showArchived(!!archived)
        if (archived) await receipt
      },
    })
    mount(workspace)
    const action = async (item: string) => {
      await click('.dock-more')
      await click('[data-context-action="' + kind + '.' + item + '"]')
    }
    await action('pin')
    const saved = useUIStore.getState().sessionPins
    await action('archive')
    expect(useUIStore.getState().sessionPins).toEqual({})
    await act(async () => finish())
    await act(async () => {
      useToastStore.getState().action!.run()
    })
    expect(useUIStore.getState().sessionPins).toEqual(saved)
    expect(bySelector('.dock-pin')).toBeTruthy()
    await action('archive')
    expect(Array.from(host.querySelectorAll('.dock-filters button'), (b) => b.textContent)).toEqual(
      ['全部', '归档1'],
    )
    await click('.dock-filters [aria-label="已归档 1"]')
    await click('.dock-session-open')
    expect(bySelector('.dock-pin')).toBeNull()
    expect(useUIStore.getState().sessionPins).toEqual({})
  },
)

it.each(['cclink', 'codexhost'] as const)(
  'drops a stale %s pin on a confirmed archive from outside the dock, even if the dock is collapsed',
  async (transport) => {
    const workspace = remoteWorkspaceRef(ref, transport)
    const kind = transport === 'cclink' ? 'remote-thread' : 'codexhost-thread'
    useCclinkStore.setState({ sessions: [remote] })
    mount(workspace)
    await click('.dock-more')
    await click('[data-context-action="' + kind + '.pin"]')
    expect(bySelector('.dock-pin')).toBeTruthy()
    await click('.dock-heading')
    act(() => showArchived(true))
    act(() => showArchived(false))
    await click('.dock-heading')
    expect(bySelector('.dock-session-row')).toBeTruthy()
    expect(Boolean(bySelector('.dock-pin'))).toBe(false)
    expect(useUIStore.getState().sessionPins).toEqual({})
  },
)

it('never lists or pins the old CodexHost directory when a workspace key is rebound', () => {
  mount({ ...hostWorkspace, path: '/another-root' })
  expect(bySelector('.dock-session-row')).toBeNull()
  const pin = createCodexHostThreadContextCommands().find(
    (c) => c.id === 'codexHost.toggleSessionPin',
  )!
  expect(() =>
    pin.action({
      source: 'context-menu',
      target: { kind: 'codexhost-thread', workspaceKey: key, sessionId: hostThread.id },
    }),
  ).toThrow('项目已切换')
  expect(useUIStore.getState().sessionPins).toEqual({})
})
