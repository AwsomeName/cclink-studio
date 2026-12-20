import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCclinkStore } from '../../stores/cclink-store'
import { remoteAgentComposerKey } from './remote-message-queue-state'

const ref = {
  kind: 'remote' as const,
  transport: 'cclink' as const,
  endpointId: 'agent',
  workspaceId: 'workspace',
  path: '/project',
}
const session = {
  id: 'session',
  name: 'test',
  workspaceId: ref.workspaceId,
  workspacePath: ref.path,
  serverId: ref.endpointId,
  status: 'active' as const,
  createdAt: 1,
  updatedAt: 1,
  messageCount: 1,
  contextUsage: 0,
}
const key = remoteAgentComposerKey(ref, session.id)
const store = () => useCclinkStore.getState()
const api = { setSessionArchived: vi.fn(), stopAgentRun: vi.fn(), deleteSession: vi.fn() }
beforeEach(() => {
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useCclinkStore.setState({
    sessions: [session],
    selectedSessionId: session.id,
    messages: { session: [{ type: 'user', id: 'message', content: '历史', timestamp: 1 }] },
    remoteAgentDrafts: { [key]: '草稿' },
  })
  vi.stubGlobal('window', { cclinkStudio: { cclink: api } })
  vi.resetAllMocks()
})
afterEach(() => vi.unstubAllGlobals())

describe('remote session control projection', () => {
  it('pauses queued follow-ups before cancellation and does not turn acceptance into idle', async () => {
    useCclinkStore.setState({
      remoteMessageQueues: {
        [key]: {
          ref,
          sessionId: session.id,
          items: [{ id: 'queued', content: '继续', pendingImages: [] }],
          pauseReason: null,
          dispatchId: null,
          awaitingCompletion: true,
        },
      },
    })
    api.stopAgentRun.mockImplementation(async () => {
      expect(store().remoteMessageQueues[key].pauseReason).toBeTruthy()
      return { success: true }
    })
    expect(await store().stopAgentRun(ref, session.id)).toBe(true)
    expect(store().sessions[0].status).toBe('active')
    expect(store().remoteMessageQueues[key].items).toHaveLength(1)
  })
  it('does not reopen archived sessions on the next list event', () => {
    useCclinkStore.setState({ activeSessionsRef: ref })
    const archived = { ...session, status: 'archived' as const }
    const emit = (sessions: (typeof archived | typeof session)[]) =>
      store().handleRealtimeEvent({ type: 'sessions', serverId: ref.endpointId, sessions })
    emit([archived, { ...session, id: 'live' }])
    expect(store().selectedSessionId).toBe('live')
    emit([archived])
    expect(store().selectedSessionId).toBeNull()
  })
  it.each(['archive', 'delete'])(
    'isolates a late %s response from the same ID on another device',
    async (action) => {
      api.setSessionArchived.mockResolvedValue({ ...session, status: 'archived' })
      api.deleteSession.mockResolvedValue({ success: true })
      const pending =
        action === 'archive'
          ? store().setSessionArchived(session.id, true)
          : store().deleteSession(ref, session.id)
      const other = { ...session, serverId: 'another-agent' }
      useCclinkStore.setState({
        sessions: [other],
        activeSessionsRef: { ...ref, endpointId: other.serverId },
      })
      expect(await pending).toBe(true)
      expect(store().sessions).toEqual([other])
      expect(store().selectedSessionId).toBe(other.id)
      expect(store().messages.session).toHaveLength(1)
    },
  )

  it('keeps history, selection and draft when deletion fails', async () => {
    api.deleteSession.mockResolvedValue({ success: false, error: 'offline' })
    expect(await store().deleteSession(ref, session.id)).toBe(false)
    expect(store().sessions).toEqual([session])
    expect(store().selectedSessionId).toBe(session.id)
    expect(store().messages.session).toHaveLength(1)
    expect(store().remoteAgentDrafts[key]).toBe('草稿')
  })
  it('clears only the deleted session after confirmation from main', async () => {
    useCclinkStore.setState({
      sessions: [session, { ...session, id: 'other', status: 'idle' }],
      remoteAgentDrafts: { [key]: '草稿', other: '保留' },
    })
    api.deleteSession.mockResolvedValue({ success: true })
    expect(await store().deleteSession(ref, session.id)).toBe(true)
    expect(store().sessions.map((s) => s.id)).toEqual(['other'])
    expect(store().selectedSessionId).toBe('other')
    expect(store().messages.session).toBeUndefined()
    expect(store().remoteAgentDrafts).toEqual({ other: '保留' })
  })
})

it('isolates permission decisions for identical request IDs on different devices', async () => {
  const respondPermission = vi.fn().mockResolvedValue({ success: true })
  Object.assign(api, { respondPermission })
  useCclinkStore.setState({ realtime: { state: 'online' } })
  for (const serverId of ['one', 'two'])
    store().handleRealtimeEvent({
      type: 'permission',
      serverId,
      permission: { requestId: 'r', operation: 'read', path: '/test' },
    })
  expect(store().pendingPermissions).toHaveLength(2)
  await Promise.all([
    store().respondPermission('one', 'r', true),
    store().respondPermission('one', 'r', false),
  ])
  expect(respondPermission).toHaveBeenCalledTimes(1)
  expect(store().pendingPermissions.map((p) => p.serverId)).toEqual(['two'])
})
