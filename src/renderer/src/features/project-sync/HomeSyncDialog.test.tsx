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
  syncPath: null as string | null | undefined,
  settingsSnapshot: null as null | { workspacePath: string; settings: { type: string } },
  projectSync: {
    loaded: true,
    busy: false,
    error: null as string | null,
    snapshot: null as null | {
      remoteUrl?: string
      pendingRemoteUrl?: string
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
    syncPath: mocks.syncPath === undefined ? mocks.root : mocks.syncPath,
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
        settingsSnapshot: mocks.settingsSnapshot,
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

vi.mock('../workspace-open/workspace-home-navigation', () => ({}))
vi.mock('../workspace-open/open-diary-sync', () => ({}))
vi.mock('../../stores/tab-store', () => ({}))
vi.mock('../../stores/fs-store', () => ({}))
vi.mock('./project-sync-view-state', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./project-sync-view-state')>()),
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
    mocks.syncPath = undefined
    mocks.settingsSnapshot = null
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
    mocks.settingsSnapshot = { workspacePath: mocks.root, settings: { type: 'general' } }
    mocks.projectSync.snapshot = { remoteUrl: 'https://github.com/u/r.git' }
    const render = () => act(async () => root.render(<HomeSyncDialog close={vi.fn()} />))
    await render()
    expect(node.textContent).toContain('同步设置与记录')
    expect(node.textContent).toContain('立即同步')
    mocks.syncPath = null
    mocks.settingsSnapshot = { workspacePath: mocks.root, settings: { type: 'diary' } }
    await render()
    expect(node.textContent).not.toContain('同步设置与记录')
    expect(node.textContent).not.toContain('立即同步')
    expect(node.textContent).toContain('打开项目终端')
  })

  it('waits for matching workspace settings instead of treating a stale diary snapshot as ready', async () => {
    mocks.root = '/work/next-project'
    mocks.ref = localWorkspaceRef(mocks.root)
    mocks.syncPath = null
    mocks.settingsSnapshot = { workspacePath: '/work/old-diary', settings: { type: 'diary' } }
    const render = () => act(async () => root.render(<HomeSyncDialog close={vi.fn()} />))
    await render()
    expect(node.textContent).toContain('正在读取项目设置…')
    expect(node.textContent).not.toContain('打开项目终端')
    mocks.settingsSnapshot = { workspacePath: mocks.root, settings: { type: 'general' } }
    await render()
    expect(node.textContent).not.toContain('正在读取项目设置…')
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

  it.each([
    [{ pendingRemoteUrl: 'other', conflict: 'a' }, null, '核对同步位置'],
    [{ pendingDeletions: ['a'] }, { originIssue: '地址变化' }, '核对同步位置'],
    [{ pendingDeletions: ['a'], conflict: 'a' }, null, '去确认删除'],
    [{ conflictFiles: [{ path: 'a' }] }, null, '去处理冲突'],
  ] satisfies [
    NonNullable<typeof mocks.projectSync.snapshot>,
    typeof mocks.projectSync.preview,
    string,
  ][])(
    'routes a blocked sync to the same section even with an error (%j)',
    async (snapshot, preview, label) => {
      mocks.root = '/work/problem'
      mocks.ref = localWorkspaceRef(mocks.root)
      mocks.projectSync = {
        loaded: true,
        busy: false,
        error: '操作已暂停',
        snapshot: { remoteUrl: 'repo', ...snapshot },
        preview,
      }
      const close = vi.fn()
      await act(async () => root.render(<HomeSyncDialog close={close} />))
      expect(node.textContent).not.toContain('立即同步')
      const button = Array.from(node.querySelectorAll('button')).find(
        (b) => b.textContent === label,
      )!
      await act(async () => button.click())
      expect(close).toHaveBeenCalledTimes(1)
      expect(mocks.openProjectSyncSettings).toHaveBeenCalledWith(mocks.root)
    },
  )
})
