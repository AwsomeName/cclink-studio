// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentPanelViewModel } from '../../components/agent-panel/agent-panel-view'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { CodexHostAgentPanel } from './CodexHostAgentPanel'
import { codexHostDraftKey, useCodexHostSessionStore } from './codexhost-session-store'

let model: AgentPanelViewModel
vi.mock('../../components/agent-panel/agent-panel-view', () => ({
  AgentPanelView: (props: { model: AgentPanelViewModel }) => {
    model = props.model
    return null
  },
}))
vi.mock('./codexhost-session-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'mac',
  workspaceId: '/w',
  path: '/w',
}
const newKey = codexHostDraftKey(ref, null)
const ok = (value: unknown) => ({ success: true as const, value })
const summary = (id: string) => ({
  id,
  machineId: 'mac',
  workspacePath: '/w',
  harness: 'codex',
  title: id,
  origin: 'studio',
  createdAt: 1,
  updatedAt: 1,
})
const terminalTab = (id: string, workspaceRef: RemoteWorkspaceRef) =>
  ({
    id,
    type: 'terminal',
    title: id,
    icon: '',
    terminal: { sessionId: 'pty-' + id, status: 'running', runtime: { workspaceRef } },
  }) as unknown as Tab

const store = useCodexHostSessionStore.getState
let sessions: string[]
let root: Root
let grants = 0
const access = vi.fn(async (input: { action: string }) =>
  input.action === 'mount' ? 'mount-' + ++grants : '',
)
const api = {
  listSessions: vi.fn(async () =>
    ok({
      machineName: 'Mac',
      chatEnabled: true,
      link: 'online',
      sessions: sessions.map(summary),
      harnesses: [],
    }),
  ),
  readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
    ok({
      session: summary(sessionId),
      turns: [{ id: 't', state: 'completed', items: [] }],
      interactions: [],
      epoch: 'e',
    }),
  ),
  createSession: vi.fn(),
  sendMessage: vi.fn(async () => ok({ turnId: 'next' })),
}

const resources = () => model.composer.enhancements!.resourceCandidates!
const mounts = () => model.composer.enhancements!.mountedResources!
const mountsOf = (key: string) =>
  (store().terminalMounts[key] ?? []).map((item) => item.ref.terminalMount)
async function mount(label: string) {
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  const item = resources().items.find((entry) => entry.label.startsWith(label))!
  await act(async () => void (await resources().onPick(item)))
}
async function send(text: string) {
  await act(async () => model.composer.onChange(text))
  await act(async () => void (await model.composer.onSubmit()))
}

beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  grants = 0
  sessions = []
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { codexHostWorkspace: api, terminal: { access } },
  })
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  useTabStore.setState({
    tabs: [
      terminalTab('build', ref),
      terminalTab('tests', ref),
      terminalTab('elsewhere', { ...ref, workspaceId: '/x', path: '/x' }),
    ],
  })
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.unstubAllGlobals()
})

it('mounts this project’s terminals only and says when their output is sent', async () => {
  await act(async () => model.composer.onChange('look @bui'))
  expect(resources().open).toBe(true)
  expect(resources().items.map((item) => item.label)).toEqual(['build · Mac'])
  await act(async () => void (await resources().onPick(resources().items[0]!)))
  expect(access).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'mount',
      tabId: 'build',
      sessionId: 'pty-build',
      conversationId: 'pending-remote',
    }),
  )
  expect(model.composer.value.trim()).toBe('look')
  expect(mounts().items[0]!.detail).toContain('每次发送时附带该终端的最新输出')
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  expect(resources().items.map((item) => item.label)).toEqual(['build · Mac', 'tests · Mac'])
  await act(async () => useCodexHostSessionStore.setState({ links: { mac: 'offline' } }))
  expect(resources().open).toBe(false)
})

it('follows the first message into its session and stops sending a removed terminal', async () => {
  await mount('build')
  await mount('tests')
  let create!: () => void
  api.createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        create = () => {
          sessions = ['s']
          resolve(ok({ ...summary('s'), turnId: 't' }))
        }
      }),
  )
  await send('first')
  expect(api.createSession).toHaveBeenCalledWith({
    ref,
    harness: 'codex',
    text: 'first',
    terminalMounts: ['mount-1', 'mount-2'],
  })
  // Removed while the session is being created: it must not come back with the receipt.
  await act(async () => mounts().onRemove(mounts().items[1]!.id))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-2' })
  await act(async () => create())
  expect(mountsOf(newKey)).toEqual([])
  expect(mountsOf('s')).toEqual(['mount-1'])

  await send('second')
  expect(api.sendMessage).toHaveBeenLastCalledWith({
    sessionId: 's',
    text: 'second',
    terminalMounts: ['mount-1'],
  })
  await act(async () => mounts().onRemove(mounts().items[0]!.id))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-1' })
  await act(async () => store().select(ref, null))
  expect(mounts().items).toEqual([])
})

it('keeps the mount with the draft when the session was not created', async () => {
  await mount('build')
  api.createSession.mockResolvedValueOnce({ success: false, error: { message: '创建失败' } })
  await send('first')
  expect(model.composer.value).toBe('first')
  expect(mountsOf(newKey)).toEqual(['mount-1'])
  expect(access).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'revoke' }))
})

it('revokes a grant that arrives after the user moved to another session', async () => {
  let grant!: (key: string) => void
  access.mockImplementationOnce(() => new Promise((resolve) => (grant = resolve)))
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  await act(async () => void resources().onPick(resources().items[0]!))
  await act(async () => store().select(ref, 'other'))
  await act(async () => grant('late'))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'late' })
  expect(store().terminalMounts).toEqual({})
})
