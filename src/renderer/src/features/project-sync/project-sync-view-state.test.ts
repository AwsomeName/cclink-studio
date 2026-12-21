import { afterEach, expect, it, vi } from 'vitest'
import { PROJECT_SYNC_SECTION } from '@shared/git'
import {
  isProjectSyncPaused,
  loadProjectSync,
  projectSyncLabel,
  runProjectSync,
  verifyProjectLocation,
} from './project-sync-view-state'

vi.mock('../workspace-open/project-tools', () => ({ currentLocalRoot: () => '/demo' }))
vi.mock('../../stores/tab-store', () => ({ useTabStore: { getState: () => ({ tabs: [] }) } }))
vi.mock('../../stores/fs-store', () => ({ useFsStore: {} }))
vi.mock('../../stores/workspace-store', () => ({ useWorkspaceStore: {} }))
vi.mock('../workspace-open/workspace-home-navigation', () => ({ showWorkspaceHome: vi.fn() }))
vi.mock('./git-remote-updates', () => ({ loadGitSyncPrefs: vi.fn(), useGitRemoteState: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('pauses project shortcuts, old address copying and automatic retries while a switch is pending', async () => {
  const path = '/demo',
    remoteUrl = 'https://github.com/example/old.git',
    pendingRemoteUrl = 'https://github.com/example/new.git'
  const snapshot = {
    workspacePath: path,
    remoteUrl,
    pendingRemoteUrl,
    branch: 'main',
    head: 'a',
    target: 'a',
    checkedAt: '2026-12-21T08:00:00Z',
    changes: '',
    localChanges: '',
    diverged: false,
  }
  const state = { loaded: true, snapshot }
  expect(isProjectSyncPaused(state)).toBe(true)
  expect(projectSyncLabel(state)).toContain('暂停')
  const transfer = vi.fn(async () => ({
    success: true,
    snapshot: { ...snapshot, remoteUrl: pendingRemoteUrl, pendingRemoteUrl: undefined },
  }))
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: { get: async () => ({ sections: { [PROJECT_SYNC_SECTION]: snapshot } }) },
      git: {
        previewProjectSync: async () => ({ workspacePath: path, gitManaged: false }),
        transfer,
      },
    },
  })
  await loadProjectSync(path)
  expect(await verifyProjectLocation(path, remoteUrl)).toBe(false)
  expect(await runProjectSync(path, false, { trigger: 'hourly' })).toBe(false)
  expect(await runProjectSync(path, true, { url: remoteUrl })).toBe(false)
  expect(transfer).not.toHaveBeenCalled()
  expect(await runProjectSync(path, true, { url: pendingRemoteUrl })).toBe(true)
  expect(transfer).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ url: pendingRemoteUrl, trigger: 'manual' }),
  )
})
