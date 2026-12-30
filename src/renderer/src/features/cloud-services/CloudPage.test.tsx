// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentStore } from '../../stores/agent-store'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { CloudProposal, useCloudLink } from './CloudProposal'
import { CloudInsights } from './CloudInsights'
import { CloudPage } from './CloudPage'
import { CloudflareSettings } from '../../components/settings/CloudflareSettings'
import { useAppPageStore } from '../../stores/app-page-store'
import type {
  CloudWorkspaceInput,
  CloudSettingsInput,
  CloudItem,
  CloudAccount,
  CloudSnapshot,
} from '@shared/ipc/cloud-services'

it('returns from Settings to the wizard, binds without publishing and reviews a single deployment', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const prevWorkspace = useWorkspaceStore.getState()
  const prevTabs = useTabStore.getState()
  const prevUi = useUIStore.getState()
  useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/app') })
  const account = 'a'.repeat(32)
  const accounts: CloudAccount[] = []
  const items: CloudItem[] = []
  const resource = { kind: 'Worker' as const, key: 'demo', name: 'demo', account }
  const workspace = vi.fn(async (path: string, input: CloudWorkspaceInput) => {
    expect(path).toBe('/app')
    const snapshot: CloudSnapshot = { accounts: [...accounts], items: [...items] }
    if (input.action === 'discover') snapshot.resources = [resource]
    if (input.action === 'pipeline')
      snapshot.pipeline = {
        repository: 'test/demo',
        workflow: 'cclink-staging-demo.yml',
        health: 'https://demo.example.com/health',
      }
    if (input.action === 'bind') {
      items.push({
        ...input.target,
        id: 'id',
        history: [],
        last: { checked: Date.now(), version: 'live', traffic: 100, summary: '当前流量版本' },
      })
      snapshot.items = [...items]
    }
    if (input.action === 'review')
      snapshot.review = { version: 'live', sha: 'commit', ticket: 'ticket', binding: items[0] }
    if (input.action === 'deploy')
      snapshot.items = [
        {
          ...items[0],
          history: [{ operation: 'op', started: Date.now(), phase: 'queued', sha: 'commit' }],
        },
      ]
    return { ok: true, value: snapshot }
  })
  const settings = vi.fn(async (input: CloudSettingsInput) => {
    if (input.action === 'save')
      accounts.push({
        alias: input.alias,
        account,
        access: ['Worker'],
        projects: 0,
        verified: '2026-01-01',
        configured: true,
      })
    return { ok: true, value: { accounts: [...accounts], items: [] } }
  })
  vi.stubGlobal('cclinkStudio', {
    cloudServices: { workspace, settings, onChanged: () => () => {} },
  })
  function Harness() {
    const page = useAppPageStore((s) => s.page)
    const target = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.hostingTarget)
    return (
      <>
        <CloudPage key={JSON.stringify(target)} root="/app" target={target} />
        {page === 'settings' && (
          <CloudflareSettings
            writable
            busy={false}
            setBusy={() => {}}
            setDirty={() => {}}
            refresh={async () => {}}
          />
        )}
      </>
    )
  }
  const div = document.createElement('div')
  const app = createRoot(div)
  const click = async (text: string) => {
    const b = [...div.querySelectorAll('button')].find((b) => b.textContent === text)
    expect(b?.disabled, text + ': ' + div.textContent).toBe(false)
    await act(async () => b!.click())
  }
  const deployments = () => workspace.mock.calls.filter(([, input]) => input.action === 'deploy')
  try {
    await act(async () => app.render(<Harness />))
    await click('添加云服务')
    expect(useTabStore.getState().getActiveTab()?.hostingTarget).toEqual({
      platform: 'cloudflare',
      add: true,
    })
    await click('前往 Studio 设置配置')
    expect(useAppPageStore.getState().settingsSection).toBe('connections:cloudflare')
    const fields = div.querySelectorAll('.connections-form input')
    for (const [i, value] of ['Demo', account, 'sampleToken'].entries()) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
          fields[i],
          value,
        )
        fields[i].dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await click('保存并验证')
    expect(useAppPageStore.getState().page).toBe('workbench')
    expect(div.textContent).toContain('demo')
    await act(async () => div.querySelector<HTMLInputElement>('.cloud-choice input')!.click())
    await click('下一步')
    await act(async () => div.querySelectorAll<HTMLInputElement>('.cloud-choice input')[1].click())
    await click('下一步')
    expect(div.textContent).toContain(account)
    expect(div.textContent).toContain('/app')
    await click('保存关联（不发布）')
    expect(div.querySelectorAll('header')).toHaveLength(1)
    expect(div.textContent).not.toContain(account)
    expect(div.textContent).not.toContain('/app')
    expect(div.textContent).toContain('Demo')
    expect(div.textContent).toContain('当前流量版本')
    await click('部署更新')
    expect(div.textContent).toContain('commit')
    expect(div.textContent).toContain(account)
    expect(div.textContent).toContain('/app')
    await click('取消')
    expect(deployments()).toHaveLength(0)
    await click('部署更新')
    await click('确认部署到测试')
    expect(deployments()).toEqual([['/app', { action: 'deploy', ticket: 'ticket' }]])
    expect(div.textContent).toContain('排队中')
  } finally {
    await act(async () => {
      app.unmount()
    })
    useAppPageStore.getState().showWorkbench()
    useWorkspaceStore.setState(prevWorkspace, true)
    useTabStore.setState(prevTabs, true)
    useUIStore.setState(prevUi, true)
    vi.unstubAllGlobals()
  }
})

it('opens the shared rollback review from the completed Agent run without triggering a deployment', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const prevAgent = useAgentStore.getState()
  const prevWorkspace = useWorkspaceStore.getState()
  const prevTabs = useTabStore.getState()
  const prevUi = useUIStore.getState()
  const ref = localWorkspaceRef('/app')
  const binding: CloudItem = {
    id: 'id',
    account: 'a'.repeat(32),
    key: 'demo',
    name: 'demo',
    alias: 'Demo',
    environment: 'staging',
    kind: 'Worker',
    history: [],
    pipeline: {
      repository: 'test/demo',
      workflow: 'worker.yml',
      health: 'https://demo.example.com/health',
    },
  }
  const review = {
    binding,
    version: 'live',
    rollback: 'previous',
    ticket: 'once',
    proposedBy: 'chat',
    proposedRun: 'run',
    sha: 'commit',
  }
  const workspace = vi.fn(async (_path: string, input: CloudWorkspaceInput) => {
    const value: CloudSnapshot = {
      items: [binding],
      accounts: [
        {
          account: binding.account,
          alias: 'Demo',
          access: ['Worker'],
          projects: 1,
          configured: true,
          verified: 'today',
        },
      ],
    }
    if (input.action === 'proposal' && input.run === 'run' && input.conversation === 'chat')
      value.review = review
    return { ok: true, value }
  })
  vi.stubGlobal('cclinkStudio', { cloudServices: { workspace, onChanged: () => () => {} } })
  const host = document.createElement('div')
  const app = createRoot(host)
  try {
    useWorkspaceStore.setState({ generation: 2, activeWorkspaceRef: ref })
    const session = {
      ...prevAgent.conversations[prevAgent.activeConversationId],
      id: 'chat',
      runtime: createConversationRuntimeForWorkspace(ref),
      lastRunId: 'run',
    }
    useAgentStore.setState({ activeConversationId: 'chat', conversations: { chat: session } })
    await act(async () => app.render(<CloudProposal conversation="chat" />))
    expect(host.textContent).toContain('回滚提案')
    await act(async () => host.querySelector('button')!.click())
    expect(useCloudLink.getState().request?.ticket).toBe('once')
    await act(async () => app.render(<CloudPage root="/app" />))
    expect(host.textContent).toContain('Agent 提案')
    expect(host.textContent).toContain('previous')
    expect(host.textContent).toContain('确认回滚到测试')
    await act(async () => host.querySelector<HTMLButtonElement>('footer button')!.click())
    expect(workspace).toHaveBeenCalledWith('/app', { action: 'cancel', ticket: 'once' })
    expect(workspace.mock.calls.some(([, req]) => req.action === 'deploy')).toBe(false)
  } finally {
    await act(async () => app.unmount())
    useCloudLink.setState({ request: undefined })
    useTabStore.setState(prevTabs)
    useUIStore.setState(prevUi)
    useAgentStore.setState(prevAgent)
    useWorkspaceStore.setState(prevWorkspace)
    vi.unstubAllGlobals()
  }
})

it('keeps daily D1 activity and usage on the same UTC date', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const appRoot = document.createElement('div')
  const app = createRoot(appRoot)
  const item: CloudItem = {
    id: 'test',
    kind: 'D1',
    name: 'db',
    key: 'db',
    alias: 'db',
    account: 'a'.repeat(32),
    environment: 'staging',
    history: [],
  }
  const time = '2026-12-01T00:00:00.000Z'
  const metrics = {
    source: 'D1',
    checked: Date.now(),
    series: [{ time, values: [12] }],
    labels: ['读取行数'],
    logs: [{ at: Date.parse(time), level: 'INFO', text: '读取行数 12' }],
  }
  vi.stubGlobal('cclinkStudio', {
    cloudServices: { workspace: async () => ({ ok: true, value: { metrics, items: [item] } }) },
  })
  try {
    for (const action of ['usage', 'logs'] as const) {
      await act(async () =>
        app.render(
          <CloudInsights
            key={action}
            root="/demo"
            item={item}
            action={action}
            blocked
            rollback={() => {}}
          />,
        ),
      )
      expect(appRoot.textContent).toContain('2026-12-01 UTC')
    }
  } finally {
    await act(async () => app.unmount())
    vi.unstubAllGlobals()
  }
})

it('still checks the foreground project when a proposal link was left in another workspace', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const app = createRoot(document.createElement('div'))
  const old = useWorkspaceStore.getState()
  const workspace = vi.fn(async () => ({
    ok: true,
    value: {
      items: [
        {
          id: 'target',
          account: 'acct',
          environment: 'staging',
          alias: 'Worker',
          kind: 'Worker',
          history: [],
        },
      ],
      accounts: [{ account: 'acct', verified: 'today' }],
    },
  }))
  vi.stubGlobal('cclinkStudio', { cloudServices: { workspace, onChanged: () => () => {} } })
  try {
    useWorkspaceStore.setState({ generation: 3, activeWorkspaceRef: localWorkspaceRef('/new') })
    useCloudLink.setState({
      request: { root: '/old', generation: 2, ticket: 'once', run: 'old', conversation: 'old' },
    })
    await act(async () => app.render(<CloudPage root="/new" />))
    expect(workspace).toHaveBeenCalledWith('/new', { action: 'status', id: 'target' })
    expect(workspace).toHaveBeenCalledTimes(2)
  } finally {
    await act(async () => app.unmount())
    useCloudLink.setState({ request: undefined })
    useWorkspaceStore.setState(old)
    vi.unstubAllGlobals()
  }
})

it('only inspects the selected binding and ignores late results after switching projects', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const prev = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  let finish = () => {}
  const workspace = vi.fn(async (root: string, input: CloudWorkspaceInput) => {
    const items = ['a', 'b'].map((id) => ({
      id,
      alias: root + id,
      kind: 'Worker',
      account: 'demo',
      environment: 'staging',
      history: [],
    }))
    if (input.action === 'status' && root === '/one')
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    return { ok: true, value: { items, accounts: [{ account: 'demo', verified: 'now' }] } }
  })
  vi.stubGlobal('cclinkStudio', { cloudServices: { workspace, onChanged: () => () => {} } })
  try {
    const activate = async (path: string, generation: number) =>
      act(async () => {
        useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef(path), generation })
        app.render(
          <CloudPage root={path} key={path} target={{ platform: 'cloudflare', id: 'b' }} />,
        )
      })
    await activate('/one', 30)
    await activate('/two', 31)
    await act(async () => finish())
    expect(host.textContent).toContain('/twob')
    expect(host.textContent).not.toContain('/one')
    expect(workspace.mock.calls.filter(([, input]) => input.action === 'status')).toEqual([
      ['/one', { action: 'status', id: 'b' }],
      ['/two', { action: 'status', id: 'b' }],
    ])
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(prev)
    vi.unstubAllGlobals()
  }
})
