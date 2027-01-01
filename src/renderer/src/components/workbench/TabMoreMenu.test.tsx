// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import type { ClosedTabBatch } from '../../features/tab-recovery/recently-closed-model'
import { createTabCommands } from '../../bootstrap/commands/tab-commands'
import * as recovery from '../../features/tab-recovery/tab-recovery'
import { useToastStore } from '../common/Toast'
import { TabCreateMenu } from './TabCreateMenu'
const project = { onNewDocument: vi.fn(), onOpenLocalFile: vi.fn(), onBrowseLocalFolder: vi.fn() }
const local = { kind: 'local' as const, path: '/repo' }
const remote = remoteWorkspaceRef({ endpointId: 'mac', workspaceId: 'r', path: '/r' })
let host: HTMLElement
let root: ReturnType<typeof createRoot>
const trigger = () => host.querySelector<HTMLButtonElement>('button')!
const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role=menuitem]')]
const stat = vi.fn()
const batch = (n: number): ClosedTabBatch => ({
  id: 'batch' + n,
  closedAt: Date.now(),
  reason: 'close',
  activeTabIdBefore: null,
  entries: [
    {
      id: 'id' + n,
      title: 'item' + n,
      tabType: 'editor',
      filePath: '/item' + n,
      index: n,
      icon: '',
    },
  ],
})
const open = async (isRemote = false) => {
  await act(async () =>
    root.render(<TabCreateMenu hasHost={isRemote} project={project} markdownShortcut={null} />),
  )
  await act(async () => trigger().click())
}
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
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => {
    f()
    return 1
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('cclinkStudio', { fs: { stat: stat.mockReset().mockResolvedValue({}) } })
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  useTabStore.setState({ tabScope: undefined })
  useWorkspaceStore.setState({ activeWorkspaceRef: local })
  useCommandStore.setState({ commands: createTabCommands() })
  useRecentlyClosedStore.setState({
    batches: [],
    workspaceKey: local.path,
    unseen: true,
    restoring: new Set(),
  })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
it.each([0, 1, 5, 6])('shows the first five batches out of %i and marks them seen', async (n) => {
  useRecentlyClosedStore.setState({ batches: Array.from({ length: n }, (_, i) => batch(i)) })
  await open()
  const labels = items().map((i) => i.getAttribute('aria-label'))
  expect(labels.slice(0, 4)).toEqual(['新建 Markdown', '连接其他 VNC…', '打开文件…', '打开文件夹…'])
  expect(labels.at(-1)).toBe('全部关闭记录与浏览历史…')
  expect(labels).toHaveLength(5 + Math.min(n, 5))
  expect(useRecentlyClosedStore.getState().unseen).toBe(false)
  expect(document.body.textContent).not.toContain('本机文件')
  expect(document.body.textContent).not.toContain('不影响当前主机')
  expect(stat).toHaveBeenCalledTimes(Math.min(n, 5))
  if (n) expect(items()[4].querySelector('kbd')?.textContent).toBe('⇧⌘T')
  else expect(document.body.textContent).toContain('暂无最近关闭的标签')
})
it('shows the local files heading and host hint only in a remote project', async () => {
  useWorkspaceStore.setState({ activeWorkspaceRef: remote })
  useRecentlyClosedStore.setState({ workspaceKey: workspaceRefKey(remote) })
  await open(true)
  expect(document.body.textContent).toContain('本机文件')
  expect(document.body.textContent).toContain('不影响当前主机桌面')
})
it('skips missing and busy entries, keyboard navigates and returns focus', async () => {
  stat.mockRejectedValueOnce(Error('missing'))
  useRecentlyClosedStore.setState({ batches: [batch(0), batch(1)], restoring: new Set(['id1']) })
  await open()
  expect(items()[4].disabled).toBe(true)
  expect(items()[4].textContent).toContain('文件已不存在')
  expect(items()[5].disabled).toBe(true)
  const key = (key: string) =>
    act(() => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
      )
    })
  expect(document.activeElement).toBe(items()[0])
  key('End')
  key('ArrowUp')
  expect(document.activeElement).toBe(items()[3])
  key('Escape')
  expect(document.activeElement).toBe(trigger())
  expect(items()).toHaveLength(0)
})
it('restores the whole batch by id and reports rejection, with time for an unbound shortcut', async () => {
  useCommandStore.setState({ commands: [] })
  const multi = batch(0)
  multi.entries.push(...batch(1).entries)
  useRecentlyClosedStore.setState({ batches: [multi] })
  const restore = vi.spyOn(recovery, 'restoreClosedBatch').mockRejectedValue(Error('恢复失败'))
  await open()
  expect(items()[4].textContent).toMatch(/2个item0 等\d\d:\d\d/)
  await act(async () => items()[4].click())
  expect(restore).toHaveBeenCalledExactlyOnceWith('batch0')
  expect(useToastStore.getState().message).toBe('恢复失败')
})
it('never checks or marks another workspace, and hides history in scoped pages', async () => {
  useRecentlyClosedStore.setState({ batches: [batch(0)], workspaceKey: '/elsewhere' })
  await open()
  expect(document.body.textContent).not.toContain('item0')
  expect(stat).not.toHaveBeenCalled()
  expect(useRecentlyClosedStore.getState().unseen).toBe(true)
  act(() => useTabStore.setState({ tabScope: 'hub:sales' }))
  expect(document.body.textContent).not.toContain('最近关闭')
  expect(items()).toHaveLength(4)
})
