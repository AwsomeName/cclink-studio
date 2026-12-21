// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import * as ownerSignals from '../../features/owner/owner-signals'
import { showBotList } from '../../features/owner/bot-topbar-actions'
import { ActivityBar } from './ActivityBar'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { resume } from '../../features/work-task/custom/mode-library'
import { useToastStore } from '../common/Toast'
import { useUIStore, useWorkspaceStore, useTabStore } from '../../stores'
import { ProjectSessionsDock } from '../../features/agent-conversations/project-sessions-dock'
import { localWorkspaceRef } from '@shared/workspace-ref'

const workspace = localWorkspaceRef('/project')
const container = document.createElement('div')
let scheduledCount: number
let root: ReturnType<typeof createRoot>
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const popupButton = (name: string) =>
  document.querySelector<HTMLButtonElement>(`.activity-popup button[aria-label="${name}"]`)!
const checkbox = (name: string) =>
  document.querySelector<HTMLInputElement>(`.activity-popup input[aria-label="在顶部显示${name}"]`)!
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
          { mode: 'publishing', status: 'waiting' },
          { mode: 'board-check', status: 'waiting' },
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
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      expect(button('工作模式')).toBeNull()
      for (const name of ['写作', '文章发布', '视频创作', '结构设计', '模式', '更多'])
        expect(button(name).parentElement).toBe(grid)
      expect(
        container.querySelector(type === 'diary' ? '.activity-calendar' : '.company-grid'),
      ).not.toBeNull()
      click(button('文章发布'))
      click(button('模式'))
      click(checkbox('文章发布'))
      expect(grid.querySelector('[aria-label="文章发布"]')).toBeNull()
      expect(button('模式').getAttribute('aria-pressed')).toBe('true')
      expect(button('模式').querySelector('[role=status]')).not.toBeNull()
      click(checkbox('文章发布'))
      expect(button('文章发布').getAttribute('aria-pressed')).toBe('true')
    } finally {
      act(() => {
        useWorkspaceStore.setState({ settingsSnapshot })
        useFixedSpacesStore.setState({ spaces })
      })
    }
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
        '文件',
        '进度',
        '刷新',
        '同步',
        '设置',
        '交办',
        'Bot',
        '会话',
        '终端',
        '浏览器',
        '应用',
        '后台',
        '写作',
        '文章发布',
        '视频创作',
        '结构设计',
        '模式',
        '更多',
      ])
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      click(button('写作'))
      click(button('模式'))
      click(checkbox('写作'))
      expect(labels()).not.toContain('写作')
      expect(button('模式').getAttribute('aria-pressed')).toBe('true')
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
      '文件',
      '进度',
      '刷新',
      '同步',
      '设置',
      '交办',
      'Bot',
      '会话',
      '终端',
      '浏览器',
      '应用',
      '后台',
      '写作',
      '文章发布',
      '视频创作',
      '结构设计',
      '模式',
      '更多',
    ])
    expect(button('交办').querySelector('[role=status]')).toBeNull()
    expect(button('文章发布').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    expect(button('模式').querySelector('[role=status]')).toBeNull()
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
    click(button('更多'))
    expect(button('定时调度').querySelector('[role=status]')?.getAttribute('aria-label')).toBe(
      '1 个任务排队或运行中',
    )
    for (const label of ['网页事务', '浏览器'])
      expect(document.querySelector(`.activity-popup [aria-label="${label}"]`)).toBeNull()
    for (const label of ['终端记录', '数据源', '网站与账号']) expect(button(label)).toBeTruthy()
  })
  it('hides entries without changing the selected work and lets hidden modes open temporarily', async () => {
    await act(async () => root.render(<ActivityBar />))
    click(button('写作'))
    click(button('模式'))
    click(checkbox('写作'))
    click(checkbox('文章发布'))
    expect(container.querySelector('button[aria-label="写作"]')).toBeNull()
    expect(useUIStore.getState().activePanel).toBe('writing')
    expect(button('模式').getAttribute('aria-pressed')).toBe('true')
    expect(button('模式').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    click(popupButton('文章发布'))
    expect(useUIStore.getState().activePanel).toBe('article-publishing')
    expect(useUIStore.getState().hiddenWorkModes).toEqual(['writing', 'article-publishing'])
    expect(document.querySelector('.activity-popup')).toBeNull()
    click(button('模式'))
    const [hide, show] = document.querySelectorAll<HTMLButtonElement>(
      '.project-mode-heading button',
    )
    click(hide)
    expect(container.querySelectorAll('.project-grid button')).toHaveLength(15)
    click(show)
    expect(container.querySelectorAll('.project-grid button')).toHaveLength(19)
    expect(button('模式').querySelector('[role=status]')).toBeNull()
    expect(button('文章发布').getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps legacy panels and their badges out of the menu, even after restoring a project', async () => {
    const previous = useUIStore.getState()
    try {
      useUIStore.setState({ activePanel: 'production', hiddenWorkModes: ['production', 'writing'] })
      await act(async () => root.render(<ActivityBar />))
      expect(
        button('文章发布').querySelector('[role=status]')?.getAttribute('aria-label'),
      ).toContain('1 件等你确认')
      click(button('模式'))
      expect(button('周期值守')).toBeNull()
      expect(button('硬件生产')).toBeNull()
      expect(button('产品设计')).toBeNull()
      expect(checkbox('写作').checked).toBe(false)
      click(popupButton('结构设计'))
      expect(useUIStore.getState().activePanel).toBe('product-shape')
      act(() => useUIStore.setState({ activePanel: 'longterm' }))
      expect(button('模式')).toBeTruthy()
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
          [...container.querySelectorAll('.standard-project-grid button.active')].map(
            (e) => e.textContent,
          )
        expect(selected()).toEqual([label])
        click(button('结构设计'))
        expect(selected()).toEqual(['结构设计'])
        click(button('模式'))
        click(checkbox('结构设计'))
        expect(selected()).toEqual(['模式'])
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
    const trigger = button('模式')
    const press = (target: HTMLElement, key: string) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    press(trigger, 'ArrowDown')
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(popupButton('写作'))
    for (const item of document.querySelectorAll<HTMLElement>(
      '.activity-popup button, .activity-popup input',
    ))
      item.checkVisibility = () => true
    press(popupButton('写作'), 'ArrowDown')
    expect(document.activeElement).toBe(checkbox('写作'))
    press(checkbox('写作'), 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('文章发布'))
    press(popupButton('文章发布'), 'Escape')
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
  it('collapses the sidebar when the top bar Bot list is clicked twice', () => {
    useUIStore.setState({ agentPanelMode: 'right' })
    showBotList(true)
    expect(useUIStore.getState()).toMatchObject({ activePanel: 'bots', sidebarVisible: true })
    showBotList(true)
    expect(useUIStore.getState()).toMatchObject({ activePanel: 'bots', sidebarVisible: false })
  })
  it.each([0, 1, 99, 100])(
    'shows the runtime count %d on the scheduled menu item',
    async (count) => {
      scheduledCount = count
      await act(async () => root.render(<ActivityBar />))
      click(button('更多'))
      const badge = button('定时调度').querySelector('[role=status]')
      if (!count) expect(badge).toBeNull()
      else {
        expect(badge?.textContent).toBe(count > 99 ? '99+' : String(count))
        expect(badge?.getAttribute('aria-label')).toBe(`${count} 个任务排队或运行中`)
      }
    },
  )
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
})
