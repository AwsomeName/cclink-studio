// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { loopbackHint, useFrontendRows } from './frontend-rows'
import { PageDialog } from './PageDialog'
import * as projectChange from '../remote-session/project-change'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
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
        <FrontendSidebar root={ref} />
        <FrontendLanding root={ref} tabId={tab.id} />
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

it.each(['local', 'remote'])(
  'keeps a %s draft through conflict and refresh until explicit retry',
  async (kind) => {
    const target =
      kind === 'local'
        ? ref
        : remoteWorkspaceRef(
            { endpointId: 'device', workspaceId: 'demo', path: ref.path },
            'codexhost',
          )
    useWorkspaceStore.setState({ activeWorkspaceRef: target, remoteStatus: undefined })
    const close = vi.fn()
    const run = vi.spyOn(projectChange, 'runChange').mockResolvedValue(undefined)
    const dialog = HTMLDialogElement.prototype
    const previous = { showModal: dialog.showModal, close: dialog.close }
    Object.assign(dialog, { showModal: vi.fn(), close: vi.fn() })
    const draft = {
      mode: 'html' as const,
      id: 'a',
      value: 'demo.html',
      name: '原名',
      template: false,
    }
    const original = { ...list, revision: 'a'.repeat(64) }
    const latest = { ...list, revision: 'b'.repeat(64) }
    request
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(latest)
      .mockResolvedValueOnce({ error: '清单已变化，请刷新后重试' })
      .mockResolvedValueOnce({ error: '读取超时' })
      .mockResolvedValueOnce(latest)
      .mockResolvedValueOnce(
        kind === 'local' ? latest : { plan: { scope: 'frontend' }, text: 'test' },
      )
      .mockResolvedValue(latest)
    function Editor({ open = false }) {
      const model = useFrontendRows(target)
      return (
        <>
          <button onClick={() => void model.pages.refresh()}>列表刷新</button>
          {open && <PageDialog draft={draft} model={model} close={close} />}
        </>
      )
    }
    try {
      await act(async () => root.render(<Editor />))
      await act(async () => root.render(<Editor open />))
      const name = () => document.querySelector<HTMLInputElement>('[aria-label="页面名称"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          name(),
          '我的修改',
        )
        name().dispatchEvent(new Event('input', { bubbles: true }))
      })
      // A list update during editing must not silently rebase the first save.
      await act(async () => node.querySelector('button')!.click())
      const click = (label: string) =>
        act(async () => {
          Array.from(document.querySelectorAll<HTMLButtonElement>('dialog button'))
            .find((b) => b.textContent === label)!
            .click()
        })
      const updates = () =>
        request.mock.calls.map(([, input]) => input).filter((input) => input.action === 'update')
      await click('保存登记')
      expect(document.querySelector('dialog [role=alert]')?.textContent).toContain('清单已变化')
      expect(updates()[0].revision).toBe(original.revision)
      await click('刷新清单并保留输入')
      expect(document.querySelector('dialog [role=alert]')?.textContent).toContain('读取超时')
      expect(name().value).toBe('我的修改')
      await click('刷新清单并保留输入')
      expect(name().value).toBe('我的修改')
      expect(updates()).toHaveLength(1)
      expect(close).not.toHaveBeenCalled()
      expect(run).not.toHaveBeenCalled()
      await click('保存登记')
      expect(updates()).toHaveLength(2)
      expect(updates()[1]).toEqual({ ...updates()[0], revision: latest.revision })
      expect(updates()[1].entry.name).toBe('我的修改')
      expect(close).toHaveBeenCalledOnce()
      expect(run).toHaveBeenCalledTimes(kind === 'remote' ? 1 : 0)
    } finally {
      await act(async () => root.render(null))
      Object.assign(dialog, previous)
      run.mockRestore()
    }
  },
)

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

it.each(['codexhost', 'cclink'] as const)(
  'opens %s pages under the original workspace and drops an earlier activation',
  async (transport) => {
    const remote = remoteWorkspaceRef(
      { endpointId: 'device', workspaceId: 'demo', path: ref.path },
      transport,
    )
    const projectChange = vi.fn(async (_input: { request: { op: string } }) => ({}))
    const resolveSiteLogin = vi.fn(async () => ({
      success: true,
      data: { kind: 'draft', draftId: 'd', browserProfileId: 'p' },
    }))
    vi.stubGlobal('cclinkStudio', {
      projectFrontends: { request },
      projectChange,
      webResources: { resolveSiteLogin },
    })
    let finish!: () => void
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ ...list, entries: [{ ...list.entries[0], name: '旧结果' }] })
        }),
    )
    async function activate() {
      await act(async () => {
        useWorkspaceStore.setState({
          activeWorkspaceRef: remote,
          generation: ++generation,
          remoteStatus: undefined,
        })
        openHosting(remote, 'frontend')
        root.render(<FrontendSidebar root={remote} />)
      })
    }
    await activate()
    await act(async () =>
      useWorkspaceStore.setState({ activeWorkspaceRef: ref, generation: ++generation }),
    )
    request.mockResolvedValue({
      ...list,
      entries: [...list.entries, { kind: 'url', url: 'http://[::1]:8000/', name: '网站', id: 'b' }],
    })
    await activate()
    await act(async () => finish())
    expect(node.textContent).not.toContain('旧结果')
    expect(node.textContent).not.toContain('新建 HTML')
    expect(node.textContent).toContain('指向本机')
    expect(request.mock.calls.every(([, input]) => input.action === 'list')).toBe(true)
    const click = async (name: string) =>
      act(async () => node.querySelector<HTMLButtonElement>('[aria-label="' + name + '"]')!.click())
    await click('demo.html')
    expect(tabs().getActiveTab()).toMatchObject({
      type: 'remote-file',
      workspaceRef: remote,
      filePath: '/demo/demo.html',
    })
    await click('网站')
    expect(tabs().getActiveTab()).toMatchObject({
      type: 'browser',
      workspaceRef: remote,
      hostingEntryId: 'b',
    })
    await click('网站')
    expect(resolveSiteLogin).toHaveBeenCalledTimes(1)
    expect(openLocalFile).not.toHaveBeenCalled()
    expect(projectChange.mock.calls.every((args) => args[0].request.op === 'pending')).toBe(true)
  },
)
it.each(['localhost', 'LOCALHOST.', '127.0.0.1', '[::1]'])('marks %s as this machine', (host) => {
  expect(loopbackHint('http://' + host + ':5173/help')).toContain('本机')
  expect(loopbackHint('https://example.org/localhost')).toBeUndefined()
})
