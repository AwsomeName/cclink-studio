// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const workspace = vi.hoisted(() => ({ activeWorkspaceRef: { kind: 'local', path: '/a' } }))
vi.mock('./mcp-icons', () => ({ marketIcons: {} }))
vi.mock('../../stores/workspace-store', () => ({
  isStandardProject: () => true,
  useWorkspaceStore: Object.assign(
    (select: (state: typeof workspace) => unknown) => select(workspace),
    { getState: () => workspace },
  ),
}))

import { useMarket, type Market } from './mcp-market'
import { runSource, submitSearch } from './online-search'
import {
  cancelPendingSearches,
  editQuery,
  patchScene,
  useScene,
  useSearchStore,
} from './search-store'
import type { DirectorySource } from './search-model'

const mcpDirectory = vi.fn()
let root: Root
let markets: Record<DirectorySource, Market>
function Probe({ selected }: { selected: DirectorySource[] }) {
  const { query } = useScene()
  const only = selected.length === 1 ? selected[0] : undefined
  const installed = () => false
  markets = {
    mcp: useMarket('mcp', selected.includes('mcp'), only === 'mcp', query, [], installed),
    skills: useMarket(
      'skills',
      selected.includes('skills'),
      only === 'skills',
      query,
      [],
      installed,
    ),
  }
  return null
}
let opened = 0
/** 更换 key 对应关闭重开或切换项目后重建浮层。 */
function show(selected: DirectorySource[], reopen = false) {
  if (reopen) opened++
  act(() => {
    patchScene({ selected })
    root.render(createElement(Probe, { key: opened, selected }))
  })
}
const settle = () => act(() => vi.advanceTimersByTimeAsync(200))
async function submit(query: string) {
  act(() => {
    editQuery(query)
    submitSearch()
  })
  await settle()
}
const online = () => mcpDirectory.mock.calls.filter(([input]) => input.kind !== 'local')

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  workspace.activeWorkspaceRef = { kind: 'local', path: '/a' }
  useSearchStore.setState({ open: true, scenes: {} })
  mcpDirectory.mockReset().mockResolvedValue({ items: [], total: 0, cursor: 'next' })
  Object.assign(window, { cclinkStudio: { agent: { mcpDirectory } } })
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('重开浮层和切回项目后分别恢复两个来源的筛选，且不联网', async () => {
  show(['mcp'])
  act(() => {
    markets.mcp.setView('已添加')
    markets.mcp.setOss(true)
    markets.mcp.setCategory('数据')
  })
  show(['skills'])
  expect(markets.skills).toMatchObject({ view: '精选', oss: false, category: undefined })
  act(() => markets.skills.setView('全部'))
  show(['mcp'], true)
  expect(markets.mcp).toMatchObject({ view: '已添加', oss: true, category: '数据' })

  workspace.activeWorkspaceRef = { kind: 'local', path: '/b' }
  show(['mcp'], true)
  expect(markets.mcp).toMatchObject({ view: '精选', oss: false, category: undefined })

  workspace.activeWorkspaceRef = { kind: 'local', path: '/a' }
  show(['mcp'], true)
  expect(markets.mcp).toMatchObject({ view: '已添加', oss: true, category: '数据' })
  show(['skills'], true)
  expect(markets.skills).toMatchObject({ view: '全部', oss: false })
  await settle()
  expect(online()).toEqual([])
})

it('多来源聚合时不应用筛选，回到单来源后恢复', async () => {
  show(['mcp'])
  act(() => {
    markets.mcp.setView('已添加')
    markets.mcp.setOss(true)
    markets.mcp.setCategory('数据')
  })
  mcpDirectory.mockClear()
  show(['mcp', 'skills'])
  await settle()
  expect(markets.mcp).toMatchObject({ view: '精选', oss: false, category: undefined })
  expect(mcpDirectory).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: 'local', category: undefined }),
  )
  show(['mcp'])
  expect(markets.mcp).toMatchObject({ view: '已添加', oss: true, category: '数据' })
})

it('未手动选择时按查询状态自动切换视图', async () => {
  show(['mcp'])
  expect(markets.mcp.view).toBe('精选')
  await submit('browser')
  expect(markets.mcp.view).toBe('全部')
  act(() => editQuery('other'))
  expect(markets.mcp.view).toBe('精选')
})

it('同词重试、翻页和中断后重新提交都保留手动视图', async () => {
  show(['mcp'])
  await submit('browser')
  act(() => markets.mcp.setView('精选'))
  await act(() => runSource('mcp'))
  await act(() => runSource('mcp', 'github'))
  expect(markets.mcp.view).toBe('精选')

  // 首次查询未返回就切换项目，请求作废后需要重新提交同一个词。
  mcpDirectory.mockReturnValue(new Promise(() => {}))
  await submit('slow')
  act(() => {
    markets.mcp.setView('已添加')
    cancelPendingSearches()
  })
  await submit('slow')
  expect(markets.mcp.view).toBe('已添加')
})

it('提交新词后显示新结果，保留仅开源和分类', async () => {
  show(['mcp'])
  await submit('browser')
  act(() => {
    markets.mcp.setView('精选')
    markets.mcp.setOss(true)
    markets.mcp.setCategory('浏览器')
    editQuery('database')
  })
  expect(markets.mcp.view).toBe('精选')
  await submit('database')
  expect(markets.mcp).toMatchObject({ view: '全部', oss: true, category: '浏览器' })
})
