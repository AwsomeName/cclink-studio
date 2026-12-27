// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { ActivityBar } from '../../components/activity-bar/ActivityBar'
import { Sidebar } from '../../components/sidebar/Sidebar'
import { useFsStore, useTabStore, useUIStore, useWorkspaceStore } from '../../stores'
import { createOperationsDraft } from '../article-publishing/create-operations-draft'
import { PublishingHistoryProvider } from '../article-publishing/publishing-history'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useProjectNavigationScope } from '../workspace-open/use-project-navigation-scope'
import { PromotionInfoTab } from './PromotionInfoTab'

const workspace = localWorkspaceRef('/demo')
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
const getSnapshot = vi.fn()
const unsubscribe = vi.fn()
let changed: () => Promise<void>
const file = (name: string) => ({ type: 'file' as const, name, path: '/demo/' + name })
const record = (status: string) => ({
  id: status,
  kind: 'article-publishing',
  title: '文章 ' + status,
  updatedAt: '2026-12-01',
  articlePublishing: { accountId: 'account', execution: { status } },
})
const snapshot = (...statuses: string[]) => ({
  success: true,
  data: { affairs: statuses.map(record) },
})

function Shell() {
  const ref = useProjectNavigationScope().projectRef
  const tab = useTabStore((s) => s.tabs.find((item) => item.id === s.activeTabId))
  return (
    <PublishingHistoryProvider workspaceRef={ref}>
      <ActivityBar />
      <Sidebar />
      {tab?.type === 'promotion' && <PromotionInfoTab stage={tab.promotionStage} />}
    </PublishingHistoryProvider>
  )
}

const find = (selector: string) => container.querySelector<HTMLElement>(selector)!
const click = async (selector: string) => act(async () => find(selector).click())
const stage = (n: number) => click(`.promotion-stages button:nth-child(${n})`)
const active = () => useTabStore.getState().getActiveTab()
const badge = '[data-capability="promotion"] [role=status]'
const entry = '[data-capability="promotion"]'

beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  HTMLElement.prototype.scrollIntoView = vi.fn()
  getSnapshot.mockReset().mockResolvedValue(snapshot())
  unsubscribe.mockClear()
  vi.stubGlobal('cclinkStudio', {
    webAffairs: {
      getSnapshot,
      onChanged: (listener: typeof changed) => {
        changed = listener
        return unsubscribe
      },
    },
    workTask: { list: async () => ({ success: true, data: [] }), onChanged: () => () => {} },
    scheduledTasks: { inspect: async () => ({ tasks: [] }), onChanged: () => () => {} },
    git: { getSnapshot: async () => null },
    workspaceState: { listDiaryChanges: async () => [] },
    fs: {
      mkdir: vi.fn(async () => {}),
      createFile: vi.fn(async () => {}),
      readDir: vi.fn(async (path: string) =>
        path === '/demo/运营' ? [{ name: '原稿', path: '/demo/运营/原稿', type: 'directory' }] : [],
      ),
      promotionAssets: async () => ({
        success: true,
        warnings: [],
        library: { folders: [], selected: null },
      }),
      watchDir: async () => () => {},
      resolveLocalFile: async (path: string) => ({ path, workspacePath: workspace.path, size: 4 }),
    },
  })
  useWorkspaceStore.setState({ activeWorkspaceRef: workspace })
  useUIStore.setState(useUIStore.getInitialState())
  useTabStore.setState(useTabStore.getInitialState())
  useFsStore.setState({
    ...useFsStore.getInitialState(),
    workspacePath: workspace.path,
    refreshWorkspace: vi.fn(async () => {}),
    selectedPath: null,
    tree: [
      file('README.md'),
      file('index.ts'),
      file('任务.work.md'),
      {
        type: 'directory',
        name: 'docs',
        path: '/demo/docs',
        expanded: true,
        children: [file('docs/稿.markdown'), file('docs/cover.png')],
      },
    ],
  })
  useTabStore.getState().openTab({
    type: 'editor',
    filePath: '/demo/README.md',
    title: 'README.md',
    icon: 'M',
    workspaceRef: workspace,
  })
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  useContextMenuStore.setState(useContextMenuStore.getInitialState())
  container.remove()
  vi.unstubAllGlobals()
})

it.each(['promotion', 'files'])(
  'reveals a draft arriving after its editor opens in %s',
  async (panel) => {
    await act(async () => root.render(<Shell />))
    await click(`[data-capability="${panel}"]`)
    await click('.file-tree-item.file')
    expect(useFsStore.getState().selectedPath).toBe('/demo/README.md')
    await act(async () => createOperationsDraft())
    const path = active()!.filePath!
    expect(path).toMatch(/^\/demo\/运营\/原稿\/运营稿-.+\.md$/)
    expect(window.cclinkStudio.fs.createFile).toHaveBeenCalledWith(path)
    expect(find('.file-tree').textContent).not.toContain('运营')
    // First the parent appears. Expanding it loads 原稿, whose first listing is still empty.
    await act(async () => {
      useFsStore.setState((state) => ({
        tree: [...state.tree, { type: 'directory', path: '/demo/运营', name: '运营' }],
      }))
    })
    expect(useFsStore.getState().expandedPaths).toEqual(['/demo/运营', '/demo/运营/原稿'])
    vi.mocked(window.cclinkStudio.fs.readDir).mockResolvedValueOnce([
      { type: 'file', name: active()!.title, path, extension: '.md', size: 0, modifiedAt: 0 },
    ])
    await act(async () => {
      await useFsStore.getState().refreshDir('/demo/运营/原稿')
    })
    expect(find('.file-tree-item.selected').title).toBe(path)
    expect(useFsStore.getState().selectedPath).toBe(path)
    await click('.file-tree-item[title="/demo/运营"]')
    expect(find('.file-tree-item[title="/demo/运营"]').getAttribute('aria-expanded')).toBe('false')
    expect(useFsStore.getState().selectedPath).toBe('/demo/运营')
  },
)

it('keeps a newer explicit selection while a draft is waiting for its directory', async () => {
  await act(async () => root.render(<Shell />))
  await click(entry)
  await act(async () => createOperationsDraft())
  await click('.file-tree-item[title="/demo/docs"]')
  await act(async () => {
    useFsStore.setState((state) => ({
      tree: [...state.tree, { type: 'directory', path: '/demo/运营', name: '运营' }],
    }))
  })
  expect(find('.file-tree-item.selected').title).toBe('/demo/docs')
  expect(window.cclinkStudio.fs.readDir).not.toHaveBeenCalled()
})

it('uses the sidebar context target for pointer and keyboard, preserving file row menus', async () => {
  await act(async () => root.render(<Shell />))
  await click(entry)
  const sidebar = find('.promotion-sidebar')
  const header = find('.promotion-sidebar .sidebar-header-title')
  const row = find('.file-tree-item.file')
  const target = { kind: 'sidebar', panelId: 'promotion', workspaceKey: workspace.path }
  expect(sidebar.tabIndex).toBe(0)
  for (const keyboard of [false, true]) {
    for (const element of [keyboard ? sidebar : header, row]) {
      const event = keyboard
        ? new KeyboardEvent('keydown', {
            key: 'F10',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          })
        : new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
      await act(async () => {
        element.dispatchEvent(event)
      })
      const menu = useContextMenuStore.getState()
      expect(event.defaultPrevented).toBe(true)
      expect(menu.open).toBe(true)
      expect(menu.target).toMatchObject(
        element === row ? { kind: 'file', path: row.title } : target,
      )
      expect(menu.focusReturn).toBe(element === row ? row : sidebar)
      menu.hide('execute')
    }
  }
})

it('switches all five stages, project navigation and the shared file tree without changing the editor', async () => {
  await act(async () => root.render(<Shell />))
  const editor = active()
  await click(entry)
  expect(
    [...container.querySelectorAll('.promotion-stages button')].map((b) => b.textContent),
  ).toEqual(['1选题与排期', '2稿件', '3发布', '4素材与产品资料', '5效果与 SEO/GEO 洞察'])
  expect(find('.file-tree').textContent).toContain('稿.markdown')
  expect(find('.file-tree').textContent).not.toMatch(/index.ts|cover.png|任务.work.md/)
  for (const n of [1, 2, 3, 4, 5]) {
    await stage(n)
    expect(find(`.promotion-stages button:nth-child(${n})`).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(active()).toBe(editor)
  }
  await click(entry)
  expect(useUIStore.getState().activePanel).toBe('workspace-home')
  await click(entry)
  expect(useUIStore.getState().promotionStage).toBe('insights')
  await click('[aria-label="切回项目文件树"]')
  expect(find('.file-tree').textContent).toContain('index.ts')
  expect(active()).toBe(editor)
  await click(entry)
  await stage(2)
  await click('.file-tree-children .file-tree-item.file')
  expect(active()).toMatchObject({ type: 'editor', filePath: '/demo/docs/稿.markdown' })
  await click('[data-capability="files"]')
  await click('.file-tree-children .file-tree-item.file')
  expect(useTabStore.getState().tabs).toHaveLength(2)
  expect(useTabStore.getState().tabs).toContainEqual(editor)
})

it('opens one information tab per unavailable stage only on request, alongside the original editor', async () => {
  await act(async () => root.render(<Shell />))
  await click(entry)
  for (const n of [1, 5, 1]) {
    await stage(n)
    expect(find('.promotion-info').textContent).toContain('暂未')
    await click('.promotion-info button')
    expect(find('.promotion-page h1').textContent).toBe(active()?.title)
    expect(find('.promotion-page button')).toBeNull()
  }
  expect(useTabStore.getState().tabs.map((tab) => tab.promotionStage)).toEqual([
    undefined,
    'topics',
    'insights',
  ])
  expect(active()?.promotionStage).toBe('topics')
})

it('counts only actionable article executions, updates from WebAffair and opens real publishing tabs', async () => {
  const result = snapshot(
    'waiting-human',
    'failed',
    'interrupted',
    'result-unknown',
    'running',
    'draft',
    'checking-runtime',
    'published',
    'preparing',
    'cancelled',
  )
  result.data.affairs.push({ ...record('failed'), kind: 'generic' })
  getSnapshot.mockResolvedValueOnce(result)
  await act(async () => root.render(<Shell />))
  expect(find(badge).textContent).toBe('4')
  await click(entry)
  await stage(3)
  expect(find('.promotion-stages .activity-bar-badge').textContent).toBe('4')
  expect(getSnapshot).toHaveBeenCalledTimes(1)
  await click('.article-publishing-history-row')
  expect(active()).toMatchObject({
    type: 'article-publishing',
    articlePublishing: { affairId: 'waiting-human' },
    workspaceRef: workspace,
  })
  await click('[aria-label="新建文章发布"]')
  expect(active()?.articlePublishing?.affairId).toBeNull()
  getSnapshot.mockResolvedValueOnce(snapshot('published'))
  await act(async () => changed())
  expect(find(badge)).toBeNull()
  expect(find('.article-publishing-history-row').textContent).toContain('已发布')
  getSnapshot.mockRejectedValueOnce(new Error('记录不可读'))
  await act(async () => changed())
  expect(find(badge)).toBeNull()
  expect(find('.promotion-sidebar').textContent).not.toContain('无待处理')
  expect(find('.article-publishing-error').textContent).toContain('记录不可读')
  getSnapshot.mockResolvedValueOnce(snapshot('interrupted'))
  await click('.article-publishing-error button')
  expect(find(badge).textContent).toBe('1')
  expect(find('.article-publishing-error')).toBeNull()
})

it('drops out-of-order changes and late results from the previous workspace', async () => {
  let late!: (value: ReturnType<typeof snapshot>) => void
  let old!: typeof late
  getSnapshot
    .mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve
      }),
    )
    .mockResolvedValueOnce(snapshot('failed'))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        old = resolve
      }),
    )
  await act(async () => root.render(<Shell />))
  await act(async () => changed())
  await act(async () => late(snapshot('published')))
  expect(find(badge).textContent).toBe('1')
  const request = changed()
  const next = localWorkspaceRef('/other')
  await act(async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: next })
  })
  expect(unsubscribe).toHaveBeenCalledOnce()
  expect(getSnapshot).toHaveBeenLastCalledWith({ workspaceRef: next })
  await act(async () => {
    old(snapshot('failed', 'interrupted'))
    await request
  })
  expect(find(badge)).toBeNull()
})
