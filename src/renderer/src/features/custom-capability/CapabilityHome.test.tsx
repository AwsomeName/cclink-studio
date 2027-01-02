// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import type { Page } from './capability-projection'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore, useWorkspaceStore, useUIStore } from '../../stores'
import { CapabilityHome, CapabilityHomeSettings } from './CapabilityHome'
import { CreateCapability } from '../../components/activity-bar/create-capability'
import { useCapabilities, useCapabilityWorkspace, chooseHome } from './custom-capability-store'

vi.mock('./use-capability-slot', () => ({ useCapabilitySlot: () => null }))
function Bench() {
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const tab = tabs.find((t) => t.id === active)
  useCapabilityWorkspace(tab, tabs)
  return tab?.type === 'workspace-home' ? <CapabilityHome visible>默认内容</CapabilityHome> : null
}
it('loads without flashing the default, retains a tabless page and does not switch sidebar or session', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = localWorkspaceRef('/demo')
  const item = { id: 'a', name: 'A', status: 'ready', hash: 'a'.repeat(64) }
  const session = vi.fn()
  const unmount = vi.fn(async () => {})
  const mount = vi.fn(async ({ instance }) => ({
    instance,
    main: 'ready',
    generation: 1,
    revision: 0,
  }))
  const listen = () => () => {}
  let ready!: (id: string) => void
  const home = vi.fn(
    () =>
      new Promise<string | null>((resolve) => {
        ready = resolve
      }),
  )
  vi.stubGlobal('cclinkStudio', {
    customCapability: {
      home,
      session,
      mount,
      unmount,
      list: async () => ({ items: [item] }),
      dataFiles: async () => [],
      open: async () => item,
      onOpenFile: listen,
      onChanged: listen,
      onViewChanged: listen,
      onDesignFinished: listen,
      onAgentRequest: listen,
    },
  })
  useWorkspaceStore.getState().commitActiveWorkspace(root)
  const tab = {
    id: 'home',
    title: '首页',
    type: 'workspace-home',
    icon: '⌂',
    workspaceRef: root,
  } as const
  useTabStore.setState({ tabs: [tab], activeTabId: 'home' })
  const before = useUIStore.getState().activePanel
  const el = document.createElement('div')
  const app = createRoot(el)
  try {
    await act(async () => app.render(<Bench />))
    expect(el.textContent).toContain('正在加载')
    expect(el.textContent).not.toContain('默认内容')
    await act(async () => ready('a'))
    expect(el.textContent).toContain('用它工作')
    const instance = useCapabilities.getState().pages.a.instance
    await act(async () =>
      useTabStore.setState({
        tabs: [tab, { ...tab, id: 'a', type: 'custom-capability', capabilityId: 'a' }],
      }),
    )
    await act(async () => useTabStore.setState({ tabs: [tab] }))
    expect(useCapabilities.getState().pages.a.instance).toBe(instance)
    const original = useCapabilities.getState().pages.a
    for (const reason of ['untrusted', 'changed', 'unsupported-version', 'invalid'] as const) {
      await act(async () =>
        useCapabilities.setState({
          pages: {
            a: { ...original, detail: { ...original.detail!, status: reason }, view: undefined },
          },
        }),
      )
      expect(el.textContent).toContain('默认内容')
      expect(useCapabilities.getState().homeId).toBe('a')
    }
    await act(async () =>
      useCapabilities.setState({
        pages: { a: { ...original, detail: { ...original.detail!, status: 'changed' } } },
      }),
    )
    expect(el.textContent).toContain('继续显示已信任的旧版')
    await act(async () =>
      useCapabilities.setState({
        pages: {
          a: {
            ...original,
            view: { ...original.view!, error: { slot: 'main', message: 'broken' } },
          },
        },
      }),
    )
    expect(el.textContent).toContain('运行出错')
    await act(async () => useCapabilities.setState({ pages: { a: original } }))
    expect(el.textContent).toContain('用它工作')
    expect(mount).toHaveBeenCalledTimes(1)
    expect(unmount).not.toHaveBeenCalled()
    expect(session).not.toHaveBeenCalled()
    expect(useUIStore.getState().activePanel).toBe(before)
    home.mockRejectedValueOnce(new Error('disk'))
    await act(async () => chooseHome(null, true))
    expect(useCapabilities.getState().homeId).toBe('a')
    home.mockResolvedValueOnce(null)
    await act(async () => chooseHome(null, true))
    expect(unmount).toHaveBeenCalledTimes(1)
    expect(el.textContent).toBe('默认内容')
  } finally {
    await act(async () => app.unmount())
    vi.unstubAllGlobals()
  }
})

it('keeps the same native slot between disconnection and its timestamp, then recovers', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = remoteWorkspaceRef({
    endpointId: 'remote',
    workspaceId: 'project',
    path: '/project',
  })
  const el = document.createElement('div')
  const app = createRoot(el)
  const previous = useCapabilities.getState()
  const workspace = useWorkspaceStore.getState()
  const tabs = useTabStore.getState()
  const entry: Page = {
    id: 'a',
    instance: 'test',
    mode: 'work',
    files: [],
    detail: { id: 'a', name: 'A', status: 'ready' } as Page['detail'],
    view: { instance: 'test', main: 'ready', sidebar: 'default', revision: 1, generation: 1 },
  }
  const slot = () => el.querySelector('.cc-slot')
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: root })
    useTabStore.setState({ activeTabId: null })
    useCapabilities.setState({ root, homeId: 'a', offline: false, pages: { a: entry } })
    await act(async () => app.render(<CapabilityHome visible>默认内容</CapabilityHome>))
    const initial = slot()
    expect(initial).toBeTruthy()
    await act(async () => useCapabilities.setState({ offline: true }))
    expect(slot()).toBe(initial)
    expect(el.querySelector('button')?.disabled).toBe(true)
    await act(async () =>
      useCapabilities.setState({
        pages: { a: { ...entry, view: { ...entry.view!, offlineAsOf: '2027-01-02T11:00:00Z' } } },
      }),
    )
    expect(slot()).toBe(initial)
    expect(el.textContent).toContain('离线，内容截至')
    await act(async () => useCapabilities.setState({ pages: { a: { ...entry, view: undefined } } }))
    expect(slot()).toBeNull()
    expect(el.textContent).toContain('重新连接')
    await act(async () => useCapabilities.setState({ offline: false, pages: { a: entry } }))
    expect(slot()).toBeTruthy()
    expect(el.textContent).not.toContain('默认内容')
  } finally {
    await act(async () => app.unmount())
    useCapabilities.setState(previous, true)
    useWorkspaceStore.setState(workspace, true)
    useTabStore.setState(tabs, true)
    vi.unstubAllGlobals()
  }
})

function setup(extra: Record<string, unknown>) {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const root = localWorkspaceRef('/reset')
  const detail = {
    id: 'b',
    identity: 'custom-html:b',
    name: 'B',
    status: 'ready',
    hash: 'b'.repeat(64),
  }
  const home = vi.fn(async ({ selection }) => selection?.id ?? null)
  vi.stubGlobal('cclinkStudio', {
    customCapability: { home, open: async () => detail, create: async () => detail },
  })
  useWorkspaceStore.getState().commitActiveWorkspace(root)
  const settings = { id: 'set', title: '项目设置', type: 'settings', icon: '', workspaceRef: root }
  useTabStore.setState({ tabs: [settings] as never, activeTabId: 'set' })
  useCapabilities.setState({
    root,
    items: [],
    pages: {},
    homeId: null,
    savingHome: false,
    ...extra,
  })
  const host = document.body.appendChild(document.createElement('div'))
  return { root, home, host, view: createRoot(host) }
}
it('lets the user reset an unreadable home preference', async () => {
  const { home, host, view } = setup({ homeError: '无法读取首页设置' })
  await act(async () => view.render(<CapabilityHomeSettings />))
  const reset = host.querySelector<HTMLButtonElement>('.cc-home-option button')!
  expect(reset.textContent).toBe('设为首页')
  await act(async () => reset.click())
  expect(home).toHaveBeenCalledWith(expect.objectContaining({ selection: null }))
  expect(useCapabilities.getState().homeError).toBeUndefined()
  await act(async () => view.unmount())
})
it.each([
  ['', 'set'],
  ['做一个看板', 'b'],
])(
  'creates a home and only starts customization when a request is given: %s',
  async (text, tab) => {
    HTMLDialogElement.prototype.showModal ??= () => {}
    HTMLDialogElement.prototype.close ??= () => {}
    const { root, view } = setup({ homeError: undefined })
    await act(async () =>
      view.render(<CreateCapability asHome root={root} names={[]} initial="B" close={() => {}} />),
    )
    const area = document.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, text)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      document
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(useCapabilities.getState().homeId).toBe('b')
    const active = useTabStore.getState()
    const current = active.tabs.find((t) => t.id === active.activeTabId)
    expect(current?.capabilityId ?? current?.id).toBe(tab)
    await act(async () => view.unmount())
  },
)
