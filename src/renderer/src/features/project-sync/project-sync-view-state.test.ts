import { afterEach, expect, it, vi } from 'vitest'
import { PROJECT_SYNC_SECTION } from '@shared/git'
import {
  isProjectSyncPaused,
  loadProjectSync,
  loadProjectSyncPreview,
  projectSyncLabel,
  runProjectSync,
  stopProjectSync,
  openProjectSyncSettings,
  useProjectSyncFocus,
  PROJECT_SYNC_CHOICE_SECTION,
  verifyProjectLocation,
} from './project-sync-view-state'

vi.mock('../workspace-open/project-tools', () => ({ currentLocalRoot: () => '/demo' }))
vi.mock('../../stores/tab-store', () => ({ useTabStore: { getState: () => ({ tabs: [] }) } }))
vi.mock('../../stores/fs-store', () => ({ useFsStore: {} }))
const target = { ref: { kind: 'local' as const, path: '/demo' }, generation: 7 }
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: {
    getState: () => ({ activeWorkspaceRef: target.ref, generation: target.generation }),
  },
  isWorkspaceTargetCurrent: (value: typeof target) => value.generation === target.generation,
}))
vi.mock('../workspace-open/workspace-home-navigation', () => ({
  showWorkspaceHome: vi.fn(() => true),
}))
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
  const ready = { ...snapshot, pendingRemoteUrl: undefined }
  expect(projectSyncLabel({ loaded: true, snapshot: ready })).toContain('已同步 ·')
  expect(projectSyncLabel({ loaded: true, snapshot: { ...ready, checkedAt: '' } })).toBe(
    '尚未完成首次同步',
  )
  expect(
    projectSyncLabel({ loaded: true, pending: true, snapshot: { ...ready, checkedAt: '' } }),
  ).toBe('尚未完成首次同步')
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

it('locks the original path through stop and defer, then releases it on all outcomes', async () => {
  const path = target.ref.path
  const remoteUrl = 'https://github.com/example/current.git'
  const transfer = vi.fn()
  const setSection = vi.fn()
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        get: async () => ({ sections: { [PROJECT_SYNC_SECTION]: { remoteUrl } } }),
        setSection,
      },
      git: { transfer },
    },
  })
  await loadProjectSync(path)
  await stopProjectSync({ ...target, generation: 6 }, remoteUrl)
  await stopProjectSync(target, remoteUrl + 'x')
  expect(transfer).not.toHaveBeenCalled()
  transfer
    .mockRejectedValueOnce(Error('中断'))
    .mockResolvedValueOnce({ success: false, error: { message: '拒绝' } })
  await expect(stopProjectSync(target, remoteUrl)).rejects.toThrow('中断')
  await expect(stopProjectSync(target, remoteUrl)).rejects.toThrow('拒绝')
  expect(setSection).not.toHaveBeenCalled()
  transfer.mockResolvedValue({ success: true, snapshot: { remoteUrl } })
  let finish!: () => void
  setSection.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ success: true })
      }),
  )
  const pending = stopProjectSync(target, remoteUrl)
  await stopProjectSync(target, remoteUrl)
  expect(await runProjectSync(path, true, { url: remoteUrl })).toBe(false)
  expect(transfer).toHaveBeenCalledTimes(3)
  expect(transfer).toHaveBeenLastCalledWith({
    action: 'project-sync',
    workspacePath: path,
    stop: true,
  })
  expect(setSection).toHaveBeenCalledExactlyOnceWith(path, PROJECT_SYNC_CHOICE_SECTION, {
    choice: 'none',
    decidedAt: expect.any(String),
  })
  finish()
  await pending
  expect(await runProjectSync(path, true)).toBe(false)
  expect(await runProjectSync(path, true, { url: remoteUrl })).toBe(true)
})

it('increments the same generation request only for matching project links', () => {
  const start = useProjectSyncFocus.getState().request
  openProjectSyncSettings('/different')
  openProjectSyncSettings({ kind: 'local', path: '/different' })
  expect(useProjectSyncFocus.getState().request).toBe(start)
  openProjectSyncSettings(target.ref.path)
  openProjectSyncSettings(target.ref)
  expect(useProjectSyncFocus.getState()).toMatchObject({ generation: 7, request: start + 2 })
})

it('does not clear or defer a replacement repository read before stop returns', async () => {
  const path = target.ref.path
  let remoteUrl = 'https://github.com/example/before.git'
  let finish!: () => void
  const transfer = vi.fn().mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ success: true })
      }),
  )
  const setSection = vi.fn()
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        get: async () => ({ sections: { [PROJECT_SYNC_SECTION]: { remoteUrl } } }),
        setSection,
      },
      git: { transfer },
    },
  })
  await loadProjectSync(path)
  const pending = stopProjectSync(target, remoteUrl)
  remoteUrl = 'https://github.com/example/replacement.git'
  await loadProjectSync(path)
  finish()
  await pending
  expect(setSection).not.toHaveBeenCalled()
  transfer.mockResolvedValueOnce({ success: true, snapshot: { remoteUrl } })
  expect(await runProjectSync(path, true)).toBe(true)
})

it.each([
  { snapshot: { pendingRemoteUrl: 'https://github.com/example/new.git' } },
  { snapshot: { pendingDeletions: ['old.txt'] } },
  { snapshot: { conflictFiles: [{ path: 'a.txt' }] } },
  { snapshot: {}, originIssue: { kind: 'removed', message: '地址已移除' } },
])(
  'rechecks blockers before stopping even at the same address and generation: %j',
  async ({ snapshot, originIssue }) => {
    const remoteUrl = 'https://github.com/example/same.git'
    const path = target.ref.path
    const transfer = vi.fn().mockResolvedValue({ success: true })
    const setSection = vi.fn()
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          get: async () => ({ sections: { [PROJECT_SYNC_SECTION]: { remoteUrl, ...snapshot } } }),
          setSection,
        },
        git: { transfer, previewProjectSync: async () => ({ workspacePath: path, originIssue }) },
      },
    })
    await loadProjectSync(path)
    await loadProjectSyncPreview(path)
    expect(await stopProjectSync(target, remoteUrl)).toBeNull()
    expect(transfer).not.toHaveBeenCalled()
    expect(setSection).not.toHaveBeenCalled()
  },
)

it('does not copy a stale address or replace a more recent origin warning', async () => {
  const path = '/demo'
  const remoteUrl = 'https://github.com/example/check.git'
  let resolve!: (value: object) => void
  const previewProjectSync = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    .mockResolvedValueOnce({
      workspacePath: path,
      originIssue: { kind: 'removed', message: '已移除' },
    })
  const transfer = vi.fn()
  vi.stubGlobal('window', {
    cclinkStudio: {
      workspaceState: {
        get: async () => ({ sections: { [PROJECT_SYNC_SECTION]: { remoteUrl } } }),
      },
      git: { previewProjectSync, transfer },
    },
  })
  const verifying = verifyProjectLocation(path, remoteUrl)
  await vi.waitFor(() => expect(previewProjectSync).toHaveBeenCalledOnce())
  await loadProjectSyncPreview(path)
  resolve({ workspacePath: path, gitManaged: false })
  expect(await verifying).toBe(false)
  expect(stopProjectSync(target, remoteUrl)).toBeNull()
  expect(transfer).not.toHaveBeenCalled()
})
