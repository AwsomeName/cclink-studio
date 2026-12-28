// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import * as ownerSignals from '../../features/owner/owner-signals'
import { ActivityBar } from './ActivityBar'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { resume } from '../../features/work-task/custom/mode-library'
import { useToastStore } from '../common/Toast'
import { useUIStore, useWorkspaceStore, useTabStore } from '../../stores'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { ProjectSessionsDock } from '../../features/agent-conversations/project-sessions-dock'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'

const workspace = localWorkspaceRef('/project')
const container = document.createElement('div')
let scheduledCount: number
let root: ReturnType<typeof createRoot>
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const popupButton = (name: string) =>
  document.querySelector<HTMLButtonElement>(`.activity-popup button[aria-label="${name}"]`)!
const pin = (name: string) =>
  document.querySelector<HTMLButtonElement>(`.activity-popup .cap-pin[aria-label$="：${name}"]`)!
const click = (el: HTMLElement) => act(() => el.click())
beforeEach(() => {
  scheduledCount = 1
  document.body.append(container)
  root = createRoot(container)
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('cclinkStudio', {
    workTask: {
      list: async () => ({
        success: true,
        data: [
          { path: 'article', title: '文章', mode: 'publishing', status: 'waiting' },
          { path: 'board', title: '电路板', mode: 'board-check', status: 'waiting' },
        ],
      }),
      onChanged: () => () => {},
    },
    scheduledTasks: {
      inspect: async () => ({
        tasks: Array.from({ length: scheduledCount }, () => ({ latestRun: { status: 'running' } })),
      }),
      onChanged: () => () => {},
    },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  useUIStore.setState({
    activePanel: 'workspace-home',
    sidebarVisible: true,
    leftSessionsExpanded: true,
    capabilities: { legacy: true, order: [], visible: [], hidden: [] },
    hiddenWorkModes: [],
  })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('ActivityBar', () => {
  it('folds only the shortcut grid and follows panel changes from the same directory', async () => {
    useUIStore.setState({ activePanel: 'video-creation' })
    await act(async () => root.render(<ActivityBar />))
    const toggle = container.querySelector<HTMLButtonElement>('.activity-nav-toggle')!
    const directory = button('全部')
    const grid = container.querySelector('.activity-grid')!
    expect(container.querySelectorAll('.activity-all')).toHaveLength(1)
    expect(grid.contains(directory)).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    toggle.focus()
    click(toggle)
    expect(document.activeElement).toBe(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.textContent).toContain('视频创作')
    expect(grid.hasAttribute('hidden')).toBe(true)
    expect(directory.querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '2 件等你确认',
    )
    expect(useUIStore.getState()).toMatchObject({
      sidebarVisible: true,
      activePanel: 'video-creation',
    })
    click(directory)
    click(popupButton('写作'))
    expect(useUIStore.getState().activePanel).toBe('writing')
    expect(toggle.textContent).toContain('写作')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(button('全部')).toBe(directory)
    expect(grid.hasAttribute('hidden')).toBe(false)
    expect(button('写作').getAttribute('aria-pressed')).toBe('true')
  })

  it('opens one local cloud services tab from the capability directory', async () => {
    const previous = useTabStore.getState()
    try {
      await act(async () => root.render(<ActivityBar />))
      expect(button('云服务')).toBeNull()
      click(button('全部'))
      click(popupButton('云服务'))
      const tabs = useTabStore.getState().tabs.filter((t) => t.type === 'cloud-services')
      expect(tabs).toHaveLength(1)
      expect(tabs[0].workspaceRef).toEqual(workspace)
    } finally {
      act(() => useTabStore.setState(previous))
    }
  })
  it.each([
    ['diary', true],
    ['diary', false],
    ['company', true],
    ['company', false],
  ] as const)('uses the same mode grid for %s (bound space: %s)', async (type, bound) => {
    const { settingsSnapshot } = useWorkspaceStore.getState()
    const { spaces } = useFixedSpacesStore.getState()
    const space = { workspacePath: '/project', projectId: 'project' }
    try {
      useFixedSpacesStore.setState({
        spaces: {
          version: 1,
          personal: bound && type === 'diary' ? space : null,
          company: bound && type === 'company' ? space : null,
          legacyDefaultPath: '',
        },
      })
      useWorkspaceStore.setState({
        settingsSnapshot: {
          workspacePath: '/project',
          customSpace: false,
          revision: null,
          status: 'saved',
          settings: { name: '空间', type, version: 1 },
        },
      })
      await act(async () => root.render(<ActivityBar />))
      const grid = container.querySelector('.space-grid')!
      expect(button('宣发')).toBeNull()
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      expect(button('工作模式')).toBeNull()
      for (const name of ['写作', '文章发布', '视频创作', '结构设计'])
        expect(button(name).parentElement).toBe(grid)
      expect(
        container.querySelector(
          type === 'diary' ? '.activity-calendar' : '[aria-label="业务项目"]',
        ),
      ).not.toBeNull()
      click(button('文章发布'))
      click(button('全部'))
      click(pin('文章发布'))
      expect(grid.querySelector('[aria-label="文章发布"]')).toBeNull()
      expect(button('全部').getAttribute('aria-pressed')).toBe('true')
      expect(button('全部').querySelector('[role=status]')).not.toBeNull()
      click(pin('文章发布'))
      expect(button('文章发布').getAttribute('aria-pressed')).toBe('true')
    } finally {
      act(() => {
        useWorkspaceStore.setState({ settingsSnapshot })
        useFixedSpacesStore.setState({ spaces })
      })
    }
  })

  it('retains failed layout changes, retries in place and ignores stale retries', async () => {
    const setSection = vi
      .fn()
      .mockRejectedValueOnce(Error('只读'))
      .mockResolvedValue({ success: true })
    const show = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
    Object.assign(window.cclinkStudio, { workspaceState: { setSection } })
    useUIStore.getState().pinCapability('files', false)
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.stringContaining('布局未保存'),
        'error',
        expect.anything(),
      ),
    )
    const retry = show.mock.calls[0][2]!.action!
    expect(useUIStore.getState().capabilities.hidden).toEqual(['files'])
    await retry.run()
    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))
    expect(setSection.mock.calls[1][2].capabilities.hidden).toEqual(['files'])
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/another') })
    await retry.run()
    expect(setSection).toHaveBeenCalledTimes(2)
  })
  it('does not present a read failure as an empty waiting list', async () => {
    vi.spyOn(window.cclinkStudio.workTask, 'list').mockResolvedValueOnce({
      success: false,
      error: '读取中断',
    })
    await act(async () => root.render(<ActivityBar />))
    expect(button('全部').querySelector('.cap-error')).not.toBeNull()
    click(button('全部'))
    const retry = document.querySelector<HTMLButtonElement>('.cap-alerts button')!
    expect(retry.textContent).toBe('重试')
    await act(async () => retry.click())
    expect(button('全部').querySelector('.cap-error')).toBeNull()
    expect(document.querySelector('.cap-alerts')?.textContent).toContain('电路板')
  })
  it('keeps the project homepage and modes when a custom app is live', async () => {
    const { settingsSnapshot } = useWorkspaceStore.getState()
    const { current } = useCustomNavigation.getState()
    try {
      await act(async () => root.render(<ActivityBar />))
      act(() => {
        useWorkspaceStore.setState({
          settingsSnapshot: {
            workspacePath: '/project',
            customSpace: true,
            revision: null,
            status: 'saved',
            settings: { name: '项目', type: 'general', version: 1 },
          },
        })
        useCustomNavigation.setState({
          current: {
            root: '/project',
            instance: 'app',
            generation: 1,
            busy: false,
            go: vi.fn(),
            serviceAction: async () => {},
            state: {
              mode: 'live',
              origin: 'https://fixture.invalid/team.git',
              layout: {
                version: 1,
                calendar: false,
                home: 'custom:release',
                pages: [{ id: 'custom:release', label: '发版测试' }],
              },
            },
          },
        })
      })
      const labels = () =>
        Array.from(container.querySelectorAll('.activity-grid button'), (b) => b.textContent)
      expect(labels()).toEqual([
        '首页',
        'App 开发',
        '文件',
        '进度',
        '交办',
        '终端',
        '浏览器',
        '宣发',
        '应用',
        '后台',
        '写作',
        '文章发布',
        '视频创作',
        '结构设计',
      ])
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      click(button('写作'))
      click(button('全部'))
      click(pin('写作'))
      expect(labels()).not.toContain('写作')
      expect(button('全部').getAttribute('aria-pressed')).toBe('true')
      click(popupButton('写作'))
      expect(useUIStore.getState().activePanel).toBe('writing')
      act(() => useWorkspaceStore.setState({ settingsSnapshot }))
      expect(labels()).not.toContain('写作')
      expect(labels()).toContain('文章发布')
    } finally {
      act(() => {
        useWorkspaceStore.setState({ settingsSnapshot })
        useCustomNavigation.setState({ current })
      })
    }
  })

  it('ignores a late custom mode result after the user has selected writing', async () => {
    await act(async () => root.render(<ActivityBar />))
    vi.spyOn(window.cclinkStudio.workTask, 'list').mockResolvedValueOnce({
      success: true,
      data: [],
    })
    const previous = useUIStore.getState()
    const openTab = vi.spyOn(useTabStore.getState(), 'openTab').mockImplementation(() => undefined)
    try {
      const pending = resume('/project', { id: 'review', active: 1, versions: [] })
      click(button('写作'))
      await act(async () => {
        await pending
      })
      expect(useUIStore.getState().activePanel).toBe('writing')
      expect(openTab).not.toHaveBeenCalled()
    } finally {
      act(() => useUIStore.setState(previous))
    }
  })

  it('only reports the current request when opening two custom modes in succession', async () => {
    const show = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
    vi.spyOn(window.cclinkStudio.workTask, 'list')
      .mockResolvedValueOnce({ success: false, error: '旧请求失败' })
      .mockRejectedValueOnce(new Error('读取中断'))
    await Promise.all(['a', 'b'].map((id) => resume('/project', { id, active: 1, versions: [] })))
    expect(show).toHaveBeenCalledTimes(1)
    expect(show).toHaveBeenCalledWith('读取中断', 'error')
  })

  it('discards old results even if the user returns to the same project or tab', async () => {
    const show = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
    vi.spyOn(window.cclinkStudio.workTask, 'list').mockResolvedValue({
      success: false,
      error: '已过期',
    })
    const start = () => resume('/project', { id: 'review', active: 1, versions: [] })
    const oldProject = start()
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/another') })
    useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
    await oldProject
    const oldTab = start()
    const { activeTabId } = useTabStore.getState()
    useTabStore.setState({ activeTabId: 'next' })
    useTabStore.setState({ activeTabId })
    await oldTab
    expect(show).not.toHaveBeenCalled()
  })

  it('keeps entries visible, selects a work mode, and closes only the selected panel', async () => {
    const blockers = vi
      .spyOn(ownerSignals, 'useProjectBlockers')
      .mockReturnValue({ total: 2, blocked: [] })
    await act(async () => root.render(<ActivityBar />))
    expect(blockers).toHaveBeenCalled()
    expect(button('交办').querySelector('.activity-handoff-dot')).not.toBeNull()
    expect(
      [...container.querySelectorAll('.activity-grid button')].map((el) =>
        el.getAttribute('aria-label'),
      ),
    ).toEqual([
      '项目首页',
      'App 开发',
      '文件',
      '进度',
      '交办',
      '项目 Bot',
      '终端',
      '浏览器',
      '宣发',
      '应用',
      '后台',
      '写作',
      '文章发布',
      '视频创作',
      '结构设计',
    ])
    expect(button('交办').querySelector('[role=status]')).toBeNull()
    expect(button('文章发布').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    expect(button('全部').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    click(button('文章发布'))
    expect(button('文章发布').classList.contains('active')).toBe(true)
    expect(document.querySelector('.activity-popup')).toBeNull()
    const tab = useTabStore.getState().activeTabId
    click(button('文章发布'))
    expect(useUIStore.getState()).toMatchObject({
      sidebarVisible: true,
      activePanel: 'workspace-home',
    })
    expect(useTabStore.getState().activeTabId).toBe(tab)
    click(button('全部'))
    expect(button('定时调度').querySelector('[role=status]')?.getAttribute('aria-label')).toBe(
      '1 个任务排队或运行中',
    )
    expect(popupButton('网页事务')).toBeNull()
    expect(popupButton('浏览器')).toBeTruthy()
    for (const label of ['终端记录', '数据源', '网站与账号']) expect(button(label)).toBeTruthy()
  })
  it('hides entries without changing the selected work and lets hidden modes open temporarily', async () => {
    await act(async () => root.render(<ActivityBar />))
    click(button('写作'))
    click(button('全部'))
    click(pin('写作'))
    click(pin('文章发布'))
    expect(container.querySelector('button[aria-label="写作"]')).toBeNull()
    expect(useUIStore.getState().activePanel).toBe('writing')
    expect(button('全部').getAttribute('aria-pressed')).toBe('true')
    expect(button('全部').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '2 件等你确认',
    )
    click(popupButton('文章发布'))
    expect(useUIStore.getState().activePanel).toBe('article-publishing')
    expect(useUIStore.getState().hiddenWorkModes).toEqual(['writing', 'article-publishing'])
    expect(document.querySelector('.activity-popup')).toBeNull()
    click(button('全部'))
    click(document.querySelector<HTMLButtonElement>('.cap-directory footer button')!)
    const grid = container.querySelector('.project-grid')!
    expect(grid.querySelectorAll('button[data-capability]')).toHaveLength(11)
    for (const id of ['project-bot', 'promotion', 'video-creation'])
      expect(grid.querySelector(`button[data-capability="${id}"]`)).toBeTruthy()
    expect(button('全部').getAttribute('aria-pressed')).toBe('true')
    expect(pin('交办')).toBeNull()
    for (const removed of ['刷新', '同步', 'Bot', '会话']) {
      expect(button(removed)).toBeNull()
      expect(popupButton(removed)).toBeNull()
    }
    click(pin('文章发布'))
    expect(button('文章发布').getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps legacy panels reachable after restoring a project', async () => {
    const previous = useUIStore.getState()
    try {
      previous.hydrateFromWorkspaceState({
        activePanel: 'production',
        hiddenWorkModes: ['production', 'writing'],
      })
      await act(async () => root.render(<ActivityBar />))
      expect(
        button('文章发布').querySelector('[role=status]')?.getAttribute('aria-label'),
      ).toContain('1 件等你确认')
      click(button('全部'))
      expect(popupButton('周期值守')).toBeTruthy()
      expect(popupButton('硬件生产')).toBeTruthy()
      expect(button('产品设计')).toBeNull()
      expect(pin('写作').getAttribute('aria-pressed')).toBe('false')
      click(popupButton('结构设计'))
      expect(useUIStore.getState().activePanel).toBe('product-shape')
      act(() => useUIStore.setState({ activePanel: 'longterm' }))
      expect(button('全部')).toBeTruthy()
    } finally {
      act(() => useUIStore.setState(previous))
    }
  })
  it.each([
    ['workspace-apps', '应用'],
    ['workspace-services', '后台'],
    ['workspace-frontend', '应用'],
  ] as const)(
    'keeps a single scroll target when leaving %s for a work mode',
    async (type, label) => {
      const previous = useTabStore.getState()
      useTabStore.setState({
        tabs: [{ id: 'project-page', type, title: label, icon: '' }],
        activeTabId: 'project-page',
      })
      try {
        await act(async () => root.render(<ActivityBar />))
        const selected = () =>
          [...container.querySelectorAll('.activity-bar button.active')].map((e) => e.textContent)
        expect(selected()).toEqual([label])
        click(button('结构设计'))
        expect(selected()).toEqual(['结构设计'])
        click(button('全部'))
        click(pin('结构设计'))
        expect(selected()).toEqual(['全部'])
      } finally {
        act(() => useTabStore.setState({ tabs: previous.tabs, activeTabId: previous.activeTabId }))
      }
    },
  )

  it.each(['files', 'workspace-home'] as const)(
    'renders progress selection with %s open',
    async (activePanel) => {
      const previous = useTabStore.getState()
      useUIStore.setState({ activePanel })
      useTabStore.setState({
        tabs: [{ id: 'progress', type: 'workspace-progress', title: '进度', icon: '' }],
        activeTabId: 'progress',
      })
      try {
        await act(async () => root.render(<ActivityBar />))
        const selected = activePanel !== 'files'
        expect(button('进度').classList.contains('active')).toBe(selected)
        expect(button('进度').getAttribute('aria-current')).toBe(selected ? 'page' : null)
        expect(button('项目首页').classList.contains('active')).toBe(false)
        expect(button('文件').classList.contains('active')).toBe(!selected)
      } finally {
        act(() => useTabStore.setState({ tabs: previous.tabs, activeTabId: previous.activeTabId }))
      }
    },
  )
  it('returns keyboard focus to the work mode row after Escape', async () => {
    await act(async () => root.render(<ActivityBar />))
    const trigger = button('全部')
    const press = (target: HTMLElement, key: string) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    press(trigger, 'ArrowDown')
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
    const input = document.querySelector<HTMLInputElement>('.cap-directory input')!
    expect(document.activeElement).toBe(input)
    press(input, 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('项目首页'))
    press(popupButton('项目首页'), 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('App 开发'))
    press(popupButton('App 开发'), 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('文件'))
    press(popupButton('文件'), 'Escape')
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
  it('restores old layouts without retired tiles and shows the project supervisor while folded', async () => {
    const retired = ['bots', 'sync', 'conversations', 'refresh']
    useUIStore.getState().hydrateFromWorkspaceState({
      activePanel: 'bots',
      sidebarVisible: true,
      capabilities: {
        legacy: false,
        order: ['browser', ...retired, 'files'],
        visible: [...retired, 'services'],
        hidden: ['writing'],
      },
    })
    await act(async () => root.render(<ActivityBar />))
    const grid = container.querySelector('.activity-grid')!
    expect(
      [...grid.querySelectorAll('button')].slice(0, 3).map((b) => b.dataset.capability),
    ).toEqual(['browser', 'app-development', 'files'])
    expect(button('后台')).toBeTruthy()
    expect(button('写作')).toBeNull()
    const toggle = container.querySelector<HTMLButtonElement>('.activity-nav-toggle')!
    click(toggle)
    expect(toggle.textContent).toContain('Bot')
    click(button('全部'))
    for (const id of retired) expect(document.querySelector(`[data-capability="${id}"]`)).toBeNull()
    const locked = [...document.querySelectorAll<HTMLButtonElement>('.cap-locked')]
    expect(locked.map((b) => b.textContent)).toEqual(['交办顶部直达', '项目 Bot常驻'])
    click(locked[0])
    expect(useUIStore.getState().activePanel).toBe('handoffs')
    expect(toggle.textContent).toContain('交办')
    click(button('全部'))
    click([...document.querySelectorAll<HTMLButtonElement>('.cap-locked')][1])
    expect(useUIStore.getState().activePanel).toBe('project-bot')
    expect(toggle.textContent).toContain('Bot')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(button('全部').getAttribute('aria-pressed')).toBe('false')
  })

  it.each(['personal', 'company', 'hub', 'hosts', 'settings'])(
    'keeps the project supervisor out of fixed %s navigation',
    async (role) => {
      const { spaces } = useFixedSpacesStore.getState()
      try {
        useFixedSpacesStore.setState({
          spaces: {
            version: 1,
            personal: null,
            company: null,
            legacyDefaultPath: '',
            [role]: { workspacePath: '/project', projectId: 'fixed' },
          },
        })
        await act(async () => root.render(<ActivityBar />))
        expect(button('项目 Bot')).toBeNull()
      } finally {
        act(() => useFixedSpacesStore.setState({ spaces }))
      }
    },
  )
  it('opens only one project supervisor without changing the Agent layout', async () => {
    await act(async () => root.render(<ActivityBar />))
    const mode = useUIStore.getState().agentPanelMode
    click(button('项目 Bot'))
    expect(useUIStore.getState()).toMatchObject({
      activePanel: 'project-bot',
      sidebarVisible: true,
      agentPanelMode: mode,
    })
    click(button('项目 Bot'))
    expect(useUIStore.getState().activePanel).toBe('workspace-home')
  })
  it.each([0, 1, 99, 100])(
    'shows the runtime count %d on the scheduled menu item',
    async (count) => {
      scheduledCount = count
      await act(async () => root.render(<ActivityBar />))
      click(button('全部'))
      const badge = button('定时调度').querySelector('[role=status]')
      if (!count) expect(badge).toBeNull()
      else {
        expect(badge?.textContent).toBe(count > 99 ? '99+' : String(count))
        expect(badge?.getAttribute('aria-label')).toBe(`${count} 个任务排队或运行中`)
      }
    },
  )
  it('persists short-window calendar toggles independently of temporary panel expansion', () => {
    vi.stubGlobal('innerHeight', 759)
    const render = (autoCollapse: boolean) =>
      act(() =>
        root.render(
          <ProjectSessionsDock
            workspace={workspace}
            defaultExpanded={false}
            hasPanel
            autoCollapse={autoCollapse}
            revealChatLayout={() => {}}
          />,
        ),
      )
    const toggle = () => click(container.querySelector<HTMLButtonElement>('.dock-heading')!)
    render(false)
    expect(container.querySelector('.dock-sash')).not.toBeNull()
    toggle()
    expect(useUIStore.getState().leftSessionsExpanded).toBe(false)
    render(true)
    toggle()
    expect(container.querySelector('.dock-sash')).not.toBeNull()
    expect(useUIStore.getState().leftSessionsExpanded).toBe(false)
    render(false)
    expect(container.querySelector('.dock-sash')).toBeNull()
    toggle()
    expect(useUIStore.getState().leftSessionsExpanded).toBe(true)
    render(true)
    expect(container.querySelector('.dock-sash')).toBeNull()
  })
  it('temporarily folds sessions below 760px and respects manual expansion for this opening', () => {
    vi.stubGlobal('innerHeight', 650)
    const render = (hasPanel: boolean) =>
      act(() =>
        root.render(
          <ProjectSessionsDock
            workspace={workspace}
            defaultExpanded
            hasPanel={hasPanel}
            revealChatLayout={() => {}}
          />,
        ),
      )
    const heading = () => container.querySelector<HTMLButtonElement>('.dock-heading')!
    render(false)
    expect(heading().getAttribute('aria-expanded')).toBe('true')
    render(true)
    expect(heading().getAttribute('aria-expanded')).toBe('false')
    expect(useUIStore.getState().leftSessionsExpanded).toBe(true)
    click(heading())
    expect(heading().getAttribute('aria-expanded')).toBe('true')
    render(false)
    expect(heading().getAttribute('aria-expanded')).toBe('true')
    render(true)
    expect(heading().getAttribute('aria-expanded')).toBe('false')
  })

  it('aligns disabled state and directory hints for remote workspaces', async () => {
    const remote = remoteWorkspaceRef(
      {
        endpointId: 'host-1',
        workspaceId: 'ws-1',
        path: '/srv/project',
        label: '远程项目',
      },
      'codexhost',
    )
    const previousWorkspace = useWorkspaceStore.getState()
    vi.spyOn(ownerSignals, 'useProjectBlockers').mockReturnValue({ total: 2, blocked: [] })
    useWorkspaceStore.setState({
      activeWorkspaceRef: remote,
      settingsSnapshot: null,
      remoteStatus: {
        state: 'online',
        compatibility: 'compatible',
        capabilities: {
          file: {
            tree: true,
            read: true,
            write: false,
            create: false,
            rename: false,
            delete: false,
          },
          agent: { session: true, stream: true },
          shell: { pty: false, unavailableReason: 'CodexHost 暂不提供远程终端' },
        },
      },
    })
    try {
      await act(async () => root.render(<ActivityBar />))

      const handoffs = button('交办')
      expect(button('宣发').disabled).toBe(false)
      const terminal = button('终端')
      expect(handoffs.disabled).toBe(true)
      expect(handoffs.title).toBe('远程项目暂不支持运行本地交办')
      expect(handoffs.querySelector('.activity-handoff-dot')).toBeNull()
      for (const removed of ['刷新', '同步', 'Bot', '会话']) expect(button(removed)).toBeNull()
      expect(terminal.disabled).toBe(true)
      expect(terminal.title).toBe('CodexHost 暂不提供远程终端')

      click(handoffs)
      expect(useUIStore.getState().activePanel).toBe('workspace-home')

      // Disabled locked tiles do not open a context menu that could bypass disabled state.
      useContextMenuStore.getState().hide('outside')
      const rightClick = (el: HTMLElement) =>
        act(() => {
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
        })
      rightClick(handoffs)
      expect(useContextMenuStore.getState().open).toBe(false)

      // Disabled pinned non-locked tile (e.g. terminal without PTY) still allows unpinning, not opening a panel.
      rightClick(terminal)
      expect(useContextMenuStore.getState()).toMatchObject({
        open: true,
        target: {
          kind: 'activity',
          activityId: 'new-terminal',
          capability: { pinned: true, panel: false },
        },
      })
      useContextMenuStore.getState().hide('outside')

      click(button('全部'))
      const note = document.querySelector('.activity-popup .remote-tools-note')?.textContent
      expect(note).toBe(
        '本地交办、App 开发、应用、后台、云服务、工作模式、定时调度和周期值守需要本地项目。',
      )
      const createBtn = document.querySelector<HTMLButtonElement>('.activity-popup .cap-new')!
      expect(createBtn.disabled).toBe(true)
      expect(createBtn.title).toBe('此工作空间不支持创建能力')

      const lockedButtons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.activity-popup .cap-locked'),
      )
      const popupHandoffs = lockedButtons.find((el) => el.textContent?.includes('交办'))!
      expect(popupHandoffs.disabled).toBe(true)
      expect(popupHandoffs.textContent).toContain('远程项目暂不支持运行本地交办')
      expect(lockedButtons.find((el) => el.textContent?.includes('项目 Bot'))?.disabled).toBe(false)

      for (const name of [
        'App 开发',
        '应用',
        '结构设计',
        '后台',
        '云服务',
        '定时调度',
        '周期值守',
      ]) {
        const item = popupButton(name)
        expect(item.disabled).toBe(true)
        expect(item.title).toBe('需要本地项目')
        expect(pin(name).disabled).toBe(true)
        rightClick(item)
        expect(useContextMenuStore.getState().open).toBe(false)
      }

      const popupIds = Array.from(
        document.querySelectorAll<HTMLElement>('.activity-popup [data-capability]'),
      ).map((el) => el.dataset.capability)
      expect(new Set(popupIds).size).toBe(popupIds.length)

      // Even if a stale local diary/company settingsSnapshot lingers in store, remote never leaks local space UI.
      act(() => {
        useWorkspaceStore.setState({
          settingsSnapshot: {
            workspacePath: '/project',
            customSpace: false,
            revision: null,
            status: 'saved',
            settings: { name: '空间', type: 'diary', version: 1 },
          },
        })
      })
      expect(container.querySelector('.activity-calendar')).toBeNull()
      expect(button('项目首页')).not.toBeNull()
      expect(button('今天')).toBeNull()

      act(() => {
        useWorkspaceStore.setState({
          settingsSnapshot: {
            workspacePath: '/project',
            customSpace: false,
            revision: null,
            status: 'saved',
            settings: { name: '公司', type: 'company', version: 1 },
          },
        })
      })
      expect(button('业务项目')).toBeNull()
      expect(button('项目首页')).not.toBeNull()

      // When remote PTY is available (e.g. CCLink online with shell.pty), terminal becomes enabled.
      act(() => {
        useWorkspaceStore.setState({
          remoteStatus: {
            state: 'online',
            compatibility: 'compatible',
            capabilities: {
              file: {
                tree: true,
                read: true,
                write: true,
                create: true,
                rename: true,
                delete: true,
              },
              agent: { session: true, stream: true },
              shell: { pty: true },
            },
          },
        })
      })
      expect(button('终端').disabled).toBe(false)
    } finally {
      useContextMenuStore.getState().hide('outside')
      act(() => root.unmount())
      act(() => useWorkspaceStore.setState(previousWorkspace))
    }
  })
})
