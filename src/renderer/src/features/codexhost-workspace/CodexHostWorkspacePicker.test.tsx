// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CodexHostMachine,
  CodexHostPrepareOpenResult,
  CodexHostProjectList,
  CodexHostWorkspaceResult,
} from '@shared/codexhost-workspace'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAppPageStore } from '../../stores/app-page-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import {
  beginWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
} from '../../utils/workspace-transition'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { useCodexHostSessionStore } from './codexhost-session-store'
import { CodexHostWorkspacePicker } from './CodexHostWorkspacePicker'

vi.mock('../workspace-open/workspace-open-controller', () => ({
  openWorkspaceRef: vi.fn(async (ref) => ref),
  pickLocalWorkspace: vi.fn(),
}))

const STUDY_ID = '11111111-1111-4111-8111-111111111111'
const LIVING_ID = '22222222-2222-4222-8222-222222222222'
const AUTH_ID = '33333333-3333-4333-8333-333333333333'
const LEGACY_ID = '44444444-4444-4444-8444-444444444444'

const studyProjects: CodexHostProjectList = {
  firstClone: true,
  machineId: STUDY_ID,
  machineName: 'appledeMacBook-Air.local',
  hostname: 'appledeMacBook-Air.local',
  version: '0.41.0',
  homeDir: '/Users/alice',
  filesAvailable: true,
  projects: [
    { name: 'payment-service', path: '/Users/alice/work/payment-service', threadCount: 4 },
    { name: 'ios-companion', path: '/Users/alice/work/ios-companion', threadCount: 0 },
  ],
}

type ListMachinesFn = () => Promise<CodexHostWorkspaceResult<CodexHostMachine[]>>
type ListProjectsFn = (input: {
  machineId: string
}) => Promise<CodexHostWorkspaceResult<CodexHostProjectList>>
type PrepareOpenFn = (input: {
  machineId: string
  path: string
}) => Promise<CodexHostWorkspaceResult<CodexHostPrepareOpenResult>>

interface MockCodexHostWorkspaceApi {
  listMachines: ReturnType<typeof vi.fn<ListMachinesFn>>
  listProjects: ReturnType<typeof vi.fn<ListProjectsFn>>
  prepareOpen: ReturnType<typeof vi.fn<PrepareOpenFn>>
  closeDirectories: ReturnType<typeof vi.fn>
  directories: ReturnType<typeof vi.fn>
  cloneOptions: ReturnType<typeof vi.fn>
  cloneProject: ReturnType<typeof vi.fn>
  cancelClone: ReturnType<typeof vi.fn>
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

async function flushMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

describe('CodexHostWorkspacePicker', () => {
  let container: HTMLDivElement
  let root: Root
  let api: MockCodexHostWorkspaceApi

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    vi.clearAllMocks()
    useAppPageStore.setState({ page: 'workbench', settingsSection: undefined, settingsRequest: 0 })
    useOpenProjectsStore.setState({
      pinnedWorkspaceKeys: [],
      openProjectPaths: [],
      openRemoteWorkspaceRefs: [],
      recentWorkspaceRefs: [],
      hydrated: true,
    })

    api = {
      listMachines: vi.fn(async () => ({
        success: true,
        value: [{ id: STUDY_ID, name: 'appledeMacBook-Air.local', originKind: 'lan' }],
      })),
      listProjects: vi.fn(async () => ({ success: true, value: studyProjects })),
      prepareOpen: vi.fn(async ({ path }) => ({
        success: true,
        value: {
          ok: true,
          path,
          machineName: 'appledeMacBook-Air.local',
          filesAvailable: true,
        },
      })),
      closeDirectories: vi.fn(async () => ({ success: true, value: null })),
      directories: vi.fn(async () => ({
        success: true,
        value: { path: '/Users/alice', parent: null, children: [] },
      })),
      cloneOptions: vi.fn(async () => ({
        success: true,
        value: { connected: true, enabled: true },
      })),
      cloneProject: vi.fn(async ({ parent, name }) => ({
        success: true,
        value: { path: parent + '/' + name },
      })),
      cancelClone: vi.fn(async () => ({ success: true, value: null })),
    }
    ;(window as unknown as { cclinkStudio: unknown }).cclinkStudio = {
      codexHostWorkspace: api,
      workspaceState: {
        get: vi.fn(async () => null),
        set: vi.fn(async () => ({ success: true })),
      },
    }

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    vi.useRealTimers()
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  async function mountPicker(
    overrides: Partial<React.ComponentProps<typeof CodexHostWorkspacePicker>> = {},
  ) {
    const onOpened = overrides.onOpened ?? vi.fn()
    const onBack = overrides.onBack
    await act(async () => {
      root.render(
        <CodexHostWorkspacePicker
          onOpened={onOpened}
          onBack={onBack}
          initialMachineId={overrides.initialMachineId}
        />,
      )
    })
    await flushMicrotasks()
    return { onOpened, onBack }
  }

  it('probes multi-machine statuses in parallel, strips .local, and opens settings', async () => {
    let resolveOnline!: (value: CodexHostWorkspaceResult<CodexHostProjectList>) => void
    const onlinePromise = new Promise<CodexHostWorkspaceResult<CodexHostProjectList>>((resolve) => {
      resolveOnline = resolve
    })

    api.listMachines.mockResolvedValue({
      success: true,
      value: [
        { id: STUDY_ID, name: 'appledeMacBook-Air.local', originKind: 'lan' },
        { id: LIVING_ID, name: '客厅 Mac', originKind: 'tailscale' },
        { id: AUTH_ID, name: '测试机 Mini', originKind: 'https' },
        { id: LEGACY_ID, name: '旧版主机', originKind: 'lan' },
      ],
    })
    api.listProjects.mockImplementation(async ({ machineId }) => {
      if (machineId === STUDY_ID) return onlinePromise
      if (machineId === LIVING_ID) {
        return {
          success: false,
          error: { code: 'unreachable', message: '无法连接', networkCode: 'ECONNREFUSED' },
        }
      }
      if (machineId === AUTH_ID) {
        return { success: false, error: { code: 'auth', message: '令牌无效' } }
      }
      return { success: false, error: { code: 'incompatible', message: '版本不支持' } }
    })

    const { onOpened } = await mountPicker({ onBack: vi.fn() })

    expect(container.textContent).toContain('选择电脑')
    expect(container.textContent).toContain('appledeMacBook-Air')
    expect(container.textContent).not.toContain('appledeMacBook-Air.local')
    expect(container.textContent).toContain('正在连接…')
    expect(container.textContent).toContain('○ 离线')
    expect(container.textContent).toContain('▲ 登录已失效')
    expect(container.textContent).toContain('✕ 版本不支持')

    await act(async () => {
      resolveOnline({ success: true, value: studyProjects })
    })
    await flushMicrotasks()

    expect(container.textContent).toContain('● 在线')
    expect(container.textContent).toContain('2 个项目')

    const retryBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '重试',
    )!
    await act(async () => {
      retryBtn.click()
    })
    await flushMicrotasks()
    const livingCalls = api.listProjects.mock.calls.filter(([arg]) => arg.machineId === LIVING_ID)
    expect(livingCalls).toHaveLength(2)

    const updateBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '更新连接',
    )!
    await act(async () => {
      updateBtn.click()
    })
    expect(onOpened).toHaveBeenCalledTimes(1)
    expect(useAppPageStore.getState()).toMatchObject({
      page: 'settings',
      settingsSection: 'codexhost:' + AUTH_ID,
    })
  })

  it('auto-enters single machine, folds details, and shows recovery card on failure', async () => {
    await mountPicker({ onBack: vi.fn() })

    expect(container.querySelector<SVGElement>('.chs-picker-title > svg')?.style.color).toBe(
      'var(--remote-host-violet)',
    )
    const backButtons = Array.from(container.querySelectorAll('.chs-picker-back'))
    expect(backButtons).toHaveLength(1)
    expect(backButtons[0]?.textContent).toBe('← 返回')
    expect(container.textContent).toContain('appledeMacBook-Air')
    expect(container.textContent).toContain('● 在线')
    expect(container.textContent).toContain('＋ 添加电脑')
    expect(container.textContent).not.toContain('0.41.0')
    expect(container.textContent).not.toContain('历史会话')
    expect(container.textContent).not.toContain('符号链接')
    expect(container.textContent).toContain('浏览目录')
    expect(api.directories).not.toHaveBeenCalled()

    const detailBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('连接详情'),
    )!
    await act(async () => {
      detailBtn.click()
    })
    expect(container.textContent).toContain('appledeMacBook-Air.local')
    expect(container.textContent).toContain('CodexHost 0.41.0')

    api.listProjects.mockResolvedValueOnce({
      success: false,
      error: { code: 'unreachable', message: '连接失败' },
    })
    const refreshBtn = container.querySelector(
      'button[aria-label="刷新项目列表"]',
    ) as HTMLButtonElement
    await act(async () => {
      refreshBtn.click()
    })
    await flushMicrotasks()

    expect(container.textContent).toContain('连不上“appledeMacBook-Air”')
    expect(container.textContent).toContain('重试')
  })

  it('filters projects live and offers direct open with ~ expanded via homeDir', async () => {
    const { onOpened } = await mountPicker()

    const searchInput = container.querySelector(
      'input[aria-label="搜索项目名或粘贴路径"]',
    ) as HTMLInputElement
    expect(container.textContent).toContain('payment-service')
    expect(container.textContent).toContain('ios-companion')

    await act(async () => {
      setInputValue(searchInput, 'ios')
    })
    expect(container.textContent).toContain('ios-companion')
    expect(container.textContent).not.toContain('payment-service')

    await act(async () => {
      setInputValue(searchInput, '~/work/demo-unlisted')
    })
    expect(container.textContent).toContain('检查并打开')

    const directCard = container.querySelector('.chf-open') as HTMLButtonElement
    await act(async () => {
      directCard.click()
    })
    await flushMicrotasks()

    expect(api.prepareOpen).toHaveBeenCalledWith({
      machineId: STUDY_ID,
      path: '/Users/alice/work/demo-unlisted',
    })
    expect(openWorkspaceRef).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'remote',
        transport: 'codexhost',
        endpointId: STUDY_ID,
        path: '/Users/alice/work/demo-unlisted',
        label: 'demo-unlisted',
        endpointName: 'appledeMacBook-Air',
      }),
      expect.objectContaining({ generation: expect.any(Number) }),
    )
    expect(onOpened).toHaveBeenCalledTimes(1)
  })

  it('shares the watched host cooldown and refreshes projects only on recovery', async () => {
    const opened = remoteWorkspaceRef(
      { endpointId: STUDY_ID, workspaceId: '/w', path: '/w', label: 'work' },
      'codexhost',
    )
    useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [opened] })
    const set = useCodexHostSessionStore.setState
    set({
      links: { [STUDY_ID]: 'reconnecting' },
      retries: { [STUDY_ID]: { at: Date.now() + 10000, limited: false } },
    })
    try {
      await mountPicker()
      expect(api.listProjects).not.toHaveBeenCalled()
      expect(container.textContent).toContain('下次检查')
      await act(async () => set({ links: { [STUDY_ID]: 'online' } }))
      expect(api.listProjects).toHaveBeenCalledOnce()
    } finally {
      await act(async () => set({ links: {}, retries: {} }))
    }
  })
  it('pins Studio recent items above full manifest project list and marks opened items', async () => {
    const openedRef = remoteWorkspaceRef(
      {
        endpointId: STUDY_ID,
        workspaceId: '/Users/alice/work/payment-service',
        path: '/Users/alice/work/payment-service',
        label: 'payment-service',
        endpointName: '书房 Mac',
      },
      'codexhost',
    )
    const unlistedRecent = remoteWorkspaceRef(
      {
        endpointId: STUDY_ID,
        workspaceId: '/Users/alice/work/demo-unlisted',
        path: '/Users/alice/work/demo-unlisted',
        label: 'demo-unlisted',
        endpointName: '书房 Mac',
      },
      'codexhost',
    )
    const otherMachineRecent = remoteWorkspaceRef(
      {
        endpointId: LIVING_ID,
        workspaceId: '/Users/bob/other-machine-repo',
        path: '/Users/bob/other-machine-repo',
        label: 'other-machine-repo',
      },
      'codexhost',
    )

    useOpenProjectsStore.setState({
      openRemoteWorkspaceRefs: [openedRef],
      recentWorkspaceRefs: [
        localWorkspaceRef('/Users/apple/local-repo'),
        unlistedRecent,
        openedRef,
        otherMachineRecent,
      ],
    })

    await mountPicker()

    const sections = Array.from(container.querySelectorAll('.chs-picker-section'))
    expect(sections).toHaveLength(2)
    expect(sections[0]?.textContent).toContain('最近在 Studio 打开')
    expect(sections[0]?.textContent).toContain('demo-unlisted')
    expect(sections[0]?.textContent).toContain('payment-service')
    expect(sections[0]?.textContent).not.toContain('other-machine-repo')
    expect(sections[0]?.textContent).not.toContain('local-repo')

    expect(sections[1]?.textContent).toContain('这台电脑上的项目（2）')
    expect(sections[1]?.textContent).toContain('payment-service')
    expect(sections[1]?.textContent).toContain('ios-companion')
    const openedTags = Array.from(container.querySelectorAll('.chs-picker-tag')).map((el) =>
      el.textContent?.trim(),
    )
    expect(openedTags.filter((t) => t === '已打开')).toHaveLength(2)
  })

  it('delays opening view 150ms, supports cancel, stays on error, and opens parent dir', async () => {
    const { onOpened } = await mountPicker()

    vi.useFakeTimers()
    let resolveSlowPrepare!: (value: CodexHostWorkspaceResult<CodexHostPrepareOpenResult>) => void
    api.prepareOpen.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlowPrepare = resolve
        }),
    )

    const projectBtn = Array.from(container.querySelectorAll('.chs-picker-row')).find((btn) =>
      btn.textContent?.includes('payment-service'),
    ) as HTMLButtonElement
    await act(async () => {
      projectBtn.click()
    })
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.chf-open')!.click()
    })

    await act(async () => {
      vi.advanceTimersByTime(100)
    })
    expect(container.textContent).not.toContain('正在打开“payment-service”')

    await act(async () => {
      vi.advanceTimersByTime(60)
    })
    expect(container.textContent).toContain('正在打开“payment-service”…')

    const cancelBtn = Array.from(container.querySelectorAll('button')).find(
      (btn) => btn.textContent?.trim() === '取消',
    )!
    await act(async () => {
      cancelBtn.click()
    })
    expect(container.textContent).not.toContain('正在打开“payment-service”')

    await act(async () => {
      resolveSlowPrepare({
        success: true,
        value: {
          ok: true,
          path: '/Users/alice/work/payment-service',
          machineName: '书房 Mac',
          filesAvailable: true,
        },
      })
    })
    vi.useRealTimers()
    await flushMicrotasks()
    expect(openWorkspaceRef).not.toHaveBeenCalled()
    expect(onOpened).not.toHaveBeenCalled()

    api.prepareOpen.mockResolvedValueOnce({
      success: true,
      value: {
        ok: false,
        code: 'WORKSPACE_NOT_FOUND',
        message: '找不到这个文件夹',
      },
    })
    const pathInput = container.querySelector(
      'input[aria-label="搜索项目名或粘贴路径"]',
    ) as HTMLInputElement
    const submitPath = async (value: string): Promise<void> => {
      await act(async () => {
        setInputValue(pathInput, value)
      })
      await act(async () => {
        pathInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushMicrotasks()
    }
    await submitPath('/Users/alice/work/ghost-folder')

    expect(openWorkspaceRef).not.toHaveBeenCalled()
    expect(onOpened).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('找不到这个文件夹')
    expect(container.textContent).toContain('查看上一级目录')
    expect(container.textContent).not.toContain('没有匹配')

    api.prepareOpen.mockResolvedValueOnce({
      success: true,
      value: {
        ok: false,
        code: 'NOT_A_DIRECTORY',
        message: '这是一个文件，不是文件夹',
        parentDir: '/Users/alice/work/payment-service',
      },
    })
    await submitPath('/Users/alice/work/payment-service/package.json')

    expect(openWorkspaceRef).not.toHaveBeenCalled()
    const alertText = container.querySelector('[role="alert"]')?.textContent
    expect(alertText).toContain('这是一个文件，不是文件夹')
    const openParentBtn = Array.from(container.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('打开上一级文件夹“payment-service”'),
    )!
    expect(openParentBtn).toBeTruthy()

    await act(async () => {
      openParentBtn.click()
    })
    await flushMicrotasks()

    expect(api.prepareOpen).toHaveBeenLastCalledWith({
      machineId: STUDY_ID,
      path: '/Users/alice/work/payment-service',
    })
    expect(openWorkspaceRef).toHaveBeenCalledTimes(1)
    expect(onOpened).toHaveBeenCalledTimes(1)
  })

  async function clickButton(label: string) {
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label,
    )
    expect(button?.disabled, label).toBe(false)
    await act(async () => {
      button!.click()
    })
  }
  it.each(['~', '～', '〜', '~/', '～/'])(
    'resolves %s to the remote home even without known projects',
    async (shortcut) => {
      api.listProjects.mockResolvedValue({
        success: true,
        value: { ...studyProjects, projects: [] },
      })
      api.directories.mockResolvedValue({
        success: true,
        value: { path: '/Users/alice', parent: null, children: ['Desktop'] },
      })
      await mountPicker()
      const input = container.querySelector('input')!
      await act(async () => setInputValue(input, shortcut))
      expect(container.textContent).toContain('远端主目录路径为 /Users/alice')
      expect(api.directories).not.toHaveBeenCalled()
      await clickButton('前往')
      expect(api.directories).toHaveBeenCalledWith({ machineId: STUDY_ID, path: '/Users/alice' })
      expect(container.textContent).toContain('Desktop')
      expect(api.prepareOpen).not.toHaveBeenCalled()
    },
  )

  it('uses the authorized root for a full-width shortcut without rewriting folder names', async () => {
    api.listProjects.mockResolvedValue({
      success: true,
      value: {
        ...studyProjects,
        sharedFolder: true,
        homeDir: '/Users/alice/Desktop',
        projects: [],
      },
    })
    await mountPicker()
    const input = container.querySelector('input')!
    await act(async () => setInputValue(input, '～/设计～稿'))
    expect(container.textContent).toContain('远端共享目录路径为 /Users/alice/Desktop')
    await clickButton('检查并打开')
    expect(api.prepareOpen).toHaveBeenCalledWith({
      machineId: STUDY_ID,
      path: '/Users/alice/Desktop/设计～稿',
    })
  })

  it('browses an unlisted folder on a remote machine, keeps it on failure and releases on close', async () => {
    api.directories.mockImplementation(async ({ path }) => ({
      success: true,
      value: { path, children: path.endsWith('Desktop') ? ['demo-cloud'] : ['Desktop'] },
    }))
    await mountPicker()
    await clickButton('浏览目录')
    await clickButton('进入 Desktop')
    expect(api.directories).toHaveBeenLastCalledWith({
      machineId: STUDY_ID,
      path: '/Users/alice/Desktop',
    })
    await clickButton('demo-cloud')
    expect(api.prepareOpen).not.toHaveBeenCalled()
    vi.useFakeTimers()
    api.prepareOpen.mockImplementationOnce(async () => {
      await new Promise((r) => setTimeout(r, 170))
      return { success: true, value: { ok: false, code: 'ACCESS_DENIED', message: '请检查权限' } }
    })
    await clickButton('打开“demo-cloud”')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200)
    })
    expect(container.textContent).toContain('无权访问')
    expect(container.textContent).toContain('demo-cloud')
    expect(openWorkspaceRef).not.toHaveBeenCalled()
    await clickButton('重试')
    expect(openWorkspaceRef).toHaveBeenCalledWith(
      expect.objectContaining({ path: '/Users/alice/Desktop/demo-cloud' }),
      expect.anything(),
    )
    await act(async () => root.render(null))
    expect(api.closeDirectories).toHaveBeenCalled()
  })
  it('only corrects the exact remote home on explicit click, and never replaces the username', async () => {
    await mountPicker()
    const input = container.querySelector('input')!
    await act(async () => setInputValue(input, '/User/bob/Desktop/test'))
    expect(container.textContent).not.toContain('少了一个')
    await act(async () => setInputValue(input, '/User/alice/Desktop/demo'))
    expect(container.textContent).toContain('少了一个 s')
    expect(api.prepareOpen).not.toHaveBeenCalled()
    await clickButton('使用 ~/Desktop/demo 打开')
    expect(api.prepareOpen).toHaveBeenCalledWith({
      machineId: STUDY_ID,
      path: '/Users/alice/Desktop/demo',
    })
  })
  function findButton(label: string) {
    return Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    )
  }
  it('clones into the selected folder, opens the result and only retries opening', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' })
    try {
      api.directories.mockImplementation(async ({ path }) => ({
        success: true,
        value: { path, parent: null, children: ['Projects'] },
      }))
      const { onOpened } = await mountPicker()
      expect(findButton('从 Git 克隆')?.disabled).toBe(true)
      await clickButton('浏览目录')
      await clickButton('Projects')
      await clickButton('从 Git 克隆')
      const input = container.querySelector<HTMLInputElement>('.chf-clone input')!
      await act(async () => setInputValue(input, 'https://github.com/acme/web'))
      api.prepareOpen.mockResolvedValueOnce({
        success: true,
        value: { ok: false, code: 'UNREACHABLE', message: '断线' },
      })
      await clickButton('克隆并打开')
      await flushMicrotasks()
      expect(api.cloneProject).toHaveBeenCalledWith(
        expect.objectContaining({ machineId: STUDY_ID, parent: '/Users/alice/Projects' }),
      )
      expect(openWorkspaceRef).not.toHaveBeenCalled()
      await clickButton('重试打开')
      await flushMicrotasks()
      expect(api.cloneProject).toHaveBeenCalledTimes(1)
      expect(openWorkspaceRef).toHaveBeenCalledWith(
        expect.objectContaining({ path: '/Users/alice/Projects/web' }),
        expect.anything(),
      )
      expect(onOpened).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lets the user open the cloned folder after another workspace supersedes preparation', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' })
    try {
      const { onOpened } = await mountPicker()
      await clickButton('浏览目录')
      await clickButton('从 Git 克隆')
      const input = container.querySelector<HTMLInputElement>('.chf-clone input')!
      await act(async () => setInputValue(input, 'https://github.com/acme/web'))
      let newer = 0
      api.prepareOpen.mockImplementationOnce(async ({ path }) => {
        newer = beginWorkspaceRuntimeTransition()
        return {
          success: true,
          value: { ok: true, path, filesAvailable: true, machineName: 'Test' },
        }
      })
      await clickButton('克隆并打开')
      await flushMicrotasks()
      expect(isWorkspaceRuntimeTransitionCurrent(newer)).toBe(true)
      expect(openWorkspaceRef).not.toHaveBeenCalled()
      expect(onOpened).not.toHaveBeenCalled()
      await clickButton('打开项目')
      await flushMicrotasks()
      expect(openWorkspaceRef).toHaveBeenCalledTimes(1)
      expect(api.cloneProject).toHaveBeenCalledTimes(1)
      expect(onOpened).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the folder position on return and hides cloning in a shared folder', async () => {
    await mountPicker()
    await clickButton('浏览目录')
    await clickButton('从 Git 克隆')
    expect(container.querySelector<HTMLElement>('.chf:not(.chf-clone)')?.hidden).toBe(true)
    await clickButton('← 返回目录')
    expect(container.querySelector('.chf-clone')).toBeNull()
    expect(findButton('从 Git 克隆')?.disabled).toBe(false)
    expect(api.directories).toHaveBeenCalledTimes(1)

    api.listProjects.mockResolvedValue({
      success: true,
      value: { ...studyProjects, sharedFolder: true },
    })
    await clickButton('刷新项目列表')
    await flushMicrotasks()
    await clickButton('浏览目录')
    expect(findButton('从 Git 克隆')).toBeUndefined()
  })

  it('normalizes a typed parent and rereads it only once after a failed clone', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' })
    try {
      api.directories.mockImplementation(async ({ path }) => ({
        success: true,
        value: { path, parent: null, children: [] },
      }))
      api.cloneProject.mockResolvedValue({
        success: false,
        error: { code: 'OCCUPIED', message: '目标目录已存在' },
      })
      await mountPicker()
      const address = container.querySelector('input')!
      await act(async () => setInputValue(address, '/Users/alice/Projects/'))
      await clickButton('从 Git 克隆')
      const url = container.querySelector<HTMLInputElement>('.chf-clone input')!
      await act(async () => setInputValue(url, 'https://github.com/acme/web'))
      await clickButton('克隆并打开')
      await flushMicrotasks()
      expect(api.cloneProject).toHaveBeenCalledWith(
        expect.objectContaining({ parent: '/Users/alice/Projects' }),
      )
      expect(container.textContent).toContain('目标目录已存在')

      await clickButton('← 返回目录')
      await flushMicrotasks()
      expect(api.directories.mock.calls).toEqual([
        [{ machineId: STUDY_ID, path: '/Users/alice/Projects' }],
      ])

      // Losing and regaining the connection remounts the folder picker.
      await clickButton('已知项目')
      api.listProjects.mockResolvedValueOnce({
        success: false,
        error: { code: 'unreachable', message: '连接失败' },
      })
      await clickButton('刷新项目列表')
      await flushMicrotasks()
      expect(container.querySelector('.chf')).toBeNull()
      await clickButton('刷新项目列表')
      await flushMicrotasks()
      expect(container.textContent).toContain('这台电脑上的项目')
      expect(api.directories).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('checks an uncertain clone outside the home without listing or opening it', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'request-1' })
    try {
      api.cloneProject.mockResolvedValue({
        success: false,
        error: { code: 'CLONE_UNKNOWN', message: '连接中断' },
      })
      await mountPicker()
      const address = container.querySelector('input')!
      await act(async () => setInputValue(address, '/srv/work'))
      await clickButton('从 Git 克隆')
      const url = container.querySelector<HTMLInputElement>('.chf-clone input')!
      await act(async () => setInputValue(url, 'https://github.com/acme/web'))
      await clickButton('克隆并打开')
      await flushMicrotasks()
      await clickButton('核对目标文件夹')
      await flushMicrotasks()
      expect(api.prepareOpen.mock.calls).toEqual([[{ machineId: STUDY_ID, path: '/srv/work/web' }]])
      expect(container.textContent).toContain('不代表克隆已完成')

      await clickButton('返回')
      await flushMicrotasks()
      expect(container.querySelector('.chf-clone')).toBeNull()
      expect(container.querySelector('input')!.value).toBe('/srv/work')
      expect(api.directories).not.toHaveBeenCalled()
      expect(openWorkspaceRef).not.toHaveBeenCalled()
      expect(api.cloneProject).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps the original picker when the machine has no first-clone capability', async () => {
    api.listProjects.mockResolvedValue({
      success: true,
      value: { ...studyProjects, firstClone: undefined },
    })
    await mountPicker()
    await clickButton('浏览目录')
    expect(findButton('从 Git 克隆')).toBeUndefined()
    expect(api.cloneOptions).not.toHaveBeenCalled()
  })

  it('discards a late response when switching to known projects', async () => {
    let resolve!: (value: unknown) => void
    api.directories.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    await mountPicker()
    await clickButton('浏览目录')
    await clickButton('已知项目')
    await act(async () =>
      resolve({ success: true, value: { path: '/Users/alice', children: ['stale'] } }),
    )
    expect(container.textContent).not.toContain('stale')
    expect(container.textContent).toContain('payment-service')
  })
})
