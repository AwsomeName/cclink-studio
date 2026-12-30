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
async function show() {
  openHosting(ref.path, 'frontend')
  const tab = tabs().getActiveTab()!
  await act(async () =>
    root.render(
      <>
        <FrontendSidebar root={ref.path} />
        <FrontendLanding root={ref.path} tabId={tab.id} />
      </>,
    ),
  )
}
it('opens a listed page without scanning and removes the landing tab', async () => {
  request.mockImplementation(async (_, input) =>
    input.action === 'list' ? list : new Promise(() => {}),
  )
  await show()
  expect(request.mock.calls.filter(([, i]) => i.action === 'scan')).toHaveLength(0)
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
  openHosting(ref.path, 'frontend')
  openHosting(ref.path, 'frontend')
  expect(tabs().activeTabId).toEqual(id)
  expect(tabs().tabs).toHaveLength(2)
})
it('keeps legacy applications out of page focus and the empty state', async () => {
  openHosting(ref.path, { id: 'legacy', name: '项目自定义应用' })
  expect(tabs().getActiveTab()?.type).toBe('workspace-frontend')
  await show()
  expect(tabs().getActiveTab()?.filePath).toBe('/demo/demo.html')
  expect(node.textContent).not.toContain('项目自定义应用')
  expect(frontend).not.toHaveBeenCalled()
})
it('offers exactly three actions on an empty project', async () => {
  request.mockResolvedValue({ ...list, entries: [], paths: [], truncated: false })
  await show()
  expect([...node.querySelectorAll('.hosting-landing button')].map((b) => b.textContent)).toEqual([
    '新建 HTML',
    '选择项目已有 HTML',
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
  expect(frontend).not.toHaveBeenCalled()
  expect(tabs().tabs.map((t) => t.type)).toEqual(['frontend-hosting'])
})
it.each(['workspace', 'focus'])('drops a late list after changing %s', async (change) => {
  let done!: () => void
  request.mockImplementation(async (_, input) =>
    input.action !== 'list'
      ? { paths: [] }
      : new Promise((resolve) => {
          done = () => resolve(list)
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

it('scans only inside the picker, never on list refresh or cancel', async () => {
  const paths = Array.from({ length: 240 }, (_, i) => 'demo/' + i + '/index.html')
  request.mockImplementation(async (_, input) =>
    input.action === 'list' ? { ...list, entries: [] } : { paths, truncated: false },
  )
  const dialog = HTMLDialogElement.prototype
  const showModal = vi.fn()
  const previous = { showModal: dialog.showModal, close: dialog.close }
  Object.assign(dialog, { showModal, close: vi.fn() })
  try {
    await show()
    await act(async () => node.querySelector<HTMLButtonElement>('[aria-label="刷新列表"]')!.click())
    expect(request.mock.calls.every(([, input]) => input.action === 'list')).toBe(true)
    expect(node.querySelectorAll('.hosting-item')).toHaveLength(0)
    const pick = node.querySelectorAll<HTMLButtonElement>('.hosting-landing button')[1]
    await act(async () => pick.click())
    expect(showModal).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('.frontend-choices label')).toHaveLength(240)
    expect(node.querySelectorAll('.hosting-item')).toHaveLength(0)
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.frontend-dialog header button')!.click(),
    )
    expect(
      request.mock.calls
        .filter(([, input]) => input.action !== 'list')
        .map(([, input]) => input.action),
    ).toEqual(['scan'])
    expect(openLocalFile).not.toHaveBeenCalled()
  } finally {
    Object.assign(dialog, previous)
  }
})
