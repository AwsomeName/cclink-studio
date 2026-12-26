// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteStatus } from '@shared/remote-protocol'
import { WorkspaceSettingsForm } from './WorkspaceSettingsForm'

const mockState = vi.hoisted(() => ({
  workspace: {
    activeWorkspaceRef: { kind: 'local', path: '/work/demo' } as ReturnType<
      typeof localWorkspaceRef | typeof remoteWorkspaceRef
    >,
    settingsSnapshot: null as null | {
      workspacePath: string
      settings: { version: 1; name: string; type: 'general' | 'diary' | 'company' | 'electronics' }
      revision: string | null
      status: 'saved' | 'missing' | 'unavailable' | 'invalid'
    },
    generation: 1,
    remoteStatus: undefined as RemoteStatus | null | undefined,
    refreshSettings: vi.fn(async () => {}),
    refreshRemoteStatus: vi.fn(async () => {}),
  },
  fixedSpaces: {
    spaces: {
      personal: { workspacePath: '/spaces/personal' },
      company: { workspacePath: '/spaces/company' },
    },
  },
  git: {
    remoteRef: null as unknown,
    snapshot: null as unknown,
    loading: false,
    error: null as string | null,
    remoteFailure: null as string | null,
    refresh: vi.fn(async () => {}),
    openOperationDialog: vi.fn(),
  },
  showWorkspaceHome: vi.fn(),
  toastShow: vi.fn(),
  runProjectCommand: vi.fn(async () => {}),
  terminalReason: null as string | null,
}))

vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: Object.assign(
    (sel: (s: typeof mockState.workspace) => unknown) => sel(mockState.workspace),
    { getState: () => mockState.workspace },
  ),
}))

vi.mock('./fixed-spaces-store', () => ({
  useFixedSpacesStore: (sel: (s: typeof mockState.fixedSpaces) => unknown) =>
    sel(mockState.fixedSpaces),
}))

vi.mock('../../stores/git-store', () => ({
  useGitStore: Object.assign(
    (sel: (s: typeof mockState.git) => unknown) => sel(mockState.git),
    { getState: () => mockState.git },
  ),
}))

vi.mock('../../components/common/Toast', () => ({
  useToastStore: { getState: () => ({ show: mockState.toastShow }) },
}))

vi.mock('./workspace-home-navigation', () => ({
  showWorkspaceHome: mockState.showWorkspaceHome,
}))

vi.mock('./project-tools', () => ({
  runProjectCommand: mockState.runProjectCommand,
  useTerminalReason: () => mockState.terminalReason,
}))

vi.mock('../personal-app/ProjectAppControls', () => ({
  ProjectAppControls: () => <div data-testid="project-app-controls">项目应用占位</div>,
}))

vi.mock('../project-sync/ProjectSyncCard', () => ({
  useProjectSyncPath: () =>
    mockState.workspace.activeWorkspaceRef.kind === 'local'
      ? mockState.workspace.activeWorkspaceRef.path
      : null,
}))

vi.mock('../project-sync/ProjectSyncSettings', () => ({
  ProjectSyncSettings: ({ path }: { path: string | null }) => (
    <div data-testid="project-sync-settings">sync:{path ?? 'none'}</div>
  ),
}))

vi.mock('../reminders/ReminderPanel', () => ({
  ReminderPanel: ({ project, collapsible }: { project?: string; collapsible?: boolean }) => (
    <div data-testid="reminder-panel">
      reminders:{project}:{String(Boolean(collapsible))}
    </div>
  ),
}))

vi.mock('../techdaily/TechDailySettingsSection', () => ({
  TechDailySettingsSection: () => <div data-testid="techdaily-settings">科技日报</div>,
}))

vi.mock('./personal-diary-navigation', () => ({
  useDiaryNavigation: { getState: () => ({ setPage: vi.fn() }) },
}))

describe('WorkspaceSettingsForm', () => {
  let node: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const saveSettings = vi.fn(async () => {})

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      workspaceState: { saveSettings },
      fs: { revealPath: vi.fn(async () => {}) },
      scheduledTasks: { list: vi.fn(async () => ({ success: true, tasks: [] })) },
    }
    node = document.createElement('div')
    root = createRoot(node)
    saveSettings.mockReset().mockResolvedValue(undefined)
    mockState.showWorkspaceHome.mockReset()
    mockState.toastShow.mockReset()
    mockState.workspace.refreshSettings.mockReset().mockResolvedValue(undefined)
    mockState.workspace.refreshRemoteStatus.mockReset().mockResolvedValue(undefined)
    mockState.git.openOperationDialog.mockReset()
    mockState.runProjectCommand.mockReset().mockResolvedValue(undefined)
    mockState.terminalReason = null
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  })

  it('renders read-only project info and capability boundaries for CodexHost remote projects', async () => {
    const ref = remoteWorkspaceRef(
      {
        endpointId: 'host-1',
        workspaceId: 'ws-1',
        path: '/Users/apple/Desktop/cclink-dev/cclink-studio',
        label: 'cclink-studio',
        endpointName: '副Mac-Pro',
      },
      'codexhost',
    )
    mockState.workspace.activeWorkspaceRef = ref
    mockState.workspace.remoteStatus = {
      ref,
      state: 'online',
      compatibility: 'compatible',
      workspacePath: ref.path,
      capabilities: {
        git: { read: true },
        file: { tree: true, read: true, write: false, create: false, rename: false, delete: false },
        shell: { pty: false },
        agent: { session: true, stream: true },
      },
    }
    mockState.terminalReason = 'CodexHost 暂不支持远程终端'
    mockState.git.remoteRef = ref
    mockState.git.snapshot = {
      availability: 'available',
      branch: 'main',
      headOid: '4a771b8abcdef',
      changeCount: 12,
      stagedCount: 0,
      unstagedCount: 10,
      untrackedCount: 2,
      conflictedCount: 0,
      upstream: 'origin/main',
      ahead: 3,
      behind: 0,
    }

    await act(async () => root.render(<WorkspaceSettingsForm />))

    expect(node.textContent).toContain('项目信息 · cclink-studio')
    expect(node.textContent).toContain('CodexHost 远程')
    expect(node.textContent).toContain('当前能力边界')
    expect(node.textContent).toContain('远程只读')
    expect(node.textContent).not.toContain('打开 Git 同步')
    expect(node.querySelector('[data-testid="project-sync-settings"]')).toBeNull()

    const changesBtn = Array.from(node.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('查看变更 (12)'),
    )!
    await act(async () => changesBtn.click())
    expect(mockState.git.openOperationDialog).toHaveBeenCalledWith('changes')
  })

  it('shows writable file and remote terminal capabilities for CCLink remote projects', async () => {
    const ref = remoteWorkspaceRef(
      {
        endpointId: 'ep-1',
        workspaceId: 'ws-2',
        path: '/srv/hardware-lab',
        label: 'hardware-lab',
        endpointName: 'Mac Studio',
      },
      'cclink',
    )
    mockState.workspace.activeWorkspaceRef = ref
    mockState.workspace.remoteStatus = {
      ref,
      state: 'online',
      compatibility: 'compatible',
      workspacePath: ref.path,
      capabilities: {
        file: { tree: true, read: true, write: true, create: true, rename: true, delete: true },
        shell: { pty: true },
        agent: { session: true, stream: true },
      },
    }
    mockState.git.remoteRef = null
    mockState.git.snapshot = null

    await act(async () => root.render(<WorkspaceSettingsForm />))

    expect(node.textContent).toContain('CCLink 托管远程')
    expect(node.textContent).toContain('有界读写')
    expect(node.textContent).toContain('远程终端可用')

    const termBtn = Array.from(node.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('打开远程终端'),
    )!
    await act(async () => termBtn.click())
    expect(mockState.runProjectCommand).toHaveBeenCalledWith('terminal.newTab')
  })

  it('orders basic info before sync and project app, and saves in place without navigating home', async () => {
    mockState.workspace.activeWorkspaceRef = localWorkspaceRef('/work/demo')
    mockState.workspace.settingsSnapshot = {
      workspacePath: '/work/demo',
      settings: { version: 1, name: 'Demo', type: 'general' },
      revision: 'rev-1',
      status: 'saved',
    }

    await act(async () => root.render(<WorkspaceSettingsForm />))

    const html = node.innerHTML
    expect(html.indexOf('项目基本信息')).toBeLessThan(html.indexOf('project-sync-settings'))
    expect(html.indexOf('project-sync-settings')).toBeLessThan(
      html.indexOf('project-app-controls'),
    )
    expect(node.textContent).toContain('reminders:/work/demo:true')

    const saveBtn = Array.from(node.querySelectorAll('button')).find(
      (b) => b.textContent === '保存项目设置',
    )!
    await act(async () => saveBtn.click())
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(mockState.showWorkspaceHome).not.toHaveBeenCalled()
    expect(mockState.toastShow).toHaveBeenCalled()
  })

  it('locks project type selector for fixed company workspace and omits redundant personal sync link', async () => {
    mockState.workspace.activeWorkspaceRef = localWorkspaceRef('/spaces/company')
    mockState.workspace.settingsSnapshot = {
      workspacePath: '/spaces/company',
      settings: { version: 1, name: '我的公司', type: 'company' },
      revision: 'rev-2',
      status: 'saved',
    }

    await act(async () => root.render(<WorkspaceSettingsForm />))
    const select = node.querySelector<HTMLSelectElement>('select[aria-label="项目类型"]')!
    expect(select.disabled).toBe(true)

    mockState.workspace.activeWorkspaceRef = localWorkspaceRef('/spaces/personal')
    mockState.workspace.settingsSnapshot = {
      workspacePath: '/spaces/personal',
      settings: { version: 1, name: '我的空间', type: 'diary' },
      revision: 'rev-3',
      status: 'saved',
    }
    await act(async () => root.render(<WorkspaceSettingsForm />))
    expect(node.textContent).not.toContain('同步设置 ›')
    expect(node.textContent).toContain('科技日报')
  })
})
