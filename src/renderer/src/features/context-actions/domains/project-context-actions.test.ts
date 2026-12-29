import type { WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { useToastStore } from '../../../components/common/Toast'
import { beginWorkspaceRuntimeTransition } from '../../../utils/workspace-transition'
import { useWorkspaceStore } from '../../../stores/workspace-store'
import { useFsStore } from '../../../stores/fs-store'
import { openCompanySpaceHome, useFixedSpacesStore } from '../../workspace-open/fixed-spaces-store'
import { openSettingsWorkbench } from '../../../components/settings/settings-workspace-navigation'
import { openResearchBoard } from '../../project-hub/navigation'
import { openHostsWorkbench } from '../../hosts/navigation'
import {
  showDefaultWorkspaceHome,
  showWorkspaceHome,
} from '../../workspace-open/workspace-home-navigation'
import { createProjectContextCommands } from './project-context-actions'

vi.mock('../../../components/settings/settings-workspace-navigation', () => ({
  openSettingsWorkbench: vi.fn(async () => true),
}))
vi.mock('../../project-hub/navigation', () => ({ openResearchBoard: vi.fn(async () => true) }))
vi.mock('../../hosts/navigation', () => ({ openHostsWorkbench: vi.fn(async () => true) }))
vi.mock('../../workspace-open/workspace-home-navigation', () => ({
  showDefaultWorkspaceHome: vi.fn(() => true),
  showWorkspaceHome: vi.fn(() => true),
}))

const fixed = (path: string) => ({ projectId: path, workspacePath: path })
const spaces = {
  version: 1 as const,
  legacyDefaultPath: '',
  personal: fixed('/personal'),
  company: fixed('/company'),
  settings: fixed('/settings'),
  hub: fixed('/hub'),
  hosts: fixed('/hosts'),
}
const snapshot = (workspacePath: string): WorkspaceSettingsSnapshot => ({
  workspacePath,
  settings: { version: 1, name: 'Test', type: 'company' },
  status: 'saved',
  revision: 'a',
})
const getSettings = vi.fn(async (path: string) => snapshot(path))
const openRecentWorkspace = vi.fn(async (path: string) => {
  useFsStore.setState({ workspacePath: path })
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path } })
  return true
})
function run(path: string, id = 'project.activate') {
  return createProjectContextCommands()
    .find((c) => c.id === id)!
    .action({ source: 'context-menu', target: { kind: 'project', workspaceKey: path, path } })
}
const show = vi.fn()
beforeEach(() => {
  useToastStore.setState({ show })
  useFixedSpacesStore.setState({ spaces, setup: null })
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState())
  useFsStore.setState({ ...useFsStore.getInitialState(), openRecentWorkspace })
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        getSettings,
        getFixedSpaces: vi.fn(async () => spaces),
        ensurePersonalSpace: async () => spaces,
        resolveFixedSpace: vi.fn(async () => ({ success: true, workspacePath: '/company' })),
      },
    },
  })
})
afterEach(() => {
  useToastStore.setState(useToastStore.getInitialState())
  getSettings.mockReset()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})
it('opens the company home from the menu after refreshing settings', async () => {
  await run('/company')
  expect(openRecentWorkspace).toHaveBeenCalledOnce()
  expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual({
    kind: 'local',
    path: '/company',
  })
  expect(getSettings).toHaveBeenCalledBefore(vi.mocked(showWorkspaceHome))
  expect(showWorkspaceHome).toHaveBeenCalledExactlyOnceWith({ kind: 'local', path: '/company' })
})
it.each(['menu', 'strip'])(
  'reports a rejected settings IPC once from %s without opening a home',
  async (entry) => {
    useWorkspaceStore.setState({
      activeWorkspaceRef: { kind: 'local', path: '/company' },
      settingsSnapshot: snapshot('/company'),
    })
    getSettings.mockRejectedValueOnce(Error('refresh failed'))
    if (entry === 'menu') await run('/company')
    else expect(await openCompanySpaceHome()).toBe(false)
    expect(getSettings).toHaveBeenCalledExactlyOnceWith('/company')
    expect(useWorkspaceStore.getState().settingsSnapshot?.status).toBe('unavailable')
    expect(show).toHaveBeenCalledExactlyOnceWith('Error: refresh failed', 'error')
    expect(showWorkspaceHome).not.toHaveBeenCalled()
  },
)
it.each(['invalid', 'wrong path'])(
  'rejects %s settings without showing a stale home',
  async (mode) => {
    useWorkspaceStore.setState({ settingsSnapshot: snapshot('/company') })
    getSettings.mockResolvedValueOnce(
      mode === 'invalid'
        ? { ...snapshot('/company'), status: 'invalid', error: 'invalid settings' }
        : snapshot('/other'),
    )
    expect(await openCompanySpaceHome()).toBe(false)
    expect(show).toHaveBeenCalledOnce()
    expect(showWorkspaceHome).not.toHaveBeenCalled()
  },
)
it.each(['saved', 'missing'] as const)(
  'allows a general project shortcut with %s settings',
  async (status) => {
    getSettings.mockResolvedValueOnce({
      ...snapshot('/company'),
      settings: { version: 1, name: 'Test', type: 'general' },
      status,
    })
    expect(await openCompanySpaceHome()).toBe(true)
    expect(show).not.toHaveBeenCalled()
    expect(showWorkspaceHome).toHaveBeenCalledExactlyOnceWith({ kind: 'local', path: '/company' })
  },
)
it.each(['menu', 'strip'])(
  'keeps same-company settings when an earlier %s home refresh finishes',
  async (entry) => {
    let release!: () => void
    getSettings.mockImplementationOnce(
      () =>
        new Promise<WorkspaceSettingsSnapshot>((resolve) => {
          release = () => resolve(snapshot('/company'))
        }),
    )
    const first = entry === 'menu' ? run('/company') : openCompanySpaceHome()
    await vi.waitFor(() => expect(getSettings).toHaveBeenCalledOnce())
    await run('/company', 'project.settings')
    release()
    if (entry === 'strip') expect(await first).toBe(false)
    else await first
    expect(show).not.toHaveBeenCalled()
    expect(showWorkspaceHome).toHaveBeenCalledExactlyOnceWith(
      { kind: 'local', path: '/company' },
      'user',
      'workspace',
    )
  },
)
it('refreshes settings before revealing the company home', async () => {
  expect(await openCompanySpaceHome()).toBe(true)
  expect(getSettings).toHaveBeenCalledBefore(vi.mocked(showWorkspaceHome))
  expect(showWorkspaceHome).toHaveBeenCalledWith({ kind: 'local', path: '/company' })
})
it('propagates a failed home identity check after refresh', async () => {
  vi.mocked(showWorkspaceHome).mockReturnValueOnce(false)
  expect(await openCompanySpaceHome()).toBe(false)
})
it.each(['unbound', 'failed'])('does not reveal an unavailable company (%s)', async (mode) => {
  const api = window.cclinkStudio.workspaceState
  if (mode === 'unbound')
    vi.mocked(api.getFixedSpaces).mockResolvedValue({ ...spaces, company: null })
  else
    vi.mocked(api.resolveFixedSpace).mockResolvedValue({
      success: false,
      workspacePath: null,
      error: 'offline',
    })
  expect(await openCompanySpaceHome()).toBe(false)
  expect(show).not.toHaveBeenCalled()
  expect(getSettings).not.toHaveBeenCalled()
  expect(showWorkspaceHome).not.toHaveBeenCalled()
})
it.each(['strip', 'menu'])('reports company IPC failures exactly once via %s', async (entry) => {
  vi.mocked(window.cclinkStudio.workspaceState.getFixedSpaces).mockRejectedValueOnce(
    Error('offline'),
  )
  if (entry === 'strip') expect(await openCompanySpaceHome()).toBe(false)
  else await run('/company')
  expect(show).toHaveBeenCalledExactlyOnceWith('Error: offline', 'error')
})
it('ignores a company failure overtaken by another intent', async () => {
  vi.mocked(window.cclinkStudio.workspaceState.getFixedSpaces).mockRejectedValueOnce(
    Error('offline'),
  )
  const pending = openCompanySpaceHome()
  beginWorkspaceRuntimeTransition()
  expect(await pending).toBe(false)
  expect(show).not.toHaveBeenCalled()
})
it('returns false when activation rejects', async () => {
  openRecentWorkspace.mockRejectedValueOnce(Error('superseded'))
  expect(await openCompanySpaceHome()).toBe(false)
  expect(showWorkspaceHome).not.toHaveBeenCalled()
})
it.each(['/company', '/personal'])('opens %s settings directly', async (path) => {
  await run(path, 'project.settings')
  expect(getSettings).not.toHaveBeenCalled()
  expect(showWorkspaceHome).toHaveBeenCalledExactlyOnceWith(
    { kind: 'local', path },
    'user',
    'workspace',
  )
})
it('keeps an active settings editor in place', async () => {
  await run('/settings')
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/settings' } })
  await run('/settings')
  expect(openSettingsWorkbench).toHaveBeenCalledTimes(1)
  expect(openRecentWorkspace).not.toHaveBeenCalled()
})
it('routes the hub, hosts and personal home through their own navigation', async () => {
  await run('/hub')
  await run('/hosts')
  await run('/personal')
  expect(openResearchBoard).toHaveBeenCalledOnce()
  expect(openHostsWorkbench).toHaveBeenCalledOnce()
  expect(showDefaultWorkspaceHome).toHaveBeenCalledWith({ kind: 'local', path: '/personal' })
})
