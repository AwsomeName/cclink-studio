// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const searchFiles = vi.fn()
  const store = <T extends object>(state: T) =>
    Object.assign((select: (value: T) => unknown) => select(state), { getState: () => state })
  return {
    searchFiles,
    store,
    workspace: { activeWorkspaceRef: { kind: 'local', path: '/a' }, generation: 1 },
  }
})
vi.mock('../../stores/workspace-store', () => ({ useWorkspaceStore: mocks.store(mocks.workspace) }))
vi.mock('../../stores/fs-store', () => ({
  useFsStore: mocks.store({ searchFiles: mocks.searchFiles }),
}))
vi.mock('../../stores/agent-store', () => ({ useAgentStore: mocks.store({ conversations: {} }) }))
vi.mock('../../stores/tab-store', () => ({ useTabStore: mocks.store({ tabs: [] }) }))
vi.mock('../../stores/app-page-store', () => ({ useAppPageStore: mocks.store({}) }))
vi.mock('../owner/owner-store', () => ({ useOwners: mocks.store({ items: [] }) }))
vi.mock('../owner/owner-profiles-store', () => ({ useOwnerProfiles: mocks.store({ items: [] }) }))
vi.mock('../owner/owner-workbench', () => ({}))
vi.mock('../owner/affair-home', () => ({}))
vi.mock('../workspace-open/fixed-spaces-store', () => ({
  useFixedSpacesStore: mocks.store({ spaces: [] }),
}))
vi.mock('../workspace-open/workspace-open-controller', () => ({}))
vi.mock('../../utils/activate-or-focus-tab', () => ({}))
vi.mock('../agent-conversations/local-session-sidebar', () => ({}))
vi.mock('../agent-conversations/visit-conversation', () => ({}))
vi.mock('../local-browse/open-local-path', () => ({}))
vi.mock('../context-actions/editor-context-surface', () => ({}))

import { useLocalResults } from './local-results'

let root: Root
let current: ReturnType<typeof useLocalResults>
function Probe({ query, all }: { query: string; all: boolean }) {
  current = useLocalResults(true, query, all)
  return null
}
const render = (query: string, all = false) =>
  act(() => root.render(createElement(Probe, { query, all })))
const wait = () => act(() => vi.advanceTimersByTimeAsync(200))
const found = (name: string) => ({
  results: [{ name, path: '/a/' + name, type: 'file', root: '/a' }],
  roots: ['/a'],
  skippedRoots: 0,
  truncated: false,
})
const files = () => current.rows.filter((row) => row.kind === '文件').map((row) => row.title)

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mocks.searchFiles.mockReset()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('失败后可反复重试，沿用当前词和范围，恢复后收起重试', async () => {
  mocks.searchFiles
    .mockRejectedValueOnce(
      Error("Error invoking remote method 'fs:searchWorkspace': Error: 目录不可用"),
    )
    .mockRejectedValueOnce(Error('读取超时'))
    .mockResolvedValueOnce(found('ESP32.md'))
  render('ESP32', true)
  await wait()
  expect(current).toMatchObject({ failed: true, hint: '目录不可用' })
  act(() => current.retry())
  expect(current).toMatchObject({ failed: false, hint: '正在搜索文件与正文…' })
  await wait()
  expect(current).toMatchObject({ failed: true, hint: '读取超时' })
  act(() => current.retry())
  await wait()
  expect(current).toMatchObject({ failed: false, hint: '' })
  expect(files()).toEqual(['ESP32.md'])
  expect(mocks.searchFiles.mock.calls.map(([query, , scope]) => [query, scope])).toEqual([
    ['ESP32', 'registered'],
    ['ESP32', 'registered'],
    ['ESP32', 'registered'],
  ])
})

it('等待期间重复触发只查询一次', async () => {
  mocks.searchFiles.mockRejectedValueOnce(Error('失败')).mockReturnValue(new Promise(() => {}))
  render('ESP32')
  await wait()
  act(() => {
    current.retry()
    current.retry()
  })
  await wait()
  act(() => current.retry())
  await wait()
  expect(mocks.searchFiles).toHaveBeenCalledTimes(2)
})

it('重试期间改词，旧响应不覆盖新结果', async () => {
  let resolve!: (value: unknown) => void
  mocks.searchFiles
    .mockRejectedValueOnce(Error('失败'))
    .mockReturnValueOnce(new Promise((done) => (resolve = done)))
    .mockResolvedValueOnce(found('new.md'))
  render('old')
  await wait()
  act(() => current.retry())
  await wait()
  render('new')
  await wait()
  await act(async () => resolve(found('old.md')))
  expect(files()).toEqual(['new.md'])
})

it('部分项目不可访问属于成功返回，不提供重试', async () => {
  mocks.searchFiles.mockResolvedValueOnce({ ...found('ESP32.md'), skippedRoots: 1 })
  render('ESP32', true)
  await wait()
  expect(current).toMatchObject({ failed: false, hint: '部分项目不可访问' })
  act(() => current.retry())
  await wait()
  expect(mocks.searchFiles).toHaveBeenCalledTimes(1)
})
