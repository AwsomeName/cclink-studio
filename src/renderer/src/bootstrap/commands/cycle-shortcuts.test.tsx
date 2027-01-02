// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { ProjectStrip } from '../../components/project-strip/ProjectStrip'
import { useShortcutRouter } from '../../features/shortcuts/use-shortcut-router'
import { useEditorGroupsStore } from '../../features/editor-groups/editor-groups-store'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-state'
import * as controller from '../../features/workspace-open/workspace-open-controller'
import { useCommandStore } from '../../stores/command-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { createTabCommands } from './tab-commands'
import { createWorkspaceCommands } from './workspace-commands'

function Harness() {
  useShortcutRouter()
  return (
    <>
      <ProjectStrip openButton={null} fixedSetup={undefined} />
      <textarea defaultValue="草稿" />
    </>
  )
}

let host: HTMLDivElement
let root: Root
const scroll = HTMLElement.prototype.scrollIntoView
const home = localWorkspaceRef('/home')
const local = localWorkspaceRef('/a')
const remote = remoteWorkspaceRef(
  { endpointId: 'host', workspaceId: 'one', path: '/a' },
  'codexhost',
)

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('cclinkStudio', {
    browser: {},
    workspaceState: {
      getFixedSpaces: async () => ({ personal: { workspacePath: '/home' } }),
      getSettings: async () => null,
    },
  })
  HTMLElement.prototype.scrollIntoView = vi.fn()
  useCommandStore
    .getState()
    .registerCommands([...createWorkspaceCommands(), ...createTabCommands(true)])
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  useCommandStore.setState(useCommandStore.getInitialState(), true)
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useFixedSpacesStore.setState(useFixedSpacesStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  useEditorGroupsStore.setState(useEditorGroupsStore.getInitialState(), true)
  HTMLElement.prototype.scrollIntoView = scroll
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function press(code: 'Period' | 'Slash', extra: KeyboardEventInit = {}) {
  const input = host.querySelector('textarea')!
  input.focus()
  const event = new KeyboardEvent('keydown', {
    code,
    key: code === 'Period' ? '.' : '/',
    metaKey: true,
    bubbles: true,
    cancelable: true,
    ...extra,
  })
  await act(async () => {
    input.dispatchEvent(event)
  })
  expect(input.value).toBe('草稿')
  return event.defaultPrevented
}

it('cycles both ways through the pinned local/remote strip using guarded clicks', async () => {
  const last = localWorkspaceRef('/b')
  const previous = () => press('Period', { shiftKey: true, key: '>' })
  useWorkspaceStore.setState({ activeWorkspaceRef: home })
  useOpenProjectsStore.setState({
    openWorkspaceRefs: [home, local, remote, last],
    openProjectPaths: ['/home', '/a', '/b'],
    openRemoteWorkspaceRefs: [remote],
    pinnedWorkspaceKeys: [workspaceRefKey(remote)!],
  })
  const open = vi.spyOn(controller, 'openWorkspaceRef').mockImplementation(async (ref) => {
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    return ref
  })
  await act(async () => root.render(<Harness />))
  host.addEventListener('click', (event) => event.stopPropagation(), { capture: true, once: true })
  expect(await press('Period')).toBe(true)
  expect(open).not.toHaveBeenCalled()
  for (const ref of [remote, local, last, remote]) {
    expect(await press('Period')).toBe(true)
    expect(open).toHaveBeenLastCalledWith(ref)
  }
  for (const ref of [last, local, remote]) {
    expect(await previous()).toBe(true)
    expect(open).toHaveBeenLastCalledWith(ref)
  }
  await act(async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: home })
  })
  expect(await previous()).toBe(true)
  expect(open).toHaveBeenLastCalledWith(last)
  await act(async () => {
    useOpenProjectsStore.setState({ openWorkspaceRefs: [last] })
  })
  await press('Period')
  await previous()
  expect(open).toHaveBeenCalledTimes(8)
})

it('Cmd+/ and Shift+Cmd+/ wrap in opposite directions within the focused split', async () => {
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  useTabStore.setState({
    tabs: ['left', 'a', 'b', 'c'].map((id) => ({
      id,
      title: id,
      icon: '',
      type: 'editor',
      workspaceRef: local,
    })),
    activeTabId: 'c',
  })
  useEditorGroupsStore.setState({
    layouts: { '/a': { right: ['a', 'b', 'c'], other: 'left', ratio: 0.5 } },
  })
  await act(async () => root.render(<Harness />))
  expect(await press('Slash')).toBe(true)
  expect(useTabStore.getState().activeTabId).toBe('a')
  expect(await press('Slash', { repeat: true })).toBe(false)
  expect(await press('Slash', { isComposing: true })).toBe(false)
  expect(useTabStore.getState().activeTabId).toBe('a')
  // Shift changes the printable character to '?' on a US keyboard, but the code stays Slash.
  for (const id of ['c', 'b', 'a']) {
    expect(await press('Slash', { shiftKey: true, key: '?' })).toBe(true)
    expect(useTabStore.getState().activeTabId).toBe(id)
  }
  await press('Slash')
  expect(useTabStore.getState().activeTabId).toBe('b')
})
