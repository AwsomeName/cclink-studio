import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import type { Tab } from '../../types'
import { TabOverflowMenu } from './TabOverflowMenu'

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
