// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { HomeSyncDialog } from './HomeSyncDialog'

const mocks = vi.hoisted(() => ({
  root: null as string | null,
  ref: { kind: 'local', path: '/work/demo' } as ReturnType<
    typeof localWorkspaceRef | typeof remoteWorkspaceRef
  >,
  generation: 1,
  diary: false,
  projectSync: {
    loaded: true,
    busy: false,
    error: null as string | null,
    snapshot: null as null | {
      remoteUrl?: string
      conflict?: string
      conflictFiles?: Array<{ path: string }>
      pendingDeletions?: string[]
    },
    preview: null as null | { originIssue?: string },
  },
  openProjectSyncSettings: vi.fn(),
}))

vi.mock('./GitAccess', () => ({
  GitAccess: () => <div data-testid="git-access">remote git access</div>,
}))

vi.mock('./use-project-tools', () => ({
  useProjectTools: () => ({
    target: { ref: mocks.ref, generation: mocks.generation },
    root: mocks.root,
    syncPath: mocks.diary ? null : mocks.root,
    unsaved: false,
    pending: false,
    refresh: vi.fn(async () => {}),
  }),
}))

vi.mock('../workspace-open/project-tools', () => ({
  currentLocalRoot: () => mocks.root,
  runProjectCommand: vi.fn(),
}))

vi.mock('../../stores/git-store', () => ({
  useGitStore: Object.assign(
    (sel: (s: unknown) => unknown) =>
      sel({
        workspacePath: mocks.root,
        snapshot: { availability: 'available', revision: 'r1', branch: 'main', changeCount: 0 },
        loading: false,
        error: null,
        operation: null,
      }),
    {
      getState: () => ({
        workspacePath: mocks.root,
        snapshot: { availability: 'available', revision: 'r1', branch: 'main', changeCount: 0 },
        operation: null,
        error: null,
        refresh: vi.fn(async () => {}),
        openOperationDialog: vi.fn(),
      }),
    },
  ),
}))

vi.mock('../../stores/workspace-store', () => ({
  isWorkspaceTargetCurrent: () => true,
  useWorkspaceStore: Object.assign(
    (sel: (s: unknown) => unknown) =>
      sel({
        settingsSnapshot: mocks.diary ? { settings: { type: 'diary' } } : null,
        generation: mocks.generation,
      }),
    { getState: () => ({ generation: mocks.generation }) },
  ),
}))

vi.mock('../../stores/git-backup-store', () => ({
  useGitBackupStore: (sel: (s: unknown) => unknown) => sel({ accountStatus: null }),
}))

vi.mock('../../stores/app-page-store', () => ({
  useAppPageStore: { getState: () => ({ openSettings: vi.fn() }) },
}))

vi.mock('../personal-app/ProjectAppControls', () => ({
  projectRequest: vi.fn(),
}))

vi.mock('./git-remote-updates', () => ({
  checkRemoteUpdates: vi.fn(async () => {}),
  pullBlockedReason: () => null,
  pullReviewed: vi.fn(async () => true),
  useGitRemoteState: () => ({ checking: false, check: null, error: null }),
}))

vi.mock('./project-sync-view-state', () => ({
  isProjectSyncPaused: (state: typeof mocks.projectSync) =>
    Boolean(state.snapshot?.conflict || state.snapshot?.pendingDeletions?.length),
  openProjectSyncSettings: mocks.openProjectSyncSettings,
  projectSyncLabel: () => '同步已暂停',
  runProjectSync: vi.fn(async () => true),
  useProjectSync: (path: string | null) => (path ? mocks.projectSync : { loaded: false }),
  loadProjectSyncPreview: vi.fn(async () => {}),
}))

describe('HomeSyncDialog', () => {
  let node: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    node = document.createElement('div')
    root = createRoot(node)
    mocks.diary = false
    mocks.openProjectSyncSettings.mockReset()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  it('hides the sync settings footer button for remote workspaces', async () => {
    mocks.root = null
    mocks.ref = remoteWorkspaceRef(
      { endpointId: 'h1', workspaceId: 'w1', path: '/remote/repo' },
      'codexhost',
    )
    await act(async () => root.render(<HomeSyncDialog close={vi.fn()} />))
    expect(node.querySelector('[data-testid="git-access"]')).not.toBeNull()
    expect(node.textContent).not.toContain('同步设置与记录')
  })

  it('keeps manual Git without stale project sync actions after switching to diary mode', async () => {
    mocks.root = '/work/demo'
    mocks.ref = localWorkspaceRef(mocks.root)
    mocks.projectSync.snapshot = { remoteUrl: 'https://github.com/u/r.git' }
    const render = () => act(async () => root.render(<HomeSyncDialog close={vi.fn()} />))
    await render()
    expect(node.textContent).toContain('同步设置与记录')
    expect(node.textContent).toContain('立即同步')
    mocks.diary = true
    await render()
    expect(node.textContent).not.toContain('同步设置与记录')
    expect(node.textContent).not.toContain('立即同步')
    expect(node.textContent).toContain('打开项目终端')
  })

  it('provides a direct conflict action button jumping to project sync settings when paused', async () => {
    const close = vi.fn()
    mocks.root = '/work/company'
    mocks.ref = localWorkspaceRef('/work/company')
    mocks.projectSync = {
      loaded: true,
      busy: false,
      error: null,
      snapshot: {
        remoteUrl: 'https://github.com/u/r.git',
        conflict: 'README.md',
      },
      preview: null,
    }
    await act(async () => root.render(<HomeSyncDialog close={close} />))
    const btn = Array.from(node.querySelectorAll('button')).find(
      (b) => b.textContent === '去处理冲突',
    )
    expect(btn).toBeDefined()
    await act(async () => btn!.click())
    expect(close).toHaveBeenCalledTimes(1)
    expect(mocks.openProjectSyncSettings).toHaveBeenCalledWith('/work/company')
  })
})
