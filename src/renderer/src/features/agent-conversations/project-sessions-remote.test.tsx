// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useUIStore } from '../../stores/ui-store'
import * as codex from '../codexhost-workspace/codexhost-session-store'
import { createCodexHostThreadContextCommands } from '../context-actions/domains/codexhost-thread-context-actions'
import { ContextMenuHost } from '../context-actions/ContextMenuHost'
import { useRegisterContextActions } from '../context-actions/use-register-context-actions'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { ProjectSessionsDock } from './project-sessions-dock'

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
function mount(workspace: RemoteWorkspaceRef) {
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
  expect(bySelector('.dock-group')).toBeNull()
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
