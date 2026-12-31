import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import type { SaveWorkspaceSettings, WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import { restoreOpenProjects, useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { flushPendingWorkspaceStateWrites } from '../../utils/workspace-state'
import {
  createProjectContextCommands,
  projectMenuContributions,
} from '../context-actions/domains/project-context-actions'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { remoteProjectName, renameLocalProject, renameRemoteProject } from './project-name'

const remote = remoteWorkspaceRef(
  { endpointId: 'machine', workspaceId: '/srv/app', path: '/srv/app' },
  'codexhost',
)
const key = workspaceRefKey(remote)!
let disk: WorkspaceSettingsSnapshot
const getSettings = vi.fn(async () => disk)
const saveSettings = vi.fn(async (input: SaveWorkspaceSettings) => {
  disk = { ...disk, settings: input.settings, revision: 'next', status: 'saved' }
  return disk
})
const setSection = vi.fn(async () => {})
const get = vi.fn()

beforeEach(() => {
  disk = {
    workspacePath: '/work/app',
    settings: {
      version: 1,
      name: 'app',
      type: 'diary',
      diary: { directory: '日记', timezone: 'Asia/Shanghai', taskIds: [] },
    },
    revision: 'first',
    status: 'saved',
  }
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState())
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState())
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        getSettings,
        saveSettings,
        setSection,
        get,
        resolveLocalWorkspace: async (path: string) => ({ valid: true, workspacePath: path }),
      },
    },
  })
})
afterEach(async () => {
  await flushPendingWorkspaceStateWrites()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

it('renames a background local project through its settings and keeps every other field', async () => {
  const before = structuredClone(disk.settings)
  await renameLocalProject('/work/app', '  生信研究 ')
  expect(saveSettings).toHaveBeenCalledExactlyOnceWith({
    workspacePath: '/work/app',
    revision: 'first',
    settings: { ...before, name: '生信研究' },
  })
  expect(useOpenProjectsStore.getState().projectNamesRevision).toBe(1)
  expect(useWorkspaceStore.getState().settingsSnapshot).toBeNull()
})

it('refreshes the visible name of the active local project', async () => {
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/work/app' } })
  await renameLocalProject('/work/app', '新名称')
  expect(useWorkspaceStore.getState().settingsSnapshot?.settings.name).toBe('新名称')
})

it.each(['', '   ', '名'.repeat(81), 'a\nb'])('rejects an invalid name %j', async (name) => {
  useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [remote] })
  await expect(renameLocalProject('/work/app', name)).rejects.toThrow('1 到 80')
  expect(() => renameRemoteProject(key, name)).toThrow('1 到 80')
  expect(saveSettings).not.toHaveBeenCalled()
})

it('does not overwrite unreadable settings or report a failed save as success', async () => {
  disk = { ...disk, status: 'invalid', error: '配置损坏' }
  await expect(renameLocalProject('/work/app', 'x')).rejects.toThrow('配置损坏')
  expect(saveSettings).not.toHaveBeenCalled()
  disk = { ...disk, status: 'saved' }
  saveSettings.mockResolvedValueOnce({ ...disk, status: 'unavailable', error: '只读' })
  await expect(renameLocalProject('/work/app', 'x')).rejects.toThrow('只读')
  expect(useOpenProjectsStore.getState().projectNamesRevision).toBe(0)
})

it('keeps a remote name across close, reopen and restart without touching the ref', async () => {
  const store = useOpenProjectsStore.getState()
  store.addRemoteProject(remote)
  const refs = useOpenProjectsStore.getState().openRemoteWorkspaceRefs
  renameRemoteProject(key, '线上服务')
  // Connection watchers compare this list by identity.
  expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toBe(refs)
  store.removeRemoteProject(remote)
  store.addRemoteProject({ ...remote, label: '远端返回的名称' })
  await flushPendingWorkspaceStateWrites()
  const strip = (setSection.mock.lastCall as unknown[])[2]
  useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState())
  get.mockResolvedValue({ sections: { projectStrip: strip } })
  await restoreOpenProjects(null)
  const { remoteProjectNames } = useOpenProjectsStore.getState()
  expect(remoteProjectName(remote, remoteProjectNames)).toBe('线上服务')
})

it('clears a custom remote name when the original is restored, and follows a confirmed id', () => {
  const store = useOpenProjectsStore.getState()
  store.addRemoteProject(remote)
  renameRemoteProject(key, '线上服务')
  const confirmed = { ...remote, workspaceId: 'canonical' }
  store.replaceRemoteProject(remote, confirmed)
  const next = workspaceRefKey(confirmed)!
  expect(useOpenProjectsStore.getState().remoteProjectNames).toEqual({ [next]: '线上服务' })
  renameRemoteProject(next, 'app')
  expect(useOpenProjectsStore.getState().remoteProjectNames).toEqual({})
  expect(() => renameRemoteProject('codexhost://gone/x', 'x')).toThrow('已关闭')
})

it('offers rename for local and remote tabs, prefilled, but not for fixed spaces', () => {
  const command = createProjectContextCommands().find((item) => item.id === 'project.rename')!
  const item = projectMenuContributions.find((entry) => entry.id === 'project.rename')!
  const project = (path: string) => ({
    source: 'context-menu' as const,
    target: { kind: 'project' as const, workspaceKey: path, path, name: '显示名' },
  })
  useFixedSpacesStore.setState({
    spaces: {
      version: 1,
      legacyDefaultPath: '',
      personal: { projectId: 'p', workspacePath: '/me' },
    } as never,
  })
  expect(item.targetKinds).toEqual(['project', 'remote-workspace'])
  expect(item.inlineInput!.initialValue(project('/work/app'))).toBe('显示名')
  expect(command.visible!(project('/work/app'))).toBe(true)
  expect(command.visible!(project('/me'))).toBe(false)
  useFixedSpacesStore.setState({ spaces: null })
})
