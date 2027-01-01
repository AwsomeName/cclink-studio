// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceRef } from '@shared/workspace-ref'

const workspace = vi.hoisted(() => ({
  ref: { kind: 'local', path: '/a' } as WorkspaceRef,
}))
vi.mock('../../stores/workspace-store', () => ({
  useWorkspaceStore: Object.assign(vi.fn(), {
    getState: () => ({ activeWorkspaceRef: workspace.ref }),
  }),
}))

import { chooseProvider, runSource, submitSearch, toggleSource, webHits } from './online-search'
import {
  cancelPendingSearches,
  editQuery,
  getScene,
  patchScene,
  updateSearch,
  useSearchStore,
  visitSite,
} from './search-store'

const hit = (name: string) => ({ title: name, url: 'https://example.com/' + name, snippet: '' })
const query = vi.fn()
const getStatus = vi.fn()
const cancelQuery = vi.fn(async (_id: number) => {})
const mcpDirectory = vi.fn()

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const settled = (source: 'web' | 'github' | 'arxiv' | 'mcp') =>
  vi.waitFor(() => expect(getScene().online[source]?.loading).toBe(false))

beforeEach(() => {
  workspace.ref = { kind: 'local', path: '/a' }
  useSearchStore.setState({ open: false, scenes: {} })
  cancelQuery.mockClear()
  query.mockReset().mockResolvedValue({ success: true, data: [hit('one')] })
  getStatus.mockReset().mockResolvedValue({ success: true, data: { state: 'ready' } })
  mcpDirectory.mockReset().mockResolvedValue({ items: [], total: 0 })
  vi.stubGlobal('window', {
    cclinkStudio: { webSearch: { query, getStatus, cancelQuery }, agent: { mcpDirectory } },
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('联网搜索触发规则', () => {
  it('网站打开后只取消发起项目的预选，不清除另一项目的预选', async () => {
    const tab = deferred<void>()
    patchScene({ site: 'google', query: 'ESP32' })
    const opened = visitSite(() => tab.promise)
    workspace.ref = { kind: 'local', path: '/b' }
    patchScene({ site: 'google', query: 'ESP32' })
    tab.resolve()
    await opened
    expect(getScene().site).toBe('google')
    workspace.ref = { kind: 'local', path: '/a' }
    expect(getScene().site).toBeUndefined()
  })

  it('旧网站打开回调不改变重新打开后的搜索预选', async () => {
    updateSearch({ open: true })
    patchScene({ site: 'oshw', query: 'ESP32' })
    const opened = visitSite(async () => {})
    updateSearch({ open: false })
    updateSearch({ open: true })
    await opened
    expect(getScene().site).toBe('oshw')
  })

  it('初始只选本地，输入和首次勾选都不联网', () => {
    expect(getScene().selected).toEqual(['local'])
    editQuery('ESP32')
    toggleSource('github')
    expect(query).not.toHaveBeenCalled()
    expect(submitSearch()).toBe(true)
    expect(query).toHaveBeenCalledExactlyOnceWith({ source: 'github', query: 'ESP32' })
  })

  it('同词加选只查新增来源，重复提交不再联网', async () => {
    editQuery('ESP32')
    toggleSource('github')
    submitSearch()
    await settled('github')
    toggleSource('arxiv')
    await settled('arxiv')
    expect(query.mock.calls.map(([input]) => input.source)).toEqual(['github', 'arxiv'])
    expect(submitSearch()).toBe(false)
    editQuery('ESP32-S3')
    toggleSource('web')
    expect(query).toHaveBeenCalledTimes(2)
    expect(getStatus).not.toHaveBeenCalled()
  })

  it('改词后丢弃旧响应，改回原词也不会自动重查', async () => {
    const pending = deferred<unknown>()
    query.mockReturnValueOnce(pending.promise)
    editQuery('旧词')
    toggleSource('github')
    submitSearch()
    editQuery('新词')
    editQuery('旧词')
    pending.resolve({ success: true, data: [hit('stale')] })
    await pending.promise
    await Promise.resolve()
    expect(getScene().online.github).toBeUndefined()
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('取消来源或切换项目后丢弃响应', async () => {
    const first = deferred<unknown>()
    const second = deferred<unknown>()
    query.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    editQuery('ESP32')
    patchScene({ selected: ['github', 'arxiv'] })
    submitSearch()
    toggleSource('github')
    workspace.ref = { kind: 'local', path: '/b' }
    cancelPendingSearches()
    first.resolve({ success: true, data: [hit('a')] })
    second.resolve({ success: true, data: [hit('b')] })
    await Promise.all([first.promise, second.promise])
    await Promise.resolve()
    expect(getScene().query).toBe('')
    workspace.ref = { kind: 'local', path: '/a' }
    expect(getScene()).toMatchObject({ query: 'ESP32', submitted: 'ESP32' })
    expect(getScene().online).toEqual({})
  })

  it('改词会取消已发出的全局搜索，阻止旧词顺延，关闭浮层保留请求', async () => {
    const response = deferred<unknown>()
    query.mockReturnValueOnce(response.promise)
    editQuery('old')
    toggleSource('web')
    submitSearch()
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce())
    updateSearch({ open: false })
    expect(cancelQuery).not.toHaveBeenCalled()
    editQuery('new')
    expect(cancelQuery).toHaveBeenCalledExactlyOnceWith(query.mock.calls[0][0].requestId)
    response.resolve({ success: false, error: '已取消' })
    await response.promise
    expect(getScene().online.web).toBeUndefined()
  })

  it('切换服务商时清除旧结果，编辑中不发送新词', async () => {
    editQuery('ESP32')
    toggleSource('web')
    submitSearch()
    await settled('web')
    editQuery('STM32')
    chooseProvider('exa')
    editQuery('ESP32')
    expect(getScene().online.web).toBeUndefined()
    expect(query).toHaveBeenCalledTimes(1)
    submitSearch()
    await settled('web')
    expect(query).toHaveBeenLastCalledWith({
      source: 'web',
      query: 'ESP32',
      provider: 'exa',
      requestId: expect.any(Number),
    })
  })

  it('单组重试不影响其他来源', async () => {
    query.mockImplementation(({ source }) =>
      Promise.resolve(
        source === 'github'
          ? { success: false, error: '请求受限' }
          : { success: true, data: [hit('paper')] },
      ),
    )
    editQuery('ESP32')
    patchScene({ selected: ['github', 'arxiv'] })
    submitSearch()
    await settled('github')
    await settled('arxiv')
    const paper = getScene().online.arxiv
    expect(getScene().online.github?.error).toBe('请求受限')
    query.mockResolvedValue({ success: true, data: [hit('repo')] })
    await runSource('github')
    expect(getScene().online.github).toMatchObject({ hits: [hit('repo')], loading: false })
    expect(getScene().online.github?.error).toBeUndefined()
    expect(getScene().online.arxiv).toBe(paper)
  })

  it('未配置服务时不发送关键词，切换服务商只重查联网搜索', async () => {
    getStatus.mockResolvedValueOnce({
      success: true,
      data: { state: 'missing-key', reason: '请先验证服务' },
    })
    editQuery('ESP32')
    toggleSource('web')
    submitSearch()
    await settled('web')
    expect(getScene().online.web).toMatchObject({ error: '请先验证服务', needsSetup: true })
    expect(query).not.toHaveBeenCalled()
    chooseProvider('tavily')
    await settled('web')
    expect(query).toHaveBeenCalledExactlyOnceWith({
      source: 'web',
      query: 'ESP32',
      provider: 'tavily',
      requestId: expect.any(Number),
    })
  })

  it('MCP 目录加载更多只请求对应目录，并保留已有结果', async () => {
    mcpDirectory.mockImplementation(({ kind, cursor }) =>
      Promise.resolve({
        items: [{ id: kind + (cursor ?? '') }],
        total: 1,
        ...(cursor ? {} : { cursor: 'next' }),
      }),
    )
    editQuery('browser')
    toggleSource('mcp')
    submitSearch()
    await settled('mcp')
    await runSource('mcp', 'github')
    expect(mcpDirectory).toHaveBeenCalledTimes(3)
    const pages = getScene().online.mcp?.pages
    expect(pages?.github?.items.map((item) => item.id)).toEqual(['github', 'githubnext'])
    expect(pages?.registry?.items).toHaveLength(1)
  })

  it('翻页失败后重试，只从失败目录的原位置继续并保留已加载结果', async () => {
    let offline = false
    mcpDirectory.mockImplementation(({ kind, cursor }) =>
      Promise.resolve(
        offline
          ? { items: [], total: 0, failure: 'unavailable' }
          : {
              items: [{ id: kind + (cursor ?? '') }],
              total: 1,
              cursor: cursor === 'p2' ? 'p3' : 'p2',
            },
      ),
    )
    editQuery('browser')
    toggleSource('mcp')
    submitSearch()
    await settled('mcp')
    await runSource('mcp', 'github')
    offline = true
    await runSource('mcp', 'github')
    expect(getScene().online.mcp?.pages.github?.failure).toBe('unavailable')
    offline = false
    mcpDirectory.mockClear()
    await runSource('mcp')
    expect(mcpDirectory).toHaveBeenCalledExactlyOnceWith({
      kind: 'github',
      query: 'browser',
      cursor: 'p3',
    })
    const pages = getScene().online.mcp?.pages
    expect(pages?.github?.items.map((item) => item.id)).toEqual(['github', 'githubp2', 'githubp3'])
    expect(pages?.github?.failure).toBeUndefined()
    expect(pages?.registry?.items).toHaveLength(1)
  })

  it('首次查询部分失败时，重试不重跑已成功的目录', async () => {
    mcpDirectory.mockImplementation(({ kind }) =>
      Promise.resolve(
        kind === 'github'
          ? { items: [], total: 0, failure: 'limited' }
          : { items: [{ id: kind }], total: 1 },
      ),
    )
    editQuery('browser')
    toggleSource('mcp')
    submitSearch()
    await settled('mcp')
    mcpDirectory.mockClear().mockResolvedValue({ items: [{ id: 'recovered' }], total: 1 })
    await runSource('mcp')
    expect(mcpDirectory.mock.calls.map(([input]) => input.kind)).toEqual(['github'])
    const pages = getScene().online.mcp?.pages
    expect(pages?.github).toEqual({ items: [{ id: 'recovered' }], total: 1 })
    expect(pages?.registry?.items).toHaveLength(1)
  })

  it('外部结果只保留网页地址并去重', () => {
    const file = { ...hit('file'), url: 'file:///etc/hosts' }
    expect(webHits([hit('a'), file, hit('a')])).toEqual([hit('a')])
  })
})

describe('外部入口', () => {
  it('打开浮层恢复现场，指定来源和新词时聚焦该来源', () => {
    editQuery('ESP32')
    toggleSource('mcp')
    updateSearch({ open: true })
    expect(getScene()).toMatchObject({ query: 'ESP32', selected: ['local', 'mcp'] })
    updateSearch({ open: true, source: 'mcp' })
    expect(getScene().selected).toEqual(['local', 'mcp'])
    updateSearch({ open: true, source: 'mcp', query: '', index: 0 })
    expect(getScene()).toMatchObject({ query: '', selected: ['mcp'] })
    expect(useSearchStore.getState().open).toBe(true)
  })
})
