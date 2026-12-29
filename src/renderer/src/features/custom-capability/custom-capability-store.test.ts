// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useTabStore, useWorkspaceStore, useAgentStore } from '../../stores'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { refresh, openCapability, showMode, useCapabilities } from './custom-capability-store'

const send = vi.hoisted(() => vi.fn())
vi.mock('../agent-conversations/conversation-run-controller', async (original) => ({
  ...(await original<typeof import('../agent-conversations/conversation-run-controller')>()),
  createConversationRunController: () => ({ send }),
}))
const ref = localWorkspaceRef('/project')
const item = {
  name: '清单',
  description: '做一个清单',
  id: 'demo',
  identity: 'custom-html:demo',
  status: 'ready',
} as const
const session = vi.fn()
const bindSession = vi.fn(async ({ conversationId }: { conversationId: string }) => ({
  conversationId,
}))

function conversation() {
  return useAgentStore.getState().createConversation({
    runtime: createConversationRuntimeForWorkspace(ref),
    runtimeBinding: { kind: 'codex' },
    activate: false,
  })
}
beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { customCapability: { session, bindSession } },
  })
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  useTabStore.setState({ tabs: [], activeTabId: null })
  useCapabilities.setState({ root: ref, items: [item], pages: {}, sessions: {} })
  session.mockResolvedValue({ conversationId: null })
})
afterEach(() => {
  Reflect.deleteProperty(window, 'cclinkStudio')
})
it('submits the initial description once and preserves a draft on failed dispatch', async () => {
  send.mockResolvedValue({ status: 'failed', error: 'failed' })
  openCapability(ref, item, true)
  await vi.waitFor(() => expect(useCapabilities.getState().pages.demo.pending).toBe(false))
  expect(send).toHaveBeenCalledExactlyOnceWith(item.description)
  const id = useCapabilities.getState().pages.demo.conversationId!
  expect(useAgentStore.getState().conversations[id]).toMatchObject({
    title: '清单 · 定制',
    input: item.description,
  })
  openCapability(ref, item)
  expect(send).toHaveBeenCalledOnce()
})
it.each(['project', 'tab', 'mode', 'manual'])(
  'does not select a stale response after changing %s',
  async (change) => {
    openCapability(ref, item)
    const old = conversation()
    const other = conversation()
    let reply!: (value: { conversationId: string }) => void
    session.mockReturnValueOnce(
      new Promise((resolve) => {
        reply = resolve
      }),
    )
    const late = showMode(item.id, 'design')
    if (change === 'project')
      useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/other'))
    if (change === 'tab')
      openCapability(ref, { ...item, id: 'other', identity: 'custom-html:other' })
    if (change === 'manual') useAgentStore.getState().switchConversation(other)
    if (change === 'mode') {
      session.mockResolvedValueOnce({ conversationId: other })
      await showMode(item.id, 'work')
      expect(useAgentStore.getState().activeConversationId).toBe(other)
    }
    const selected = useAgentStore.getState().activeConversationId
    reply({ conversationId: old })
    expect(await late).toBe('busy')
    expect(useAgentStore.getState().activeConversationId).toBe(selected)
    expect(send).not.toHaveBeenCalled()
  },
)
it('does not overwrite a work draft when the page asks for a turn', async () => {
  openCapability(ref, item)
  const id = conversation()
  useAgentStore.getState().setInput('保留', id)
  session.mockResolvedValueOnce({ conversationId: id })
  expect(await showMode(item.id, 'work', { draft: '页面', fromPage: true, submit: true })).toBe(
    'draft-exists',
  )
  expect(send).not.toHaveBeenCalled()
  expect(useAgentStore.getState().conversations[id].input).toBe('保留')
})

it('coalesces refreshes, keeps trusted slots on change and drops replies for a closed tab', async () => {
  const remote = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'ws', path: '/same' })
  useWorkspaceStore.getState().commitActiveWorkspace(remote)
  useCapabilities.setState({ root: remote })
  openCapability(remote, item)
  const page = useCapabilities.getState().pages.demo
  const view = {
    instance: page.instance,
    main: 'ready',
    sidebar: 'ready',
    generation: 1,
    revision: 0,
  } as const
  useCapabilities.setState({ pages: { demo: { ...page, view } } })
  let resolve!: (value: unknown) => void
  const open = vi.fn(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  Object.assign(window.cclinkStudio.customCapability, { open })
  const first = refresh('demo')
  for (let i = 0; i < 20; i++) void refresh('demo')
  expect(open).toHaveBeenCalledTimes(1)
  resolve({ ...item, status: 'changed' })
  await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(2))
  expect(useCapabilities.getState().pages.demo.view).toBe(view)
  useCapabilities.setState({ pages: {} })
  resolve({ ...item, name: 'late' })
  await first
  expect(useCapabilities.getState().pages.demo).toBeUndefined()
  expect(open).toHaveBeenCalledTimes(2)
  expect(session).not.toHaveBeenCalled()
})
