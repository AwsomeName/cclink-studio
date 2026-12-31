// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import * as projectSignals from '../../features/project-affair/project-blockers'
import { defaultCapabilities } from '../../stores/capability-layout'
import { useCapabilities } from '../../features/custom-capability/custom-capability-store'
import { ActivityBar } from './ActivityBar'
import { useCustomNavigation } from '../../features/personal-app/custom-navigation'
import {
  standaloneSpace,
  useDiaryNavigation,
} from '../../features/workspace-open/personal-diary-navigation'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-store'
import { useToastStore } from '../common/Toast'
import { useUIStore, useWorkspaceStore, useTabStore, useCommandStore } from '../../stores'
import { createShellContextCommands } from '../../features/context-actions/domains/shell-context-actions'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { ProjectSessionsDock } from '../../features/agent-conversations/project-sessions-dock'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'

const promotionNames = ['素材库', '选题排期', '多平台写稿', '投稿管理']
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
const home = () => container.querySelector<HTMLButtonElement>('.activity-nav .activity-home')!
const selector = () => container.querySelector<HTMLButtonElement>('.cap-select-btn')!
const openList = () => {
  click(selector())
  return document.querySelector<HTMLElement>('[role=listbox]')!
}
const choose = (name: string) => {
  openList()
  click(popupButton(name))
}
const press = (target: HTMLElement, key: string) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  })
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
    companyWorkspace: {
      onChanged: () => () => {},
      listDashboards: async () => ({ success: true, data: [] }),
    },
    localBackends: {
      workspace: async () => ({
        ok: true,
        value: {
          products: [{ id: 'service', path: '/fixture', name: '测试入口' }],
          items: [{ id: 'service', state: 'running' }],
        },
      }),
    },
    projectAffair: {
      listProjectAffairs: async () => ({ success: true, data: [] }),
      onChanged: () => () => undefined,
    },
    workTask: {
      list: async () => ({
        success: true,
        data: [
          { path: 'shape', title: '零件', mode: 'part-edit', status: 'waiting' },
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
  useWorkspaceStore.setState({
    activeWorkspaceRef: workspace,
    settingsSnapshot: {
      workspacePath: workspace.path,
      settings: { version: 1 as const, name: '项目', type: 'general' as const },
      revision: null,
      status: 'saved' as const,
    },
  })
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
  it('keeps optional capabilities in the directory until pinned in a general project', async () => {
    useUIStore.setState({ capabilities: defaultCapabilities() })
    await act(async () => root.render(<ActivityBar />))
    const labels = () => {
      const list = openList()
      const names = Array.from(list.querySelectorAll('button'), (b) => b.getAttribute('aria-label'))
      click(selector())
      return names
    }
    const defaults = ['默认能力', '文件', '交办', '终端', '浏览器', '前端', '后端', '写作']
    const optional = ['App 开发', '进度', '视频创作']
    expect(labels()).toEqual(defaults)
    click(button('全部'))
    for (const name of optional) {
      expect(popupButton(name).disabled).toBe(false)
      click(pin(name))
    }
    click(button('全部'))
    expect(labels()).toEqual([...defaults, ...optional])
    click(button('全部'))
    click(document.querySelector<HTMLButtonElement>('.cap-directory footer button')!)
    click(button('全部'))
    expect(labels()).toEqual(defaults)
  })

  it.each(['electronics', 'company', 'diary'] as const)(
    'preserves specialized recommendations for %s',
    async (type) => {
      const { settingsSnapshot } = useWorkspaceStore.getState()
      try {
        useWorkspaceStore.setState({
          settingsSnapshot: {
            workspacePath: '/project',
            customSpace: false,
            revision: null,
            status: 'saved',
            settings: { name: '空间', type, version: 1 },
          },
        })
        useUIStore.setState({ capabilities: defaultCapabilities() })
        await act(async () => root.render(<ActivityBar />))
        openList()
        expect(button('视频创作')).toBeTruthy()
        if (type !== 'diary') {
          expect(button('App 开发')).toBeTruthy()
          expect(button('进度')).toBeTruthy()
        }
        if (type === 'electronics') {
          expect(button('硬件生产')).toBeTruthy()
          expect(button('结构设计')).toBeTruthy()
        }
        expect(button('文章发布')).toBeNull()
        if (type === 'diary') expect(button('日记')).toBeTruthy()
      } finally {
        act(() => useWorkspaceStore.setState({ settingsSnapshot }))
      }
    },
  )

  it.each([
    { bound: true, standalone: false },
    { bound: false, standalone: false },
    { bound: true, standalone: true },
  ])(
    'keeps one diary schedule pin in order (bound $bound, standalone $standalone)',
    async ({ bound, standalone }) => {
      const { personal } = useDiaryNavigation.getState()
      const label = standalone ? '定时任务' : '定时整理'
      const neighbor = standalone ? '文件' : '今天'
      const { settingsSnapshot } = useWorkspaceStore.getState()
      const { spaces } = useFixedSpacesStore.getState()
      try {
        useFixedSpacesStore.setState({
          spaces: {
            version: 1,
            personal: bound ? { workspacePath: '/project', projectId: 'project' } : null,
            company: null,
            legacyDefaultPath: '',
          },
        })
        useWorkspaceStore.setState({
          settingsSnapshot: {
            workspacePath: '/project',
            customSpace: false,
            revision: null,
            status: 'saved',
            settings: { name: '空间', type: 'diary', version: 1 },
          },
        })
        if (standalone)
          useDiaryNavigation.setState({ personal: { path: '/project', layout: standaloneSpace } })
        useUIStore.getState().hydrateFromWorkspaceState({
          capabilities: standalone
            ? { order: ['longterm', 'files'], visible: ['longterm'] }
            : {
                order: ['longterm', 'diary:今天', 'diary:定时整理'],
                visible: ['longterm', 'diary:今天'],
                hidden: ['diary:定时整理'],
              },
        })
        await act(async () => root.render(<ActivityBar />))
        const grid = openList()
        const labels = Array.from(grid.querySelectorAll('button'), (b) =>
          b.getAttribute('aria-label'),
        )
        expect(labels.slice(1, 3)).toEqual([label, neighbor])
        expect(labels.filter((v) => v === '定时任务' || v === '定时整理')).toEqual([label])
        if (standalone) {
          click(button(label))
          expect(useUIStore.getState().activePanel).toBe('scheduled-tasks')
        }
        click(button('全部'))
        expect(popupButton(standalone ? '定时整理' : '定时任务')).toBeNull()
        click(pin(label))
        expect(pin(label).getAttribute('aria-pressed')).toBe('false')
        click(pin(label))
        expect(pin(label).getAttribute('aria-pressed')).toBe('true')
      } finally {
        act(() => {
          useDiaryNavigation.setState({ personal })
          useFixedSpacesStore.setState({ spaces })
          useWorkspaceStore.setState({ settingsSnapshot })
        })
      }
    },
  )
  it('selects without resizing, skips the current waiting count and returns to the workspace home', async () => {
    const previous = useTabStore.getState()
    try {
      await act(async () => root.render(<ActivityBar />))
      expect([...container.querySelectorAll('.activity-nav > button')]).toEqual([
        home(),
        selector(),
        button('全部'),
      ])
      expect(home().getAttribute('aria-label')).toBe('默认能力')
      expect(home().getAttribute('aria-pressed')).toBe('true')
      expect(home().title).toBe('普通模式 · 首页与项目会话')
      expect(home().querySelectorAll('svg')).toHaveLength(1)
      expect(selector().querySelectorAll('svg')).toHaveLength(1)
      expect(selector().firstElementChild?.className).toBe('activity-nav-current')
      expect(container.querySelector('.activity-grid')).toBeNull()
      expect(selector().textContent).toBe('默认能力')
      expect(selector().querySelector('[role=status]')?.getAttribute('data-count')).toBe('1')
      expect(button('全部').querySelector('[role=status]')?.getAttribute('data-count')).toBe('1')
      press(selector(), 'ArrowDown')
      await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
      expect(document.activeElement).toBe(popupButton('默认能力'))
      expect(home().querySelector('svg')!.innerHTML).toBe(
        popupButton('默认能力').querySelector('svg')!.innerHTML,
      )
      const shapeIcon = popupButton('结构设计').querySelector('svg')!.innerHTML
      press(popupButton('默认能力'), 'ArrowUp')
      expect(document.activeElement).toBe(popupButton('结构设计'))
      press(popupButton('结构设计'), 'Escape')
      expect(document.activeElement).toBe(selector())
      choose('结构设计')
      expect(document.querySelector('.activity-popup')).toBeNull()
      expect(selector().textContent).toBe('结构设计')
      expect(home().getAttribute('aria-pressed')).toBe('false')
      expect(selector().querySelectorAll('svg')).toHaveLength(2)
      expect(selector().querySelector('svg')!.innerHTML).toBe(shapeIcon)
      expect(selector().querySelector('[role=status]')).toBeNull()
      choose('结构设计')
      expect(useUIStore.getState().activePanel).toBe('product-shape')
      choose('默认能力')
      expect(selector().textContent).toBe('默认能力')
      expect(home().getAttribute('aria-pressed')).toBe('true')
      expect(selector().querySelectorAll('svg')).toHaveLength(1)
      expect(useUIStore.getState().activePanel).toBe('workspace-home')
      expect(useTabStore.getState().getActiveTab()?.type).toBe('workspace-home')
    } finally {
      act(() => useTabStore.setState(previous))
    }
  })

  it.each([
    { label: '文件', layer: 'select' as const },
    { label: '后端', layer: 'all' as const },
  ])(
    'returns to default capability from $label and closes the $layer popup via home',
    async ({ label, layer }) => {
      useUIStore.setState({
        capabilities: { legacy: false, visible: [], order: [], hidden: ['backend-hosting'] },
      })
      const previous = useTabStore.getState()
      try {
        await act(async () => root.render(<ActivityBar />))
        if (layer === 'select') choose(label)
        else {
          click(button('全部'))
          click(popupButton(label))
        }
        expect(selector().textContent).toBe(label)
        expect(home().getAttribute('aria-pressed')).toBe('false')
        const trigger = layer === 'select' ? selector() : button('全部')
        click(trigger)
        expect(trigger.getAttribute('aria-expanded')).toBe('true')
        click(home())
        expect(document.querySelector('.activity-popup')).toBeNull()
        expect(trigger.getAttribute('aria-expanded')).toBe('false')
        expect(document.activeElement).toBe(home())
        expect(home().getAttribute('aria-pressed')).toBe('true')
        expect(selector().textContent).toBe('默认能力')
        expect(useUIStore.getState().activePanel).toBe('workspace-home')
        expect(useTabStore.getState().getActiveTab()?.type).toBe('workspace-home')
      } finally {
        act(() => useTabStore.setState(previous))
      }
    },
  )

  it('ignores a home click from the previous workspace generation', async () => {
    const { generation } = useWorkspaceStore.getState()
    const previous = useTabStore.getState()
    try {
      await act(async () => root.render(<ActivityBar />))
      choose('文件')
      const staleHome = home()
      act(() => {
        useWorkspaceStore.setState({ generation: generation + 1 })
        staleHome.click()
      })
      expect(useUIStore.getState().activePanel).toBe('files')
      expect(selector().textContent).toBe('文件')
    } finally {
      act(() => {
        useWorkspaceStore.setState({ generation })
        useTabStore.setState(previous)
      })
    }
  })

  it('keeps historical video and writing out of pending actions while linking the exact live board', async () => {
    const previous = useTabStore.getState()
    const list = vi.fn()
    vi.stubGlobal('cclinkStudio', {
      ...window.cclinkStudio,
      mediaProjects: { list },
      workTask: {
        ...window.cclinkStudio.workTask,
        list: async () => ({
          success: true,
          data: [
            { path: '/project/clip.work.md', title: '短片', mode: 'ai-video', status: 'waiting' },
            { path: '/project/book.work.md', title: '文章', mode: 'writing', status: 'waiting' },
            {
              path: '/project/board.work.md',
              title: '主板',
              mode: 'board-check',
              status: 'waiting',
            },
          ],
        }),
      },
    })
    try {
      await act(async () => root.render(<ActivityBar />))
      openList()
      click(document.querySelector<HTMLButtonElement>('.cap-manage')!)
      expect(document.querySelector('.cap-alerts button[title="短片"]')).toBeNull()
      expect(document.querySelector('.cap-alerts button[title="文章"]')).toBeNull()
      click(document.querySelector<HTMLButtonElement>('.cap-alerts button[title="主板"]')!)
      expect(selector().textContent).toBe('硬件生产')
      expect(document.querySelector('.activity-popup')).toBeNull()
      expect(useTabStore.getState().getActiveTab()?.filePath).toBe('/project/board.work.md')
      expect(list).not.toHaveBeenCalled()
    } finally {
      act(() => useTabStore.setState(previous))
    }
  })

  it('keeps a temporary capability under a terminal until home clears the origin', async () => {
    useUIStore.setState({
      capabilities: { legacy: false, visible: [], order: [], hidden: ['backend-hosting'] },
    })
    const previous = useTabStore.getState()
    const command = vi
      .spyOn(useCommandStore.getState(), 'executeCommand')
      .mockImplementation(async () => {
        useTabStore.getState().openTab({ type: 'terminal', title: '终端', icon: '' })
        return { ok: true }
      })
    try {
      await act(async () => root.render(<ActivityBar />))
      click(button('全部'))
      click(popupButton('后端'))
      expect(selector().textContent).toBe('后端')
      expect(openList().textContent).toContain('当前临时打开')
      click(popupButton('终端'))
      expect(command).toHaveBeenCalledWith('terminal.newTab', { source: 'toolbar' })
      const terminal = useTabStore.getState().getActiveTab()!
      expect(terminal.type).toBe('terminal')
      expect(selector().textContent).toBe('后端')
      expect(document.querySelector('.activity-popup')).toBeNull()
      click(home())
      expect(useTabStore.getState().getActiveTab()?.type).toBe('workspace-home')
      act(() => useTabStore.getState().activateTab(terminal.id))
      expect(useTabStore.getState().getActiveTab()?.type).toBe('terminal')
      expect(selector().textContent).toBe('默认能力')
      expect(home().getAttribute('aria-pressed')).toBe('true')
      click(home())
      expect(useTabStore.getState().getActiveTab()?.type).toBe('workspace-home')
      expect(useUIStore.getState().capabilities.visible).toEqual([])
    } finally {
      act(() => useTabStore.setState(previous))
    }
  })

  it('requests direct frontend navigation from the capability directory', async () => {
    const previous = useTabStore.getState()
    try {
      useTabStore.setState({ tabs: [], activeTabId: null })
      await act(async () => root.render(<ActivityBar />))
      choose('前端')
      expect(useTabStore.getState().getActiveTab()).toMatchObject({
        type: 'frontend-hosting',
        workspaceRef: workspace,
      })
    } finally {
      act(() => useTabStore.setState(previous))
    }
  })
  it('opens one local cloud services tab from the capability directory', async () => {
    const previous = useTabStore.getState()
    try {
      await act(async () => root.render(<ActivityBar />))
      choose('后端')
      click(button('全部'))
      click(popupButton('后端'))
      const tabs = useTabStore.getState().tabs.filter((t) => t.type === 'backend-hosting')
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
  ] as const)('uses the same capability selector for %s (bound space: %s)', async (type, bound) => {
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
      const grid = openList()
      expect(button('宣发')).toBeNull()
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      expect(button('工作模式')).toBeNull()
      expect(Boolean(button('看板'))).toBe(type === 'company')
      const shortcuts = container.querySelector('.company-shortcuts')
      expect(Boolean(shortcuts)).toBe(bound && type === 'company')
      if (shortcuts) {
        expect(shortcuts.textContent).toContain('测试入口')
        expect(shortcuts.querySelector('[data-state="running"]')).not.toBeNull()
      }
      for (const name of ['写作', '视频创作', '结构设计'])
        expect(button(name).parentElement).toBe(grid)
      expect(
        document.querySelector(type === 'diary' ? '.activity-calendar' : '[aria-label="业务项目"]'),
      ).not.toBeNull()
      click(button('结构设计'))
      click(button('全部'))
      click(pin('结构设计'))
      expect(pin('结构设计').getAttribute('aria-pressed')).toBe('false')
      expect(button('全部').getAttribute('aria-pressed')).toBe('true')
      expect(button('全部').querySelector('[role=status]')).not.toBeNull()
      click(pin('结构设计'))
      expect(button('结构设计').getAttribute('aria-pressed')).toBe('true')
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
        Array.from(openList().querySelectorAll('button'), (b) => b.getAttribute('aria-label'))
      expect(labels()).toEqual([
        '默认能力',
        'App 开发',
        '文件',
        '进度',
        '交办',
        '终端',
        '浏览器',
        '前端',
        '后端',
        '写作',
        '视频创作',
        '结构设计',
      ])
      expect(container.querySelector('.activity-tools-row')).toBeNull()
      click(button('写作'))
      click(button('全部'))
      click(pin('写作'))
      expect(pin('写作').getAttribute('aria-pressed')).toBe('false')
      expect(button('全部').getAttribute('aria-pressed')).toBe('true')
      click(popupButton('写作'))
      expect(useUIStore.getState().activePanel).toBe('writing')
      act(() => useWorkspaceStore.setState({ settingsSnapshot }))
      expect(labels().at(-1)).toBe('写作')
      expect(document.querySelector('[role=listbox]')?.textContent).toContain('当前临时打开')
      expect(button('结构设计')).toBeTruthy()
    } finally {
      act(() => {
        useWorkspaceStore.setState({ settingsSnapshot })
        useCustomNavigation.setState({ current })
      })
    }
  })

  it('keeps entries visible, selects a work mode, and closes only the selected panel', async () => {
    const blockers = vi
      .spyOn(projectSignals, 'useProjectBlockers')
      .mockReturnValue({ total: 2, blocked: [] })
    await act(async () => root.render(<ActivityBar />))
    const list = openList()
    expect(blockers).toHaveBeenCalled()
    expect(button('交办').querySelector('.activity-handoff-dot')).not.toBeNull()
    expect([...list.querySelectorAll('button')].map((el) => el.getAttribute('aria-label'))).toEqual(
      [
        '默认能力',
        'App 开发',
        '文件',
        '进度',
        '交办',
        '终端',
        '浏览器',
        '前端',
        '后端',
        '写作',
        '视频创作',
        '结构设计',
      ],
    )
    expect(button('交办').querySelector('[role=status]')).toBeNull()
    expect(button('结构设计').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    expect(button('全部').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '1 件等你确认',
    )
    click(button('结构设计'))
    expect(selector().textContent).toBe('结构设计')
    expect(document.querySelector('.activity-popup')).toBeNull()
    const tab = useTabStore.getState().activeTabId
    act(() => useUIStore.getState().showProjectNav())
    expect(useUIStore.getState()).toMatchObject({
      sidebarVisible: true,
      activePanel: 'workspace-home',
    })
    expect(useTabStore.getState().activeTabId).toBe(tab)
    click(button('全部'))
    expect(button('定时任务').querySelector('[role=status]')?.getAttribute('aria-label')).toBe(
      '1 个任务排队或运行中',
    )
    expect(popupButton('网页事务')).toBeNull()
    expect(popupButton('浏览器')).toBeTruthy()
    for (const label of ['终端记录', '数据源', '网站与账号']) expect(button(label)).toBeTruthy()
  })
  it('hides entries without changing the selected work and lets hidden modes open temporarily', async () => {
    await act(async () => root.render(<ActivityBar />))
    choose('写作')
    click(button('全部'))
    click(pin('写作'))
    click(pin('结构设计'))
    expect(container.querySelector('button[aria-label="写作"]')).toBeNull()
    expect(useUIStore.getState().activePanel).toBe('writing')
    expect(button('全部').getAttribute('aria-pressed')).toBe('true')
    expect(button('全部').querySelector('[role=status]')?.getAttribute('aria-label')).toContain(
      '2 件等你确认',
    )
    click(popupButton('结构设计'))
    expect(useUIStore.getState().activePanel).toBe('product-shape')
    expect(useUIStore.getState().hiddenWorkModes).toEqual(['writing', 'product-shape'])
    expect(document.querySelector('.activity-popup')).toBeNull()
    click(button('全部'))
    click(document.querySelector<HTMLButtonElement>('.cap-directory footer button')!)
    const grid = document.querySelector('.cap-directory section')!
    expect(grid.querySelectorAll('button[data-capability]')).toHaveLength(8)
    for (const id of [
      'default',
      'files',
      'handoffs',
      'new-terminal',
      'browser',
      'frontend-hosting',
      'backend-hosting',
      'writing',
    ])
      expect(grid.querySelector(`button[data-capability="${id}"]`)).toBeTruthy()
    expect(button('全部').getAttribute('aria-pressed')).toBe('true')
    expect(pin('交办')).toBeNull()
    for (const removed of ['刷新', '同步', 'Bot', '会话']) {
      expect(button(removed)).toBeNull()
      expect(popupButton(removed)).toBeNull()
    }
    click(pin('结构设计'))
    expect(button('结构设计').getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps legacy panels reachable after restoring a project', async () => {
    const previous = useUIStore.getState()
    try {
      previous.hydrateFromWorkspaceState({
        activePanel: 'production',
        hiddenWorkModes: ['production', 'writing'],
      })
      await act(async () => root.render(<ActivityBar />))
      openList()
      expect(
        button('结构设计').querySelector('[role=status]')?.getAttribute('aria-label'),
      ).toContain('1 件等你确认')
      click(button('全部'))
      expect(popupButton('定时任务')).toBeTruthy()
      expect(popupButton('硬件生产')).toBeTruthy()
      expect(button('产品设计')).toBeNull()
      expect(pin('写作').getAttribute('aria-pressed')).toBe('false')
      click(popupButton('结构设计'))
      expect(useUIStore.getState().activePanel).toBe('product-shape')
      act(() => useUIStore.setState({ activePanel: 'scheduled-tasks' }))
      expect(button('全部')).toBeTruthy()
    } finally {
      act(() => useUIStore.setState(previous))
    }
  })
  it.each([
    ['frontend-hosting', '前端'],
    ['backend-hosting', '后端'],
    ['workspace-frontend', '默认能力'],
  ] as const)(
    'shows a single current capability when leaving %s for a work mode',
    async (type, label) => {
      const previous = useTabStore.getState()
      useTabStore.setState({
        tabs: [{ id: 'project-page', type, title: label, icon: '' }],
        activeTabId: 'project-page',
      })
      try {
        await act(async () => root.render(<ActivityBar />))
        const selected = () => [selector().textContent]
        expect(selected()).toEqual([label])
        choose('结构设计')
        expect(selected()).toEqual(['结构设计'])
        click(button('全部'))
        click(pin('结构设计'))
        expect(selected()).toEqual(['结构设计'])
        expect(button('全部').getAttribute('aria-pressed')).toBe('true')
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
        openList()
        const selected = activePanel !== 'files'
        expect(button('进度').classList.contains('active')).toBe(selected)
        expect(button('进度').getAttribute('aria-selected')).toBe(String(selected))
        expect(popupButton('默认能力').classList.contains('active')).toBe(false)
        expect(button('文件').classList.contains('active')).toBe(!selected)
      } finally {
        act(() => useTabStore.setState({ tabs: previous.tabs, activeTabId: previous.activeTabId }))
      }
    },
  )
  it('closes All only on successful activity.open, including repeated mouse and keyboard opens', async () => {
    const previous = useCommandStore.getState()
    const menu = useContextMenuStore.getState
    useCommandStore.getState().registerCommands(createShellContextCommands())
    try {
      await act(async () => root.render(<ActivityBar />))
      const trigger = button('全部')
      const invoke = async (event: Event, command?: string) => {
        await act(async () => {
          popupButton('文件').dispatchEvent(event)
          const { target } = menu()
          expect(target).toMatchObject({ kind: 'activity', activityId: 'files' })
          menu().hide(command ? 'execute' : 'escape')
          if (command)
            expect(
              (
                await useCommandStore
                  .getState()
                  .executeCommand(command, { source: 'context-menu', target: target! })
              ).ok,
            ).toBe(true)
        })
      }
      const mouse = () => new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      click(trigger)
      await invoke(mouse())
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      await invoke(mouse(), 'activity.hideWorkMode')
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      await invoke(mouse(), 'activity.open')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      click(trigger)
      await invoke(
        new KeyboardEvent('keydown', {
          key: 'F10',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
        'activity.open',
      )
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    } finally {
      useCommandStore.setState(previous, true)
    }
  })
  it('returns keyboard focus to the work mode row after Escape', async () => {
    await act(async () => root.render(<ActivityBar />))
    const trigger = button('全部')
    press(trigger, 'ArrowDown')
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
    const input = document.querySelector<HTMLInputElement>('.cap-directory input')!
    expect(document.activeElement).toBe(input)
    press(input, 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('默认能力'))
    press(popupButton('默认能力'), 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('App 开发'))
    press(popupButton('App 开发'), 'ArrowDown')
    expect(document.activeElement).toBe(popupButton('文件'))
    press(popupButton('文件'), 'Escape')
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })
  it('restores old layouts while keeping the supervisor in the top bar', async () => {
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
    const grid = openList()
    expect(
      [...grid.querySelectorAll('button')].slice(0, 4).map((b) => b.dataset.capability),
    ).toEqual(['default', 'browser', 'files', 'handoffs'])
    expect(button('后端')).toBeTruthy()
    expect(button('写作')).toBeNull()
    const toggle = selector()
    click(toggle)
    expect(toggle.textContent).toContain('默认能力')
    click(button('全部'))
    for (const id of retired) expect(document.querySelector(`[data-capability="${id}"]`)).toBeNull()
    const locked = [...document.querySelectorAll<HTMLButtonElement>('.cap-locked')]
    expect(locked.map((b) => b.textContent)).toEqual(['默认能力常驻', '交办常驻'])
    click(locked[1])
    expect(useUIStore.getState().activePanel).toBe('handoffs')
    expect(toggle.textContent).toContain('交办')
    click(button('全部'))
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
        openList()
        expect(button('项目 Bot')).toBeNull()
      } finally {
        act(() => useFixedSpacesStore.setState({ spaces }))
      }
    },
  )
  it.each([0, 1, 99, 100])(
    'shows the runtime count %d on the scheduled menu item',
    async (count) => {
      scheduledCount = count
      await act(async () => root.render(<ActivityBar />))
      click(button('全部'))
      const badge = button('定时任务').querySelector('[role=status]')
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
    const previousCapabilities = useCapabilities.getState()
    useCapabilities.setState({
      root: remote,
      items: [
        {
          id: 'demo',
          identity: 'custom-html:demo',
          name: '远程清单',
          description: '',
          status: 'unchecked',
        },
      ],
    })
    vi.spyOn(projectSignals, 'useProjectBlockers').mockReturnValue({ total: 2, blocked: [] })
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

      openList()
      const handoffs = button('交办')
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
      for (const name of promotionNames) expect(popupButton(name).disabled).toBe(false)
      const note = document.querySelector('.activity-popup .remote-tools-note')?.textContent
      expect(note).toContain('能力页面只读')
      expect(popupButton('远程清单').disabled).toBe(false)
      const createBtn = document.querySelector<HTMLButtonElement>('.activity-popup .cap-new')!
      expect(createBtn.disabled).toBe(true)
      expect(createBtn.title).toBe('当前连接没有可用的远端 Agent，无法新建能力')

      const lockedButtons = Array.from(
        document.querySelectorAll<HTMLButtonElement>('.activity-popup .cap-locked'),
      )
      const popupHandoffs = lockedButtons.find((el) => el.textContent?.includes('交办'))!
      expect(popupHandoffs.disabled).toBe(true)
      expect(popupHandoffs.textContent).toContain('远程项目暂不支持运行本地交办')
      expect(lockedButtons.some((el) => el.textContent?.includes('项目 Bot'))).toBe(false)

      for (const name of ['App 开发', '前端', '结构设计', '后端', '定时任务']) {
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
      expect(popupButton('默认能力')).not.toBeNull()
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
      expect(button('项目')).toBeNull()
      expect(popupButton('默认能力')).not.toBeNull()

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
      act(() => useCapabilities.setState(previousCapabilities))
      useContextMenuStore.getState().hide('outside')
      act(() => root.unmount())
      act(() => useWorkspaceStore.setState(previousWorkspace))
    }
  })
})
