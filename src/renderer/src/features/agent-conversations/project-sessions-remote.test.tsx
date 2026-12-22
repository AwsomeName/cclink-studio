// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useUIStore } from '../../stores/ui-store'
import * as codex from '../codexhost-workspace/codexhost-session-store'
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
  expect(menu()).toEqual(['打开会话', '在中间标签页打开', '归档会话', '删除远程会话'])
  expect(useContextMenuStore.getState().rowAnchor?.element).toBe(bySelector('.dock-session-row'))
  act(() => useCclinkStore.setState({ sessions: [{ ...remote, status: 'active' }] }))
  expect(bySelector('[role=menu]')).toBeNull()
  expect(bySelector('.dock-stop')).toBeNull()
  expect(bySelector('.dock-more .dock-track.running')).toBeTruthy()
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
})
it('uses the same row menu and inline editor on CodexHost, without local-only commands', async () => {
  const updateSession = vi.fn().mockResolvedValue(undefined)
  codex.useCodexHostSessionStore.setState({ updateSession })
  mount(hostWorkspace)
  await click('.dock-more')
  expect(menu()).toEqual(['打开会话', '重命名F2', '归档会话'])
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
