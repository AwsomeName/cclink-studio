// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import type { SaveWorkspaceSettings, WorkspaceSettingsSnapshot } from '@shared/workspace-settings'
import type { RemoteStatus } from '@shared/remote-protocol'
import { WorkspaceGitAcquire, WorkspaceSettingsForm } from './WorkspaceSettingsForm'
import * as remoteGitAccess from '../project-sync/use-remote-git-access'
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
  changeFolder: vi.fn(),
  openDiarySync: vi.fn(),
  openSettings: vi.fn(),
  openBrowser: vi.fn(async () => ({})),
  clone: vi.fn(),
  pick: vi.fn(),
  refreshFixedSpaces: vi.fn(),
  setPage: vi.fn(),
  showHome: vi.fn(),
  showWorkspaceHome: vi.fn(),
  toastShow: vi.fn(),
  runProjectCommand: vi.fn(async () => {}),
  terminalReason: null as string | null,
}))

vi.mock('../../stores/cclink-store', () => ({
  useCclinkStore: (select: (state: unknown) => unknown) => select({}),
}))
vi.mock('../codexhost-workspace/codexhost-session-store', () => ({
  codexHostWorkspaceEntry: () => undefined,
  useCodexHostSessionStore: (select: (state: unknown) => unknown) => select({ links: {} }),
}))

vi.mock('../../stores/workspace-store', () => ({
  isStandardProject: () => mockState.workspace.activeWorkspaceRef?.kind === 'local',
  isWorkspaceTargetCurrent: ({ ref, generation }: { ref: unknown; generation: number }) =>
    mockState.workspace.activeWorkspaceRef === ref && mockState.workspace.generation === generation,
  useWorkspaceStore: Object.assign(
    (sel: (s: typeof mockState.workspace) => unknown) => sel(mockState.workspace),
    { getState: () => mockState.workspace },
  ),
}))

vi.mock('../../stores/app-page-store', () => ({
  useAppPageStore: { getState: () => ({ openSettings: mockState.openSettings }) },
}))
vi.mock('../../stores/tab-store', () => ({
  currentTabWorkspace: () => 'target',
  useTabStore: { getState: () => ({ tabs: [] }), subscribe: () => () => {} },
}))
vi.mock('../web-resources/open-default-browser-tab', () => ({
  openDefaultBrowserTab: mockState.openBrowser,
}))
vi.mock('./local-workspace-open', () => ({ cloneAndOpenWorkspace: mockState.clone }))
vi.mock('./fixed-spaces-store', () => ({
  refreshFixedSpaces: mockState.refreshFixedSpaces,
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
  showDefaultWorkspaceHome: mockState.showHome,
}))

vi.mock('./project-tools', () => ({
  runProjectCommand: mockState.runProjectCommand,
  useTerminalReason: () => mockState.terminalReason,
}))

vi.mock('../personal-app/ProjectAppControls', () => ({
  ProjectAppControls: () => <div data-testid="project-app-controls">项目应用占位</div>,
}))

vi.mock('../company-workspace/CompanyGit', () => ({
  CompanyGitSettings: () => null,
}))
vi.mock('./company-folder-switch', () => ({
  changeCompanyFolder: mockState.changeFolder,
}))
vi.mock('./open-diary-sync', () => ({ openDiarySync: mockState.openDiarySync }))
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
  useDiaryNavigation: {
    getState: () => ({ showHome: mockState.showHome, setPage: mockState.setPage }),
  },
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
      dialog: { showOpenDialog: mockState.pick },
      scheduledTasks: { list: vi.fn(async () => ({ success: true, tasks: [] })) },
    }
    node = document.createElement('div')
    root = createRoot(node)
    saveSettings.mockReset()
    mockState.workspace.generation = 1
    mockState.workspace.committing = false
    mockState.changeFolder.mockReset()
    mockState.openDiarySync.mockReset()
    mockState.setPage.mockReset()
    mockState.openSettings.mockReset()
    mockState.clone.mockReset()
    mockState.pick.mockReset()
    mockState.refreshFixedSpaces.mockReset().mockResolvedValue(undefined)
    mockState.showHome.mockReset()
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

  const card = (label: string) => node.querySelector(`section[aria-label="${label}"]`)!

  it.each(['general', 'company'] as const)(
    'keeps GitHub out of basic info and the binding action out of ordinary %s projects',
    async (type) => {
      local()
      mockState.workspace.settingsSnapshot!.settings.type = type
      mockState.git.workspacePath = '/demo'
      mockState.git.snapshot = { availability: 'available', githubRepository: 'org/demo' }
      await render()
      expect(card('项目基本信息').textContent).not.toContain('GitHub')
      expect(card('本地目录').textContent).toContain('/demo')
      expect(button('更换文件夹…')).toBeUndefined()
      await selectType('diary')
      expect(card('远程与同步').textContent).toBe('sync:/demo')
      await click('保存项目设置')
      await render()
      expect(button('打开同步页')).toBeDefined()
      expect(node.querySelector('[data-testid="project-sync-settings"]')).toBeNull()
    },
  )

  it('opens the company folder picker only for the current generation', async () => {
    local('/spaces/company')
    mockState.workspace.settingsSnapshot!.settings.type = 'company'
    await render()
    expect(card('本地目录').contains(button('更换文件夹…'))).toBe(true)
    await click('更换文件夹…')
    expect(mockState.changeFolder).toHaveBeenCalledOnce()
    mockState.workspace.generation++
    await click('更换文件夹…')
    expect(mockState.changeFolder).toHaveBeenCalledOnce()
    expect(saveSettings).not.toHaveBeenCalled()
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
      githubRepository: 'org/demo',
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

    expect(node.textContent).toContain('项目设置 · cclink-studio')
    expect(node.textContent).toContain('CodexHost 远程')
    await act(async () => button('https://github.com/org/demo').click())
    expect(mockState.openBrowser).toHaveBeenCalledWith('target', {
      initialUrl: 'https://github.com/org/demo',
      title: 'org/demo · GitHub',
    })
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
    const cards = [...node.querySelectorAll('.workspace-settings-form > section')].map((el) =>
      el.getAttribute('aria-label'),
    )
    expect(cards.slice(0, 3)).toEqual(['项目基本信息', '本地目录', '远程与同步'])
    expect(card('远程与同步').querySelector('[data-testid="project-sync-settings"]')).not.toBeNull()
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
    expect(node.textContent?.match(/从历史导入…/g)).toHaveLength(1)
    expect(card('本地目录').contains(button('从历史导入…'))).toBe(true)
    expect(card('本地目录').textContent).toContain('/spaces/personal')
    await click('从历史导入…')
    expect(mockState.setPage).toHaveBeenCalledExactlyOnceWith('导入历史')
    expect(mockState.showWorkspaceHome).toHaveBeenCalledWith(mockState.workspace.activeWorkspaceRef)
    expect(card('远程与同步').contains(button('打开同步页'))).toBe(true)
    expect(node.querySelector('[data-testid="project-sync-settings"]')).toBeNull()
    await click('打开同步页')
    expect(mockState.openDiarySync).toHaveBeenCalledExactlyOnceWith(
      mockState.workspace.activeWorkspaceRef,
    )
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
    expect(node.textContent).toContain('有未保存修改')
    await act(async () => button('重新加载').click())
    expect(mockState.workspace.refreshSettings).toHaveBeenCalledOnce()
    expect(button('放弃修改')).toBeUndefined()
    expect(node.querySelector('select')!.value).toBe('general')
    await selectType('company')
    mockState.workspace.activeWorkspaceRef = localWorkspaceRef('/other')
    await render()
    expect(node.querySelector('select')).toBeNull()
    local('/other')
    await render()
    expect(button('放弃修改')).toBeUndefined()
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
    expect(mockState.showHome).toHaveBeenCalledExactlyOnceWith('/demo')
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
    expect(mockState.showHome).not.toHaveBeenCalled()
    expect(node.textContent).toContain('重新读取')
  })

  it('ignores late Finder failures after a newer reveal or generation', async () => {
    local()
    await render()
    let reject!: (e: Error) => void
    const pending = () =>
      new Promise<void>((_, fail) => {
        reject = fail
      })
    revealPath.mockImplementationOnce(pending)
    await click('在访达中显示')
    await click('在文件夹中显示')
    await act(async () => reject(Error('过期反馈')))
    expect(node.textContent).not.toContain('过期反馈')
    revealPath.mockImplementationOnce(pending)
    await click('在文件夹中显示')
    mockState.workspace.generation++
    await act(async () => reject(Error('旧项目错误')))
    expect(node.textContent).not.toContain('旧项目错误')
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
    expect(card('项目基本信息').textContent).toContain('权限不足')
    revealPath.mockRejectedValueOnce(Error('目录不可用'))
    await act(async () => button('在访达中显示').click())
    expect(node.textContent).not.toContain('权限不足')
    expect(card('本地目录').querySelector('[role=alert]')?.textContent).toContain('目录不可用')
    await click('在文件夹中显示')
    expect(node.textContent).not.toContain('目录不可用')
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

  const editInput = (field: HTMLInputElement, value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const input = (label: string) =>
    node.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
  const click = (name: string) => act(async () => button(name).click())
  it('discards name, type and cached diary edits against the latest snapshot without IPC', async () => {
    local()
    await render()
    expect(button('放弃修改')).toBeUndefined()
    await editInput(input('项目显示名称'), '草稿')
    expect(node.textContent).toContain('有未保存修改')
    await selectType('diary')
    const enable = () =>
      act(async () => node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    await enable()
    const original = input('项目内日记目录').value
    await editInput(input('项目内日记目录'), '待丢弃目录')
    await enable()
    expect(input('项目内日记目录')).toBeNull()
    const snapshot = mockState.workspace.settingsSnapshot!
    mockState.workspace.settingsSnapshot = {
      ...snapshot,
      revision: 'newer',
      settings: { ...snapshot.settings, name: '外部更新' },
    }
    await render()
    expect(button('保存项目设置').disabled).toBe(true)
    expect(input('项目显示名称').value).toBe('草稿')
    await click('放弃修改')
    expect(input('项目显示名称').value).toBe('外部更新')
    expect(node.querySelector('select')!.value).toBe('general')
    expect(node.textContent).not.toContain('有未保存修改')
    expect(button('保存项目设置').disabled).toBe(false)
    expect(saveSettings).not.toHaveBeenCalled()
    expect(mockState.workspace.refreshSettings).not.toHaveBeenCalled()
    expect(mockState.toastShow).not.toHaveBeenCalled()
    await selectType('diary')
    await enable()
    expect(input('项目内日记目录').value).toBe(original)
  })

  it('ignores stale discard and disables it until a verified save clears the draft', async () => {
    local()
    await render()
    await selectType('electronics')
    mockState.workspace.generation++
    await click('放弃修改')
    expect(node.querySelector('select')!.value).toBe('electronics')
    await render()
    expect(button('放弃修改')).toBeUndefined()
    await selectType('company')
    let finish!: () => void
    mockState.workspace.refreshSettings.mockImplementationOnce(
      () =>
        new Promise((done) => {
          finish = done
        }),
    )
    await click('保存项目设置')
    expect(button('放弃修改').disabled).toBe(true)
    await act(async () => finish())
    expect(button('放弃修改')).toBeUndefined()
    expect(mockState.toastShow).toHaveBeenCalledOnce()
  })

  it('shows status cards for global, checking, excluded and loading targets, including retry', async () => {
    const status = () => node.querySelector('.workspace-settings-group[role=status]')!.textContent
    Object.assign(mockState.workspace, { activeWorkspaceRef: { kind: 'global' } })
    await render()
    expect(status()).toBe('请先打开项目。')
    local()
    const spaces = mockState.fixedSpaces.spaces
    try {
      Object.assign(mockState.fixedSpaces, { spaces: null })
      await render()
      expect(status()).toContain('正在核对项目目录…')
      mockState.refreshFixedSpaces.mockRejectedValueOnce(Error('读取失败'))
      await click('重试')
      expect(mockState.toastShow).toHaveBeenCalledWith('Error: 读取失败', 'error')
      await click('重试')
      expect(mockState.refreshFixedSpaces).toHaveBeenCalledTimes(2)
    } finally {
      mockState.fixedSpaces.spaces = spaces
    }
    local('/spaces/hub')
    await render()
    expect(status()).toBe('此固定空间不使用普通项目设置。')
    local()
    mockState.workspace.settingsSnapshot = null
    await render()
    expect(status()).toBe('正在读取项目设置…')
  })

  it('keeps Git acquisition inputs, clears the token on failure and opens only on success', async () => {
    const onOpened = vi.fn(),
      onBusy = vi.fn()
    await act(async () => root.render(<WorkspaceGitAcquire onOpened={onOpened} onBusy={onBusy} />))
    const panel = node.querySelector('[aria-label="从 Git 获取项目"]')!
    const url = 'https://example.com/demo.git'
    await editInput(input('获取项目仓库地址'), url)
    expect(panel.querySelector<HTMLInputElement>('input[maxlength="120"]')!.value).toBe('demo')
    expect(input('Git 保存位置').readOnly).toBe(true)
    expect(button('下载并打开').disabled).toBe(true)
    mockState.pick.mockResolvedValue({ canceled: false, filePaths: ['/projects'] })
    await click('选择 Git 保存位置')
    expect(mockState.pick).toHaveBeenCalledWith({
      selectDirectory: true,
      title: '选择 Git 副本的父目录',
    })
    expect(input('Git 保存位置').value).toBe('/projects')
    const auth = panel.querySelector('details')!
    expect(auth.open).toBe(false)
    expect(auth.querySelector('summary')!.textContent).toBe('本次认证（可选）')
    await act(async () => auth.querySelector('summary')!.click())
    const [username, token, key] = auth.querySelectorAll('input')
    await editInput(username, 'example')
    await editInput(token, 'test-only')
    await editInput(key, '/example/key')
    mockState.clone.mockRejectedValueOnce(Error('下载失败'))
    await click('下载并打开')
    const args = {
      action: 'clone',
      url,
      destinationParent: '/projects',
      destinationName: 'demo',
      username: 'example',
      token: 'test-only',
      sshKeyPath: '/example/key',
    }
    expect(mockState.clone).toHaveBeenCalledExactlyOnceWith(args)
    expect(token.value).toBe('')
    expect(button('下载并打开').disabled).toBe(false)
    expect(node.querySelector('[role=alert]')!.textContent).toContain('下载失败')
    expect(onOpened).not.toHaveBeenCalled()
    const ref = localWorkspaceRef('/projects/demo')
    mockState.clone.mockResolvedValueOnce({ ref })
    await click('下载并打开')
    expect(mockState.clone).toHaveBeenLastCalledWith({ ...args, token: undefined })
    expect(mockState.showHome).toHaveBeenCalledExactlyOnceWith(ref)
    expect(onOpened).toHaveBeenCalledOnce()
    expect(onBusy.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('honors the shared remote action guard for connection management', async () => {
    mockState.workspace.activeWorkspaceRef = remoteWorkspaceRef({
      endpointId: 'device',
      workspaceId: 'project',
      path: '/remote',
    })
    mockState.workspace.remoteStatus = null
    const isCurrent = vi.fn(() => false)
    const useAccess = remoteGitAccess.useRemoteGitAccess
    const hook = vi.spyOn(remoteGitAccess, 'useRemoteGitAccess').mockImplementation((...args) => ({
      ...useAccess(...args),
      isCurrent,
    }))
    try {
      await render()
      await click('打开 CCLink 设置')
      expect(mockState.openSettings).not.toHaveBeenCalled()
      isCurrent.mockReturnValue(true)
      await click('打开 CCLink 设置')
      expect(mockState.openSettings).toHaveBeenCalledExactlyOnceWith('cclink')
      expect(isCurrent).toHaveBeenCalledTimes(2)
    } finally {
      hook.mockRestore()
    }
  })

  it.each(['codexhost', 'cclink'] as const)(
    'only offers %s management for confirmed connection issues, rejecting stale actions',
    async (transport) => {
      const ref = remoteWorkspaceRef(
        { endpointId: 'device', workspaceId: 'project', path: '/remote' },
        transport,
      )
      mockState.workspace.activeWorkspaceRef = ref
      const online: RemoteStatus = {
        ref,
        state: 'online',
        compatibility: 'compatible',
        workspacePath: ref.path,
        capabilities: {
          file: {
            tree: true,
            read: true,
            write: false,
            create: false,
            rename: false,
            delete: false,
          },
          shell: { pty: false },
          agent: { session: true, stream: true },
        },
      }
      const name = transport === 'codexhost' ? '管理 CodexHost 连接' : '打开 CCLink 设置'
      for (const status of [undefined, { ...online, state: 'connecting' as const }, online]) {
        mockState.workspace.remoteStatus = status
        await render()
        expect(button(name)).toBeUndefined()
        expect(node.querySelector('.workspace-settings-card-foot')).toBeNull()
      }
      for (const status of [
        null,
        { ...online, state: 'unknown' as const },
        { ...online, compatibility: 'upgrade-required' as const },
        { ...online, state: 'offline' as const },
      ]) {
        mockState.workspace.remoteStatus = status
        await render()
        expect(node.querySelector('.workspace-settings-card-foot')).toBeNull()
        mockState.openSettings.mockClear()
        await click(name)
        expect(mockState.openSettings).toHaveBeenCalledExactlyOnceWith(
          transport === 'codexhost' ? 'codexhost:device' : 'cclink',
        )
      }
      expect(mockState.workspace.refreshRemoteStatus).not.toHaveBeenCalled()
      await click('刷新连接状态')
      expect(mockState.workspace.refreshRemoteStatus).toHaveBeenCalledOnce()
      const previous = mockState.workspace.remoteStatus
      mockState.workspace.remoteStatus = online
      await click(name)
      mockState.workspace.remoteStatus = previous
      mockState.workspace.generation++
      await click(name)
      expect(mockState.openSettings).toHaveBeenCalledOnce()
    },
  )
})
