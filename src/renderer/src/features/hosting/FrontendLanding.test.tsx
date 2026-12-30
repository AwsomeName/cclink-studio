// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { openHosting } from '../personal-app/hosting-navigation'
import { FrontendLanding } from './FrontendLanding'
import { FrontendSidebar } from './HostingSidebar'
import { openLocalFile } from '../local-browse/open-local-path'

vi.mock('../local-browse/open-local-path', () => ({ openLocalFile: vi.fn() }))
const ref = localWorkspaceRef('/demo')
const tabs = useTabStore.getState
let node: HTMLDivElement, root: Root
const list = {
  entries: [{ id: 'a', kind: 'html', path: 'demo.html' }],
  revision: null,
  missing: [],
}
let generation = 0
const request = vi.fn()
const frontend = vi.fn()
beforeEach(() => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('cclinkStudio', { personalApp: { frontend }, projectFrontends: { request } })
  frontend.mockReset().mockResolvedValue({})
  request
    .mockReset()
    .mockImplementation(async (_, input) =>
      input.action === 'list' ? list : { paths: [], truncated: false },
    )
  vi.mocked(openLocalFile)
    .mockReset()
    .mockImplementation(async (path) => {
      tabs().openTab({
        workspaceRef: ref,
        type: 'browser',
        title: 'demo',
        icon: '',
        filePath: String(path),
      })
      return tabs().activeTabId!
    })
  useWorkspaceStore.setState({
    activeWorkspaceRef: ref,
    generation: ++generation,
    committing: false,
  })
  useTabStore.setState({ tabs: [], activeTabId: null })
  node = document.createElement('div')
  root = createRoot(node)
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})
async function show(autoOpen = true) {
  openHosting(ref.path, 'apps', { autoOpen })
  const tab = tabs().getActiveTab()!
  await act(async () =>
    root.render(
      <>
        <FrontendSidebar root={ref.path} />
        <FrontendLanding root={ref.path} tabId={tab.id} autoOpen={tab.frontendAutoOpen} />
      </>,
    ),
  )
}
it('opens a listed page without waiting for discovery, shares the scan and removes the landing tab', async () => {
  request.mockImplementation(async (_, input) =>
    input.action === 'list' ? list : new Promise(() => {}),
  )
  await show()
  expect(request.mock.calls.filter(([, i]) => i.action === 'scan')).toHaveLength(1)
  expect(openLocalFile).toHaveBeenCalledOnce()
  expect(tabs().tabs.map((t) => t.filePath)).toEqual(['/demo/demo.html'])
})
it('focuses a preview already in the project and leaves it focused on repeat', () => {
  tabs().openTab({
    workspaceRef: ref,
    type: 'browser',
    title: 'demo',
    icon: '',
    filePath: '/demo/demo.html',
  })
  const id = tabs().activeTabId
  tabs().openTab({
    workspaceRef: ref,
    type: 'editor',
    title: 'note',
    icon: '',
    filePath: '/demo/note.md',
  })
  openHosting(ref.path, 'apps')
  openHosting(ref.path, 'apps')
  expect(tabs().activeTabId).toEqual(id)
  expect(tabs().tabs).toHaveLength(2)
})
it('does not reopen on return', async () => {
  await show(false)
  expect(node.textContent).toContain('从左侧选择页面')
  expect(openLocalFile).not.toHaveBeenCalled()
})
it('offers only creation and URL entry on an empty project', async () => {
  request.mockResolvedValue({ ...list, entries: [], paths: [], truncated: false })
  await show()
  expect([...node.querySelectorAll('.hosting-landing button')].map((b) => b.textContent)).toEqual([
    '新建 HTML',
    '添加网址',
  ])
})
it('never starts a stopped site or visits a URL from the repository', async () => {
  frontend.mockResolvedValue({ managed: { running: false, name: '管理端' }, pinned: 'managed' })
  request.mockResolvedValue({
    ...list,
    entries: [{ kind: 'url', id: 'u', name: 'URL', url: 'https://example.org/' }],
    paths: [],
  })
  await show()
  expect(node.textContent).toContain('从左侧选择页面')
  expect(frontend.mock.calls.every(([i]) => i.action === 'list')).toBe(true)
  expect(tabs().tabs.map((t) => t.type)).toEqual(['frontend-hosting'])
})
it.each(['workspace', 'focus'])('drops a late scan after changing %s', async (change) => {
  let done!: () => void
  request.mockImplementation(async (_, input) =>
    input.action === 'list'
      ? { ...list, entries: [] }
      : new Promise((resolve) => {
          done = () => resolve({ paths: ['late.html'] })
        }),
  )
  await show()
  await act(async () => {
    if (change === 'workspace')
      useWorkspaceStore.setState({
        generation: ++generation,
        activeWorkspaceRef: localWorkspaceRef('/other'),
      })
    else
      tabs().openTab({
        workspaceRef: ref,
        type: 'editor',
        icon: '',
        title: 'note',
        filePath: '/demo/note.md',
      })
    done()
  })
  expect(openLocalFile).not.toHaveBeenCalled()
})
