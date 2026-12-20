// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import * as ownerSignals from '../../features/owner/owner-signals'
import { showBotList } from '../../features/owner/bot-topbar-actions'
import { ActivityBar } from './ActivityBar'
import { useUIStore, useWorkspaceStore, useTabStore } from '../../stores'
import { ProjectSessionsDock } from '../../features/agent-conversations/project-sessions-dock'
import { localWorkspaceRef } from '@shared/workspace-ref'

const workspace = localWorkspaceRef('/project')
const container = document.createElement('div')
let scheduledCount: number
let root: ReturnType<typeof createRoot>
const button = (label: string) =>
  document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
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
  })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
describe('ActivityBar', () => {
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
    ).toEqual(['项目首页', '应用', '后台', '进度', '交办', 'Bot', '文件', '浏览器'])
    expect(button('交办').querySelector('[role=status]')).toBeNull()
    expect(button('工作模式').textContent).toContain('1 待确认')
    click(button('工作模式'))
    expect(button('文章发布').textContent).toContain('1')
    click(button('文章发布'))
    expect(button('文章发布').classList.contains('active')).toBe(true)
    expect(document.querySelector('.activity-popup')).toBeNull()
    const tab = useTabStore.getState().activeTabId
    click(button('文章发布'))
    click(
      document.querySelector<HTMLButtonElement>('.activity-popup button[aria-label="文章发布"]')!,
    )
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
  it('keeps legacy panels and their badges out of the menu, even after restoring a project', async () => {
    const previous = useUIStore.getState()
    try {
      useUIStore.setState({ activePanel: 'production', hiddenWorkModes: ['production', 'writing'] })
      await act(async () => root.render(<ActivityBar />))
      expect(button('工作模式').textContent).toContain('1 待确认')
      click(button('工作模式'))
      expect(button('周期值守')).toBeNull()
      expect(button('硬件生产')).toBeNull()
      expect(button('产品设计')).toBeNull()
      expect(button('写作').closest('details')).toBeTruthy()
      click(button('结构设计'))
      expect(useUIStore.getState().activePanel).toBe('product-shape')
      act(() => useUIStore.setState({ activePanel: 'longterm' }))
      expect(button('工作模式')).toBeTruthy()
    } finally {
      act(() => useUIStore.setState(previous))
    }
  })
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
        useTabStore.setState({ tabs: previous.tabs, activeTabId: previous.activeTabId })
      }
    },
  )
  it('returns keyboard focus to the work mode row after Escape', async () => {
    await act(async () => root.render(<ActivityBar />))
    const trigger = button('工作模式')
    const press = (target: HTMLElement, key: string) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
      })
    press(trigger, 'ArrowDown')
    await act(() => new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve())))
    expect(document.activeElement).toBe(button('写作'))
    for (const item of document.querySelectorAll<HTMLElement>('.activity-popup button'))
      item.checkVisibility = () => true
    press(button('写作'), 'ArrowDown')
    expect(document.activeElement).toBe(button('文章发布'))
    press(button('文章发布'), 'Escape')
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
