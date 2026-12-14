// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useToastStore } from '../../components/common/Toast'
import { AppSidebarSections } from './app-sidebar-sections'
import { useWorkbenchWindowStore } from '../../stores/workbench-window-store'
import { useWorkspaceStore } from '../../stores'
import { OpenPages } from './open-pages'
import { useTabStore, useUIStore } from '../../stores'
import { useFoldedTabStrip } from '../../components/workbench/TabBar'
import { closeTabWithDraftPolicy } from '../../utils/close-tab'
import { showTabMenu } from './show-tab-menu'
vi.mock('../../utils/close-tab', () => ({ closeTabWithDraftPolicy: vi.fn() }))
vi.mock('./show-tab-menu', () => ({ showTabMenu: vi.fn() }))
const el = document.createElement('div')
let root: ReturnType<typeof createRoot>
beforeEach(() => {
  document.body.append(el)
  root = createRoot(el)
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  useTabStore.setState({
    tabs: [{ id: 'web', type: 'browser', icon: '', title: '网页' }],
    activeTabId: null,
  })
  useUIStore.setState({ openPagesExpanded: true })
})
afterEach(() => {
  act(() => root.unmount())
  el.remove()
  vi.unstubAllGlobals()
})
it('routes middle clicks and both menu triggers to the workbench actions', async () => {
  await act(async () => root.render(<OpenPages hasPanel={false} />))
  const button = el.querySelector('button[data-open-page]')!
  for (const [type, which] of [
    ['auxclick', 1],
    ['contextmenu', 2],
  ] as const)
    button.dispatchEvent(
      new MouseEvent(type, { button: which, bubbles: true, clientX: 5, clientY: 8 }),
    )
  expect(closeTabWithDraftPolicy).toHaveBeenCalledWith('web')
  expect(showTabMenu).toHaveBeenCalledWith('web', 5, 8, button)
  button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }))
  expect(showTabMenu).toHaveBeenCalledTimes(2)
})
it('exposes the four creation handlers and the recovery and panel entries', async () => {
  const onNewBrowser = vi.fn()
  useFoldedTabStrip.setState({
    handlers: {
      onNewBrowser,
      onNewDesktop: vi.fn(),
      onNewDocument: vi.fn(),
      onNewTerminal: vi.fn(),
    },
  })
  await act(async () => root.render(<OpenPages hasPanel />))
  await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="新建页面"]')!.click())
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('.activity-popup button'))
  expect(buttons.map((b) => b.textContent)).toEqual([
    '网页',
    'Markdown 草稿',
    '终端',
    '远程桌面',
    '重新打开关闭的页面',
    '收藏与浏览记录',
    '终端管理',
  ])
  expect(buttons[4].disabled).toBe(true)
  act(() => buttons[0].click())
  expect(onNewBrowser).toHaveBeenCalledOnce()
})
it('moves focus among pins and rows and activates a row without changing the sidebar panel', async () => {
  const pin = { id: 'pin', type: 'editor' as const, title: '草稿', icon: '', pinned: true }
  useTabStore.setState({ tabs: [pin, ...useTabStore.getState().tabs] })
  useUIStore.setState({ activePanel: 'files', agentPanelMode: 'right' })
  await act(async () => root.render(<OpenPages hasPanel />))
  const buttons = el.querySelectorAll<HTMLButtonElement>('[data-open-page]')
  const press = (button: HTMLElement, key: string) =>
    act(() => {
      button.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
    })
  buttons[0].focus()
  press(buttons[0], 'ArrowDown')
  expect(document.activeElement).toBe(buttons[1])
  press(buttons[1], 'Home')
  expect(document.activeElement).toBe(buttons[0])
  press(buttons[0], 'End')
  expect(document.activeElement).toBe(buttons[1])
  buttons[1].scrollIntoView = vi.fn()
  act(() => buttons[1].click())
  expect(buttons[1].getAttribute('aria-current')).toBe('page')
  expect(useUIStore.getState().activePanel).toBe('files')
  expect(buttons[1].scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
  const search = el.querySelector<HTMLButtonElement>('[aria-label="查找打开的页面"]')!
  act(() => search.click())
  expect(el.querySelector('.open-pages-pins')).toBeNull()
  const input = el.querySelector('input')!
  expect(document.activeElement).toBe(input)
  press(input, 'Escape')
  expect(document.activeElement).toBe(search)
  expect(el.querySelector('.open-pages-pins')).toBeTruthy()
})

it('keeps one pages section and one sessions dock when App switches projects', async () => {
  const error = vi.spyOn(console, 'error')
  try {
    for (const path of ['/a', '/b', '/a']) {
      const workspace = { kind: 'local' as const, path }
      await act(async () => {
        useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
        root.render(
          <AppSidebarSections
            activeWorkspaceRef={workspace}
            sidebarContentVisible
            hasPanel={false}
            defaultExpanded={false}
            revealChatLayout={() => {}}
          />,
        )
      })
      expect(el.querySelectorAll('.open-pages')).toHaveLength(1)
      expect(el.querySelectorAll('.project-sessions-dock')).toHaveLength(1)
    }
    expect(
      error.mock.calls.filter((args) => args.join(' ').match(/same key|duplicate.*key/i)),
    ).toEqual([])
  } finally {
    error.mockRestore()
  }
})
it('names detached rows concisely and focuses their native window', async () => {
  const focusTabWindow = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('cclinkStudio', { workbenchWindow: { focusTabWindow } })
  useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/a' } })
  useTabStore.setState({
    tabs: [
      {
        id: 'web',
        type: 'browser',
        icon: '',
        title: '资料',
        initialUrl: 'https://example.org/long/path',
        dirty: true,
        pinned: true,
      },
    ],
  })
  useWorkbenchWindowStore.setState({
    placements: {
      web: {
        tabId: 'web',
        workspaceKey: '/a',
        windowId: 'aux-1',
        generation: 1,
        state: 'attached',
        active: true,
      },
    },
  })
  await act(async () => root.render(<OpenPages hasPanel={false} />))
  const row = el.querySelector<HTMLButtonElement>('[data-open-page]')!
  expect(row.getAttribute('aria-label')).toBe('资料（已固定）（未保存）（独立窗口）')
  expect(row.title).toContain('https://example.org/long/path')
  expect(row.querySelector('.tab-dirty-dot')?.getAttribute('aria-hidden')).toBe('true')
  await act(async () => row.click())
  expect(focusTabWindow).toHaveBeenCalledWith({ tabId: 'web', workspaceKey: '/a' })
  const toast = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
  try {
    focusTabWindow.mockResolvedValueOnce({
      success: false,
      error: { code: 'not-found', message: '辅助窗口或 Tab 已不存在' },
    })
    await act(async () => row.click())
    expect(toast).toHaveBeenCalledWith('无法聚焦独立窗口：辅助窗口或 Tab 已不存在', 'error')
  } finally {
    toast.mockRestore()
  }
})
