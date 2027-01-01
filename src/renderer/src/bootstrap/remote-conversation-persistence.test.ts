import { afterEach, expect, it, vi } from 'vitest'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import {
  remoteDraftRequestSchema,
  type RemoteDraftRequest,
} from '@shared/ipc/remote-conversation-drafts'
import { useCclinkStore as cloud } from '../stores/cclink-store'
import {
  useCodexHostSessionStore as host,
  codexHostDraftKey,
  withHostTerminals,
} from '../features/codexhost-workspace/codexhost-session-store'
import { queueMessage } from '../features/agent-conversations/conversation-queue'
import {
  cloudSnapshot,
  hostSnapshot,
  restoreHost,
  restoreCloud,
  forgetMachineDrafts,
} from '../features/agent-conversations/remote-conversation-snapshot'
import {
  checkpointRemoteSend,
  flushRemoteConversationDrafts,
} from '../features/agent-conversations/remote-draft-flush'
import {
  installRemoteConversationPersistence,
  REMOTE_DRAFT_WINDOW,
} from './remote-conversation-persistence'

const ref = remoteWorkspaceRef({ endpointId: 'first', workspaceId: '/repo', path: '/repo' })
const key = remoteAgentComposerKey(ref, 'same')
const hostId = 'ch1:' + 'a'.repeat(43)
const image = { data: 'private-image' } as never
const pending = () => queueMessage('first', [image])
const reset = () => {
  host.setState(host.getInitialState(), true)
  cloud.setState(cloud.getInitialState(), true)
}
let dispose: (() => void) | undefined
afterEach(() => {
  dispose?.()
  reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('keeps the full original until acceptance, preserves new input, and forgets accepted previews', () => {
  const id = codexHostDraftKey({ ...ref, transport: 'codexhost' }, null)
  const original = { text: 'long '.repeat(4000), images: [image] }
  host.getState().beginAction(id)
  const submission = host.getState().submitDraft(id, original, 'scope')
  host.getState().updateDraft(id, () => ({ text: 'second', images: [] }))
  const saved = hostSnapshot()
  expect(saved.entries[0].held?.submitted).toMatchObject({
    text: original.text,
    missingImages: true,
  })
  expect(JSON.stringify(saved)).not.toContain('private-image')
  submission.accept(id, 'turn')
  expect(hostSnapshot().entries[0].held).toBeUndefined()
  reset()
  restoreHost(saved)
  expect(host.getState().drafts[id].text).toBe('second')
  expect(host.getState().held[id].submitted?.text).toBe(original.text)
  expect(host.getState().held[id].submitted?.images).toEqual([])
})

it('keeps host order and holds only the ambiguous dispatch, never rebuilding stop or grant state', async () => {
  const first = {
    ...pending(),
    terminalMounts: ['private-grant'],
    afterCancellation: { runId: 'x', phase: 'ready' as const, deadlineAt: 99 },
  }
  const second = queueMessage('second', [])
  host.setState({
    draftMachines: { [hostId]: 'first' },
    outboxes: { [hostId]: { items: [first, second], dispatchId: second.id, epoch: 'e' } },
  })
  const saved = remoteDraftRequestSchema.parse({
    transport: 'codexhost',
    snapshot: hostSnapshot(),
  }).snapshot!
  expect(JSON.stringify(saved)).not.toMatch(/private-image|private-grant|afterCancellation/)
  reset()
  restoreHost(saved)
  const s = host.getState()
  expect(s.outboxes[hostId]).toMatchObject({
    pauseReason: expect.stringContaining('恢复'),
    items: [{ id: first.id, missingTerminal: true, missingImages: true }, { id: second.id }],
  })
  expect(s.outboxes[hostId].dispatchId).toBeUndefined()
  expect(s.held[hostId].queueId).toBe(second.id)
  expect(s.changeQueuedMessage(hostId, second.id, 'remove')).toBe(false)
  await s.resolveHeld(hostId, s.held[hostId], false)
  expect(hostSnapshot().entries[0].items.map((i) => i.id)).toEqual([first.id])
  expect(host.getState().outboxes[hostId].pauseReason).toBeTruthy()
  expect(s.changeQueuedMessage(hostId, first.id, 'edit')).toBe(true)
  expect(hostSnapshot().entries[0].draft).toMatchObject({
    missingImages: true,
    missingTerminal: true,
  })
  s.forgetView(hostId)
  expect(hostSnapshot().entries).toEqual([])
})

it('removes confirmed sends and refuses resume or immediate dispatch for review and missing attachments', async () => {
  const first = pending()
  const second = queueMessage('second', [])
  const box = {
    ref,
    sessionId: 'same',
    items: [second, first],
    pauseReason: null,
    dispatchId: second.id,
    awaitingCompletion: true,
  }
  cloud.setState({ remoteMessageQueues: { [key]: { ...box, projectedDispatch: true } } })
  expect(cloudSnapshot().entries[0].items.map((i) => i.id)).toEqual([first.id])
  cloud.setState({
    remoteMessageQueues: { [key]: { ...box, items: [first], directSubmission: second } },
  })
  const saved = cloudSnapshot()
  reset()
  restoreCloud(saved)
  const s = cloud.getState()
  s.pauseRemoteMessageQueue(key, null)
  expect(cloud.getState().remoteMessageQueues[key].pauseReason).toContain('核对')
  await s.dispatchRemoteMessage(key, undefined, second.id)
  s.removeRemoteQueuedMessage(key, second.id)
  s.pauseRemoteMessageQueue(key, null)
  expect(cloud.getState().remoteMessageQueues[key].pauseReason).toContain('图片')
  expect(s.editRemoteQueuedMessage(key, first.id)).toBe(true)
  expect(s.submitRemoteAgentDraft(ref, 'same')).toBe(false)
  expect(cloud.getState().error).toContain('图片')
  expect(cloudSnapshot().entries[0].draft?.missingImages).toBe(true)
})

it('separates devices, roots, sessions and new composers and removes only the requested machine', () => {
  for (const endpointId of ['first', 'other'])
    for (const path of ['/repo', '/other']) {
      const target = { ...ref, endpointId, path }
      for (const session of [null, 'same', 'pinned']) {
        const k = remoteAgentComposerKey(target, session)
        cloud.getState().setRemoteAgentDraft(k, k)
      }
      const id = codexHostDraftKey({ ...target, transport: 'codexhost', workspaceId: path }, null)
      host.getState().updateDraft(id, () => ({ text: id, images: [] }))
    }
  const before = cloudSnapshot()
  const local = hostSnapshot()
  reset()
  restoreCloud(before)
  restoreHost(local)
  expect(cloudSnapshot()).toEqual(before)
  expect(hostSnapshot()).toEqual(local)
  forgetMachineDrafts('cclink', 'first')
  forgetMachineDrafts('codexhost', 'first')
  expect(cloudSnapshot().entries.map((r) => r.endpointId)).toEqual(Array(6).fill('other'))
  expect(hostSnapshot().entries.map((r) => r.endpointId)).toEqual(['other', 'other'])
})

it('coalesces continuous typing and drains changes made during a slow write', async () => {
  vi.useFakeTimers()
  const key = codexHostDraftKey({ ...ref, transport: 'codexhost' }, null)
  let release!: () => void
  const writes: string[] = []
  const conversationDrafts = vi.fn(async ({ snapshot }: RemoteDraftRequest) => {
    if (!snapshot) return { version: 1, entries: [] }
    writes.push(snapshot.entries[0].draft!.text)
    if (writes.length === 1)
      await new Promise<void>((r) => {
        release = r
      })
  })
  vi.stubGlobal('window', { cclinkStudio: { remote: { conversationDrafts } } })
  dispose = installRemoteConversationPersistence()
  const type = (text: string) => host.getState().updateDraft(key, () => ({ text, images: [] }))
  for (let n = 0; n < 10; n++) {
    type(String(n))
    await vi.advanceTimersByTimeAsync(REMOTE_DRAFT_WINDOW / 10)
  }
  expect(writes).toEqual(['9'])
  type('last')
  const flush = flushRemoteConversationDrafts()
  release()
  await flush
  expect(writes).toEqual(['9', 'last'])
})

it('drops a late read from the previous account', async () => {
  let release!: () => void
  const conversationDrafts = vi.fn(async (input: RemoteDraftRequest) => {
    if (input.transport === 'codexhost') return { version: 1, entries: [] }
    if (input.account === 'old')
      await new Promise<void>((r) => {
        release = r
      })
    return {
      version: 1,
      entries: [{ key, endpointId: 'first', draft: { text: input.account }, items: [] }],
    }
  })
  vi.stubGlobal('window', { cclinkStudio: { remote: { conversationDrafts } } })
  const login = (id: string) =>
    cloud.setState({ session: { loggedIn: true, user: { id } as never } })
  login('old')
  dispose = installRemoteConversationPersistence()
  login('new')
  release()
  await flushRemoteConversationDrafts()
  expect(cloud.getState().remoteAgentDrafts[key]).toBe('new')
})

it.each(['孤儿', '超限', '队列超限', '条目超限'])(
  'isolates %s and still checkpoints and sends another session',
  async (problem) => {
    const saved: RemoteDraftRequest[] = []
    const conversationDrafts = async (input: RemoteDraftRequest) => {
      if (!input.snapshot) return { version: 1, entries: [] }
      saved.push(remoteDraftRequestSchema.parse(input))
    }
    vi.stubGlobal('window', { cclinkStudio: { remote: { conversationDrafts } } })
    dispose = installRemoteConversationPersistence()
    const good = 'ch1:' + 'b'.repeat(43)
    host.setState({
      draftMachines: { [good]: 'second', ...(problem === '孤儿' ? {} : { [hostId]: 'first' }) },
    })
    host.getState().updateDraft(good, () => ({ text: 'good', images: [] }))
    if (problem === '条目超限') {
      const drafts = { ...host.getState().drafts }
      for (let i = 0; i < 499; i++)
        drafts['new:codexhost://first/' + i] = { text: 'other', images: [] }
      host.setState({ drafts })
    }
    if (problem === '队列超限')
      host.getState().updateOutbox(hostId, () => ({ items: Array.from({ length: 23 }, pending) }))
    else
      host.getState().updateDraft(hostId, () => ({
        text: problem === '超限' ? '中'.repeat(800000) : 'bad',
        images: [],
      }))
    const send = vi.fn(async () => true)
    await withHostTerminals(good, '', 'ok', undefined, () => true, send, false)
    expect(send).toHaveBeenCalledOnce()
    expect(saved.at(-1)?.snapshot?.entries.find((e) => e.key === good)?.draft?.text).toBe('good')
    expect(saved.at(-1)?.snapshot?.entries.some((e) => e.key === hostId)).toBe(false)
    await expect(flushRemoteConversationDrafts()).rejects.toThrow(/aaaa/)
    host.getState().forgetView(hostId)
    await flushRemoteConversationDrafts()
  },
)

it('remembers the owner when writing before the session view disappears', () => {
  host.setState({ views: { [hostId]: { session: { machineId: 'first', id: hostId } } as never } })
  host.getState().updateDraft(hostId, () => ({ text: 'keep', images: [] }))
  host.setState({ views: {} })
  expect(hostSnapshot().entries[0].endpointId).toBe('first')
})

it('isolates an oversized CCLink composer before a healthy pending dispatch and names the failed session', async () => {
  const bad = remoteAgentComposerKey(ref, 'bad-session')
  const saved: RemoteDraftRequest[] = []
  const conversationDrafts = async (input: RemoteDraftRequest) => {
    if (!input.snapshot) return { version: 1, entries: [] }
    saved.push(remoteDraftRequestSchema.parse(input))
  }
  vi.stubGlobal('window', { cclinkStudio: { remote: { conversationDrafts } } })
  cloud.setState({ session: { loggedIn: true, user: { id: 'private-account' } as never } })
  dispose = installRemoteConversationPersistence()
  cloud.getState().setRemoteAgentDraft(bad, 'x'.repeat(2 * 1024 * 1024 + 1))
  const message = queueMessage('ordinary', [])
  cloud.setState({
    remoteMessageQueues: {
      [key]: {
        ref,
        sessionId: 'same',
        items: [message],
        dispatchId: message.id,
        awaitingCompletion: false,
        pauseReason: null,
      },
    },
  })
  await checkpointRemoteSend('cclink', key, false)
  expect(saved.at(-1)?.snapshot?.entries).toMatchObject([
    { key, items: [{ content: 'ordinary', needsReview: true }] },
  ])
  await expect(checkpointRemoteSend('cclink', bad, false)).rejects.toThrow('手动继续')
  await expect(flushRemoteConversationDrafts()).rejects.toThrow(/bad-session.*2 MiB/)
})
