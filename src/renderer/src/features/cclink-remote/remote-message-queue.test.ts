import { useToastStore } from '../../components/common/Toast'
import { registerDraftWriter } from '../agent-conversations/remote-draft-flush'
import { cloudSnapshot, restoreCloud } from '../agent-conversations/remote-conversation-snapshot'
import {
  startImageImport,
  cancelImageImport,
  imageImportBlockReason,
} from '../agent-conversations/image-import-jobs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CclinkRemoteSession } from '@shared/cclink'
import type { CclinkRealtimeEvent } from '@shared/ipc/cclink'
import { createEditorContextCommands } from '../context-actions/domains/editor-context-actions'
import { SEND_SELECTION_COMMAND_ID } from '../context-actions/editor-context-surface'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useCclinkStore } from '../../stores/cclink-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { parseMessageParts, withMessageParts } from '@shared/message-parts'
import { EDIT_PAUSE } from '../agent-conversations/conversation-queue'
import { installRemoteMessageQueue } from './remote-message-queue'
import { remoteAgentComposerKey } from './remote-message-queue-state'

const ref = remoteWorkspaceRef({
  endpointId: 'agent-1',
  workspaceId: 'workspace-1',
  path: '/workspace',
})
const key = remoteAgentComposerKey(ref, 'session-1')
const session = (id = 'session-1'): CclinkRemoteSession => ({
  id,
  serverId: ref.endpointId,
  workspaceId: ref.workspaceId,
  workspacePath: ref.path,
  name: '队列测试',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  contextUsage: 0,
  messageCount: 0,
})
const status = {
  ref,
  state: 'online',
  compatibility: 'compatible',
  capabilities: { agent: { session: true, stream: true, imageInput: true } },
}
const store = () => useCclinkStore.getState()
const queue = () => store().remoteMessageQueues[key]
const settle = async (): Promise<void> => {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}
const event = (
  phase: CclinkRealtimeEvent['phase'],
  sessionId = 'session-1',
  serverId = ref.endpointId,
): void => {
  store().handleRealtimeEvent({ type: 'conversation', serverId, sessionId, phase })
}
function enqueue(text: string, sessionId: string | null = 'session-1'): boolean {
  store().setRemoteAgentDraft(remoteAgentComposerKey(ref, sessionId), text)
  return store().enqueueRemoteAgentDraft(ref, sessionId)
}
function submit(text: string, sessionId: string | null = 'session-1'): boolean {
  store().setRemoteAgentDraft(remoteAgentComposerKey(ref, sessionId), text)
  return store().submitRemoteAgentDraft(ref, sessionId)
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
let dispose: (() => void) | undefined
let api: ReturnType<typeof setupApi>
function setupApi() {
  return {
    getStatus: vi.fn().mockResolvedValue(status),
    createSession: vi.fn().mockResolvedValue(session()),
    sendAgentMessage: vi.fn(async (input: { sessionId: string }) => {
      event('started', input.sessionId)
      return { success: true }
    }),
    stopTrackingAgentRun: vi.fn().mockResolvedValue({ success: true }),
    listMessages: vi.fn().mockResolvedValue([]),
    onImageUploadProgress: vi.fn(() => vi.fn()),
  }
}
beforeEach(() => {
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  useCclinkStore.setState({
    session: {
      loggedIn: true,
      user: {
        id: 'user-1',
        nickname: '测试',
        phone: '',
        avatarUrl: '',
        loginMethod: 'phone',
        lastLoginAt: 1,
      },
    },
    realtime: { state: 'online' },
    sessions: [session()],
    activeSessionsRef: ref,
  })
  api = setupApi()
  vi.stubGlobal('window', { cclinkStudio: { cclink: api, remote: { getStatus: api.getStatus } } })
  dispose = installRemoteMessageQueue()
})
afterEach(() => {
  dispose?.()
  dispose = undefined
  vi.unstubAllGlobals()
})

describe('remote conversation message queue', () => {
  it('edits and sends a conversation selection without losing the snapshot', async () => {
    useCclinkStore.setState({ selectedSessionId: 'session-1' })
    const command = createEditorContextCommands().find(
      (item) => item.id === SEND_SELECTION_COMMAND_ID,
    )!
    await command.action({
      source: 'context-menu',
      target: {
        kind: 'conversation-selection',
        text: '回复原文',
        assistant: true,
        workspaceKey: workspaceRefKey(ref),
      },
    })
    const draft = store().remoteAgentDrafts[key]
    expect(parseMessageParts(draft).refs[0].ref.sourceSnapshot).toBe('回复原文')
    store().pauseRemoteMessageQueue(key, 'paused')
    expect(enqueue(draft)).toBe(true)
    expect(store().editRemoteQueuedMessage(key, queue().items[0].id)).toBe(true)
    expect(store().remoteAgentDrafts[key]).toBe(draft)
    expect(submit(draft)).toBe(true)
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ref, content: draft }),
    )
  })
  it('isolates the same remote ids after a directory rebind, including the pending composer', async () => {
    const next = { ...ref, path: '/new' }
    const nextKey = remoteAgentComposerKey(next, 'session-1')
    const draft = remoteAgentComposerKey(ref, null)
    store().setRemoteAgentDraft(draft, 'draft A')
    store().setRemoteAgentDraft(key, 'message A')
    expect(store().enqueueRemoteAgentDraft(ref, 'session-1')).toBe(true)
    useWorkspaceStore.getState().commitActiveWorkspace(next)
    useCclinkStore.setState({
      activeSessionsRef: next,
      sessions: [{ ...session(), workspacePath: next.path }],
    })
    await settle()
    expect(store().remoteAgentDrafts[remoteAgentComposerKey(next, null)]).toBeUndefined()
    expect(store().remoteAgentDrafts[draft]).toBe('draft A')
    expect(store().remoteMessageQueues[nextKey]).toBeUndefined()
    expect(queue().items[0].content).toBe('message A')
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(submit('wrong source')).toBe(false)
    store().setRemoteAgentDraft(nextKey, 'message B')
    expect(store().enqueueRemoteAgentDraft(next, 'session-1')).toBe(true)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    expect(api.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ ref: next, content: 'message B' }),
    )
    expect(queue().items[0].content).toBe('message A')
  })
  it('keeps a new-session queue with its source on a mismatched reply', async () => {
    useCclinkStore.setState({ sessions: [], selectedSessionId: null })
    api.createSession.mockResolvedValueOnce({ ...session(), workspacePath: '/reassigned' })
    expect(enqueue('keep', null)).toBe(true)
    await settle()
    expect(store().sessions).toEqual([])
    expect(store().remoteMessageQueues[remoteAgentComposerKey(ref, null)].items[0].content).toBe(
      'keep',
    )
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
  })
  it('keeps the edited draft paused after sending the last remaining row now', async () => {
    enqueue('A')
    enqueue('B')
    const [first, last] = queue().items
    expect(store().editRemoteQueuedMessage(key, first.id)).toBe(true)
    await store().dispatchRemoteMessage(key, undefined, last.id)
    event('completed')
    expect(queue()).toMatchObject({ items: [], pauseReason: EDIT_PAUSE })
    expect(store().remoteAgentDrafts[key]).toBe('A')
    submit('edited A')
    await settle()
    expect(queue().items.map((entry) => entry.content)).toEqual(['edited A'])
    expect(queue().pauseReason).toBe('已重新加入队列，点击继续队列后发送')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })
  it('keeps the edit prompt if an independent instruction enters the queue', () => {
    enqueue('draft')
    expect(store().editRemoteQueuedMessage(key, queue().items[0].id)).toBe(true)
    expect(store().submitRemoteAgentDraft(ref, 'session-1', true, 'other')).toBe(true)
    expect(queue().pauseReason).toBe(EDIT_PAUSE)
    expect(store().remoteAgentDrafts[key]).toBe('draft')
  })
  it('sends only the selected row while idle and never interrupts an active session', async () => {
    enqueue('A')
    enqueue('B')
    store().pauseRemoteMessageQueue(key, 'paused')
    store().setRemoteAgentDraft(key, 'draft')
    const selected = queue().items[1].id
    event('started')
    await store().dispatchRemoteMessage(key, undefined, selected)
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    event('completed')
    await store().dispatchRemoteMessage(key, undefined, selected)
    expect(api.sendAgentMessage).toHaveBeenCalledWith(expect.objectContaining({ content: 'B' }))
    expect(queue().items.map((item) => item.content)).toEqual(['A'])
    expect(queue().pauseReason).toBe('paused')
    expect(store().remoteAgentDrafts[key]).toBe('draft')
  })
  it('sends an idle first message directly without ever creating a queued item or relying on the queue subscription', async () => {
    dispose?.()
    dispose = undefined
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    const lengths: number[] = []
    const unsubscribe = useCclinkStore.subscribe((state) => {
      lengths.push(state.remoteMessageQueues[key]?.items.length ?? 0)
    })
    expect(submit('first')).toBe(true)
    expect(api.getStatus).toHaveBeenCalledTimes(1)
    expect(queue().items).toEqual([])
    expect(queue().directSubmission?.content).toBe('first')
    expect(store().remoteAgentDrafts[key]).toBeUndefined()
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledWith(expect.objectContaining({ content: 'first' }))
    expect(queue().items).toEqual([])
    accepted.resolve({ success: true })
    await settle()
    expect(queue().directSubmission).toBeUndefined()
    expect(queue().dispatchId).toBeNull()
    expect(lengths.every((length) => length === 0)).toBe(true)
    unsubscribe()
  })

  it('leaves the composer intact if the device is already unavailable', () => {
    useCclinkStore.setState({ servers: [], serversCheckedAt: 1 })
    expect(submit('offline')).toBe(false)
    expect(store().remoteAgentDrafts[key]).toBe('offline')
    expect(queue()?.directSubmission).toBeUndefined()
  })

  it('keeps an accepted preview until its own user row arrives', async () => {
    submit('same')
    const submissionId = queue().dispatchId!
    await settle()
    const row = {
      type: 'conversation' as const,
      serverId: ref.endpointId,
      sessionId: 'session-1',
      phase: 'started' as const,
      message: { id: 'other', type: 'user' as const, content: 'same', timestamp: 1 },
    }
    store().handleRealtimeEvent(row)
    expect(queue().acceptedSubmission).toMatchObject({
      id: submissionId,
      text: 'same',
      accepted: true,
    })
    store().handleRealtimeEvent({ ...row, submissionId, message: { ...row.message, id: 'ours' } })
    expect(queue().acceptedSubmission).toBeUndefined()
    expect(store().messages[key]).toHaveLength(2)
  })

  it('checkpoints before sending and blocks every retry path after a missing receipt', async () => {
    const write = deferred<void>()
    const unregister = registerDraftWriter('cclink', () => write.promise)
    try {
      api.sendAgentMessage.mockRejectedValueOnce(new Error('IPC interrupted'))
      submit('first')
      submit('next')
      await settle()
      expect(api.sendAgentMessage).not.toHaveBeenCalled()
      expect(cloudSnapshot().entries[0].items[0]).toMatchObject({
        content: 'first',
        needsReview: true,
      })
      write.resolve()
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledOnce()
      const snapshot = cloudSnapshot()
      useCclinkStore.setState({ remoteMessageQueues: {} })
      restoreCloud(snapshot)
      const id = queue().items[0].id
      store().pauseRemoteMessageQueue(key, null)
      await store().dispatchRemoteMessage(key, undefined, id)
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledOnce()
      expect(queue().pauseReason).toContain('核对')
      store().removeRemoteQueuedMessage(key, id)
      store().pauseRemoteMessageQueue(key, null)
      await settle()
      expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'next' }),
      )
      expect(cloudSnapshot().entries).toEqual([])
    } finally {
      unregister()
    }
  })

  it('queues only later messages during a direct submission and waits for both completion and the receipt', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    submit('one')
    submit('two')
    submit('three')
    await settle()
    expect(queue().items.map((item) => item.content)).toEqual(['two', 'three'])
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    store().handleRealtimeEvent({
      type: 'conversation',
      serverId: ref.endpointId,
      sessionId: 'session-1',
      phase: 'started',
      submissionId: queue().dispatchId!,
      message: { id: 'remote', type: 'user', content: 'one', timestamp: 1 },
    })
    expect(queue().directSubmission).toBeUndefined()
    expect(queue().dispatchId).toBeTruthy()
    expect(store().messages[key].map((item) => item.id)).toEqual(['remote'])
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    accepted.resolve({ success: true })
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(queue().items.map((item) => item.content)).toEqual(['three'])
  })

  it('sends remote image bytes only through the bounded CCLink message IPC', async () => {
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    store().addRemoteAgentImages(key, [image])
    expect(submit('')).toBe(true)
    const id = queue().dispatchId
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledWith({
      ref,
      sessionId: 'session-1',
      content: '',
      images: [image],
      imageUploadId: id,
      submissionId: id,
    })
    expect(queue().acceptedSubmission).toEqual({ id, text: '', images: 1, accepted: true })
  })

  it('does not recover or retry a message already projected by main when the receipt fails', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    submit('sent')
    await settle()
    const row = {
      type: 'conversation' as const,
      serverId: ref.endpointId,
      sessionId: 'session-1',
      phase: 'started' as const,
      message: { id: 'other', type: 'user' as const, content: 'sent', timestamp: 1 },
    }
    store().handleRealtimeEvent(row)
    expect(queue().directSubmission?.content).toBe('sent')
    store().handleRealtimeEvent({
      ...row,
      submissionId: queue().dispatchId!,
      message: { ...row.message, id: 'own' },
    })
    accepted.resolve({ success: false })
    await settle()
    expect(store().remoteAgentDrafts[key]).toBeUndefined()
    expect(queue()).toMatchObject({ items: [], dispatchId: null, awaitingCompletion: true })
    expect(store().error).toBeNull()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('rejects oversized UTF-8 before queueing and sends and restores an attachment-only draft intact', async () => {
    const tooLarge = withMessageParts({
      body: '',
      refs: [],
      files: [{ id: 1, text: '汉'.repeat(2800) }],
    })
    expect(enqueue(tooLarge)).toBe(false)
    expect(store().remoteAgentDrafts[key]).toBe(tooLarge)
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    const content = withMessageParts({
      body: '',
      refs: [],
      files: [{ id: 1, text: '头\r\n' + '中'.repeat(2000) + '尾  ' }],
    })
    api.sendAgentMessage.mockResolvedValueOnce({ success: false })
    expect(submit(content)).toBe(true)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledWith(expect.objectContaining({ content }))
    expect(store().remoteAgentDrafts[key]).toBe(content)
    expect(queue().items).toEqual([])
  })

  it('restores a rejected direct submission and its images to the composer without leaving a paused empty queue', async () => {
    const image = {
      id: 'image-1',
      name: 'one.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    store().addRemoteAgentImages(key, [image])
    api.sendAgentMessage.mockResolvedValueOnce({ success: false })
    submit('first')
    await settle()
    expect(store().remoteAgentDrafts[key]).toBe('first')
    expect(store().remoteAgentImages[key]).toEqual([image])
    expect(queue()).toMatchObject({ items: [], pauseReason: null, dispatchId: null })
    expect(submit('retry')).toBe(true)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(queue().items).toEqual([])
  })

  it('keeps failed messages out of a draft still preparing new images', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    submit('first')
    await settle()
    const scope = 'remote:' + key
    const pending = deferred<{ attachments: []; errors: [] }>()
    const importing = startImageImport(
      scope,
      [],
      () => [],
      vi.fn(),
      () => pending.promise,
    )
    try {
      accepted.resolve({ success: false })
      await settle()
      expect(store().remoteAgentDrafts[key]).toBeUndefined()
      expect(queue().items.map((item) => item.content)).toEqual(['first'])
    } finally {
      cancelImageImport(scope)
      pending.resolve({ attachments: [], errors: [] })
      await importing
    }
  })

  it('preserves a later draft and retains a failed direct message in the paused backlog when restoring would overwrite it', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    submit('first')
    await settle()
    store().setRemoteAgentDraft(key, 'later')
    accepted.resolve({ success: false })
    await settle()
    expect(store().remoteAgentDrafts[key]).toBe('later')
    expect(queue().items.map((item) => item.content)).toEqual(['first'])
    expect(queue().pauseReason).toBeTruthy()
    expect(queue().directSubmission).toBeUndefined()
    expect(store().error).toBeTruthy()
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(store().error).toBeNull()
    expect(queue().items).toEqual([])
    expect(queue().acceptedSubmission).toMatchObject({ text: 'first', accepted: true })
    expect(store().remoteAgentDrafts[key]).toBe('later')
  })

  it('binds a draft tab without selecting it over the session already open on the right', async () => {
    const tabs = useTabStore.getState
    const previous = tabs()
    try {
      tabs().openTab({
        type: 'remote-conversation',
        workspaceRef: ref,
        title: '新会话',
        icon: '☁️',
        remoteConversation: { sessionId: null },
      })
      const tabId = tabs().activeTabId
      useCclinkStore.setState({ sessions: [session('side')], selectedSessionId: 'side' })
      expect(submit('first', null)).toBe(true)
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
      expect(tabs().tabs.find((tab) => tab.id === tabId)?.remoteConversation?.sessionId).toBe(
        'session-1',
      )
      expect(store().selectedSessionId).toBe('side')
    } finally {
      useTabStore.setState(previous, true)
    }
  })

  it('creates a new session once while keeping its first direct submission out of the waiting list', async () => {
    useCclinkStore.setState({ sessions: [], selectedSessionId: null })
    const created = deferred<CclinkRemoteSession>()
    api.createSession.mockReturnValueOnce(created.promise)
    submit('first', null)
    await settle()
    const temporary = store().remoteMessageQueues[remoteAgentComposerKey(ref, null)]
    expect(temporary.items).toEqual([])
    expect(temporary.directSubmission?.content).toBe('first')
    submit('second', null)
    created.resolve(session())
    await settle()
    expect(api.createSession).toHaveBeenCalledTimes(1)
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    expect(queue().items.map((item) => item.content)).toEqual(['second'])
    expect(store().selectedSessionId).toBe('session-1')
  })

  it('keeps a rejected direct message ahead of already queued follow-ups', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(accepted.promise)
    submit('first')
    submit('second')
    await settle()
    accepted.resolve({ success: false })
    await settle()
    expect(queue().items.map((item) => item.content)).toEqual(['first', 'second'])
    expect(queue().pauseReason).toBeTruthy()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('clears a manual pause when deleting the last item, including on the next turn', async () => {
    submit('first')
    await settle()
    submit('remove me')
    store().pauseRemoteMessageQueue(key, 'paused')
    store().removeRemoteQueuedMessage(key, queue().items[0].id)
    expect(queue().pauseReason).toBeNull()
    submit('next')
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
  })

  it('keeps the last edited follow-up paused until explicitly resumed, even after completion', async () => {
    submit('first')
    await settle()
    submit('second')
    expect(store().editRemoteQueuedMessage(key, queue().items[0].id)).toBe(true)
    event('completed')
    await settle()
    expect(queue()).toMatchObject({ items: [], pauseReason: EDIT_PAUSE })
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    expect(submit('edited')).toBe(true)
    await settle()
    expect(queue().items.map((item) => item.content)).toEqual(['edited'])
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'edited' }),
    )
  })

  it('starts a fresh direct command when only an empty old queue pause remains', async () => {
    enqueue('old')
    await settle()
    event('completed')
    store().pauseRemoteMessageQueue(key, '旧队列已暂停')
    expect(queue().items).toEqual([])
    submit('new')
    await settle()
    expect(queue().pauseReason).toBeNull()
    expect(queue().items).toEqual([])
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'new' }),
    )
  })

  it('restores the direct draft after an async workspace switch, and never clears an offline draft', async () => {
    const checked = deferred<typeof status>()
    api.getStatus.mockReturnValueOnce(checked.promise)
    submit('first')
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
    useCclinkStore.setState({ error: 'another workspace' })
    checked.resolve(status)
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(store().error).toBe('another workspace')
    expect(store().remoteAgentDrafts[key]).toBe('first')
    expect(queue().items).toEqual([])
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    expect(submit('offline')).toBe(false)
    expect(store().remoteAgentDrafts[key]).toBe('offline')
    expect(queue().items).toEqual([])
  })

  it('still queues when a real run is active even with zero waiting items', async () => {
    useCclinkStore.setState({ sessions: [{ ...session(), status: 'active' }] })
    submit('follow-up')
    await settle()
    expect(queue().directSubmission).toBeUndefined()
    expect(queue().items.map((item) => item.content)).toEqual(['follow-up'])
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
  })

  it('dispatches FIFO only after real terminal events, not IPC acceptance, message text or session refresh', async () => {
    enqueue('one')
    enqueue('two')
    enqueue('three')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    expect(queue().items.map((item) => item.content)).toEqual(['two', 'three'])
    event('message')
    store().handleRealtimeEvent({
      type: 'sessions',
      serverId: ref.endpointId,
      sessions: [session()],
    })
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    event('completed')
    await settle()
    event('completed')
    await settle()
    expect(
      api.sendAgentMessage.mock.calls.map(([input]) => (input as { content?: string }).content),
    ).toEqual(['one', 'two', 'three'])
    expect(queue().items).toEqual([])
  })

  it('waits for an outstanding send receipt even if completion arrives first', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockImplementationOnce(() => accepted.promise)
    enqueue('one')
    enqueue('two')
    await settle()
    event('started')
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    accepted.resolve({ success: true })
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(queue().items).toEqual([])
  })

  it('clears only the enqueued draft and snapshots attachments before another message is typed', async () => {
    const accepted = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockImplementationOnce(() => accepted.promise)
    const image = {
      id: 'image-1',
      name: 'one.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    store().addRemoteAgentImages(key, [image])
    enqueue('same text')
    await settle()
    expect(store().remoteAgentImages[key]).toBeUndefined()
    store().setRemoteAgentDraft(key, 'same text')
    store().addRemoteAgentImages(key, [{ ...image, id: 'image-2' }])
    accepted.resolve({ success: true })
    await settle()
    expect(store().remoteAgentDrafts[key]).toBe('same text')
    expect(store().remoteAgentImages[key][0].id).toBe('image-2')
    expect(api.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({ images: [image], imageUploadId: expect.any(String) }),
    )
  })

  it('creates one session for consecutive messages and migrates the queue and later draft atomically', async () => {
    useCclinkStore.setState({ sessions: [], selectedSessionId: null })
    const created = deferred<CclinkRemoteSession>()
    api.createSession.mockReturnValueOnce(created.promise)
    enqueue('one', null)
    await settle()
    enqueue('two', null)
    enqueue('three', null)
    store().setRemoteAgentDraft(remoteAgentComposerKey(ref, null), 'later draft')
    created.resolve(session())
    await settle()
    expect(api.createSession).toHaveBeenCalledOnce()
    expect(store().remoteMessageQueues[remoteAgentComposerKey(ref, null)]).toBeUndefined()
    expect(store().selectedSessionId).toBe('session-1')
    expect(store().remoteAgentDrafts[key]).toBe('later draft')
    expect(queue().items.map((item) => item.content)).toEqual(['two', 'three'])
  })

  it('moves an unresolved image error with the later draft when a session is created', async () => {
    useCclinkStore.setState({ sessions: [], selectedSessionId: null })
    const created = deferred<CclinkRemoteSession>()
    api.createSession.mockReturnValueOnce(created.promise)
    submit('first', null)
    await settle()
    const from = 'remote:' + remoteAgentComposerKey(ref, null)
    const to = 'remote:' + key
    try {
      await startImageImport(
        from,
        [],
        () => [],
        vi.fn(),
        async () => ({ attachments: [], errors: ['broken'] }),
      )
      created.resolve(session())
      await settle()
      expect(imageImportBlockReason(from)).toBeNull()
      expect(imageImportBlockReason(to)).toContain('未添加')
      expect(submit('later')).toBe(false)
    } finally {
      cancelImageImport(from)
      cancelImageImport(to)
    }
  })

  it('isolates sessions and ignores terminal events from another endpoint or session', async () => {
    useCclinkStore.setState({ sessions: [session(), session('session-2')] })
    enqueue('one')
    enqueue('two')
    await settle()
    store().setRemoteAgentDraft(remoteAgentComposerKey(ref, 'session-2'), 'another draft')
    store().selectSession('session-2')
    event('completed', 'session-2')
    event('completed', 'session-1', 'wrong-agent')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(store().selectedSessionId).toBe('session-2')
    expect(store().remoteAgentDrafts[remoteAgentComposerKey(ref, 'session-2')]).toBe(
      'another draft',
    )
  })

  it('preserves a rejected message at the head and waits for explicit resume', async () => {
    api.sendAgentMessage.mockResolvedValueOnce({ success: false })
    enqueue('one')
    enqueue('two')
    await settle()
    expect(queue().items.map((item) => item.content)).toEqual(['one', 'two'])
    expect(queue().pauseReason).toBeTruthy()
    expect(queue().dispatchId).toBeNull()
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(queue().items.map((item) => item.content)).toEqual(['two'])
  })

  it('allows a new manual send after a failed run with no pending messages', async () => {
    enqueue('one')
    await settle()
    event('error')
    await settle()
    expect(queue().items).toEqual([])
    expect(queue().awaitingCompletion).toBe(false)
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)

    enqueue('retry')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'retry' }),
    )
    expect(queue().pauseReason).toBeNull()
    expect(queue().items).toEqual([])
  })

  it.each([false, true])(
    'handles failure before the send receipt with pending follow-ups = %s',
    async (hasFollowUp) => {
      const accepted = deferred<{ success: boolean }>()
      api.sendAgentMessage.mockImplementationOnce(() => accepted.promise)
      enqueue('one')
      if (hasFollowUp) enqueue('two')
      await settle()
      event('started')
      event('error')
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
      accepted.resolve({ success: true })
      await settle()
      expect(queue().items.map((item) => item.content)).toEqual(hasFollowUp ? ['two'] : [])
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)

      enqueue('new manual message')
      await settle()
      if (hasFollowUp) {
        expect(queue().pauseReason).toContain('失败')
        expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
        expect(queue().items.map((item) => item.content)).toEqual(['two', 'new manual message'])
      } else {
        expect(queue().pauseReason).toBeNull()
        expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
        expect(queue().items).toEqual([])
      }
    },
  )

  it('reloads once when the only host returns after an empty list without queued messages', async () => {
    const host = {
      id: ref.endpointId,
      hostname: 'mac',
      name: 'mac',
      os: 'darwin',
      status: 'online' as const,
      agentVersion: '1',
      lastSeen: 1,
      workspaces: [],
    }
    const listSessions = vi.fn(async () => [session()])
    Object.assign(api, { listSessions })
    useCclinkStore.setState({ servers: [host], serversCheckedAt: 1 })
    useCclinkStore.setState({ servers: [], serversCheckedAt: 2 })
    await settle()
    expect(listSessions).not.toHaveBeenCalled()
    useCclinkStore.setState({ servers: [host], serversCheckedAt: 3 })
    useCclinkStore.setState({ servers: [host], serversCheckedAt: 4 })
    await settle()
    expect(listSessions).toHaveBeenCalledExactlyOnceWith(ref)
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'requires fresh idle after a drop before dispatch (manual pause %s)',
    async (manual) => {
      const list = deferred<CclinkRemoteSession[]>()
      const listSessions = vi.fn(() => list.promise)
      Object.assign(api, { listSessions })
      enqueue('one')
      if (manual) store().pauseRemoteMessageQueue(key, 'manual')
      useCclinkStore.setState({ realtime: { state: 'offline' } })
      expect(queue().pauseReason).toBe(manual ? 'manual' : null)
      useCclinkStore.setState({ realtime: { state: 'online' } })
      await settle()
      expect(api.sendAgentMessage).not.toHaveBeenCalled()
      // The app-level remote restore owns reconnect reads.
      void store().loadSessions(ref)
      expect(listSessions).toHaveBeenCalledWith(ref)
      list.resolve([{ ...session(), statusUnconfirmed: true }])
      await settle()
      expect(api.sendAgentMessage).not.toHaveBeenCalled()
      store().handleRealtimeEvent({
        type: 'sessions',
        serverId: ref.endpointId,
        sessions: [{ ...session(), status: 'active' }],
      })
      await settle()
      expect(api.sendAgentMessage).not.toHaveBeenCalled()
      store().handleRealtimeEvent({
        type: 'sessions',
        serverId: ref.endpointId,
        sessions: [session()],
      })
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(manual ? 0 : 1)
      if (manual) expect(queue().pauseReason).toBe('manual')
    },
  )

  it.each([false, true])(
    'requires review and resumes only the next item on a legacy Agent (in flight %s)',
    async (active) => {
      if (active) {
        submit('one')
        await settle()
      }
      enqueue('two')
      useCclinkStore.setState({ realtime: { state: 'offline' } })
      useCclinkStore.setState({ realtime: { state: 'online' } })
      Object.assign(api, {
        listSessions: async () => [
          { ...session(), status: active ? 'active' : 'idle', statusUnconfirmed: 'unsupported' },
        ],
      })
      await store().loadSessions(ref)
      await settle()
      expect(queue().pauseReason).toBe('远端未提供任务状态，请核对后继续')
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(active ? 1 : 0)
      store().pauseRemoteMessageQueue(key, null)
      await settle()
      expect(api.stopTrackingAgentRun).toHaveBeenCalledTimes(active ? 1 : 0)
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(active ? 2 : 1)
      expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'two' }),
      )
    },
  )

  it.each([false, true])(
    'lets an explicit resume resolve cached idle while awaiting sync (in flight %s)',
    async (active) => {
      if (active) {
        submit('one')
        await settle()
      }
      enqueue('two')
      useCclinkStore.setState({ realtime: { state: 'offline' } })
      useCclinkStore.setState({ realtime: { state: 'online' } })
      store().handleRealtimeEvent({
        type: 'sessions',
        serverId: ref.endpointId,
        sessions: [{ ...session(), statusUnconfirmed: true }],
      })
      await settle()
      expect(queue().needsReconcile).toBe(true)
      if (!active) store().pauseRemoteMessageQueue(key, 'manual')
      expect(queue().pauseReason).toBeTruthy()
      store().pauseRemoteMessageQueue(key, null)
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(active ? 2 : 1)
      expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'two' }),
      )
    },
  )

  it('preserves an existing pause on a legacy sync and waits for a newer live task', async () => {
    enqueue('two')
    store().pauseRemoteMessageQueue(key, 'manual')
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    store().handleRealtimeEvent({
      type: 'sessions',
      serverId: ref.endpointId,
      sessions: [{ ...session(), statusUnconfirmed: 'unsupported' }],
    })
    expect(queue().pauseReason).toBe('manual')
    event('started')
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.stopTrackingAgentRun).not.toHaveBeenCalled()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('retains the review if releasing stale tracking fails and prevents overlapping retries', async () => {
    submit('one')
    submit('two')
    await settle()
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    store().handleRealtimeEvent({
      type: 'sessions',
      serverId: ref.endpointId,
      sessions: [{ ...session(), status: 'active', statusUnconfirmed: 'unsupported' }],
    })
    api.stopTrackingAgentRun.mockResolvedValueOnce({ success: false })
    store().pauseRemoteMessageQueue(key, null)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.stopTrackingAgentRun).toHaveBeenCalledTimes(1)
    expect(queue().pauseReason).toBe('远端未提供任务状态，请核对后继续')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'two' }),
    )
  })

  it('retries only the idle check after reconnect if the first sync returned cached history', async () => {
    vi.useFakeTimers()
    try {
      const listSessions = vi
        .fn()
        .mockResolvedValueOnce([{ ...session(), statusUnconfirmed: true }])
        .mockResolvedValue([session()])
      Object.assign(api, { listSessions })
      enqueue('one')
      useCclinkStore.setState({ realtime: { state: 'offline' } })
      useCclinkStore.setState({ realtime: { state: 'online' } })
      await store().loadSessions(ref)
      await vi.advanceTimersByTimeAsync(4999)
      expect(api.sendAgentMessage).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(listSessions).toHaveBeenCalledTimes(2)
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('never uses a later unrelated completion to clear a missed run review', async () => {
    submit('one')
    submit('two')
    await settle()
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    store().handleRealtimeEvent({
      type: 'sessions',
      serverId: ref.endpointId,
      sessions: [session()],
    })
    event('started')
    event('completed')
    await settle()
    expect(queue().pauseReason).toContain('中断')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('pauses only the affected Agent on restart even when the controller stays online', async () => {
    const host = {
      id: ref.endpointId,
      hostname: 'mac',
      name: 'mac',
      os: 'darwin',
      status: 'online' as const,
      agentVersion: '1',
      lastSeen: 1,
      workspaces: [],
    }
    useCclinkStore.setState({ servers: [host] })
    submit('one')
    submit('two')
    await settle()
    useCclinkStore.setState({ servers: [{ ...host, status: 'offline' }] })
    expect(queue().pauseReason).toContain('中断')
    const listSessions = vi.fn(async () => [session()])
    Object.assign(api, { listSessions })
    useCclinkStore.setState({ servers: [{ ...host, id: 'other' }] })
    expect(listSessions).not.toHaveBeenCalled()
    useCclinkStore.setState({ servers: [host] })
    await settle()
    expect(listSessions).toHaveBeenCalledWith(ref)
    expect(queue().awaitingCompletion).toBe(false)
    expect(queue().pauseReason).toContain('中断')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
  })

  it('rechecks a reconnect that delivered the idle snapshot before the IPC receipt', async () => {
    const receipt = deferred<{ success: boolean }>()
    api.sendAgentMessage.mockReturnValueOnce(receipt.promise)
    const listSessions = vi.fn(async () => [session()])
    Object.assign(api, { listSessions })
    submit('one')
    submit('two')
    await settle()
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    useCclinkStore.setState({ realtime: { state: 'online' } })
    await store().loadSessions(ref)
    expect(queue().dispatchId).toBeTruthy()
    expect(queue().awaitingCompletion).toBe(true)
    receipt.resolve({ success: true })
    await settle()
    expect(queue().awaitingCompletion).toBe(false)
    expect(queue().acceptedSubmission).toBeUndefined()
    expect(queue().pauseReason).toContain('中断')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'two' }),
    )
  })

  it.each(['list', 'event'])(
    'reconciles a missed completion on reconnect via %s, preserving manual resume',
    async (source) => {
      submit('one')
      submit('two')
      await settle()
      useCclinkStore.setState({ realtime: { state: 'offline' } })
      useCclinkStore.setState({ realtime: { state: 'online' } })
      const snapshot = (sessions: CclinkRemoteSession[]) =>
        store().handleRealtimeEvent({
          type: 'sessions',
          serverId: ref.endpointId,
          sessions,
        })
      snapshot([{ ...session(), status: 'active' }])
      expect(queue().awaitingCompletion).toBe(true)
      if (source === 'list') {
        Object.assign(api, { listSessions: async () => [session()] })
        await store().loadSessions(ref)
      } else snapshot([session()])
      await settle()
      expect(queue().awaitingCompletion).toBe(false)
      expect(queue().pauseReason).toContain('中断')
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
      store().pauseRemoteMessageQueue(key, null)
      await settle()
      expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
      expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ content: 'two' }),
      )
    },
  )

  it('pauses on failure and untracking, and accepts real completion across reconnect', async () => {
    enqueue('one')
    enqueue('two')
    await settle()
    event('error')
    await settle()
    expect(queue().pauseReason).toContain('失败')
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    enqueue('three')
    useCclinkStore.setState({ realtime: { state: 'offline' } })
    event('completed')
    useCclinkStore.setState({ realtime: { state: 'online' } })
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
    store().handleRealtimeEvent({
      type: 'sessions',
      serverId: ref.endpointId,
      sessions: [session()],
    })
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(3)
    expect(api.sendAgentMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'three' }),
    )
    expect(queue().pauseReason).toBeNull()
    enqueue('four')
    await store().stopTrackingAgentRun(ref, 'session-1')
    await settle()
    expect(queue().pauseReason).toContain('不代表远端已取消')
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(3)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(4)
  })

  it('keeps a manually paused queue paused after the current run completes', async () => {
    enqueue('one')
    enqueue('two')
    await settle()
    store().pauseRemoteMessageQueue(key, '已手动暂停队列')
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(2)
  })

  it('does not send after a workspace changes during capability checking', async () => {
    const checked = deferred<typeof status>()
    api.getStatus.mockReturnValueOnce(checked.promise)
    enqueue('one')
    await settle()
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/elsewhere' })
    checked.resolve(status)
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(queue().items).toHaveLength(1)
    expect(queue().pauseReason).toContain('工作空间已切换')
  })

  it('retains a created session and its queued messages without sending after a workspace switch', async () => {
    useCclinkStore.setState({ sessions: [], selectedSessionId: null })
    const created = deferred<CclinkRemoteSession>()
    api.createSession.mockReturnValueOnce(created.promise)
    enqueue('one', null)
    await settle()
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/elsewhere' })
    created.resolve(session())
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(store().selectedSessionId).toBeNull()
    expect(queue().items[0].content).toBe('one')
    expect(queue().pauseReason).toContain('工作空间已切换')
  })

  it('supports image-only messages and never falls back to the local Agent', async () => {
    store().addRemoteAgentImages(key, [
      { id: 'image-1', name: 'one.png', mediaType: 'image/png', data: 'AQID', size: 3 },
    ])
    expect(enqueue('')).toBe(true)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        content: '',
        sessionId: 'session-1',
        ref,
        images: expect.any(Array),
      }),
    )
    expect(queue().items).toEqual([])
  })

  it('pauses after an archive and keeps the queue available after restoring', async () => {
    const archive = vi.fn().mockResolvedValue({ ...session(), status: 'archived' })
    Object.assign(api, { setSessionArchived: archive })
    enqueue('one')
    enqueue('two')
    await settle()
    await store().setSessionArchived('session-1', true)
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledTimes(1)
    expect(queue().pauseReason).toContain('归档')
    expect(queue().items).toHaveLength(1)
  })

  it('enforces capacity and editing rules without overwriting an existing draft', async () => {
    useCclinkStore.setState({ sessions: [{ ...session(), status: 'active' }] })
    for (let i = 0; i < 20; i++) expect(enqueue(String(i))).toBe(true)
    expect(enqueue('overflow')).toBe(false)
    expect(store().remoteAgentDrafts[key]).toBe('overflow')
    expect(store().editRemoteQueuedMessage(key, queue().items[0].id)).toBe(false)
    store().clearRemoteAgentDraft(key)
    expect(store().editRemoteQueuedMessage(key, queue().items[0].id)).toBe(true)
    expect(store().remoteAgentDrafts[key]).toBe('0')
    expect(queue().pauseReason).toContain('编辑')
    store().enqueueRemoteAgentDraft(ref, 'session-1')
    expect(queue().items.at(-1)?.content).toBe('0')
    store().removeRemoteQueuedMessage(key, queue().items[0].id)
    expect(queue().items).toHaveLength(19)
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
  })

  it('stops pending dispatch and releases subscriptions on disposal', async () => {
    const checked = deferred<typeof status>()
    api.getStatus.mockReturnValueOnce(checked.promise)
    enqueue('one')
    await settle()
    dispose?.()
    dispose = undefined
    checked.resolve(status)
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(queue().dispatchId).toBeNull()
    expect(api.onImageUploadProgress.mock.results[0].value).toHaveBeenCalledOnce()
  })

  it('does not create or send into a replacement account after an asynchronous boundary', async () => {
    const checked = deferred<typeof status>()
    api.getStatus.mockReturnValueOnce(checked.promise)
    enqueue('one')
    await settle()
    useCclinkStore.setState({ remoteMessageQueues: {}, session: { loggedIn: false, user: null } })
    checked.resolve(status)
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(store().remoteMessageQueues).toEqual({})
  })
})

it('sends a scoped command through the same queue without attaching the current draft', async () => {
  store().setRemoteAgentDraft(key, '未提交草稿')
  expect(store().submitRemoteAgentDraft(ref, 'session-1', false, '只改项目排期')).toBe(true)
  await settle()
  expect(api.sendAgentMessage).toHaveBeenCalledWith(
    expect.objectContaining({ ref, sessionId: 'session-1', content: '只改项目排期' }),
  )
  expect(store().remoteAgentDrafts[key]).toBe('未提交草稿')
  event('completed')
  expect(queue().lastTerminal).toBe('completed')
})

it('warns but delivers a direct send if the checkpoint fails', async () => {
  const remove = registerDraftWriter('cclink', async () => {
    throw Error('disk full')
  })
  try {
    submit('manual')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledOnce()
    expect(useToastStore.getState().message).toMatch(/重启.*标记/)
  } finally {
    remove()
  }
})

it('pauses automatic sends on disk failure and lets the user continue once', async () => {
  const remove = registerDraftWriter('cclink', async () => {
    throw Error('disk full')
  })
  try {
    enqueue('auto')
    enqueue('next')
    await settle()
    expect(api.sendAgentMessage).not.toHaveBeenCalled()
    expect(queue().pauseReason).toMatch(/保存.*手动继续/)
    store().pauseRemoteMessageQueue(key, null)
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledOnce()
    event('completed')
    await settle()
    expect(api.sendAgentMessage).toHaveBeenCalledOnce()
    expect(queue().items.map((item) => item.content)).toEqual(['next'])
    expect(queue().pauseReason).toContain('手动继续')
  } finally {
    remove()
  }
})

it('offers cancel and explicit logout when drafts cannot be written', async () => {
  const remove = registerDraftWriter('cclink', async () => {
    throw Error('disk full')
  })
  const logout = vi.fn()
  const showMessageBox = vi
    .fn()
    .mockResolvedValueOnce({ response: 0 })
    .mockResolvedValueOnce({ response: 1 })
  Object.assign(window.cclinkStudio, { auth: { logout }, dialog: { showMessageBox } })
  try {
    store().setRemoteAgentDraft(key, 'keep')
    await store().logout()
    expect(showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({ buttons: ['取消', '仍然退出'], cancelId: 0 }),
    )
    expect(logout).not.toHaveBeenCalled()
    expect(store().remoteAgentDrafts[key]).toBe('keep')
    await store().logout()
    expect(logout).toHaveBeenCalledOnce()
    expect(store().session.loggedIn).toBe(false)
    expect(store().remoteAgentDrafts[key]).toBeUndefined()
  } finally {
    remove()
  }
})
