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
import { useTabStore } from '../../stores/tab-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { CodexHostSessionRelations } from '../codexhost-workspace/CodexHostAgentPanel'
import { CodexHostSessionsList } from '../codexhost-workspace/codexhost-session-list'
import { CclinkSessionsList } from '../cclink-remote/cclink-session-list'
import { handoffBinding } from '@shared/agent-handoff'
import { readFileSync } from 'node:fs'
import { LocalSessionRelations, LocalSessionsList } from './local-session-sidebar'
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
const localWorkspace = localWorkspaceRef('/workspace')
type LocalConversation = ReturnType<typeof useAgentStore.getState>['conversations'][string]
/** Replaces the local conversations of `localWorkspace`; the agent store is reset after each test. */
function seedLocal(...items: (Partial<LocalConversation> & { id: string })[]) {
  const { conversations, activeConversationId } = useAgentStore.getInitialState()
  const base = conversations[activeConversationId]
  const runtime = { ...base.runtime, workspaceRef: localWorkspace }
  useAgentStore.setState({
    activeConversationId: '',
    conversationOrder: items.map((item) => item.id),
    conversations: Object.fromEntries(
      items.map((item) => [item.id, { ...base, messages: [], runtime, ...item }]),
    ),
  })
}
const key = workspaceRefKey(hostWorkspace)!
function mount(workspace: WorkspaceRef, extra?: React.ReactNode) {
  useWorkspaceStore.getState().commitActiveWorkspace(workspace)
  function App() {
    useRegisterContextActions()
    return (
      <>
        <ProjectSessionsDock workspace={workspace} defaultExpanded revealChatLayout={reveal} />
        <ContextMenuHost />
        {extra}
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
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useUIStore.setState(useUIStore.getInitialState(), true)
  codex.useCodexHostSessionStore.setState(codex.useCodexHostSessionStore.getInitialState(), true)
  useToastStore.getState().dismiss()
  useTabStore.setState(useTabStore.getInitialState(), true)
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
  useSessionGroupExpansion.setState(useSessionGroupExpansion.getInitialState(), true)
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

  const showLists = (changes: Partial<LocalConversation> = {}) =>
    act(() => {
      seedLocal({ id: 'local', ...times, ...changes })
      root.render(
        <>
          <LocalSessionsList workspaceRef={localWorkspace} />
          <CodexHostSessionsList workspaceRef={hostWorkspace} />
        </>,
      )
    })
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
  act(() => root.render(<CclinkSessionsList workspaceRef={workspace} />))
  await click('.agent-list-filters button:last-child')
  expect(ids()).toEqual(['early', 'late'])

  act(() => {
    seedLocal(
      { id: 'late', ...late, archivedAt: late.updatedAt },
      { id: 'early', ...early, archivedAt: early.updatedAt },
    )
    root.render(<LocalSessionsList workspaceRef={localWorkspace} />)
  })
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
  expect(bySelector('.dock-filters button:first-child .dock-count').textContent).toBe('1')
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

function mountNestedDock() {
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
            task('fourth', '第四层', 'deep'),
            { ...task('leaf', '并列任务', 'one'), harness: 'codex' },
            task('lost', '孤儿', 'gone'),
          ],
        },
      },
    },
  })
  mount(hostWorkspace)
  return store
}

const searchFor = (value: string) =>
  act(() => {
    const input = bySelector<HTMLInputElement>('.dock-search input, .session-sidebar-search input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

const pathState = (workspace: WorkspaceRef, open: boolean) => ({
  [sessionPinKey(workspace, 'one')]: open,
  [sessionPinKey(workspace, 'task')]: open,
})

function foldPath(workspace: WorkspaceRef) {
  act(() => useSessionGroupExpansion.setState({ expanded: pathState(workspace, false) }))
}

it.each(['dock', 'right'])(
  'preserves manual folds after opening new and repeated hits in %s search',
  async (surface) => {
    const store = mountNestedDock()
    if (surface === 'right')
      act(() => root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />))
    foldPath(hostWorkspace)
    for (const id of ['deep', 'fourth', 'fourth']) {
      if (surface === 'dock') await click('[aria-label="搜索项目会话"]')
      searchFor(id === 'deep' ? '孙任务' : '第四层')
      await click(`[data-conversation-id="${id}"]`)
      expect(store.getState().workspaces[key].selectedSessionId).toBe(id)
      if (surface === 'dock') await click('[aria-label="退出搜索"]')
      else searchFor('')
      expect(bySelector('.depth-1')).toBeNull()
      expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, false))
    }
  },
)

const localHarnesses = [
  ['codex', 'codex', 'Codex', '本机 Codex', '#93c5fd', '#0061ad'],
  ['claude-local', 'claude-local', 'Claude', '本机 Claude', '#fbbf24', '#8a5700'],
  ['claude-code', 'studio-api', 'Studio API', 'Studio API', '#5eead4', '#00695c'],
  ['agy', 'agy', 'agy', '本机 agy', '#c4b5fd', '#6841c0'],
  ['opencode', 'opencode', 'OpenCode', '本机 OpenCode', '#f9a8d4', '#9d235d'],
] as const

function mountLocalHarnesses() {
  seedLocal(
    { id: 'one', runtimeBinding: handoffBinding('codex') },
    ...localHarnesses.map(([id]) => ({
      id,
      title: '需要保留空间的子会话标题',
      runtimeBinding: handoffBinding(id),
      delegationParentId: 'one',
    })),
  )
  useSessionGroupExpansion.getState().setExpanded(sessionPinKey(localWorkspace, 'one'), true)
  act(() =>
    root.render(
      <>
        <ProjectSessionsDock workspace={localWorkspace} defaultExpanded revealChatLayout={reveal} />
        <nav className="agent-navigation-list">
          <LocalSessionsList workspaceRef={localWorkspace} />
        </nav>
        <LocalSessionRelations sessionId="one" pinned={false} />
      </>,
    ),
  )
}

it.each(['dark', 'light'])(
  'uses the same %s AI tags in the dock, list and relation strip',
  (theme) => {
    host.dataset.theme = theme
    const style = document.createElement('style')
    style.textContent = readFileSync(
      'src/renderer/src/features/agent-conversations/session-groups.css',
      'utf8',
    )
    document.head.append(style)
    try {
      mountLocalHarnesses()
      const ink = (tag: Element) => getComputedStyle(tag).getPropertyValue('--tag-ink').trim()
      for (const [id, harness, name, title, dark, light] of localHarnesses) {
        for (const surface of [
          '.dock-session-open',
          '.session-sidebar-row',
          '.session-relations',
        ]) {
          const tag = bySelector(`${surface} .session-harness-tag[data-harness="${harness}"]`)
          expect(tag.textContent).toBe(name)
          expect(tag.title).toBe(title)
          expect(ink(tag)).toBe(theme === 'dark' ? dark : light)
        }
        expect(
          bySelector(`[data-conversation-id="${id}"] .session-sidebar-row-meta`).textContent,
        ).toBe(name + ' · 0 条消息')
      }
      act(() => {
        mountNestedDock()
        useSessionGroupExpansion.setState({ expanded: pathState(hostWorkspace, true) })
      })
      act(() =>
        root.render(
          <>
            <ProjectSessionsDock
              workspace={hostWorkspace}
              defaultExpanded
              revealChatLayout={reveal}
            />
            <CodexHostSessionsList workspaceRef={hostWorkspace} />
          </>,
        ),
      )
      for (const [harness, name, title, dark, light] of [
        ['codex', 'Codex', 'Codex · CodexHost', '#93c5fd', '#0061ad'],
        ['claude-code', 'Claude', 'Claude Code · CodexHost', '#fbbf24', '#8a5700'],
        ['antigravity', 'agy', 'agy · CodexHost', '#c4b5fd', '#6841c0'],
      ]) {
        for (const row of ['.dock-session-open', '.session-sidebar-row']) {
          const tag = bySelector(`${row} .session-harness-tag[data-harness="${harness}"]`)
          expect(tag.textContent).toBe(name)
          expect(tag.title).toBe(title)
          expect(ink(tag)).toBe(theme === 'dark' ? dark : light)
        }
      }
    } finally {
      style.remove()
    }
  },
)

it.each(['dock', 'right'])(
  'keeps local ancestors folded in the %s when switching tabs',
  (surface) => {
    seedLocal(
      { id: 'one', runtimeBinding: handoffBinding('codex') },
      { id: 'task', delegationParentId: 'one', runtimeBinding: handoffBinding('claude-local') },
      { id: 'deep', delegationParentId: 'task', runtimeBinding: handoffBinding('agy') },
    )
    useAgentStore.setState({ activeConversationId: 'one' })
    if (surface === 'dock') mount(localWorkspace)
    else act(() => root.render(<LocalSessionsList workspaceRef={localWorkspace} />))
    const tab = {
      id: 'tab',
      type: 'conversation',
      title: 'deep',
      icon: '',
      workspaceRef: localWorkspace,
      conversation: {
        sessionId: 'deep',
        surface: 'workbench-tab',
        runtime: { location: 'local', transport: 'local', workspaceRef: localWorkspace },
      },
    } as const
    act(() =>
      useTabStore.setState({
        tabs: [tab, { ...tab, id: 'other', workspaceRef: localWorkspaceRef('/other') }],
        activeTabId: 'other',
      }),
    )
    expect(bySelector('.depth-1')).toBeNull()
    const select = (activeTabId: string | null) => act(() => useTabStore.setState({ activeTabId }))
    select('tab')
    expect(bySelector('.depth-1')).toBeNull()
    expect(useAgentStore.getState().activeConversationId).toBe('one')
    expect(useSessionGroupExpansion.getState().expanded).toEqual({})
    foldPath(localWorkspace)
    select(null)
    select('tab')
    expect(bySelector('.depth-1')).toBeNull()
    expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(localWorkspace, false))
  },
)

it('keeps the AI in the footer, the preview for content and the details available on hover', () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  store.setState({
    workspaces: {
      [key]: {
        ...entry,
        data: {
          ...entry.data!,
          sessions: [
            { ...hostThread, harness: 'claude-code', annotation: '标注', origin: 'codexhost' },
          ],
        },
      },
    },
  })
  const message = { id: 'm', role: 'assistant' as const, rawText: '消息摘要', timestamp: 1 }
  const tool = { type: 'tool_use' as const, id: 't', name: 'Read', input: {} }
  seedLocal(
    { id: 'local', annotation: '标注', runtimeBinding: handoffBinding('claude-local') },
    {
      id: 'running',
      loading: true,
      runtimeBinding: handoffBinding('codex'),
      messages: [{ ...message, content: [tool] }],
    },
    {
      id: 'failed',
      runtimeBinding: handoffBinding('claude-code'),
      messages: [
        {
          ...message,
          content: [
            tool,
            { type: 'tool_result', tool_use_id: 't', content: '读取失败', is_error: true },
          ],
        },
      ],
    },
  )
  act(() =>
    root.render(
      <>
        <LocalSessionsList workspaceRef={localWorkspace} />
        <CodexHostSessionsList workspaceRef={hostWorkspace} />
      </>,
    ),
  )
  const field = (id: string, name: string) =>
    bySelector(`[data-conversation-id="${id}"] .session-sidebar-row-${name}`)
  expect(field('local', 'preview').textContent).toBe('标注')
  expect(field('one', 'preview').textContent).toBe('来自 CodexHost · 标注')
  expect(field('local', 'meta').textContent).toBe('Claude · 0 条消息')
  expect(field('one', 'meta').textContent).toBe('Claude')
  expect(field('running', 'preview').textContent).toBe('运行中 · 消息摘要')
  expect(field('running', 'meta').textContent).toBe('Codex · 1 条消息 · 1 次工具')
  expect(field('running', 'details').title).toContain('Read')
  expect(field('failed', 'compact-status').textContent).toBe('工具出错')
  expect(field('failed', 'compact-status').title).toContain('读取失败')
  expect(field('failed', 'meta').textContent).toBe('Studio API · 1 条消息 · 1 次工具 · 1 个错误')
  expect(bySelector('.session-sidebar-row-activity')).toBeNull()
})

it.each(['dock', 'right'])(
  'keeps default and manual folds in the %s across external selection and tab changes',
  async (surface) => {
    const store = mountNestedDock()
    if (surface === 'right')
      act(() => root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />))
    act(() => store.getState().select(hostWorkspace, 'deep'))
    expect(bySelector('.depth-1')).toBeNull()
    expect(useSessionGroupExpansion.getState().expanded).toEqual({})
    await click('.session-group-caret')
    expect(bySelector('.depth-2')).toBeNull()
    await click('.session-node-branch .session-group-summary')
    await click('.session-node-branch .session-group-caret')
    act(() => store.getState().select(hostWorkspace, 'fourth'))
    expect(bySelector('.depth-1')).toBeTruthy()
    expect(bySelector('.depth-2')).toBeNull()
    await click('.session-group-caret')
    act(() => store.getState().select(hostWorkspace, 'deep'))
    expect(bySelector('.depth-1')).toBeNull()
    const tab = {
      id: 'tab',
      type: 'remote-conversation' as const,
      title: 'deep',
      icon: '',
      workspaceRef: hostWorkspace,
      remoteConversation: { sessionId: 'fourth' },
    }
    act(() =>
      useTabStore.setState({
        tabs: [{ ...tab, workspaceRef: { ...hostWorkspace, path: '/other' } }],
        activeTabId: 'tab',
      }),
    )
    expect(bySelector('.depth-1')).toBeNull()
    act(() => useTabStore.setState({ tabs: [tab] }))
    expect(bySelector('.depth-1')).toBeNull()
    expect(store.getState().workspaces[key].selectedSessionId).toBe('deep')
    act(() => useTabStore.setState({ activeTabId: null }))
    act(() => useTabStore.setState({ activeTabId: 'tab' }))
    expect(bySelector('.depth-1')).toBeNull()
    expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, false))
  },
)

it('isolates matching ids across workspaces and restores both levels on remount', async () => {
  mountNestedDock()
  await click('.session-group-summary')
  await click('.session-node-branch .session-group-summary')
  expect(bySelector('.depth-2')).toBeTruthy()
  act(() => root.render(null))
  seedLocal(
    { id: 'one', runtimeBinding: handoffBinding('codex') },
    { id: 'task', delegationParentId: 'one', runtimeBinding: handoffBinding('agy') },
    { id: 'deep', delegationParentId: 'task', runtimeBinding: handoffBinding('codex') },
  )
  mount(localWorkspace)
  expect(bySelector('.depth-1')).toBeNull()
  await click('.session-group-caret')
  expect(bySelector('.depth-2')).toBeNull()
  await click('.session-group-caret')
  act(() => root.render(null))
  mount(hostWorkspace)
  expect(bySelector('.depth-2 [data-conversation-id="deep"]')).toBeTruthy()
})

it('shares original handoff keys across both lists while opening the latest segment', async () => {
  const store = mountNestedDock()
  await click('.session-group-caret')
  await click('.session-node-branch .session-group-caret')
  const entry = store.getState().workspaces[key]!
  const originals = entry.data!.sessions.filter((row) => ['one', 'task', 'deep'].includes(row.id))
  const continuations = originals.map((item) => ({
    ...hostThread,
    id: item.id + '-now',
    title: item.title + '当前段',
    handoff: {
      sourceId: item.id,
      sourceHarness: item.harness,
      createdAt: 3,
      boundary: 1,
      included: 1,
      omitted: 0,
    },
  }))
  act(() => {
    const sessions = [
      ...entry.data!.sessions.map((row) => (row.id === 'task' ? { ...row, archivedAt: 1 } : row)),
      ...continuations,
    ]
    store.setState({ workspaces: { [key]: { ...entry, data: { ...entry.data!, sessions } } } })
  })
  expect(bySelector('.depth-2 [data-conversation-id="deep-now"]')).toBeTruthy()
  await click('.session-group-caret')
  act(() => store.getState().select(hostWorkspace, 'deep'))
  expect(bySelector('.depth-1')).toBeNull()
  await click('.session-group-summary')
  expect(bySelector('[data-conversation-id="deep-now"]').getAttribute('aria-current')).toBe('true')
  expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, true))
  await click('.session-node-branch .session-group-caret')
  act(() => root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />))
  expect(bySelector('.depth-2')).toBeNull()
  expect(bySelector('.session-node-branch [data-conversation-id="task-now"]')).toBeTruthy()
  await click('.session-node-branch .session-group-summary')
  await click('[data-conversation-id="deep-now"]')
  expect(store.getState().workspaces[key].selectedSessionId).toBe('deep-now')
  expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, true))
})

it('counts each hidden descendant once and keeps the highest priority badge on each level', async () => {
  const store = mountNestedDock()
  const running = { state: 'running' as const, turnId: 't', waiting: false, preview: '' }
  act(() =>
    store.setState({
      activities: {
        task: running,
        deep: { ...running, state: 'completed' },
        fourth: { ...running, state: 'waiting-approval', waiting: true },
        leaf: running,
      },
    }),
  )
  const summary = () => bySelector('.session-group-summary')
  expect(summary().textContent).toBe('1 待确认')
  expect(summary().title).toBe('共 4 个派生子任务 · 1 待确认 · 2 运行中 · 点击展开')
  await click('.session-group-summary')
  expect(summary().textContent).toBe('1 待确认')
  expect(summary().title).toBe('共 2 个派生子任务 · 1 待确认 · 点击展开')
})

it('keeps unread results on their own rows across both levels of folding', async () => {
  const store = mountNestedDock()
  const completed = { state: 'completed' as const, turnId: 't', waiting: false, preview: '' }
  act(() => store.setState({ activities: { one: completed, deep: completed } }))
  const summary = () => bySelector('.session-group-summary')
  expect(summary().textContent).toBe('4 派生')
  expect(summary().getAttribute('aria-label')).not.toContain('未读')
  expect(bySelector('.session-group-caret').title).not.toContain('未读')
  expect(bySelector('.session-group .dock-track.completed').textContent).toBe('未读')

  act(() => store.getState().markSeen('one', 't'))
  act(() =>
    store.setState({ activities: { one: completed, deep: { ...completed, turnId: 'next' } } }),
  )
  expect(bySelector('.session-group .completed')).toBeNull()
  expect(summary().textContent).toBe('4 派生')
  await click('.session-group-summary')
  expect(summary().textContent).toBe('2 派生')
  expect(bySelector('.session-node-branch .completed')).toBeNull()
  await click('.session-node-branch .session-group-summary')
  expect(
    bySelector('[data-conversation-id="deep"] ~ .dock-more .dock-track.completed').textContent,
  ).toBe('未读')
  expect(store.getState().seenTurns).toEqual({ one: 't' })
  await click('[data-conversation-id="deep"]')
  act(() => store.getState().markSeen('deep', 'next'))
  expect(bySelector('.depth-2 .dock-track.completed')).toBeNull()
})

it('forces only matching descendants open and restores the original folds on clearing search', async () => {
  const store = mountNestedDock()
  foldPath(hostWorkspace)
  act(() =>
    store.setState({
      activities: {
        fourth: { state: 'waiting-approval', turnId: 't', waiting: true, preview: '' },
      },
    }),
  )
  await click('[aria-label="搜索项目会话"]')
  searchFor('主机会话')
  const caret = '.session-group-caret'
  expect(bySelector(caret).disabled).toBe(false)
  expect(bySelector('.session-group-summary').title).toContain('共 4 个')
  searchFor('子任务')
  expect(bySelector(caret).disabled).toBe(true)
  expect(bySelector('.session-node-branch .session-group-caret').disabled).toBe(false)
  const pill = bySelector('.session-node-branch .session-group-summary')
  expect(pill.textContent).toBe('1 待确认')
  expect(pill.title).toContain('共 2 个')
  searchFor('第四层')
  expect(host.querySelectorAll('.session-group-caret:disabled')).toHaveLength(2)
  expect(bySelector('.depth-2 .session-via-tag').textContent).toBe('↳ L3')
  await click('.session-node-branch .session-group-caret')
  expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, false))
  await click('[aria-label="退出搜索"]')
  expect(bySelector('.depth-1')).toBeNull()
  expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, false))
})

it('keeps newly delegated and pinned tasks folded in both lists until manually expanded', async () => {
  seedLocal(
    { id: 'one', runtimeBinding: handoffBinding('codex') },
    { id: 'task', runtimeBinding: handoffBinding('agy') },
    { id: 'deep', runtimeBinding: handoffBinding('claude-local'), loading: true },
  )
  mount(localWorkspace, <LocalSessionsList workspaceRef={localWorkspace} />)
  act(() => {
    const agent = useAgentStore.getState()
    agent.projectDelegation('task', 'one')
    agent.projectDelegation('deep', 'task')
  })
  const summaries = () =>
    Array.from(host.querySelectorAll('.session-group-summary'), (button) => button.textContent)
  expect(summaries()).toEqual(['1 运行中', '1 运行中'])
  act(() => {
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        deep: {
          ...state.conversations.deep,
          loading: false,
          runStatus: 'completed',
          lastRunEventAt: Date.now(),
        },
      },
    }))
    useUIStore.getState().setSessionPin(sessionPinKey(localWorkspace, 'deep'), 1)
  })
  expect(layout()).toEqual(['置顶1', 'one'])
  expect(summaries()).toEqual(['2 派生', '2 派生'])
  expect(useSessionGroupExpansion.getState().expanded).toEqual({})
  await click('.project-sessions-dock .session-group-summary')
  expect(summaries()).toEqual(['1 派生', '1 派生'])
  await click('.session-list-parent .session-group-summary')
  expect(host.querySelectorAll('.depth-2')).toHaveLength(2)
  expect(bySelector('.depth-2 .dock-track.completed').textContent).toBe('未读')
  expect(bySelector('.depth-2 .session-sidebar-row').textContent).toContain('新完成')
  act(() => useUIStore.getState().setSessionPin(sessionPinKey(localWorkspace, 'deep'), null))
  expect(host.querySelectorAll('.depth-2')).toHaveLength(2)
  await click('.project-sessions-dock .session-group-caret')
  expect(host.querySelectorAll('.depth-1')).toHaveLength(0)
  await click('.session-list-parent .session-group-caret')
  expect(host.querySelectorAll('.depth-2')).toHaveLength(2)
})

it('preserves manual expansion through run and connection changes and shows folded badges', async () => {
  const store = mountNestedDock()
  const machine = hostWorkspace.endpointId
  const run = (state: 'running' | 'completed') =>
    act(() =>
      store.setState({
        activities: { task: { state, turnId: 't', waiting: false, preview: '' } },
      }),
    )
  const link = (state: 'online' | 'checking' | 'reconnecting') =>
    act(() => store.setState({ links: { [machine]: state } }))
  const task = () => bySelector('.depth-1 [data-conversation-id="task"]')
  const running = () => host.querySelectorAll('.depth-1 .dock-track.running').length
  link('online')
  expect(host.querySelector('.depth-1')).toBeNull()
  run('running')
  expect(task()).toBeNull()
  expect(bySelector('.session-group-summary.running').textContent).toBe('1 运行中')
  run('completed')
  expect(bySelector('.session-group-summary').textContent).toBe('4 派生')
  expect(bySelector('.session-group-summary.completed')).toBeNull()
  expect(useSessionGroupExpansion.getState().expanded).toEqual({})
  await click('.session-group-summary')
  expect(bySelector('.session-node-branch .dock-track.completed').textContent).toBe('未读')
  run('running')
  expect(task()).toBeTruthy()
  link('checking')
  expect(running()).toBe(1)
  link('reconnecting')
  expect(running()).toBe(0)
  expect(task()).toBeTruthy()
  link('online')
  run('completed')
  expect(task()).toBeTruthy()
  // Folding by hand still wins, also over a later run.
  await click('.session-group-caret')
  run('running')
  expect(host.querySelector('.depth-1')).toBeNull()
})

it('walks visible nested rows by keyboard and skips collapsed descendants', async () => {
  mountNestedDock()
  await click('.session-group-caret')
  await click('.session-node-branch .session-group-caret')
  const walk = (direction: 'ArrowUp' | 'ArrowDown') => {
    const visible = Array.from(host.querySelectorAll<HTMLButtonElement>('.dock-session-open'))
    if (direction === 'ArrowUp') visible.reverse()
    visible[0]!.focus()
    for (const next of visible.slice(1)) {
      act(() => {
        document.activeElement!.dispatchEvent(
          new KeyboardEvent('keydown', { key: direction, bubbles: true }),
        )
      })
      expect(document.activeElement).toBe(next)
    }
  }
  walk('ArrowDown')
  walk('ArrowUp')
  await click('.session-node-branch .session-group-caret')
  expect(bySelector('.depth-2')).toBeNull()
  walk('ArrowDown')
})

it.each(['待确认', '运行中', '新完成'] as const)(
  'intersects %s and text without counting contextual ancestors',
  (filter) => {
    const store = mountNestedDock()
    const state = ({ 待确认: 'waiting-approval', 运行中: 'running', 新完成: 'completed' } as const)[
      filter
    ]
    const activity = { state, turnId: 'turn', waiting: filter === '待确认', preview: '' }
    act(() => {
      store.setState({ activities: { fourth: activity, leaf: activity } })
      useUIStore.getState().setSessionActivityFilter(filter)
      root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />)
    })
    searchFor('第四层')
    expect(
      Array.from(host.querySelectorAll('.session-sidebar-row'), (row) =>
        row.getAttribute('data-conversation-id'),
      ),
    ).toEqual(['one', 'task', 'fourth'])
    expect(host.querySelectorAll('.session-group-caret:disabled')).toHaveLength(2)
    expect(bySelector('.agent-navigation-list-heading').textContent).toContain(filter + ' · 2')
    expect(bySelector('.agent-list-archive-read')).toBeNull()
  },
)

// VITE_SESSION_LAYOUT_CHROME=1 enables pixel checks on machines with Chrome installed.
it.runIf(import.meta.env.VITE_SESSION_LAYOUT_CHROME === '1')(
  'aligns L2 siblings and keeps capped rows farther right in Chrome',
  async () => {
    const store = mountNestedDock()
    await click('.session-group-caret')
    await click('.session-node-branch .session-group-caret')
    act(() => useUIStore.getState().setSessionPin(sessionPinKey(hostWorkspace, 'leaf'), 1))
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage()
      await page.setContent('<!doctype html>' + bySelector('#project-sessions').outerHTML)
      const styles = 'src/renderer/src/features/agent-conversations'
      await page.addStyleTag({ path: 'src/renderer/src/assets/main.css' })
      await page.addStyleTag({ path: styles + '/session-groups.css' })
      await page.addStyleTag({ path: styles + '/project-sessions-dock.css' })
      for (const width of [400, 320, 240, 239, 205]) {
        const metrics = await page.locator('#project-sessions').evaluate((dock, width) => {
          dock.style.width = width + 'px'
          dock.style.height = '500px'
          const box = (id: string, selector = '.session-harness-tag') =>
            dock
              .querySelector(`[data-conversation-id="${id}"] ${selector}`)!
              .getBoundingClientRect()
          const title = box('deep', '.dock-session-title')
          return {
            width: dock.getBoundingClientRect().width,
            root: box('one', '.dock-session-title').left,
            branch: box('task').left,
            leaf: box('leaf').left,
            l3: box('deep').left,
            l4: box('fourth').left,
            titleWidth: title.width,
            viaWidth: box('fourth', '.session-via-tag').width,
          }
        }, width)
        expect(metrics.width).toBe(width)
        expect(metrics.root).toBeLessThan(metrics.branch)
        expect(metrics.branch).toBe(metrics.leaf)
        expect(metrics.l3 - metrics.branch).toBe(width < 240 ? 5 : 12)
        expect(metrics.l4).toBe(metrics.l3)
        expect(metrics.titleWidth).toBeGreaterThanOrEqual(60)
        expect(metrics.viaWidth === 0).toBe(width < 240)
      }
      act(() =>
        store.setState({
          activities: {
            task: { state: 'running', waiting: false, turnId: 'a', preview: '' },
            fourth: { state: 'waiting-approval', waiting: true, turnId: 'b', preview: '' },
          },
        }),
      )
      await click('.session-node-branch .session-group-caret')
      await page.evaluate((html) => {
        document.body.innerHTML = html
      }, bySelector('#project-sessions').outerHTML)
      for (const width of [400, 320, 240, 239, 205]) {
        const measure = await page.locator('#project-sessions').evaluate((dock, width) => {
          dock.style.width = width + 'px'
          dock.style.height = '500px'
          const branch = dock.querySelector('.session-node-branch')!
          return [
            branch.querySelector('.dock-session-title')!.getBoundingClientRect().width,
            branch.querySelector('.session-group-summary')!.getBoundingClientRect().width,
          ]
        }, width)
        expect(measure[0]).toBeGreaterThanOrEqual(60)
        expect(measure[1]).toBeGreaterThan(0)
      }
      await click('.session-group-caret')
      await page.evaluate((html) => {
        document.body.innerHTML = html
      }, bySelector('#project-sessions').outerHTML)
      for (const width of [269, 250, 240, 205]) {
        const rootRow = await page.locator('#project-sessions').evaluate((dock, width) => {
          dock.style.width = width + 'px'
          dock.style.height = '500px'
          const row = dock.querySelector('.session-group > .dock-session-row')!
          return {
            height: row.getBoundingClientRect().height,
            titleWidth: row.querySelector('.dock-session-title')!.getBoundingClientRect().width,
            summaryWidth: row.querySelector('.session-group-summary')!.getBoundingClientRect()
              .width,
          }
        }, width)
        expect(rootRow.height).toBeLessThanOrEqual(32)
        expect(rootRow.titleWidth).toBeGreaterThanOrEqual(60)
        expect(rootRow.summaryWidth).toBeGreaterThan(0)
      }
      await click('.session-group-caret')
      await click('.session-node-branch .session-group-caret')
      act(() =>
        root.render(
          <nav className="agent-navigation-list">
            <CodexHostSessionsList workspaceRef={hostWorkspace} />
          </nav>,
        ),
      )
      await page.addStyleTag({
        path: 'src/renderer/src/components/agent-panel/agent-workspace.css',
      })
      for (const folded of [false, true]) {
        if (folded) await click('.session-node-branch .session-group-caret')
        const markup = bySelector('.agent-navigation-list').outerHTML
        await page.evaluate((html) => {
          document.body.innerHTML = html
        }, markup)
        for (const width of [400, 320, 240, 239, 205]) {
          const metrics = await page.locator('.agent-navigation-list').evaluate((nav, width) => {
            nav.style.width = width + 'px'
            nav.style.height = '600px'
            const rect = (selector: string) => nav.querySelector(selector)?.getBoundingClientRect()
            const tag = (id: string) => rect(`[data-conversation-id="${id}"] .session-harness-tag`)
            const branch = tag('task')!
            const title = rect('[data-conversation-id="task"] .session-sidebar-row-title')!
            const tools = rect('.session-node-branch .conversation-row-tools')!
            const time = rect('[data-conversation-id="task"] .session-sidebar-row-time')!
            const summary = rect('.session-node-branch .session-group-summary')
            return {
              width,
              root: rect('[data-conversation-id="one"] .session-sidebar-row-title')!.left,
              branch: branch.left,
              leaf: tag('leaf')!.left,
              l3: tag('deep')?.left,
              l4: tag('fourth')?.left,
              titleSpace: title.right - branch.right - 5,
              footerHeight: rect('[data-conversation-id="task"] .session-sidebar-row-meta')!.height,
              toolGap: tools.top - title.bottom,
              timeGap: tools.top - time.bottom,
              summaryRight: summary?.right,
              summaryClear: !summary || summary.left >= tools.right || summary.top >= tools.bottom,
              line: getComputedStyle(nav.querySelector('.depth-1')!).borderLeftWidth,
              innerLine:
                nav.querySelector('.depth-2') &&
                getComputedStyle(nav.querySelector('.depth-2')!).borderLeftStyle,
              viaWidth: rect('.session-via-tag')?.width,
            }
          }, width)
          expect(metrics.root).toBeLessThan(metrics.branch)
          expect(metrics.branch).toBe(metrics.leaf)
          expect(metrics.titleSpace).toBeGreaterThanOrEqual(60)
          expect(metrics.footerHeight).toBeGreaterThan(0)
          expect(metrics.toolGap).toBeGreaterThanOrEqual(0)
          expect(metrics.timeGap).toBeGreaterThanOrEqual(0)
          expect(metrics.line).toBe('1px')
          if (folded) {
            expect(metrics.summaryRight).toBeLessThanOrEqual(width)
            expect(metrics.summaryClear).toBe(true)
          } else {
            expect(metrics.l3).toBeGreaterThan(metrics.branch)
            expect(metrics.l4).toBe(metrics.l3)
            expect(metrics.innerLine).toBe(width < 240 ? 'dashed' : 'solid')
            expect(metrics.viaWidth === 0).toBe(width < 240)
          }
        }
      }
      act(() => root.render(null))
      mountLocalHarnesses()
      await page.evaluate((html) => {
        document.body.innerHTML = html
      }, host.innerHTML)
      for (const width of [400, 320, 205]) {
        const metrics = await page.evaluate((width) => {
          for (const panel of document.querySelectorAll<HTMLElement>(
            '#project-sessions, .agent-navigation-list, .session-relations',
          ))
            panel.style.width = width + 'px'
          const tags = Array.from(document.querySelectorAll<HTMLElement>('.session-harness-tag'))
          const footers = Array.from(document.querySelectorAll('.session-sidebar-row-meta'))
          return {
            count: tags.length,
            clipped: tags
              .filter((tag) => !tag.clientWidth || tag.scrollWidth > tag.clientWidth)
              .map((tag) => tag.title),
            readable: footers.every((footer) => {
              const tools = footer
                .closest('.conversation-managed-row')!
                .querySelector('.conversation-row-tools')!
                .getBoundingClientRect()
              const rect = footer.getBoundingClientRect()
              return (
                rect.width >= 55 &&
                rect.height > 0 &&
                (rect.right <= tools.left || rect.bottom <= tools.top)
              )
            }),
          }
        }, width)
        expect(metrics).toEqual({ count: localHarnesses.length * 3, clipped: [], readable: true })
      }
    } finally {
      await browser.close()
    }
  },
  20_000,
)

it('hangs delegated sessions below their parent in the dock and the right-hand list', async () => {
  const store = mountNestedDock()
  const titles = () =>
    Array.from(host.querySelectorAll('.dock-session-title'), (item) => item.textContent)
  expect(titles()).toEqual(expect.arrayContaining(['主机会话', '孤儿']))
  expect(titles()).toHaveLength(2)
  expect(bySelector('.session-origin-tag').textContent).toBe('派生')
  expect(bySelector('.session-group-summary').textContent).toBe('4 派生')
  // Folded or not, an approval below is never missed.
  const wait = { state: 'waiting-approval' as const, turnId: 't', waiting: true, preview: '' }
  act(() => store.setState({ activities: { deep: wait } }))
  expect(titles()).toHaveLength(2)
  expect(bySelector('.session-group-summary.waiting').textContent).toBe('1 待确认')
  await click('.session-group-summary')
  expect(bySelector('.session-node-branch .session-group-summary.waiting').textContent).toBe(
    '1 待确认',
  )
  await click('.session-node-branch .session-group-summary')
  expect(titles()).toHaveLength(6)
  const nested = '.depth-1 > .session-node-branch > .depth-2'
  expect(bySelector('.depth-1 > .session-node-leaf .dock-session-title').textContent).toBe(
    '并列任务',
  )
  expect(bySelector('.session-node-leaf .session-group-caret')).toBeNull()
  expect(bySelector(nested + ' .session-group-caret')).toBeNull()
  expect(bySelector(nested + ' [data-conversation-id="deep"]').textContent).toContain('孙任务')
  expect(host.querySelectorAll('.session-via-tag')).toHaveLength(1)
  const via = bySelector(nested + ' [data-conversation-id="fourth"] .session-via-tag')
  expect(via.textContent).toBe('↳ L3')
  expect(via.title).toBe('第 4 层任务 · 由 L3「孙任务」 (agy) 再次派生')
  await click('.session-node-branch .session-group-caret')
  expect(bySelector('.depth-2')).toBeNull()
  expect(bySelector('.session-node-branch .session-group-summary.waiting').textContent).toBe(
    '1 待确认',
  )
  expect(titles()).toContain('并列任务')
  await click('.session-group-caret')
  expect(bySelector('.session-group-summary.waiting').textContent).toBe('1 待确认')
  // Waiting sessions add no filter of their own.
  expect(Array.from(host.querySelectorAll('.dock-filters button'), (b) => b.textContent)).toEqual([
    '全部2',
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
  expect(titles()).toEqual(['主机会话', '子任务', '孙任务'])
  expect(host.querySelectorAll('.session-group-caret:disabled')).toHaveLength(2)
  expect(bySelector('.session-via-tag')).toBeNull()
  await click('[aria-label="退出搜索"]')
  expect(titles()).toHaveLength(2)
  act(() => root.render(<CodexHostSessionsList workspaceRef={hostWorkspace} />))
  expect(host.querySelectorAll('.session-sidebar-row')).toHaveLength(2)
  await click('.session-group-caret')
  expect(host.querySelectorAll('.session-group-children .session-sidebar-row')).toHaveLength(2)
  expect(bySelector('.session-group-children .session-harness-tag').textContent).toBeTruthy()
  await click('.session-node-branch .session-group-summary')
  expect(host.querySelectorAll(nested + ' .session-sidebar-row')).toHaveLength(2)
  expect(bySelector(nested + ' .session-via-tag').textContent).toBe('↳ L3')
  await click('.session-node-branch .session-group-caret')
  await click('.session-group-caret')
  act(() => {
    store.setState({ activities: { fourth: wait } })
    useUIStore.getState().setSessionActivityFilter('待确认')
  })
  expect(host.querySelectorAll('.session-group-caret:disabled')).toHaveLength(2)
  expect(
    Array.from(host.querySelectorAll('.session-sidebar-row'), (row) =>
      row.getAttribute('data-conversation-id'),
    ),
  ).toEqual(['one', 'task', 'fourth'])
  act(() => useUIStore.getState().setSessionActivityFilter(null))
  expect(bySelector('.depth-1')).toBeNull()
  expect(useSessionGroupExpansion.getState().expanded).toEqual(pathState(hostWorkspace, false))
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
    act(() => root.render(<CclinkSessionsList workspaceRef={workspace} />))
    const status = bySelector('.session-sidebar-status').className.split(' ').at(-1)
    return { dock, right: [status, bySelector('.session-sidebar-row-preview').textContent] }
  }
  const waiting = {
    dock: ['dock-track waiting', '待确认'],
    right: ['running', '待确认 · 0 条消息'],
  }
  const running = { dock: ['dock-track running', ''], right: ['running', '运行中 · 0 条消息'] }
  const active = [{ ...remote, status: 'active' as const }]
  expect(show({ sessions: active, messages: { [id]: [approval] } })).toEqual(waiting)
  expect(show({ sessions: active })).toEqual(running)
  // Sent, but the remote has not reported the run yet.
  expect(show({ sessions: [remote], remoteMessageQueues: { [id]: queue } })).toEqual(running)
  expect(bySelector('[aria-label="停止运行"]')).toBeNull()
  expect(bySelector('[aria-label="归档会话"]').disabled).toBe(true)
  expect(show({ sessions: [remote] })).toEqual({ dock: null, right: ['idle', '0 条消息'] })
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
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
  expect(updateSession).toHaveBeenCalledTimes(1)
  expect(updateSession).toHaveBeenCalledWith({ sessionId: 'one', title: '新标题' })
  expect(bySelector('.dock-session-row').contains(document.activeElement)).toBe(false)

  // Canceling rename with Escape should never save (even if title has surrounding spaces) or re-focus the row.
  const entry = codex.useCodexHostSessionStore.getState().workspaces[key]
  act(() => {
    codex.useCodexHostSessionStore.setState({
      workspaces: {
        [key]: {
          ...entry,
          data: { ...entry.data!, sessions: [{ ...hostThread, title: '  带空格标题  ' }] },
        },
      },
    })
  })
  await click('.dock-more')
  const renameAgain = Array.from(host.querySelectorAll<HTMLButtonElement>('[role=menuitem]')).find(
    (item) => item.textContent === '重命名F2',
  )!
  await act(async () => renameAgain.click())
  const escapeInput = bySelector<HTMLInputElement>('.dock-session-row input')
  escapeInput.value = '不应保存'
  await act(async () => {
    escapeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  })
  expect(updateSession).toHaveBeenCalledTimes(1)
  expect(bySelector('.dock-session-row input')).toBeNull()
  expect(bySelector('.dock-session-row').contains(document.activeElement)).toBe(false)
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
      ['全部0', '归档1'],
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

/** The same three sessions in every kind of project: idle, running and archived. */
const listCases = {
  local: () => {
    seedLocal(
      { id: 'idle', title: '甲 空闲', createdAt: 4 },
      { id: 'busy', title: '乙 运行', createdAt: 3, runStatus: 'running', activeRunId: 'run' },
      { id: 'old', title: '丙 归档', createdAt: 1, archivedAt: 5 },
    )
    return <LocalSessionsList workspaceRef={localWorkspace} />
  },
  codexhost: () => {
    const store = codex.useCodexHostSessionStore
    const entry = store.getState().workspaces[key]
    const sessions = [
      { ...hostThread, id: 'idle', title: '甲 空闲', createdAt: 4 },
      { ...hostThread, id: 'busy', title: '乙 运行', createdAt: 3 },
      { ...hostThread, id: 'old', title: '丙 归档', archivedAt: 5 },
    ]
    store.setState({
      workspaces: { [key]: { ...entry, data: { ...entry.data!, sessions, hasMore: true } } },
      activities: { busy: { state: 'running', turnId: 't', waiting: false, preview: '' } },
    })
    return <CodexHostSessionsList workspaceRef={hostWorkspace} />
  },
  cclink: (onOpened?: () => void) => {
    useCclinkStore.setState({
      sessions: [
        { ...remote, id: 'idle', name: '甲 空闲', createdAt: 4 },
        { ...remote, id: 'busy', name: '乙 运行', createdAt: 3, status: 'active' },
        { ...remote, id: 'old', name: '丙 归档', status: 'archived' },
        { ...remote, id: 'elsewhere', serverId: 'other' },
      ],
    })
    return <CclinkSessionsList workspaceRef={remoteWorkspaceRef(ref)} onOpened={onOpened} />
  },
}
const listWorkspaces = {
  local: localWorkspace,
  codexhost: hostWorkspace,
  cclink: remoteWorkspaceRef(ref),
}

it.each(['local', 'codexhost', 'cclink'] as const)(
  'keeps the %s dock filters and counts in the header independently of folding',
  async (kind) => {
    listCases[kind]()
    mount(listWorkspaces[kind])
    const heading = 'header > .dock-heading'
    const filters = 'header > .dock-filters[role="group"]'
    const all = filters + ' button:first-child'
    const archived = filters + ' button:last-child'
    const titles = () =>
      Array.from(host.querySelectorAll('.dock-session-title'), (item) => item.textContent)
    expect(bySelector(heading).textContent).toBe('项目会话')
    expect(bySelector('#project-sessions-body .dock-filters')).toBeNull()
    for (const [selector, name] of [
      [heading, '项目会话 2'],
      [all, '全部未归档会话 2'],
      [archived, '已归档 1'],
    ]) {
      expect(bySelector(selector).title).toBe(name)
      expect(bySelector(selector).getAttribute('aria-label')).toBe(name)
    }
    expect(bySelector(all).textContent).toBe('全部2')
    expect(bySelector(archived).textContent).toBe('归档1')
    expect(bySelector(all).getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(['甲 空闲', '乙 运行'])
    await click(archived)
    expect(bySelector(heading).getAttribute('aria-expanded')).toBe('true')
    expect(bySelector(all).getAttribute('aria-pressed')).toBe('false')
    expect(bySelector(archived).getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(['丙 归档'])
    await click(heading)
    expect(bySelector('.dock-filters')).toBeNull()
    expect(bySelector(heading + ' .dock-count').textContent).toBe('2')
    expect(bySelector('.dock-counts .dock-badge').textContent).toBe('1')
    await click(heading)
    expect(bySelector(heading).textContent).toBe('项目会话')
    expect(bySelector(archived).getAttribute('aria-pressed')).toBe('true')
    expect(titles()).toEqual(['丙 归档'])
    await click(all)
    expect(titles()).toEqual(['甲 空闲', '乙 运行'])
  },
)

const listed = () =>
  Array.from(
    host.querySelectorAll<HTMLElement>('.conversation-managed-row [data-conversation-id]'),
    (item) => item.dataset.conversationId,
  )
/** A tool of the row that shows `id`. */
const tool = (id: string, label: string) =>
  bySelector(`[data-conversation-id="${id}"]`).parentElement!.querySelector<HTMLButtonElement>(
    `[aria-label="${label}"]`,
  )
const search = (text: string) =>
  act(() => {
    const input = bySelector<HTMLInputElement>('.session-sidebar-search input')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
function mountList(kind: keyof typeof listCases, onOpened?: () => void) {
  useWorkspaceStore.getState().commitActiveWorkspace(listWorkspaces[kind])
  const list = listCases[kind](onOpened)
  function App() {
    useRegisterContextActions()
    return list
  }
  act(() => root.render(<App />))
}

it.each(['local', 'codexhost', 'cclink'] as const)(
  'gives the %s list the same filters, search, rows and tools',
  async (kind) => {
    mountList(kind)
    const scope = () =>
      Array.from(host.querySelectorAll('.agent-list-filters button'), (b) => [
        b.textContent,
        b.getAttribute('aria-pressed'),
      ])
    expect(scope()).toEqual([
      ['全部', 'true'],
      ['已归档 1', 'false'],
    ])
    expect(listed()).toEqual(['idle', 'busy'])
    expect(!!bySelector('.codexhost-load-more')).toBe(kind === 'codexhost')
    const removal = { local: '删除会话', codexhost: '从 Studio 移除', cclink: '删除远程会话' }[kind]
    for (const label of ['归档会话', removal]) {
      expect(tool('idle', label)!.disabled).toBe(false)
      expect(tool('busy', label)!.disabled).toBe(true)
      expect(tool('busy', label)!.title).toBe('请先结束本轮任务')
    }
    // Real differences: only CCLink stops from the list, and it cannot rename.
    expect(!!tool('busy', '停止运行')).toBe(kind === 'cclink')
    expect(tool('idle', '停止运行')).toBeNull()
    expect(!!tool('idle', '编辑标题与标注')).toBe(kind !== 'cclink')

    search('甲')
    expect(listed()).toEqual(['idle'])
    search('没有')
    expect(bySelector('.project-panel-empty').textContent).toBe('没有匹配的会话')
    search('')

    await click('.agent-list-filters button:last-child')
    expect(listed()).toEqual(['old'])
    expect(tool('old', '恢复会话')!.disabled).toBe(false)
    expect(bySelector('.session-sidebar-row').draggable).toBe(false)
    expect(bySelector('.codexhost-load-more')).toBeNull()

    act(() => useUIStore.getState().showAgentSessions('运行中'))
    expect(listed()).toEqual(['busy'])
    expect(bySelector('.agent-navigation-list-heading').textContent).toContain('运行中 · 1')
    act(() => useUIStore.getState().showAgentSessions('待确认'))
    expect(bySelector('.project-panel-empty').textContent).toBe('暂无其他待确认会话')
    await click('.agent-navigation-list-heading button')
    expect(listed()).toEqual(['idle', 'busy'])
  },
)

it('stops, archives, drags and opens a CCLink session from the shared row', async () => {
  const workspace = remoteWorkspaceRef(ref)
  const stopAgentRun = vi.fn().mockResolvedValue(true)
  const setSessionArchived = vi.fn().mockResolvedValue(true)
  const onOpened = vi.fn()
  mountList('cclink', onOpened)
  useCclinkStore.setState({ stopAgentRun, setSessionArchived, loadMessages: vi.fn() })
  await act(async () => tool('busy', '停止运行')!.click())
  expect(stopAgentRun).toHaveBeenCalledWith(workspace, 'busy')
  act(() =>
    useCclinkStore.setState({
      remoteControls: { [remoteAgentComposerKey(workspace, 'busy')]: { submitting: true } },
    } as never),
  )
  expect(tool('busy', '正在请求停止')!.disabled).toBe(true)

  await act(async () => tool('idle', '归档会话')!.click())
  expect(setSessionArchived).toHaveBeenCalledWith('idle', true)

  const setData = vi.fn()
  const drag = new Event('dragstart', { bubbles: true })
  Object.assign(drag, { dataTransfer: { setData } })
  act(() => void bySelector('[data-conversation-id="idle"]').dispatchEvent(drag))
  expect(setData).toHaveBeenCalled()

  await click('[data-conversation-id="idle"]')
  expect(useCclinkStore.getState().selectedSessionId).toBe('idle')
  expect(onOpened).toHaveBeenCalledOnce()
})

it('deletes a CCLink session only after confirmation and keeps it open to retry', async () => {
  const deleteSession = vi.fn(async () => {
    useCclinkStore.setState({ error: '远程设备离线' })
    return false
  })
  mountList('cclink')
  useCclinkStore.setState({ deleteSession })
  await act(async () => tool('idle', '删除远程会话')!.click())
  const confirm = '[role=group][aria-label="删除远程会话确认"]'
  expect(bySelector(confirm).textContent).toContain('关联终端会关闭，无法撤销')
  expect(deleteSession).not.toHaveBeenCalled()
  await click(confirm + ' button:last-child')
  expect(deleteSession).toHaveBeenCalledOnce()
  expect(bySelector('[role=alert]').textContent).toBe('远程设备离线')
  expect(bySelector(confirm)).toBeTruthy()
  deleteSession.mockImplementation(async () => {
    useCclinkStore.setState({ sessions: [], error: null })
    return true
  })
  await click(confirm + ' button:last-child')
  expect(bySelector(confirm)).toBeNull()
  expect(useToastStore.getState().message).toBe('远程会话已删除')
})

it('closes the tab of a local session when it is archived or deleted from the list', async () => {
  const tab = (id: string) => ({
    id: 'tab-' + id,
    type: 'conversation',
    conversation: { runtime: { location: 'local' }, sessionId: id },
  })
  const closeTab = vi.fn()
  const done = vi.fn().mockResolvedValue(undefined)
  const tabs = useTabStore.getState()
  try {
    useAgentStore.setState({ archiveConversation: done, deleteConversation: done })
    mountList('local')
    useTabStore.setState({ tabs: [tab('idle'), tab('old')], closeTab } as never)
    await act(async () => tool('idle', '归档会话')!.click())
    expect(closeTab).toHaveBeenLastCalledWith('tab-idle')
    await click('.agent-list-filters button:last-child')
    await act(async () => tool('old', '删除会话')!.click())
    await click('.conversation-inline-form button:last-child')
    expect(done).toHaveBeenLastCalledWith('old')
    expect(closeTab).toHaveBeenLastCalledWith('tab-old')
  } finally {
    useTabStore.setState(tabs, true)
  }
})

const longBranch = 'delegate/a-very-long-name-for-a-shared-worktree-branch'

function mountWorktrees(remote: boolean) {
  const workspace = remote ? hostWorkspace : localWorkspace
  const tasks = [
    ['one', undefined, undefined],
    ['task', 'one', longBranch],
    ['deep', 'task', longBranch],
    ['fourth', 'deep', longBranch],
    ['independent', undefined, longBranch],
    ['plain', 'one', undefined],
  ] as const
  if (remote) {
    const store = codex.useCodexHostSessionStore
    const entry = store.getState().workspaces[key]
    store.setState({
      workspaces: {
        [key]: {
          ...entry,
          data: {
            ...entry.data!,
            sessions: tasks.map(([id, parentId, worktree]) => ({
              ...hostThread,
              id,
              title: '远程会话需要保留空间的长标题',
              harness: 'opencode',
              worktree,
              delegation: parentId ? { parentId } : undefined,
            })),
          },
        },
      },
    })
  } else {
    seedLocal(
      ...tasks.map(([id, delegationParentId, delegationWorktree]) => ({
        id,
        title: '本地会话需要保留空间的长标题',
        runtimeBinding: handoffBinding('opencode'),
        delegationParentId,
        delegationWorktree,
      })),
    )
  }
  useWorkspaceStore.getState().commitActiveWorkspace(workspace)
  useSessionGroupExpansion.setState({ expanded: pathState(workspace, true) })
  act(() =>
    root.render(
      <>
        <ProjectSessionsDock workspace={workspace} defaultExpanded revealChatLayout={reveal} />
        <nav className="agent-navigation-list">
          {remote ? (
            <CodexHostSessionsList workspaceRef={hostWorkspace} />
          ) : (
            <LocalSessionsList workspaceRef={localWorkspace} />
          )}
        </nav>
      </>,
    ),
  )
}

it.each([false, true])(
  'shows one shared branch badge per worktree in both lists (remote=%s)',
  (remote) => {
    mountWorktrees(remote)
    for (const row of ['.dock-session-open', '.session-sidebar-row']) {
      const find = (id: string) => bySelector(row + '[data-conversation-id="' + id + '"]')
      for (const id of ['task', 'deep', 'fourth', 'independent']) {
        const item = find(id)
        const badge = item.querySelector<HTMLElement>('.session-worktree-tag')!
        expect(badge.textContent).toBe('worktree')
        expect(badge.title).toBe(longBranch)
        expect(item.title).toContain(longBranch)
        expect(item.textContent).not.toContain(longBranch)
        expect(item.querySelector('button')).toBeNull()
        expect(item.querySelector('.session-harness-tag')?.textContent).toBe(
          id === 'independent' ? undefined : 'OpenCode',
        )
      }
      expect(find('fourth').closest('.depth-2')).not.toBeNull()
      expect(find('fourth').querySelector('.session-via-tag')?.textContent).toBe('↳ L3')
      expect(find('independent').closest('.session-group-children')).toBeNull()
      expect(find('plain').querySelector('.session-harness-tag')?.textContent).toBe('OpenCode')
      for (const id of ['one', 'plain']) {
        expect(find(id).querySelector('.session-worktree-tag')).toBeNull()
        expect(find(id).title).not.toContain('worktree')
      }
    }
  },
)

it.runIf(import.meta.env.VITE_SESSION_LAYOUT_CHROME === '1')(
  'keeps worktree badges, AI tags and titles readable across narrow lists in Chrome',
  async () => {
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({ channel: 'chrome' })
    try {
      const page = await browser.newPage()
      await page.setContent('<!doctype html><body></body>')
      for (const path of [
        'assets/main.css',
        'components/agent-panel/agent-workspace.css',
        'features/agent-conversations/session-groups.css',
        'features/agent-conversations/project-sessions-dock.css',
      ])
        await page.addStyleTag({ path: 'src/renderer/src/' + path })
      for (const remote of [false, true]) {
        act(() => root.render(null))
        mountWorktrees(remote)
        await page.evaluate((html) => {
          document.body.innerHTML = html
        }, host.innerHTML)
        for (const theme of ['dark', 'light'])
          for (const width of [205, 320, 400]) {
            const result = await page.evaluate(
              ({ theme, width }) => {
                document.body.dataset.theme = theme
                for (const list of document.querySelectorAll<HTMLElement>(
                  '#project-sessions,.agent-navigation-list',
                )) {
                  list.style.width = width + 'px'
                  list.style.height = '800px'
                }
                const badges = Array.from(
                  document.querySelectorAll<HTMLElement>('.session-worktree-tag'),
                )
                const overlaps = (a: DOMRect, b: DOMRect) =>
                  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
                const clipped = badges
                  .filter((badge) => {
                    const row = badge.closest('button')!
                    const title = row
                      .querySelector('.dock-session-title,.session-title-text')!
                      .getBoundingClientRect()
                    const box = row.getBoundingClientRect()
                    const tags = row.querySelectorAll<HTMLElement>(
                      '.session-worktree-tag,.session-harness-tag,.session-via-tag',
                    )
                    const outer = row.closest('.dock-session-row,.conversation-managed-row')!
                    const bounds = outer.getBoundingClientRect()
                    const tools = outer
                      .querySelector('.dock-more,.conversation-row-tools')!
                      .getBoundingClientRect()
                    return (
                      box.top < bounds.top ||
                      box.bottom > bounds.bottom ||
                      title.top < box.top ||
                      title.bottom > box.bottom ||
                      overlaps(title, tools) ||
                      title.width < 45 ||
                      title.right > box.right ||
                      Array.from(tags).some((tag) => {
                        const rect = tag.getBoundingClientRect()
                        if (tag.classList.contains('session-via-tag') && width < 240)
                          return !!rect.width
                        return (
                          !rect.width ||
                          rect.top < box.top ||
                          rect.left < box.left ||
                          overlaps(rect, tools) ||
                          Array.from(tags).some(
                            (other) =>
                              other !== tag && overlaps(rect, other.getBoundingClientRect()),
                          ) ||
                          tag.scrollWidth > tag.clientWidth ||
                          rect.right > box.right ||
                          rect.bottom > box.bottom ||
                          overlaps(rect, title)
                        )
                      })
                    )
                  })
                  .map((tag) => tag.closest('button')!.dataset.conversationId)
                return { count: badges.length, clipped }
              },
              { theme, width },
            )
            expect(result, [remote, theme, width].join(' ')).toEqual({ count: 8, clipped: [] })
          }
      }
    } finally {
      await browser.close()
    }
  },
  20000,
)

it.each(['thread', 'codexhost-thread'] as const)(
  'synchronizes both lists and the relation strip, restoring focus and archive marks for %s',
  async (kind) => {
    const remote = kind === 'codexhost-thread'
    const workspace = remote ? hostWorkspace : localWorkspace
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    const scroll = vi.fn()
    const previous = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = scroll
    const child = '[data-conversation-id="task"]'
    const left = '.dock-session-open' + child
    const right = '.session-sidebar-row' + child
    const store = codex.useCodexHostSessionStore
    const entry = store.getState().workspaces[key]
    const setHost = (archived = false) =>
      store.setState({
        workspaces: {
          [key]: {
            ...entry,
            data: {
              ...entry.data!,
              sessions: [
                { ...hostThread, title: '父会话' },
                {
                  ...hostThread,
                  id: 'task',
                  title: '测试任务',
                  delegation: { parentId: 'one' },
                  archivedAt: archived ? 123 : undefined,
                },
              ],
            },
          },
        },
      })
    if (remote) {
      setHost()
      store.setState({ updateSession: async ({ archived }) => setHost(archived) })
    } else {
      seedLocal(
        { id: 'one', title: '父会话', runtimeBinding: handoffBinding('codex') },
        {
          id: 'task',
          title: '测试任务',
          delegationParentId: 'one',
          runtimeBinding: handoffBinding('agy'),
        },
      )
      useAgentStore.setState({ activeConversationId: 'one' })
    }
    useSessionGroupExpansion.setState({ expanded: { [sessionPinKey(workspace, 'one')]: true } })
    const check = (independent: boolean) => {
      expect(bySelector('.dock-filters button:first-child .dock-count').textContent).toBe(
        independent ? '2' : '1',
      )
      for (const selector of [left, right]) {
        expect(Boolean(bySelector(selector).closest('.depth-1'))).toBe(!independent)
        expect(bySelector(selector).querySelector('.session-origin-tag')).toBeNull()
      }
      expect(bySelector('.session-relation-action').textContent).toBe(
        independent ? '放回原父会话' : '提级为独立会话',
      )
    }
    const command = (action: string) => click('[data-context-action="' + kind + '.' + action + '"]')
    const more = async () =>
      act(async () => {
        bySelector(left).parentElement!.querySelector<HTMLButtonElement>('.dock-more')!.click()
      })
    try {
      mount(
        workspace,
        remote ? (
          <>
            <CodexHostSessionsList workspaceRef={hostWorkspace} />
            <CodexHostSessionRelations
              workspaceRef={hostWorkspace}
              sessionId="task"
              onOpen={vi.fn()}
            />
          </>
        ) : (
          <>
            <LocalSessionsList workspaceRef={localWorkspace} />
            <LocalSessionRelations sessionId="task" pinned={false} />
          </>
        ),
      )
      check(false)
      await more()
      expect(menu()).toEqual(
        remote
          ? ['打开会话', '置顶会话', '提级为独立会话', '重命名F2', '归档会话']
          : [
              '打开会话',
              '置顶会话',
              '提级为独立会话',
              '在中间标签页打开',
              '重命名F2',
              '复制诊断信息',
              '归档会话',
            ],
      )
      await command('promote')
      check(true)
      await vi.waitFor(() => expect(document.activeElement).toBe(bySelector(left)))
      expect(scroll).toHaveBeenCalledWith({ block: 'nearest' })
      await click('.session-relation-action')
      check(false)
      await act(async () => {
        bySelector(right).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
      })
      await command('promote')
      check(true)
      await more()
      expect(menu()[2]).toBe('放回「父会话」下')
      await command('archive')
      expect(useUIStore.getState().independentSessions).toEqual({})
      await act(async () => {
        useToastStore.getState().action!.run()
      })
      check(true)
      await more()
      await command('archive')
      await click('.dock-filters [aria-label="已归档 1"]')
      await more()
      await command('restore')
      check(false)
      await click('.project-sessions-dock .session-group-caret')
      await click('.session-relation-action')
      check(true)
      await more()
      await command('put-back')
      expect(bySelector(left)).toBeNull()
      expect(bySelector(right)).toBeNull()
      const parent = bySelector('.dock-session-open[data-conversation-id="one"]')
      await vi.waitFor(() => expect(document.activeElement === parent).toBe(true))
    } finally {
      HTMLElement.prototype.scrollIntoView = previous
    }
  },
)

it('says a computer is unreachable, which runs it cut off, and how they ended afterwards', async () => {
  const store = codex.useCodexHostSessionStore
  const entry = store.getState().workspaces[key]
  const refresh = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('cclinkStudio', { computeSlots: { refresh } })
  const ids = ['running', 'asking', 'idle']
  const activity = { waiting: false, preview: '', turnId: 't' }
  act(() => {
    useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [hostWorkspace] })
    store.setState({
      links: { machine: 'online' },
      workspaces: {
        [key]: {
          ...entry,
          data: { ...entry.data!, sessions: ids.map((id) => ({ ...hostThread, id, title: id })) },
        },
      },
      activities: {
        running: { ...activity, state: 'running' },
        asking: { ...activity, state: 'waiting-question', waiting: true },
        idle: { ...activity, state: 'interrupted', interruptReason: 'stopped' },
      },
    })
  })
  mount(hostWorkspace)
  const track = (id: string) =>
    bySelector(`[data-conversation-id=${id}]`)
      .closest('.dock-session-row')!
      .querySelector('.dock-track')?.textContent
  expect(bySelector('.dock-connection')).toBeNull()
  expect([track('running'), track('asking')]).toEqual(['', '待确认'])

  act(() => store.setState({ links: { machine: 'reconnecting' } }))
  expect(bySelector('.dock-connection').textContent).toContain('正在重连 · m')
  expect(ids.map(track)).toEqual(['已断线', '已断线', undefined])
  expect(bySelector('[data-conversation-id=running]').title).toContain('断线前正在运行')
  expect(bySelector('[data-conversation-id=asking]').title).toContain('断线前在等你确认')
  await click('.dock-connection button')
  expect(refresh).toHaveBeenCalledWith({ nodeId: 'codexhost:machine' })

  act(() => store.setState({ localOffline: { machine: true } }))
  expect(bySelector('.dock-connection').textContent).toContain('本机断网')
  expect(bySelector('.dock-connection button')).toBeNull()

  act(() =>
    store.setState({
      localOffline: {},
      links: { machine: 'online' },
      activities: {
        running: { ...activity, state: 'unknown' },
        asking: { ...activity, state: 'interrupted', interruptReason: 'host-restart' },
        idle: { ...activity, state: 'failed' },
      },
    }),
  )
  expect(bySelector('.dock-connection')).toBeNull()
  expect(ids.map(track)).toEqual(['结果未知', '已中断', '执行失败'])
})
