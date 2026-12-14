import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { Tab } from '../../types'
import { TabOverflowMenu, filterOverflowTabs } from './TabOverflowMenu'

// Inspect the menu contents without a browser portal. Electron smoke drives the real surface.
vi.mock('../common/FloatingSurface', () => ({
  FloatingSurface: ({ children }: { children: React.ReactNode }) => children,
}))

afterEach(() => vi.unstubAllGlobals())

it('labels the trigger with the clipped count and lists all group tabs with one selected', () => {
  vi.stubGlobal('React', React)
  const tabs: Tab[] = [
    { id: 'home', type: 'workspace-home', title: '项目首页', pinned: true, icon: '' },
    { id: 'doc', type: 'editor', title: '笔记', icon: '' },
    { id: 'web', type: 'browser', title: '网页', icon: '' },
  ]
  const html = renderToStaticMarkup(
    <TabOverflowMenu
      buttonRef={{ current: null }}
      count={1}
      tabs={tabs}
      activeTabId="doc"
      titleFor={(tab) => tab.title}
      onActivate={vi.fn()}
    />,
  )
  expect(html).toContain('全部标签（1 个未完整显示）')
  expect(html.match(/role="menuitemradio"/g)).toHaveLength(3)
  expect(html).toContain('aria-checked="true" title="笔记"')
  expect(html).toContain('aria-checked="false" title="项目首页"')
  expect(html).toContain('aria-checked="false" title="网页"')
})

it('matches local and remote file paths, including Windows separators', () => {
  const tabs: Tab[] = [
    {
      type: 'editor',
      id: 'local',
      title: 'same',
      icon: '',
      filePath: String.raw`C:\work\docs\same.md`,
    },
    {
      type: 'remote-file',
      id: 'remote',
      title: 'same',
      icon: '',
      remoteFile: { path: '/project/readme/same.md' } as Tab['remoteFile'],
    },
  ]
  expect(filterOverflowTabs(tabs, String.raw`work\docs`, (t) => t.title, {})).toEqual([tabs[0]])
  expect(filterOverflowTabs(tabs, 'README/', (t) => t.title, {})).toEqual([tabs[1]])
})

it.each([0, 3])('keeps detached windows reachable with %i clipped tabs', (count) => {
  vi.stubGlobal('React', React)
  const html = renderToStaticMarkup(
    <TabOverflowMenu
      count={count}
      tabs={[]}
      detachedTabs={[{ id: 'aux', type: 'browser', icon: '', title: 'Page Two' }]}
      buttonRef={{ current: null }}
      activeTabId={null}
      titleFor={(tab) => tab.title}
      onActivate={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  expect(html).toContain(`aria-label="全部标签（${count} 个未完整显示，独立窗口 1）"`)
  expect(html).toContain(`class="tab-overflow-label">${count ? '+3' : '独立窗口 1'}<`)
  expect(html).toContain('class="detached-heading">独立窗口')
  expect(html).toContain('aria-label="Page Two"')
  expect(html).not.toContain('关闭 Page Two')
})
