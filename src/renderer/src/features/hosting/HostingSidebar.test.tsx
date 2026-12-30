// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { CloudWorkspaceInput } from '@shared/ipc/cloud-services'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { LocalServicePage } from './LocalServicePage'
import { readHosting } from './hosting-agent'
import { openHosting } from '../personal-app/hosting-navigation'
import { readCloud } from '../cloud-services/cloud-store'
import { CloudPage } from '../cloud-services/CloudPage'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useTabStore } from '../../stores/tab-store'
import { FrontendSidebar, BackendSidebar } from './HostingSidebar'

it('lists local snapshots only and scopes refresh and late notifications to the active project', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const previous = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  let changed: (root: string) => void = () => {}
  let finish: (() => void) | undefined
  let calls = 0
  const workspace = vi.fn(async (root: string, input: CloudWorkspaceInput) => {
    if (root === '/one' && input.action === 'list' && ++calls > 1)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    return {
      ok: true,
      value: {
        accounts: [],
        items: ['a', 'b', 'c'].map((id) => ({
          id,
          alias: root + id,
          environment: 'staging',
          kind: 'Worker',
          history: [],
        })),
      },
    }
  })
  const off = vi.fn()
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend: async () => ({}) },
    cloudServices: {
      workspace,
      onChanged: (listener: typeof changed) => {
        changed = listener
        return off
      },
    },
  })
  const activate = async (path: string, generation: number) =>
    act(async () => {
      useWorkspaceStore.setState({
        activeWorkspaceRef: localWorkspaceRef(path),
        generation,
        committing: false,
      })
      app.render(<BackendSidebar key={path} root={path} />)
    })
  try {
    await activate('/one', 1)
    expect(host.textContent).toContain('/onec')
    await act(async () => changed('/two'))
    expect(workspace).toHaveBeenCalledTimes(1)
    await act(async () => changed('/one'))
    expect(finish).toBeDefined()
    await activate('/two', 2)
    expect(off).toHaveBeenCalledOnce()
    await act(async () => {
      finish?.()
    })
    expect(workspace.mock.calls).toEqual([
      ['/one', { action: 'list' }],
      ['/one', { action: 'list' }],
      ['/two', { action: 'list' }],
    ])
    expect(host.textContent).toContain('/twoa')
    expect(host.textContent).not.toContain('/one')
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    vi.unstubAllGlobals()
  }
})

it('keeps the right cloud pane subscribed and polling when focus moves to the left frontend pane', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const previous = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  const off = vi.fn()
  const onChanged = vi.fn(() => off)
  let polls = 0
  const workspace = vi.fn(async (root: string, input: CloudWorkspaceInput) => {
    if (input.action === 'status') polls++
    return {
      ok: true,
      value: {
        accounts: [{ account: 'demo', verified: 'now' }],
        items: [
          {
            id: 'worker',
            alias: root + '-worker',
            kind: 'Worker',
            account: 'demo',
            environment: 'staging',
            history: [{ operation: 'op', phase: 'running', sha: 'abc', started: 1 }],
          },
        ],
      },
    }
  })
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend: async () => ({}) },
    cloudServices: { workspace, onChanged },
  })
  function Split() {
    const [left, focusLeft] = React.useState(false)
    return (
      <>
        {!left && <BackendSidebar root="/one" />}
        <button id="frontend" onClick={() => focusLeft(true)}>
          前端总览
        </button>
        <CloudPage root="/one" />
      </>
    )
  }
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/one'), generation: 42 })
    await act(async () => app.render(<Split />))
    expect(onChanged).toHaveBeenCalledOnce()
    expect(polls).toBe(1)
    await act(async () => host.querySelector<HTMLButtonElement>('#frontend')!.click())
    expect(off).not.toHaveBeenCalled()
    expect(host.textContent).toContain('/one-worker')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000)
    })
    expect(polls).toBe(2)
    await act(async () => app.render(null))
    expect(off).toHaveBeenCalledOnce()
    expect(readCloud('/one').items).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(8000)
    expect(polls).toBe(2)
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/two'), generation: 43 })
    expect(readCloud('/two').items).toEqual([])
    expect(readCloud('/one').items).toEqual([])
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('merges registered and discovered paths, opens without writing, and exposes errors and one menu target', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const previous = useWorkspaceStore.getState()
  const tabs = useTabStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  const request = vi.fn(async (_root: string, { action }: { action: string }) =>
    action === 'scan'
      ? { paths: ['a.html', 'b.html'] }
      : {
          entries: [{ kind: 'html', path: 'a.html', id: 'one', name: '页面' }],
          missing: [],
          revision: null,
        },
  )
  const resolveLocalFile = vi.fn(async (path: string) => ({
    path,
    workspacePath: '/one',
    format: 'html',
  }))
  vi.stubGlobal('cclinkStudio', {
    projectFrontends: { request },
    fs: { resolveLocalFile },
    personalApp: {
      frontend: async () => ({
        siteError: '签名无效',
        invalid: 2,
        frontends: [{ id: 'two', name: '面板' }],
      }),
    },
  })
  try {
    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef('/one'),
      generation: 35,
      committing: false,
    })
    await act(async () => app.render(<FrontendSidebar root="/one" />))
    expect(
      [...host.querySelectorAll('.hosting-item')].map((b) => b.getAttribute('aria-label')),
    ).toEqual(['面板', '页面', 'b.html'])
    expect(host.textContent?.match(/＋ 添加/g)).toHaveLength(1)
    expect(host.textContent).toContain('签名无效')
    expect(host.textContent).toContain('已跳过 2')
    const row = host.querySelector<HTMLButtonElement>('[aria-label="b.html"]')!
    await act(async () => row.click())
    expect(resolveLocalFile).toHaveBeenCalledWith('/one/b.html', 'identity')
    expect(request.mock.calls.map(([, input]) => input.action)).toEqual(['list', 'scan'])
    host.querySelector<HTMLButtonElement>('[aria-label="更多操作 b.html"]')!.click()
    const target = useContextMenuStore.getState().target
    expect(target?.kind).toBe('frontend-page')
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }))
    expect(useContextMenuStore.getState().target).toEqual(target)
  } finally {
    useContextMenuStore.getState().hide()
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    useTabStore.setState(tabs, true)
    vi.unstubAllGlobals()
  }
})

it('uses one backend target for rows, legacy selection, title and assistant, with unknown status before verification', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const previous = useWorkspaceStore.getState()
  const tabs = useTabStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  const root = '/service'
  const frontend = vi.fn(async () => ({
    managed: { running: true, events: [], dependents: [], bytes: 0 },
    checklistDeclared: true,
  }))
  const items = [{ id: 'a', alias: 'API', environment: 'production', kind: 'Worker', history: [] }]
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend },
    cloudServices: {
      workspace: async () => ({ ok: true, value: { items, accounts: [] } }),
      onChanged: () => () => {},
    },
  })
  function Harness() {
    const target = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.hostingTarget)
    return (
      <>
        <BackendSidebar root={root} />
        {target?.platform === 'local-service' && (
          <LocalServicePage root={root} service={target.service} />
        )}
      </>
    )
  }
  try {
    useWorkspaceStore.setState({
      activeWorkspaceRef: localWorkspaceRef(root),
      generation: 100,
      committing: false,
    })
    useTabStore.setState({ tabs: [], activeTabId: null })
    openHosting(root, 'services')
    await act(async () => app.render(<Harness />))
    expect(host.textContent?.match(/＋ 添加/g)).toHaveLength(1)
    expect(host.querySelector('[aria-label="API"] i')?.getAttribute('data-state')).toBe('unknown')
    expect(host.querySelector('h1')?.textContent).toBe('管理后台 API')
    expect(host.querySelector('.hosting-tasks')).toBeNull()
    expect(readHosting()).toMatchObject({ 名称: '管理后台 API', 状态: '运行中' })
    expect(host.querySelector('[aria-label="后台任务"]')).not.toBeNull()
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="发版测试清单"]')!.click(),
    )
    expect(host.querySelector('h1')?.textContent).toBe('发版测试清单')
    expect(host.querySelector('.hosting-page')?.textContent).not.toContain('停止管理端')
    expect(readHosting()).toMatchObject({ 名称: '发版测试清单', 状态: '待核验' })
    expect(useTabStore.getState().getActiveTab()?.title).toBe('后端 · 发版测试清单')
    await act(async () => host.querySelector<HTMLButtonElement>('.hosting-heading button')!.click())
    expect(readHosting()).toMatchObject({ 视图: '添加服务' })
    expect(host.querySelector('.hosting-item[aria-pressed=true]')).toBeNull()
    expect(useTabStore.getState().tabs).toHaveLength(1)
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    useTabStore.setState(tabs, true)
    vi.unstubAllGlobals()
  }
})
