// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import type { SaveWorkspaceSettings, WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import type { RemoteStatus } from '@shared/remote-protocol'
import { WorkspaceSettingsForm } from './WorkspaceSettingsForm'
import { useRemoteWorkspaceStatus } from './use-remote-workspace-status'

const mockState = vi.hoisted(() => ({
  workspace: {
    activeWorkspaceRef: { kind: 'local', path: '/work/demo' } as ReturnType<
      typeof localWorkspaceRef | typeof remoteWorkspaceRef
    >,
    settingsSnapshot: null as WorkspaceSettingsSnapshot | null,
    generation: 1,
    committing: false,
    remoteStatus: undefined as RemoteStatus | null | undefined,
    refreshSettings: vi.fn(async () => {}),
    refreshRemoteStatus: vi.fn(async () => {}),
  },
  fixedSpaces: {
    spaces: {
      hosts: { workspacePath: '/spaces/hosts' },
      hub: { workspacePath: '/spaces/hub' },
      settings: { workspacePath: '/spaces/settings' },
      personal: { workspacePath: '/spaces/personal' },
      company: { workspacePath: '/spaces/company' },
    },
  },
  git: {
    workspacePath: null as string | null,
    remoteRef: null as unknown,
    snapshot: null as unknown,
    loading: false,
    error: null as string | null,
    remoteFailure: null as string | null,
    refresh: vi.fn(async () => {}),
    openOperationDialog: vi.fn(),
  },
  setPage: vi.fn(),
  showWorkspaceHome: vi.fn(),
  toastShow: vi.fn(),
  runProjectCommand: vi.fn(async () => {}),
  terminalReason: null as string | null,
}))

vi.mock('../../stores/cclink-store', () => ({
  useCclinkStore: (select: (state: unknown) => unknown) => select({}),
}))
vi.mock('../codexhost-workspace/codexhost-session-store', () => ({
  useCodexHostSessionStore: (select: (state: unknown) => unknown) => select({ links: {} }),
}))

vi.mock('../../stores/workspace-store', () => ({
  isWorkspaceTargetCurrent: ({ ref, generation }: { ref: unknown; generation: number }) =>
    mockState.workspace.activeWorkspaceRef === ref && mockState.workspace.generation === generation,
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
  useGitStore: Object.assign((sel: (s: typeof mockState.git) => unknown) => sel(mockState.git), {
    getState: () => mockState.git,
  }),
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
  useDiaryNavigation: { getState: () => ({ setPage: mockState.setPage }) },
}))

describe('WorkspaceSettingsForm', () => {
  let node: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const saveSettings = vi.fn(async (input: SaveWorkspaceSettings) => {
    const saved = { ...input, revision: 'saved-rev', status: 'saved' as const }
    mockState.workspace.settingsSnapshot = saved
    return saved
  })
  const revealPath = vi.fn(async () => {})
  const render = () => act(async () => root.render(<WorkspaceSettingsForm />))
  const button = (label: string) =>
    Array.from(node.querySelectorAll('button')).find((b) => b.textContent === label)!
  const local = (path = '/demo') => {
    mockState.workspace.activeWorkspaceRef = localWorkspaceRef(path)
    mockState.workspace.settingsSnapshot = {
      workspacePath: path,
      revision: 'original',
      status: 'saved',
      settings: { name: 'Demo', type: 'general', version: 1 },
    }
  }
  const selectType = async (type: string) => {
    const select = node.querySelector('select')!
    await act(async () => {
      select.value = type
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
  }

  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      workspaceState: { saveSettings },
      fs: { revealPath },
      scheduledTasks: { list: vi.fn(async () => ({ success: true, tasks: [] })) },
    }
    node = document.createElement('div')
    root = createRoot(node)
    saveSettings.mockReset()
    mockState.workspace.generation = 1
    mockState.workspace.committing = false
    mockState.setPage.mockReset()
    revealPath.mockReset()
    Object.assign(mockState.git, {
      loading: false,
      error: null,
      remoteFailure: null,
      remoteRef: null,
      snapshot: null,
    })
    mockState.git.refresh.mockReset()
    mockState.git.workspacePath = null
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

  it('only probes once after workspace commit, even with a mounted information page', async () => {
    function Workbench() {
      useRemoteWorkspaceStatus()
      return <WorkspaceSettingsForm />
    }
    mockState.workspace.activeWorkspaceRef = remoteWorkspaceRef(
      { endpointId: 'host', workspaceId: 'w', path: '/a' },
      'codexhost',
    )
    mockState.workspace.remoteStatus = undefined
    mockState.workspace.committing = true
    await act(async () => root.render(<Workbench />))
    expect(mockState.workspace.refreshRemoteStatus).not.toHaveBeenCalled()
    mockState.workspace.committing = false
    await act(async () => root.render(<Workbench />))
    mockState.workspace.remoteStatus = null
    await act(async () => root.render(<Workbench />))
    expect(mockState.workspace.refreshRemoteStatus).toHaveBeenCalledTimes(1)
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
    await act(async () => button('最近提交').click())
    expect(mockState.git.openOperationDialog).toHaveBeenCalledWith('history')
    await act(async () => button('刷新远端状态').click())
    expect(mockState.git.refresh).toHaveBeenCalledTimes(1)
    const status = mockState.workspace.remoteStatus
    mockState.workspace.remoteStatus = null
    await act(async () => {
      changesBtn.click()
      button('刷新远端状态').click()
    })
    expect(mockState.git.openOperationDialog).toHaveBeenCalledTimes(2)
    expect(mockState.git.refresh).toHaveBeenCalledTimes(1)
    for (const unavailable of [
      null,
      undefined,
      { ...status, state: 'offline' as const },
      { ...status, state: 'offline' as const, compatibility: 'upgrade-required' as const },
    ]) {
      mockState.workspace.remoteStatus = unavailable
      await render()
      expect(node.textContent).not.toContain('4a771b8')
      expect(button('最近提交')).toBeUndefined()
      expect(button('刷新连接状态').disabled).toBe(unavailable === undefined)
    }
    expect(node.textContent).toContain('版本不兼容')
    expect(mockState.workspace.refreshRemoteStatus).not.toHaveBeenCalled()
    mockState.workspace.remoteStatus = status
    mockState.git.loading = true
    await render()
    expect(node.textContent).not.toContain('4a771b8')
    mockState.git.loading = false
    mockState.git.remoteFailure = 'unsupported'
    await render()
    expect(node.textContent).toContain('未提供接口')
    expect(button('最近提交')).toBeUndefined()
    mockState.git.remoteFailure = null
    mockState.workspace.activeWorkspaceRef = remoteWorkspaceRef(
      { ...ref, endpointId: 'other' },
      'codexhost',
    )
    await render()
    expect(node.textContent).not.toContain('4a771b8')
    expect(button('正在读取…').disabled).toBe(true)
    await act(async () => button('刷新连接状态').click())
    expect(mockState.workspace.refreshRemoteStatus).toHaveBeenCalledTimes(1)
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
    expect(mockState.workspace.refreshRemoteStatus).not.toHaveBeenCalled()
    mockState.workspace.generation++
    await act(async () => termBtn.click())
    expect(mockState.runProjectCommand).toHaveBeenCalledTimes(1)
    mockState.workspace.remoteStatus.capabilities.file.delete = false
    await render()
    expect(node.textContent).not.toContain('删除')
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

    mockState.git.workspacePath = '/work/demo'
    const html = node.innerHTML
    expect(html.indexOf('项目基本信息')).toBeLessThan(html.indexOf('project-sync-settings'))
    expect(html.indexOf('project-sync-settings')).toBeLessThan(html.indexOf('project-app-controls'))
    expect(node.textContent).toContain('reminders:/work/demo:true')

    const saveBtn = Array.from(node.querySelectorAll('button')).find(
      (b) => b.textContent === '保存项目设置',
    )!
    await act(async () => saveBtn.click())
    expect(saveSettings).toHaveBeenCalledTimes(1)
    expect(mockState.git.refresh).toHaveBeenCalledTimes(1)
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

  it.each(['hosts', 'hub', 'settings'])(
    'rejects restored ordinary settings for %s',
    async (role) => {
      local('/spaces/' + role)
      await render()
      expect(button('保存项目设置')).toBeUndefined()
      expect(node.querySelector('[data-testid="project-sync-settings"]')).toBeNull()
    },
  )

  it('preserves a dirty draft and its revision until explicit reload, and isolates workspace switches', async () => {
    local()
    await render()
    await selectType('electronics')
    const snapshot = mockState.workspace.settingsSnapshot!
    mockState.workspace.settingsSnapshot = { ...snapshot }
    await render()
    expect(node.querySelector('select')!.value).toBe('electronics')
    mockState.workspace.settingsSnapshot = { ...snapshot, revision: 'external' }
    await render()
    expect(node.querySelector('select')!.value).toBe('electronics')
    expect(button('保存项目设置').disabled).toBe(true)
    await act(async () => button('重新加载').click())
    expect(node.querySelector('select')!.value).toBe('general')
    await selectType('company')
    mockState.workspace.activeWorkspaceRef = localWorkspaceRef('/other')
    await render()
    expect(node.querySelector('select')).toBeNull()
    local('/other')
    await render()
    expect(node.querySelector('select')!.value).toBe('general')
  })

  it('only resets the diary page on entry, and keeps hidden draft changes out of other types', async () => {
    local()
    await render()
    await selectType('diary')
    await act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    for (const type of ['company', 'electronics', 'general', 'diary']) {
      await selectType(type)
      await act(async () => button('保存项目设置').click())
      expect(mockState.workspace.settingsSnapshot?.settings).toEqual({
        name: 'Demo',
        version: 1,
        type,
      })
      await render()
    }
    expect(mockState.setPage).toHaveBeenCalledExactlyOnceWith('今天')
    expect(mockState.showWorkspaceHome).not.toHaveBeenCalled()
  })

  it('does not claim success when the post-save read failed', async () => {
    local()
    await render()
    await selectType('diary')
    mockState.workspace.refreshSettings.mockImplementationOnce(async () => {
      mockState.workspace.settingsSnapshot = {
        ...mockState.workspace.settingsSnapshot!,
        status: 'unavailable',
        revision: null,
      }
    })
    await act(async () => button('保存项目设置').click())
    expect(mockState.toastShow).not.toHaveBeenCalled()
    expect(mockState.setPage).not.toHaveBeenCalled()
    expect(node.textContent).toContain('重新读取')
  })

  it('uses the shared config path at filesystem root and surfaces Finder errors', async () => {
    local('/')
    await render()
    revealPath.mockRejectedValueOnce(Error('权限不足'))
    await act(async () => button('在文件夹中显示').click())
    expect(revealPath).toHaveBeenCalledWith({
      workspacePath: '/',
      targetPath: '/.cclink-studio/workspace-settings.json',
    })
    expect(node.textContent).toContain('权限不足')
    await act(async () => button('在访达中显示').click())
    expect(node.textContent).not.toContain('权限不足')
    mockState.workspace.settingsSnapshot!.status = 'missing'
    await render()
    expect(button('在文件夹中显示').disabled).toBe(true)
  })

  it('omits the empty remote card footer when neither Git nor terminal actions are available', async () => {
    const ref = remoteWorkspaceRef(
      {
        endpointId: 'host-off',
        workspaceId: 'ws-off',
        path: '/remote/offline',
        label: 'offline-repo',
        endpointName: '副Mac-Pro',
      },
      'codexhost',
    )
    mockState.workspace.activeWorkspaceRef = ref
    mockState.workspace.remoteStatus = {
      ref,
      state: 'offline',
      compatibility: 'compatible',
      workspacePath: ref.path,
      capabilities: {
        git: { read: false },
        file: {
          tree: false,
          read: false,
          write: false,
          create: false,
          rename: false,
          delete: false,
        },
        shell: { pty: false },
        agent: { session: false, stream: false },
      },
    }
    mockState.git.remoteRef = ref
    mockState.git.snapshot = null

    await render()
    expect(node.querySelector('.workspace-settings-card-foot')).toBeNull()
    expect(node.textContent).toContain('设备离线')
  })
})
