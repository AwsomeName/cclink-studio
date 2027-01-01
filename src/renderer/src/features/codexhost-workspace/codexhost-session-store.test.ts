import { registerDraftWriter } from '../agent-conversations/remote-draft-flush'
import { hostSnapshot, restoreHost } from '../agent-conversations/remote-conversation-snapshot'
import { useUIStore } from '../../stores/ui-store'
import { sessionPinKey } from '../agent-conversations/session-pins'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { codexHostSteerReason, steerCodexHost } from './codexhost-steer'
import { EDIT_PAUSE, WAIT_FOR_STOP } from '../agent-conversations/conversation-queue'
import type { CodexHostSessionChangedEvent, CodexHostSessionView } from '@shared/codexhost-session'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import {
  stopCodexHost,
  enqueueCodexHostMessage,
  sendToCodexHostSession,
  settleHere,
  codexHostActivityBadge,
  useCodexHostSessionStore,
} from './codexhost-session-store'

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'machine-1',
  workspaceId: '/w/proj',
  path: '/w/proj',
}

function view(interactions: number): CodexHostSessionView {
  return {
    session: {
      id: 'th1',
      machineId: 'machine-1',
      workspacePath: '/w/proj',
      title: 't',
      harness: 'codex',
      createdAt: 1,
      updatedAt: 1,
    },
    link: 'online',
    turns: [],
    interactions: Array.from({ length: interactions }, (_, index) => ({
      requestId: `r${index}`,
      title: 'Allow?',
      description: '',
      native: true,
      actions: [],
    })),
  }
}

afterEach(() => {
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe('CodexHost session store', () => {
  it('does not advertise a managed approval as waiting for the user, but still flags questions', async () => {
    const current = view(1)
    current.approval = { mode: 'full', owned: true, outcome: '应答未确认' }
    current.turns = [{ id: 't', state: 'waiting-approval', items: [] }]
    const readSession = vi.fn().mockResolvedValue({ success: true, value: current })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const get = useCodexHostSessionStore.getState
    const badge = () => codexHostActivityBadge(get().activities.th1, undefined, 'online')
    await get().refreshActivity('th1')
    expect(badge()).toBe('运行中')
    current.interactions[0]!.questions = []
    await get().refreshActivity('th1')
    expect(badge()).toBe('待确认')
  })

  it('omits an unchanged editor title from IPC and forwards an explicit rename', async () => {
    const { current } = activeSession()
    const updateSession = vi.fn().mockResolvedValue({ success: true, value: current.session })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { updateSession })
    const save = useCodexHostSessionStore.getState().updateSession
    await save({ sessionId: 'th1', title: '', annotation: '标注' })
    await save({ sessionId: 'th1', title: '手动改名', annotation: '' })
    expect(updateSession.mock.calls).toStrictEqual([
      [{ sessionId: 'th1', annotation: '标注' }],
      [{ sessionId: 'th1', title: '手动改名', annotation: '' }],
    ])
  })

  it.each([true, false])(
    'drops the old selection after a directory change (list success: %s)',
    async (success) => {
      const { readSession } = activeSession()
      const key = workspaceRefKey(ref)!
      const get = useCodexHostSessionStore.getState
      const data = get().workspaces[key].data!
      const listSessions = vi
        .fn()
        .mockResolvedValue(
          success
            ? { success, value: { ...data, sessions: [] } }
            : { success, error: { message: '离线' } },
        )
      Object.assign(window.cclinkStudio.codexHostWorkspace, { listSessions })
      await get().loadWorkspace({ ...ref, path: '/new-root' })
      expect(get().workspaces[key].selectedSessionId).toBeNull()
      expect(get().workspaces[key].data?.sessions ?? []).toEqual([])
      expect(readSession).not.toHaveBeenCalled()
    },
  )

  it('names this project’s pinned sessions in every list request, and nothing without pins', async () => {
    activeSession()
    const get = useCodexHostSessionStore.getState
    const data = get().workspaces[workspaceRefKey(ref)!]!.data
    const listSessions = vi.fn().mockResolvedValue({ success: true, value: data })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { listSessions })
    try {
      useUIStore.setState({
        sessionPins: {
          [sessionPinKey(ref, 'old')]: 1,
          [sessionPinKey({ ...ref, path: '/elsewhere' }, 'other')]: 2,
          '[broken': 3,
        },
      })
      await get().loadWorkspace(ref, true)
      await get().loadMore(ref)
      useUIStore.setState({ sessionPins: {} })
      await get().loadWorkspace(ref, true)
    } finally {
      useUIStore.setState({ sessionPins: {} })
    }
    expect(listSessions.mock.calls).toStrictEqual([
      [{ ref, pinned: ['old'] }],
      [{ ref, pinned: ['old'], more: true }],
      [{ ref }],
    ])
  })

  it('retries only the selected read after an online timeout, without re-sending anything', async () => {
    vi.useFakeTimers()
    try {
      const { readSession, sendMessage, current } = activeSession()
      useCodexHostSessionStore.setState({ outboxes: {} })
      const state = useCodexHostSessionStore.getState
      const listSessions = vi.fn().mockResolvedValue({
        success: true,
        value: state().workspaces[workspaceRefKey(ref)!]!.data,
      })
      Object.assign(window.cclinkStudio.codexHostWorkspace, { listSessions })
      const failure = { success: false, error: { code: 'OFFLINE', message: '读取超时' } }
      readSession.mockResolvedValueOnce(failure)
      await state().loadWorkspace(ref)
      expect(state().viewErrors.th1).toBe('读取超时')
      expect(state().views.th1).toBe(current)
      await vi.advanceTimersByTimeAsync(5000)
      expect(state().viewErrors.th1).toBeUndefined()
      expect(state().drafts.th1?.text).toBe('D')
      expect(sendMessage).not.toHaveBeenCalled()
      readSession.mockResolvedValueOnce(failure)
      await state().loadSession('th1')
      state().select(ref, null)
      await vi.advanceTimersByTimeAsync(10000)
      expect(readSession).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects a reply for a different session', async () => {
    const readSession = vi.fn().mockResolvedValue({ success: true, value: view(1) })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    await useCodexHostSessionStore.getState().loadSession('foreign')
    expect(useCodexHostSessionStore.getState().views.foreign).toBeUndefined()
  })

  it('keeps drafts and queued messages separate for two Host projections', () => {
    const store = useCodexHostSessionStore.getState
    const a = 'ch1:' + 'a'.repeat(43),
      b = 'ch1:' + 'b'.repeat(43)
    const snapshot = view(0)
    for (const id of [a, b]) {
      store().updateDraft(id, () => ({ text: id, images: [] }))
      enqueueCodexHostMessage(id, id, [], { ...snapshot, session: { ...snapshot.session, id } })
    }
    expect(() => enqueueCodexHostMessage(a, 'other', [], snapshot)).toThrow()
    store().forgetView(a)
    expect(store().drafts[b]?.text).toBe(b)
    expect(store().outboxes[b]?.items.map((i) => i.content)).toEqual([b])
  })

  function activeSession() {
    const current = { ...view(0), activeTurnId: 't', epoch: 'e' }
    const readSession = vi.fn().mockResolvedValue({ success: true, value: current })
    const sendMessage = vi.fn().mockResolvedValue({ success: true, value: { turnId: 'next' } })
    const interrupt = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', {
      cclinkStudio: { codexHostWorkspace: { readSession, sendMessage, interrupt } },
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useCodexHostSessionStore.setState({
      workspaces: {
        [workspaceRefKey(ref)!]: {
          selectedSessionId: 'th1',
          data: {
            sessions: [current.session],
            link: 'online',
            machineName: 'Mac',
            chatEnabled: true,
          },
        },
      },
      views: { th1: current },
      links: { [ref.endpointId]: 'online' },
      drafts: { th1: { text: 'D', images: [] } },
    })
    for (const text of ['B', 'C']) enqueueCodexHostMessage('th1', text, [], current)
    const target = { ref, sessionId: 'th1', turnId: 't', epoch: 'e' }
    const stopped: CodexHostSessionView = {
      ...view(0),
      epoch: 'e',
      turns: [{ id: 't', state: 'interrupted', interruptReason: 'stopped', items: [] }],
    }
    return { sendMessage, interrupt, target, readSession, stopped, current }
  }
  it('waits for the original workspace before dispatching a completed turn’s follow-up', async () => {
    const { readSession, sendMessage } = activeSession()
    const get = useCodexHostSessionStore.getState
    const done = { ...view(0), epoch: 'e', turns: [{ id: 't', state: 'completed', items: [] }] }
    readSession.mockResolvedValue({ success: true, value: done })
    const read = get().loadSession('th1')
    useWorkspaceStore
      .getState()
      .commitActiveWorkspace({ ...ref, path: '/other', workspaceId: '/other' })
    await read
    expect(sendMessage).not.toHaveBeenCalled()
    expect(get().outboxes.th1.items.map((item) => item.content)).toEqual(['B', 'C'])
    useWorkspaceStore.getState().commitActiveWorkspace(ref)
    await get().loadSession('th1')
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith({ sessionId: 'th1', text: 'B' })
  })

  const terminal = (mount: string) => ({
    id: 'terminal:' + mount,
    kind: 'terminal' as const,
    label: mount,
    ref: { type: 'terminal' as const, tabId: mount, terminalMount: mount },
  })
  const settledView = () => ({
    success: true,
    value: { ...view(0), epoch: 'e', turns: [{ id: 't', state: 'completed', items: [] }] },
  })

  it('keeps the queued message on disk failure and permits explicit resume', async () => {
    const { readSession, sendMessage } = activeSession()
    const store = useCodexHostSessionStore
    expect(store.getState().draftMachines.th1).toBe(ref.endpointId)
    const remove = registerDraftWriter('codexhost', async () => {
      throw Error('disk full')
    })
    try {
      readSession.mockResolvedValue(settledView())
      await store.getState().loadSession('th1')
      expect(sendMessage).not.toHaveBeenCalled()
      expect(store.getState().outboxes.th1.pauseReason).toMatch(/保存.*手动继续/)
      await store.getState().advance('th1', () => true)
      expect(sendMessage).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })

  it('keeps restored follow-ups paused even after a matching delivery arrives', async () => {
    const { readSession, sendMessage } = activeSession()
    const store = useCodexHostSessionStore
    const id = store.getState().outboxes.th1.items[0].id
    store.getState().hold('th1', { queueId: id, messageId: 'receipt' })
    const saved = hostSnapshot()
    store.setState({ outboxes: {}, held: {}, drafts: {} })
    restoreHost(saved)
    readSession.mockResolvedValue({
      success: true,
      value: {
        ...settledView().value,
        delivery: { state: 'accepted', messageId: 'receipt', turnId: 't' },
      },
    })
    await store.getState().loadSession('th1')
    expect(store.getState().held.th1).toBeUndefined()
    expect(store.getState().outboxes.th1.items.map((i) => i.content)).toEqual(['C'])
    expect(store.getState().outboxes.th1.pauseReason).toBeTruthy()
    expect(sendMessage).not.toHaveBeenCalled()
    await store.getState().advance('th1', () => true)
    expect(sendMessage).toHaveBeenCalledOnce()
  })

  describe('automatic queue recovery', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    async function connectedQueue() {
      vi.useFakeTimers()
      vi.resetModules()
      const fixture = activeSession()
      let emit!: (event: CodexHostSessionChangedEvent) => void
      const { views, links, workspaces, outboxes } = useCodexHostSessionStore.getState()
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        watch: vi.fn(),
        listSessions: vi
          .fn()
          .mockResolvedValue({ success: true, value: workspaces[workspaceRefKey(ref)!].data }),
        onSessionChanged: (callback: typeof emit) => (emit = callback),
      })
      const { useCodexHostSessionStore: store, startCodexHostSessionSync } =
        await import('./codexhost-session-store')
      const { useWorkspaceStore: workspace } = await import('../../stores/workspace-store')
      workspace.setState({ activeWorkspaceRef: ref })
      store.setState({ views, links, workspaces, outboxes })
      startCodexHostSessionSync()
      const get = store.getState
      await get().loadWorkspace(ref, true)
      const link = (
        link: 'reconnecting' | 'online',
        sessionIds: CodexHostSessionChangedEvent['sessionIds'] = link === 'online' ? 'all' : [],
      ) => emit({ machineId: ref.endpointId, link, sessionIds, contentOnly: true })
      return { ...fixture, get, link, workspace }
    }

    it.each(['completed', 'failed', 'interrupted', 'unknown', 'paused'])(
      'rechecks after repeated disconnects (%s)',
      async (outcome) => {
        const { get, link, readSession, sendMessage } = await connectedQueue()
        if (outcome === 'paused')
          get().updateOutbox('th1', (b) => ({ ...b, pauseReason: 'manual' }))
        const done = settledView()
        if (outcome !== 'paused') done.value.turns[0].state = outcome
        readSession.mockResolvedValue(done)
        for (let n = 0; n < 3; n++) {
          link('reconnecting')
          expect(get().outboxes.th1.pauseReason).toBe(outcome === 'paused' ? 'manual' : undefined)
          link('online')
          await get().advance('th1')
        }
        await vi.advanceTimersByTimeAsync(500)
        if (outcome === 'completed') {
          expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
          expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['C'])
        } else {
          expect(sendMessage).not.toHaveBeenCalled()
          expect(get().outboxes.th1.pauseReason).toBeTruthy()
          if (outcome === 'paused') expect(get().outboxes.th1.pauseReason).toBe('manual')
        }
      },
    )

    it('ignores pre-drop reads and waits for the owner workspace on return', async () => {
      const { get, link, workspace, readSession, sendMessage } = await connectedQueue()
      get().select(ref, null)
      const stale = Promise.withResolvers<ReturnType<typeof settledView>>()
      const fresh = Promise.withResolvers<ReturnType<typeof settledView>>()
      readSession
        .mockReturnValueOnce(stale.promise)
        .mockReturnValueOnce(fresh.promise)
        .mockResolvedValue(settledView())
      const old = get().loadSession('th1')
      link('reconnecting')
      link('online')
      stale.resolve(settledView())
      await old
      expect(sendMessage).not.toHaveBeenCalled()
      workspace.setState({ activeWorkspaceRef: { ...ref, path: '/other', workspaceId: '/other' } })
      fresh.resolve(settledView())
      await vi.advanceTimersByTimeAsync(500)
      expect(sendMessage).not.toHaveBeenCalled()
      workspace.setState({ activeWorkspaceRef: ref })
      await vi.advanceTimersByTimeAsync(500)
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
    })

    it('never retries a write whose reply is lost across a reconnect', async () => {
      const { get, link, readSession, sendMessage } = await connectedQueue()
      const receipt = Promise.withResolvers<void>()
      sendMessage.mockReturnValueOnce(receipt.promise)
      readSession.mockResolvedValue(settledView())
      const first = get().loadSession('th1')
      await vi.advanceTimersByTimeAsync(0)
      expect(get().outboxes.th1.dispatchId).toBeTruthy()
      link('reconnecting')
      expect(get().outboxes.th1.pauseReason).toContain('核对')
      link('online')
      receipt.reject(new Error('timeout'))
      await first
      expect(get().held.th1?.queueId).toBe(get().outboxes.th1.items[0].id)
      await get().loadSession('th1')
      await vi.advanceTimersByTimeAsync(60000)
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(get().outboxes.th1.pauseReason).toBeTruthy()
      expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['B', 'C'])
    })

    it.each(['completed', 'interrupted', 'running'])(
      'verifies the tracked turn across epochs (%s)',
      async (state) => {
        const { sendMessage, readSession } = activeSession()
        const next = settledView()
        next.value.epoch = 'new'
        next.value.turns[0].state = state
        readSession.mockResolvedValue(next)
        const get = useCodexHostSessionStore.getState
        await get().loadSession('th1')
        expect(sendMessage).toHaveBeenCalledTimes(state === 'completed' ? 1 : 0)
        if (state !== 'completed') expect(get().outboxes.th1.pauseReason).toBeTruthy()
      },
    )

    it.each([true, false])(
      'follows a Host wakeup only after proving the old completion (BUSY %s)',
      async (busy) => {
        const { sendMessage, readSession } = activeSession()
        const get = useCodexHostSessionStore.getState
        const next = settledView()
        next.value.turns.push({ id: 'wake', state: 'running', items: [] })
        if (busy) {
          readSession.mockResolvedValueOnce(settledView())
          sendMessage.mockResolvedValueOnce({
            success: false,
            error: { code: 'BUSY', message: 'busy' },
          })
        }
        readSession.mockResolvedValue(next)
        await get().loadSession('th1')
        expect(get().outboxes.th1.pauseReason).toBeUndefined()
        expect(get().outboxes.th1.turnId).toBe('wake')
        expect(sendMessage).toHaveBeenCalledTimes(busy ? 1 : 0)
        next.value.turns[1].state = 'completed'
        await get().loadSession('th1')
        expect(sendMessage.mock.calls.map(([input]) => input.text)).toEqual(
          busy ? ['B', 'B'] : ['B'],
        )
        expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['C'])
      },
    )

    it.each([true, false])(
      'requires the tracked completion outside the recent window (found %s)',
      async (found) => {
        const { sendMessage, readSession } = activeSession()
        const get = useCodexHostSessionStore.getState
        const full = settledView()
        const tail = { id: 'wake', state: 'completed', items: [] }
        if (!found) full.value.turns = []
        full.value.turns.push(tail)
        readSession
          .mockResolvedValueOnce({
            success: true,
            value: { ...full.value, historyIncomplete: true, turns: [tail] },
          })
          .mockResolvedValue(full)
        await get().loadSession('th1', true)
        expect(readSession).toHaveBeenNthCalledWith(2, { sessionId: 'th1' })
        expect(sendMessage).toHaveBeenCalledTimes(found ? 1 : 0)
        if (!found) expect(get().outboxes.th1.pauseReason).toContain('已变化')
      },
    )

    it.each([false, true])(
      'retries only B on the same completed turn after BUSY (interaction %s)',
      async (pending) => {
        vi.useFakeTimers()
        const { sendMessage, readSession } = activeSession()
        const get = useCodexHostSessionStore.getState
        sendMessage.mockResolvedValueOnce({
          success: false,
          error: { code: 'BUSY', message: 'busy' },
        })
        const snapshot = settledView()
        if (pending) snapshot.value.interactions = view(1).interactions
        readSession.mockResolvedValueOnce(settledView()).mockResolvedValue(snapshot)
        await get().loadSession('th1')
        await vi.advanceTimersByTimeAsync(4999)
        expect(sendMessage).toHaveBeenCalledTimes(1)
        await vi.advanceTimersByTimeAsync(1)
        if (pending) {
          expect(sendMessage).toHaveBeenCalledTimes(1)
          readSession.mockResolvedValue(settledView())
          await vi.advanceTimersByTimeAsync(10000)
        }
        await vi.advanceTimersByTimeAsync(30 * 60000)
        expect(sendMessage.mock.calls.map(([i]) => i.text)).toEqual(['B', 'B'])
        expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['C'])
      },
    )

    it('backs off repeated BUSY across successful reads and refreshes', async () => {
      vi.useFakeTimers()
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      sendMessage.mockResolvedValue({ success: false, error: { code: 'BUSY', message: 'busy' } })
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1')
      let calls = 1
      for (const delay of [5000, 10000, 20000, 40000, 60000, 60000]) {
        await vi.advanceTimersByTimeAsync(delay - 1)
        await get().loadSession('th1')
        expect(sendMessage).toHaveBeenCalledTimes(calls)
        await vi.advanceTimersByTimeAsync(1)
        expect(sendMessage).toHaveBeenCalledTimes(++calls)
      }
      expect(sendMessage.mock.calls.map(([i]) => i.text)).toEqual(Array(calls).fill('B'))
    })

    it('does not spin or retry BUSY against the unchanged stale completion', async () => {
      vi.useFakeTimers()
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      sendMessage.mockResolvedValueOnce({
        success: false,
        error: { code: 'BUSY', message: 'busy' },
      })
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1')
      await vi.advanceTimersByTimeAsync(4999)
      expect(sendMessage).toHaveBeenCalledTimes(1)
      expect(get().outboxes.th1.pauseReason).toBeUndefined()
      const next = settledView()
      next.value.turns.push({ id: 'other', state: 'completed', items: [] })
      readSession.mockResolvedValue(next)
      await vi.advanceTimersByTimeAsync(1)
      expect(sendMessage.mock.calls.map(([i]) => i.text)).toEqual(['B', 'B'])
    })

    it('keeps the retry backoff while content notifications keep arriving', async () => {
      const { readSession, link, get } = await connectedQueue()
      readSession.mockClear().mockRejectedValue(new Error('timeout'))
      await get().loadSession('th1')
      for (let i = 0; i < 10; i++) {
        link('online', ['th1'])
        await vi.advanceTimersByTimeAsync(200)
      }
      expect(readSession).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(3000)
      expect(readSession).toHaveBeenCalledTimes(2)
    })

    it('does not dispatch an unrelated turn when a cached prefix hides a missing turn', async () => {
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      const cached = settledView()
      cached.value.turns.push({ id: 'new', state: 'completed', items: [] })
      useCodexHostSessionStore.setState({ views: { th1: cached.value as CodexHostSessionView } })
      readSession.mockResolvedValue({
        success: true,
        value: { ...cached.value, historyIncomplete: true, turns: cached.value.turns.slice(1) },
      })
      await get().loadSession('th1', true)
      expect(readSession).toHaveBeenCalledTimes(2)
      expect(sendMessage).not.toHaveBeenCalled()
      expect(get().outboxes.th1.pauseReason).toBeTruthy()
    })

    it.each(['FAILED', 'STALE', 'OFFLINE', 'BUSY_ELSEWHERE', 'UNATTENDED', 'DELIVERY_UNKNOWN'])(
      'never retries an unconfirmed or blocked %s write',
      async (code) => {
        const { sendMessage, readSession } = activeSession()
        const get = useCodexHostSessionStore.getState
        sendMessage.mockResolvedValueOnce({ success: false, error: { code, message: code } })
        readSession.mockResolvedValue(settledView())
        await get().loadSession('th1')
        await get().loadSession('th1')
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
        expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['B', 'C'])
        expect(get().outboxes.th1.pauseReason).toBeTruthy()
      },
    )

    it('stops retrying offline and after forgetting the session', async () => {
      const { readSession, sendMessage, link, get } = await connectedQueue()
      readSession.mockResolvedValue({
        success: false,
        error: { code: 'FAILED', message: 'timeout' },
      })
      await get().loadSession('th1')
      link('reconnecting')
      readSession.mockClear()
      await vi.advanceTimersByTimeAsync(60000)
      expect(readSession).not.toHaveBeenCalled()
      link('online')
      await vi.advanceTimersByTimeAsync(100)
      expect(readSession).toHaveBeenCalledTimes(1)
      get().forgetView('th1')
      await vi.advanceTimersByTimeAsync(60000)
      expect(readSession).toHaveBeenCalledTimes(1)
      expect(sendMessage).not.toHaveBeenCalled()
    })

    it('holds a revoked chat grant even if the next list enables it again', async () => {
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      const data = get().workspaces[workspaceRefKey(ref)!].data
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        listSessions: vi
          .fn()
          .mockResolvedValueOnce({ success: true, value: { ...data, chatEnabled: false } })
          .mockResolvedValue({ success: true, value: data }),
      })
      await get().loadWorkspace(ref, true)
      await get().loadWorkspace(ref, true)
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1')
      expect(sendMessage).not.toHaveBeenCalled()
      expect(get().outboxes.th1.pauseReason).toContain('授权')
    })

    it('does not use a cached completed turn after a reconnect without a full invalidation', async () => {
      const { get, link, readSession, sendMessage } = await connectedQueue()
      const fresh = Promise.withResolvers<ReturnType<typeof settledView>>()
      get().select(ref, null)
      readSession.mockClear().mockReturnValueOnce(fresh.promise)
      link('reconnecting')
      link('online', [])
      await vi.advanceTimersByTimeAsync(200)
      expect(readSession).toHaveBeenCalledTimes(1)
      expect(get().restoring.th1).toBeTruthy()
      fresh.resolve(settledView())
      await vi.advanceTimersByTimeAsync(100)
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
    })

    it('retains an explicit pause across an automatically confirmed delivery', async () => {
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      const id = get().outboxes.th1.items[0].id
      get().updateOutbox('th1', (b) => ({ ...b, pauseReason: 'manual' }))
      get().hold('th1', { queueId: id, messageId: 'receipt' })
      readSession.mockResolvedValue({
        success: true,
        value: {
          ...settledView().value,
          delivery: { state: 'accepted', messageId: 'receipt', turnId: 't' },
        },
      })
      await get().loadSession('th1')
      expect(get().outboxes.th1.pauseReason).toBe('manual')
      expect(get().outboxes.th1.items.map((i) => i.content)).toEqual(['C'])
      expect(sendMessage).not.toHaveBeenCalled()
    })

    it('rechecks missing list data without converting the wait to a pause', async () => {
      const { readSession, sendMessage } = activeSession()
      const get = useCodexHostSessionStore.getState
      const data = get().workspaces[workspaceRefKey(ref)!].data
      useCodexHostSessionStore.setState({ workspaces: {} })
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1')
      expect(get().outboxes.th1.pauseReason).toBeUndefined()
      expect(sendMessage).not.toHaveBeenCalled()
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        listSessions: vi.fn().mockResolvedValue({ success: true, value: data }),
      })
      await get().loadWorkspace(ref, true)
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1))
    })

    it('verifies the confirmed delivery outside a truncated tail before dispatching', async () => {
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      get().hold('th1', { queueId: get().outboxes.th1.items[0].id, messageId: 'receipt' })
      const full = settledView()
      full.value.turns.push(
        { id: 'received', state: 'completed', items: [] },
        { id: 'later', state: 'completed', items: [] },
      )
      readSession
        .mockResolvedValueOnce({
          success: true,
          value: {
            ...full.value,
            historyIncomplete: true,
            turns: full.value.turns.slice(-1),
            delivery: { state: 'accepted', messageId: 'receipt', turnId: 'received' },
          },
        })
        .mockResolvedValue(full)
      await get().loadSession('th1', true)
      expect(readSession).toHaveBeenNthCalledWith(2, { sessionId: 'th1' })
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'C' })
    })

    it('only releases the next row on completion of the exact snapshot-confirmed delivery', async () => {
      const { sendMessage, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      sendMessage.mockResolvedValueOnce({
        success: false,
        error: { code: 'DELIVERY_UNKNOWN', message: 'unknown', pendingMessageId: 'receipt' },
      })
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1')
      const next = settledView()
      next.value.turns.push({ id: 'delivered', state: 'running', items: [] })
      readSession.mockResolvedValue({
        success: true,
        value: {
          ...next.value,
          delivery: { state: 'accepted', messageId: 'receipt', turnId: 'delivered' },
        },
      })
      await get().loadSession('th1')
      expect(get().outboxes.th1.turnId).toBe('delivered')
      expect(sendMessage).toHaveBeenCalledTimes(1)
      next.value.turns[1].state = 'completed'
      await get().loadSession('th1')
      expect(sendMessage.mock.calls.map(([input]) => input.text)).toEqual(['B', 'C'])
    })
  })

  it.each(['FAILED', 'OFFLINE', 'STALE'])(
    'recovers a background queue after %s without another event',
    async (code) => {
      vi.useFakeTimers()
      try {
        const { readSession, sendMessage } = activeSession()
        const get = useCodexHostSessionStore.getState
        const data = get().workspaces[workspaceRefKey(ref)!].data
        Object.assign(window.cclinkStudio.codexHostWorkspace, {
          listSessions: vi.fn().mockResolvedValue({ success: true, value: data }),
        })
        const failure = { success: false, error: { code, message: '读取失败' } }
        readSession.mockResolvedValueOnce(failure).mockResolvedValue(settledView())
        if (code === 'STALE') readSession.mockResolvedValueOnce(failure)
        await get().loadWorkspace(ref)
        get().select(ref, null)
        expect(get().viewErrors.th1).toBe('读取失败')
        expect(get().outboxes.th1.pauseReason).toBeUndefined()
        expect(sendMessage).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(5000)
        expect(get().viewErrors.th1).toBeUndefined()
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('backs off repeatedly and recovers without a new event', async () => {
    vi.useFakeTimers()
    try {
      const { readSession, sendMessage } = activeSession()
      const get = useCodexHostSessionStore.getState
      readSession.mockResolvedValue({
        success: false,
        error: { code: 'FAILED', message: '读取失败' },
      })
      await get().loadSession('th1')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(readSession).toHaveBeenCalledTimes(3)
      expect(get().outboxes.th1.pauseReason).toBeUndefined()
      readSession.mockResolvedValue(settledView())
      await vi.advanceTimersByTimeAsync(4999)
      expect(sendMessage).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('rechecks a replacement after a failed read without repeating the interrupt', async () => {
    vi.useFakeTimers()
    try {
      const { target, stopped, readSession, sendMessage, interrupt } = activeSession()
      readSession
        .mockResolvedValueOnce({ success: false, error: { code: 'FAILED', message: '重试' } })
        .mockResolvedValue({ success: true, value: stopped })
      await stopCodexHost(target, true)
      expect(useCodexHostSessionStore.getState().outboxes.th1.pauseReason).toBe(WAIT_FOR_STOP)
      await vi.advanceTimersByTimeAsync(5000)
      expect(interrupt).toHaveBeenCalledTimes(1)
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
        sessionId: 'th1',
        text: 'D',
        afterStop: { turnId: 't', epoch: 'e' },
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the stop deadline and ignores stale manual clicks during checking', async () => {
    vi.useFakeTimers()
    try {
      const { target, stopped, readSession, sendMessage } = activeSession()
      const get = useCodexHostSessionStore.getState
      await stopCodexHost(target, true)
      useCodexHostSessionStore.setState({ links: { [ref.endpointId]: 'checking' } })
      readSession.mockResolvedValue({ success: true, value: stopped })
      await get().loadSession('th1')
      await get().advance('th1', () => true)
      expect(get().outboxes.th1.pauseReason).toBe(WAIT_FOR_STOP)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(get().outboxes.th1.pauseReason).toContain('超时')
      useCodexHostSessionStore.setState({ links: { [ref.endpointId]: 'online' } })
      await get().loadSession('th1')
      expect(sendMessage).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('still checks read errors on manual resume', async () => {
    const { sendMessage } = activeSession()
    useCodexHostSessionStore.setState({ viewErrors: { th1: '读取失败' } })
    const get = useCodexHostSessionStore.getState
    await get().advance('th1', () => true)
    expect(get().outboxes.th1.pauseReason).toBeUndefined()
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('ignores a stale send-now click while checking, without changing the pause', async () => {
    const { sendMessage, stopped } = activeSession()
    const get = useCodexHostSessionStore.getState
    get().updateOutbox('th1', (box) => ({ ...box, pauseReason: 'paused' }))
    useCodexHostSessionStore.setState({
      views: { th1: stopped },
      links: { [ref.endpointId]: 'checking' },
    })
    await get().advance('th1', () => true, get().outboxes.th1.items[1].id)
    expect(get().outboxes.th1.pauseReason).toBe('paused')
    expect(sendMessage).not.toHaveBeenCalled()
  })

  it('wakes queued background turns after checking and lag resync, and rechecks on reconnect', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    try {
      const { readSession, sendMessage } = activeSession()
      let emit!: (event: CodexHostSessionChangedEvent) => void
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        watch: vi.fn(),
        onSessionChanged: (callback: typeof emit) => (emit = callback),
      })
      const { useCodexHostSessionStore: store, startCodexHostSessionSync } =
        await import('./codexhost-session-store')
      const workspace = await import('../../stores/workspace-store')
      workspace.useWorkspaceStore.setState({ activeWorkspaceRef: ref })
      const { views, links, workspaces, outboxes } = useCodexHostSessionStore.getState()
      store.setState({ views, links, workspaces, outboxes })
      const get = store.getState
      get().select(ref, null)
      startCodexHostSessionSync()
      const machineId = ref.endpointId
      emit({ machineId, link: 'checking', sessionIds: [] })
      emit({ machineId, link: 'online', sessionIds: ['th1'], contentOnly: true })
      await vi.advanceTimersByTimeAsync(500)
      expect(readSession).toHaveBeenCalledTimes(1)
      expect(sendMessage).not.toHaveBeenCalled()
      emit({ machineId, link: 'checking', sessionIds: [] })
      readSession.mockResolvedValue(settledView())
      await get().loadSession('th1', true)
      expect(get().outboxes.th1.pauseReason).toBeUndefined()
      expect(sendMessage).not.toHaveBeenCalled()
      readSession.mockClear()
      emit({ machineId, link: 'online', sessionIds: [] })
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledWith({ sessionId: 'th1', recent: true })
      expect(readSession).toHaveBeenCalledBefore(sendMessage)
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })

      // The cached view still ends at t, with no active turn or selected session.
      const next = settledView()
      next.value.turns[0].id = 'next'
      readSession.mockResolvedValue(next)
      emit({ machineId, link: 'online', sessionIds: 'all', contentOnly: true })
      await vi.advanceTimersByTimeAsync(150)
      expect(sendMessage).toHaveBeenCalledTimes(2)
      expect(sendMessage).toHaveBeenLastCalledWith({ sessionId: 'th1', text: 'C' })

      store.setState({ outboxes })
      emit({ machineId, link: 'checking', sessionIds: [] })
      emit({ machineId, link: 'reconnecting', sessionIds: [] })
      expect(get().outboxes.th1.pauseReason).toBeUndefined()
      readSession.mockResolvedValue({ success: true, value: views.th1 })
      readSession.mockClear()
      emit({ machineId, link: 'checking', sessionIds: [] })
      emit({ machineId, link: 'online', sessionIds: [] })
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)
      expect(sendMessage).toHaveBeenCalledTimes(2)

      // Full recovery already reads the selected conversation immediately.
      const data = workspaces[workspaceRefKey(ref)!].data
      Object.assign(window.cclinkStudio.codexHostWorkspace, {
        listSessions: vi.fn().mockResolvedValue({ success: true, value: data }),
      })
      store.setState({ workspaces, views, outboxes })
      readSession.mockResolvedValue({ success: true, value: views.th1 })
      await get().loadWorkspace(ref)
      readSession.mockClear()
      emit({ machineId, link: 'checking', sessionIds: [] })
      emit({ machineId, link: 'online', sessionIds: 'all', refreshFiles: true, contentOnly: true })
      await vi.advanceTimersByTimeAsync(500)
      expect(readSession).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a list-only archive paused even after the row disappears from page one', async () => {
    const { readSession, sendMessage, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    const data = get().workspaces[workspaceRefKey(ref)!].data
    const listSessions = vi
      .fn()
      .mockResolvedValueOnce({
        success: true,
        value: { ...data, sessions: [{ ...current.session, archivedAt: 2 }] },
      })
      .mockResolvedValueOnce({ success: true, value: { ...data, sessions: [] } })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { listSessions })
    await get().loadWorkspace(ref, true)
    expect(
      codexHostSteerReason(
        {
          kind: 'codexhost-thread',
          workspaceKey: workspaceRefKey(ref)!,
          sessionId: 'th1',
          turnId: 't',
          epoch: 'e',
        },
        'supplement',
        get().outboxes.th1.items[1].id,
      ),
    ).toBeTruthy()
    await get().loadWorkspace(ref, true)
    readSession.mockResolvedValue(settledView())
    await get().loadSession('th1')
    expect(sendMessage).not.toHaveBeenCalled()
    expect(get().outboxes.th1.pauseReason).toContain('归档')
  })

  it.each(['unlisted', 'archived', 'view-archived', 'removed'])(
    'checks queue eligibility when %s',
    async (status) => {
      const { sendMessage, readSession, current } = activeSession()
      const get = useCodexHostSessionStore.getState
      const key = workspaceRefKey(ref)!
      const entry = get().workspaces[key]
      const sessions = status === 'archived' ? [{ ...current.session, archivedAt: 2 }] : []
      useCodexHostSessionStore.setState({
        workspaces: { [key]: { ...entry, data: { ...entry.data!, sessions } } },
      })
      const done = settledView()
      readSession.mockResolvedValue({
        ...done,
        value: {
          ...done.value,
          session:
            status === 'view-archived' ? { ...current.session, archivedAt: 2 } : current.session,
          removed: status === 'removed',
        },
      })
      await get().loadSession('th1', true)
      if (status === 'unlisted') {
        expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'B' })
      } else {
        expect(sendMessage).not.toHaveBeenCalled()
        expect(get().outboxes.th1.pauseReason).toBeTruthy()
      }
    },
  )

  it('keeps the delivery hold and releases the dispatch marker on an unknown receipt', async () => {
    const { sendMessage, readSession } = activeSession()
    const get = useCodexHostSessionStore.getState
    const queueId = get().outboxes.th1.items[0].id
    readSession.mockResolvedValue(settledView())
    sendMessage.mockResolvedValueOnce({
      success: false,
      error: { code: 'DELIVERY_UNKNOWN', message: '回执超时', pendingMessageId: 'receipt' },
    })
    await get().loadSession('th1')
    expect(readSession).toHaveBeenLastCalledWith({ sessionId: 'th1', recent: true })
    expect(get().held.th1).toMatchObject({ messageId: 'receipt', queueId })
    expect(get().outboxes.th1.pauseReason).toBe('送达待核对，队列已暂停')
    expect(get().outboxes.th1.dispatchId).toBeUndefined()
    expect(get().localSends.th1).toBeUndefined()
    await get().advance('th1', () => true)
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['', '发送失败，请核对后再继续'],
    [' 。，！ ', '发送失败，请核对后再继续'],
    ['  RPC failed. ', 'RPC failed，请核对后再继续'],
    ['Error: timed out!', 'timed out，请核对后再继续'],
    ['请核对原会话。', '请核对原会话。'],
    ['确认后继续队列', '确认后继续队列'],
    ['主机忙。', '主机忙，请核对后再继续'],
    ['主机忙，', '主机忙，请核对后再继续'],
    ['主机忙，请核对后再继续', '主机忙，请核对后再继续'],
  ])('formats non-retryable FAILED and pauses once for “%s”', async (message, reason) => {
    const { sendMessage, readSession, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    readSession.mockResolvedValueOnce(settledView()).mockResolvedValue({
      success: true,
      value: { ...current, activeTurnId: 'other' },
    })
    sendMessage.mockResolvedValueOnce({ success: false, error: { code: 'FAILED', message } })
    await get().loadSession('th1')
    expect(get().outboxes.th1.pauseReason).toBe(reason)
    expect(get().outboxes.th1.dispatchId).toBeUndefined()
    expect(get().localSends.th1).toBeUndefined()
    expect(readSession).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it('does not replace a hold learned during the send with a generic error', async () => {
    const { sendMessage, readSession, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    sendMessage.mockResolvedValueOnce({
      success: false,
      error: { code: 'DELIVERY_UNKNOWN', message: '待核对' },
    })
    readSession.mockResolvedValueOnce(settledView()).mockResolvedValue({
      success: true,
      value: { ...current, delivery: { state: 'unknown', messageId: 'other' } },
    })
    await get().loadSession('th1')
    expect(get().held.th1).toEqual({ messageId: 'other' })
    expect(get().outboxes.th1.pauseReason).toBe('送达待核对，队列已暂停')
    expect(get().outboxes.th1.dispatchId).toBeUndefined()
  })

  it.each(['FAILED', 'BUSY', 'DELIVERY_UNKNOWN'])(
    'retains a selected row on %s without reordering or resuming',
    async (code) => {
      const { sendMessage, readSession, stopped } = activeSession()
      const get = useCodexHostSessionStore.getState
      useCodexHostSessionStore.setState({ views: { th1: stopped } })
      enqueueCodexHostMessage('th1', 'E', [], stopped)
      get().updateOutbox('th1', (b) => ({ ...b, pauseReason: 'paused' }))
      const items = get().outboxes.th1.items
      const id = items[1].id
      readSession.mockResolvedValue(settledView())
      sendMessage.mockResolvedValueOnce({
        success: false,
        error: {
          code,
          message: '未确认',
          pendingMessageId: code === 'DELIVERY_UNKNOWN' ? 'receipt' : undefined,
        },
      })
      await get().advance('th1', () => true, id)
      expect(get().outboxes.th1.items).toEqual(items)
      expect(get().outboxes.th1.dispatchId).toBeUndefined()
      expect(get().outboxes.th1.pauseReason).toBeTruthy()
      if (code === 'DELIVERY_UNKNOWN') {
        expect(get().changeQueuedMessage('th1', id, 'remove')).toBe(false)
        Object.assign(window.cclinkStudio.codexHostWorkspace, {
          resolveDelivery: vi.fn().mockResolvedValue({ success: true }),
        })
        await get().resolveHeld('th1', get().held.th1, true)
        expect(get().held.th1).toBeUndefined()
        expect(get().outboxes.th1.items).toEqual(items)
        expect(get().outboxes.th1.pauseReason).toBeTruthy()
      }
      await get().loadSession('th1')
      expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: 'C' })
      expect(get().drafts.th1.text).toBe('D')
    },
  )

  it.each(['success', 'confirmed', 'retry'])(
    'keeps EDIT_PAUSE after sending the last other row (%s)',
    async (result) => {
      const { sendMessage, stopped, readSession } = activeSession()
      const get = useCodexHostSessionStore.getState
      useCodexHostSessionStore.setState({ views: { th1: stopped }, drafts: {} })
      const [first, last] = get().outboxes.th1.items
      expect(get().changeQueuedMessage('th1', first.id, 'edit')).toBe(true)
      readSession.mockResolvedValue({ success: true, value: stopped })
      if (result !== 'success')
        sendMessage.mockResolvedValueOnce({
          success: false,
          error: { code: 'DELIVERY_UNKNOWN', message: '未确认', pendingMessageId: 'receipt' },
        })
      await get().advance('th1', () => true, last.id)
      if (result !== 'success') {
        Object.assign(window.cclinkStudio.codexHostWorkspace, {
          resolveDelivery: vi.fn().mockResolvedValue({ success: true }),
        })
        await get().resolveHeld('th1', get().held.th1, result === 'retry')
        if (result === 'retry') await get().advance('th1', () => true, last.id)
      }
      expect(get().outboxes.th1).toMatchObject({ items: [], pauseReason: EDIT_PAUSE })
      expect(get().drafts.th1.text).toBe('B')
      enqueueCodexHostMessage('th1', 'edited B', [], stopped, get().drafts.th1)
      expect(get().outboxes.th1.pauseReason).toBe('已重新加入队列，点击继续队列后发送')
    },
  )

  it('keeps the edit prompt if a previous BUSY submission enters the queue', () => {
    const { current } = activeSession()
    const get = useCodexHostSessionStore.getState
    useCodexHostSessionStore.setState({ drafts: {} })
    expect(get().changeQueuedMessage('th1', get().outboxes.th1.items[0].id, 'edit')).toBe(true)
    enqueueCodexHostMessage('th1', 'other', [], current)
    expect(get().outboxes.th1.pauseReason).toBe(EDIT_PAUSE)
    expect(get().drafts.th1.text).toBe('B')
  })

  it('sends a queued message with the terminals it was submitted with, minus revoked ones', async () => {
    const { sendMessage, readSession, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    useCodexHostSessionStore.setState({ outboxes: {} })
    get().updateTerminalMounts('th1', () => [terminal('kept'), terminal('revoked')])
    get().updateTerminalMounts('other', () => [terminal('foreign')])
    enqueueCodexHostMessage('th1', 'D', [], current, get().drafts.th1)
    expect(get().outboxes.th1.items[0].terminalMounts).toEqual(['kept', 'revoked'])
    get().updateTerminalMounts('th1', (items) => [...items.slice(0, 1), terminal('later')])
    readSession.mockResolvedValue(settledView())
    await get().loadSession('th1')
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'th1',
      text: 'D',
      terminalMounts: ['kept'],
    })
  })

  it('keeps legacy terminal selections in queued text after their source disappears', async () => {
    const { sendMessage, readSession, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    useCodexHostSessionStore.setState({ outboxes: {} })
    get().updateTerminalMounts('th1', () => [
      { ...terminal('a'), ref: { type: 'terminal', tabId: 'build', selectedText: 'output-a' } },
    ])
    const draft = get().drafts.th1
    expect(draft.text).toContain('output-a')
    enqueueCodexHostMessage('th1', draft.text, [], current, draft)
    get().updateTerminalMounts('th1', () => [])
    readSession.mockResolvedValue(settledView())
    await get().loadSession('th1')
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ sessionId: 'th1', text: draft.text })
  })

  it('drops a terminal revoked between a refused send and its confirmed retry', async () => {
    const { sendMessage } = activeSession()
    const get = useCodexHostSessionStore.getState
    get().updateTerminalMounts('th1', () => [terminal('a')])
    Object.assign(window, { confirm: () => true })
    sendMessage.mockImplementationOnce(async () => {
      get().updateTerminalMounts('th1', () => [])
      return { success: false, error: { code: 'UNATTENDED', message: '无人值守' } }
    })
    await sendToCodexHostSession('th1', 'hi', [], () => true, undefined, ['a'])
    expect(sendMessage.mock.calls.map(([input]) => input)).toEqual([
      { sessionId: 'th1', text: 'hi', terminalMounts: ['a'] },
      { sessionId: 'th1', text: 'hi', allowUnattended: true },
    ])
  })

  it('keeps the terminals of a message that replaces the current turn', async () => {
    const { target } = activeSession()
    const get = useCodexHostSessionStore.getState
    get().updateTerminalMounts('th1', () => [terminal('a')])
    await stopCodexHost(target, true)
    expect(get().outboxes.th1.items[0]).toMatchObject({ content: 'D', terminalMounts: ['a'] })
  })

  it('does not steer a message whose terminal output would be lost', () => {
    const { current } = activeSession()
    const get = useCodexHostSessionStore.getState
    const target = {
      kind: 'codexhost-thread' as const,
      workspaceKey: workspaceRefKey(ref)!,
      sessionId: 'th1',
      turnId: 't',
      epoch: 'e',
    }
    expect(codexHostSteerReason(target)).toBeNull()
    get().updateTerminalMounts('th1', () => [terminal('a')])
    enqueueCodexHostMessage('th1', 'with terminal', [], current)
    const queued = get().outboxes.th1.items.at(-1)!.id
    expect(codexHostSteerReason(target)).toContain('终端输出')
    // A queued row stops the turn instead, so its terminals still go along.
    expect(codexHostSteerReason(target, 'supplement', queued)).toBeNull()
    get().updateTerminalMounts('th1', () => [])
    expect(codexHostSteerReason(target, 'supplement', queued)).toBeNull()
  })

  it('revokes only the terminals of the session it forgets', () => {
    activeSession()
    const access = vi.fn().mockResolvedValue('')
    Object.assign(window.cclinkStudio, { terminal: { access } })
    const get = useCodexHostSessionStore.getState
    get().updateTerminalMounts('th1', () => [terminal('a')])
    get().updateTerminalMounts('other', () => [terminal('b')])
    get().forgetView('th1')
    expect(access).toHaveBeenCalledExactlyOnceWith({ action: 'revoke', mount: 'a' })
    expect(Object.keys(get().terminalMounts)).toEqual(['other'])
  })

  it('restores a failed draft before any queued follow-ups', () => {
    activeSession()
    const get = useCodexHostSessionStore.getState
    const finish = get().beginAction('th1')!
    const submission = get().submitDraft('th1', { text: 'A', images: [] }, 'scope')
    submission.restore()
    finish()
    expect(get().outboxes.th1.items.map((item) => item.content)).toEqual(['A', 'B', 'C'])
    expect(get().outboxes.th1.pauseReason).toBeTruthy()
    expect(get().drafts.th1).toBeUndefined()
  })

  it('does not release another queued message on an unrelated completed turn after a stale read', async () => {
    const { sendMessage, readSession } = activeSession()
    const get = useCodexHostSessionStore.getState
    const done = (id: string) => ({
      success: true,
      value: { ...view(0), epoch: 'e', turns: [{ id, state: 'completed', items: [] }] },
    })
    readSession.mockResolvedValue(done('t'))
    await get().loadSession('th1')
    expect(sendMessage).toHaveBeenCalledTimes(1)
    readSession.mockResolvedValue(done('foreign'))
    await get().loadSession('th1')
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(get().outboxes.th1.pauseReason).toContain('已变化')
  })

  it('refreshes once when a competing read has already retired the turn', async () => {
    const { readSession, sendMessage } = activeSession()
    const get = useCodexHostSessionStore.getState
    readSession.mockResolvedValueOnce({
      success: false,
      error: { code: 'STALE', message: 'retired' },
    })
    await get().readAfterSend('th1')
    expect(readSession).toHaveBeenCalledTimes(2)
    expect(get().viewErrors.th1).toBeUndefined()
    expect(get().awaitingRead.th1).toBeUndefined()
    expect(sendMessage).not.toHaveBeenCalled()
  })
  it('does not reinstate a manually resolved receipt when an older read lands late', async () => {
    const { readSession, sendMessage, current } = activeSession()
    const get = useCodexHostSessionStore.getState
    const held = { messageId: 'old' }
    get().hold('th1', held)
    Object.assign(window.cclinkStudio.codexHostWorkspace, {
      resolveDelivery: vi.fn().mockResolvedValue({ success: true }),
    })
    let reply!: (result: unknown) => void
    readSession.mockReturnValueOnce(
      new Promise((resolve) => {
        reply = resolve
      }),
    )
    const late = get().loadSession('th1', true)
    await get().resolveHeld('th1', held, false)
    reply({
      success: true,
      value: { ...current, delivery: { state: 'unknown', messageId: 'old' } },
    })
    await late
    expect(get().held.th1).toBeUndefined()
    expect(get().drafts.th1?.text).toBe('D')
    expect(sendMessage).not.toHaveBeenCalled()
  })
  it('matches only the pending queue item and keeps the other items paused with the new draft', async () => {
    const { sendMessage, readSession, stopped } = activeSession()
    const get = useCodexHostSessionStore.getState
    const item = get().outboxes.th1!.items[0]!
    get().hold('th1', {
      messageId: 'wanted',
      queueId: item.id,
      submitted: { text: item.content, images: [] },
    })
    await get().advance('th1', () => true)
    for (const messageId of ['different', 'wanted']) {
      readSession.mockResolvedValueOnce({
        success: true,
        value: { ...stopped, delivery: { state: 'accepted', messageId } },
      })
      await get().loadSession('th1', true)
      expect(get().outboxes.th1!.items.map((row) => row.content)).toEqual(
        messageId === 'wanted' ? ['C'] : ['B', 'C'],
      )
    }
    expect(get().drafts.th1!.text).toBe('D')
    expect(get().held.th1).toBeUndefined()
    expect(get().outboxes.th1!.pauseReason).toBeTruthy()
    expect(sendMessage).not.toHaveBeenCalled()
  })
  it('allows a manual steer when the checkpoint cannot be written', async () => {
    const { target } = activeSession()
    const steer = vi.fn().mockResolvedValue({ success: true, value: { status: 'received' } })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { steer })
    const remove = registerDraftWriter('codexhost', async () => {
      throw Error('disk full')
    })
    try {
      await steerCodexHost(
        { ...target, kind: 'codexhost-thread', workspaceKey: workspaceRefKey(ref)! },
        'supplement',
        useCodexHostSessionStore.getState().outboxes.th1.items[0].id,
      )
      expect(steer).toHaveBeenCalledOnce()
    } finally {
      remove()
    }
  })
  it('steers with only the selected row and leaves draft and pause intact', async () => {
    const { target, sendMessage } = activeSession()
    const store = useCodexHostSessionStore.getState
    const steer = vi.fn().mockResolvedValue({ success: true, value: { status: 'received' } })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { steer })
    store().updateOutbox('th1', (box) => ({ ...box, pauseReason: 'paused' }))
    const row = store().outboxes.th1.items[1]
    await steerCodexHost(
      { ...target, kind: 'codexhost-thread', workspaceKey: workspaceRefKey(ref)! },
      'supplement',
      row.id,
    )
    expect(steer).toHaveBeenCalledWith(expect.objectContaining({ content: 'C', turnId: 't' }))
    expect(sendMessage).not.toHaveBeenCalled()
    expect(store().outboxes.th1).toMatchObject({ pauseReason: 'paused', items: [{ content: 'B' }] })
    expect(store().drafts.th1.text).toBe('D')
  })
  it('sends a queued row to a running external AI and pauses the rest if it replaced the turn', async () => {
    const { target } = activeSession()
    const store = useCodexHostSessionStore.getState
    const steer = vi
      .fn()
      .mockResolvedValue({ success: true, value: { status: 'received', replacementTurnId: 't2' } })
    Object.assign(window.cclinkStudio.codexHostWorkspace, { steer })
    const current = store().views.th1
    useCodexHostSessionStore.setState({
      views: { th1: { ...current, session: { ...current.session, harness: 'claude' } } },
    })
    const thread = {
      ...target,
      kind: 'codexhost-thread' as const,
      workspaceKey: workspaceRefKey(ref)!,
    }
    const row = store().outboxes.th1.items[1]
    expect(codexHostSteerReason(thread, 'supplement', row.id)).toBeNull()
    await steerCodexHost(thread, 'supplement', row.id)
    expect(steer).toHaveBeenCalledTimes(1)
    expect(store().outboxes.th1.items.map((item) => item.content)).toEqual(['B'])
    expect(store().outboxes.th1.pauseReason).toContain('已停止后继续')
    // The last row leaves no empty queue behind.
    useCodexHostSessionStore.setState({
      views: { th1: { ...current, session: { ...current.session, harness: 'claude' } } },
      steering: {},
    })
    store().updateOutbox('th1', (box) => ({ ...box, pauseReason: undefined }))
    await steerCodexHost(thread, 'supplement', store().outboxes.th1.items[0].id)
    expect(store().outboxes.th1).toBeUndefined()
  })
  it('stops the turn once and sends a queued row that is too long to steer', async () => {
    const { target, interrupt, readSession, sendMessage, stopped } = activeSession()
    const store = useCodexHostSessionStore.getState
    const steer = vi.fn()
    Object.assign(window.cclinkStudio.codexHostWorkspace, { steer })
    const long = 'x'.repeat(75_639)
    const row = store().outboxes.th1.items[1]
    store().updateOutbox('th1', (box) => ({
      ...box,
      items: box.items.map((item) => (item.id === row.id ? { ...item, content: long } : item)),
    }))
    await steerCodexHost(
      { ...target, kind: 'codexhost-thread', workspaceKey: workspaceRefKey(ref)! },
      'supplement',
      row.id,
    )
    expect(steer).not.toHaveBeenCalled()
    expect(sendMessage).not.toHaveBeenCalled()
    expect(store().outboxes.th1.items.map((item) => item.content)).toEqual([long, 'B'])
    readSession.mockResolvedValue({ success: true, value: stopped })
    await store().loadSession('th1')
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'th1',
      text: long,
      afterStop: { turnId: 't', epoch: 'e' },
    })
    expect(store().outboxes.th1.items.map((item) => item.content)).toEqual(['B'])
    expect(store().outboxes.th1.pauseReason).toBeTruthy()
    expect(store().drafts.th1.text).toBe('D')
  })
  it('sends a non-head row from a paused idle queue without resuming the other rows', async () => {
    const { sendMessage, stopped, readSession } = activeSession()
    const store = useCodexHostSessionStore.getState
    readSession.mockResolvedValue({ success: true, value: stopped })
    useCodexHostSessionStore.setState({ views: { th1: stopped } })
    store().updateOutbox('th1', (box) => ({ ...box, pauseReason: 'paused' }))
    await store().advance('th1', () => true, store().outboxes.th1.items[1].id)
    expect(store().localSends.th1).toMatchObject([{ text: 'C', accepted: true, images: 0 }])
    expect(sendMessage).toHaveBeenCalledWith({ sessionId: 'th1', text: 'C' })
    expect(store().outboxes.th1).toMatchObject({ pauseReason: 'paused', items: [{ content: 'B' }] })
    expect(store().drafts.th1.text).toBe('D')
  })
  it('allows stopping an unopened session from its live row without replacing its draft', async () => {
    const { target, interrupt } = activeSession()
    useCodexHostSessionStore.setState({ views: {} })
    await useCodexHostSessionStore.getState().refreshActivity('th1')
    await expect(stopCodexHost(target, true)).rejects.toThrow()
    await stopCodexHost(target)
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(interrupt).toHaveBeenCalledWith(target)
    expect(useCodexHostSessionStore.getState().drafts.th1.text).toBe('D')
  })

  it('allows stopping the active turn while history still ends with a completed turn', async () => {
    const { target, interrupt, current, readSession } = activeSession()
    readSession.mockResolvedValue({
      success: true,
      value: { ...current, turns: [{ id: 'previous', state: 'completed', items: [] }] },
    })
    await useCodexHostSessionStore.getState().refreshActivity('th1')
    expect(useCodexHostSessionStore.getState().activities.th1).toMatchObject({
      turnId: target.turnId,
      state: 'running',
    })
    await stopCodexHost(target)
    expect(interrupt).toHaveBeenCalledWith(target)
  })

  it('rejects an old stop menu after a newer turn replaces the cached view', async () => {
    const { target, interrupt, current, readSession } = activeSession()
    readSession.mockResolvedValue({ success: true, value: { ...current, activeTurnId: 'new' } })
    await useCodexHostSessionStore.getState().refreshActivity('th1')
    await expect(stopCodexHost(target)).rejects.toThrow()
    expect(interrupt).not.toHaveBeenCalled()
  })

  it('prevents a second interruption in flight and leaves the draft intact', async () => {
    const { target, interrupt } = activeSession()
    let finish!: () => void
    interrupt.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: true })
        }),
    )
    const first = stopCodexHost(target)
    await expect(stopCodexHost(target, true)).rejects.toThrow()
    expect(interrupt).toHaveBeenCalledTimes(1)
    expect(useCodexHostSessionStore.getState().drafts.th1.text).toBe('D')
    finish()
    await first
    expect(useCodexHostSessionStore.getState().pendingActions.th1).toBeUndefined()
  })
  it('prioritizes exactly one replacement on the confirmed stop while preserving the draft and old queue', async () => {
    const { sendMessage, target, readSession, stopped } = activeSession()
    await stopCodexHost(target, true)
    expect(sendMessage).not.toHaveBeenCalled()
    const state = useCodexHostSessionStore.getState
    state().updateDraft('th1', () => ({ text: 'new', images: [] }))
    readSession.mockResolvedValue({ success: true, value: stopped })
    await Promise.all([state().loadSession('th1'), state().loadSession('th1')])
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage).toHaveBeenCalledWith({
      sessionId: 'th1',
      text: 'D',
      afterStop: { turnId: 't', epoch: 'e' },
    })
    expect(state().outboxes.th1?.items.map((i) => i.content)).toEqual(['B', 'C'])
    expect(state().outboxes.th1?.pauseReason).toBeTruthy()
    expect(state().drafts.th1?.text).toBe('new')
  })
  it.each(['stale', 'unknown', 'failed', 'timeout', 'completed', 'stop'])(
    'preserves the queue after %s',
    async (reason) => {
      const { sendMessage, target, readSession, stopped, interrupt } = activeSession()
      if (reason === 'failed')
        interrupt.mockResolvedValue({ success: false, error: { message: 'offline' } })
      if (reason === 'completed') stopped.turns[0]!.state = 'completed'
      if (reason === 'unknown') stopped.turns[0]!.interruptReason = undefined
      if (reason === 'stale') stopped.epoch = 'new'
      const now = Date.now()
      const attempt = stopCodexHost(target, reason !== 'stop')
      if (reason === 'failed') await expect(attempt).rejects.toThrow('offline')
      else await attempt
      if (reason === 'timeout') vi.spyOn(Date, 'now').mockReturnValue(now + 31000)
      readSession.mockResolvedValue({ success: true, value: stopped })
      await useCodexHostSessionStore.getState().loadSession('th1')
      vi.restoreAllMocks()
      expect(sendMessage).not.toHaveBeenCalled()
      const box = useCodexHostSessionStore.getState().outboxes.th1
      expect(box?.pauseReason).toBeTruthy()
      expect(box?.items.map((i) => i.content)).toEqual(
        reason === 'stop' ? ['B', 'C'] : ['D', 'B', 'C'],
      )
    },
  )
  it('keeps the draft and never sends interrupt when the queue is full', async () => {
    const { target, interrupt, current } = activeSession()
    for (let i = 2; i < 20; i++) enqueueCodexHostMessage('th1', String(i), [], current)
    expect(() => enqueueCodexHostMessage('th1', 'overflow', [], current)).toThrow('20')
    await expect(stopCodexHost(target, true)).rejects.toThrow('20')
    expect(interrupt).not.toHaveBeenCalled()
    expect(useCodexHostSessionStore.getState().drafts.th1?.text).toBe('D')
  })
  it('drops a snapshot reply that is older than the one on screen', async () => {
    const replies: Array<(value: unknown) => void> = []
    const readSession = vi.fn(
      () => new Promise((resolve) => replies.push(resolve)) as Promise<unknown>,
    )
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const store = useCodexHostSessionStore.getState()
    const before = store.loadSession('th1') // still shows the approval
    const after = store.loadSession('th1') // read after answering it
    replies[1]!({ success: true, value: view(0) })
    await after
    replies[0]!({ success: true, value: view(1) })
    await before
    expect(useCodexHostSessionStore.getState().views['th1']!.interactions).toHaveLength(0)
  })

  it('keeps an accepted preview across slow reads and identical messages from another turn', async () => {
    vi.useFakeTimers()
    try {
      const get = useCodexHostSessionStore.getState
      const snapshot = { ...view(0), epoch: 'e' }
      const readSession = vi.fn(async () => ({
        success: true,
        value: { ...snapshot, turns: [...snapshot.turns] },
      }))
      vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
      await get().loadSession('th1')
      const finish = get().beginAction('th1')!
      const submission = get().submitDraft('th1', { text: 'same', images: [] }, 'scope')
      submission.accept('th1', 'own')
      finish()
      vi.advanceTimersByTime(61_000)
      snapshot.turns.push({
        id: 'other',
        state: 'completed',
        items: [{ kind: 'user', id: 'u', text: 'same' }],
      })
      await get().loadSession('th1')
      expect(get().localSends.th1).toMatchObject([{ text: 'same', accepted: true }])
      snapshot.turns.push({
        id: 'own',
        state: 'completed',
        items: [{ kind: 'user', id: 'u', text: 'normalized' }],
      })
      await get().loadSession('th1')
      expect(get().localSends.th1).toBeUndefined()
      expect(get().syncNotices.th1.messageIds).toEqual([JSON.stringify(['other', 'u'])])
    } finally {
      vi.useRealTimers()
    }
  })

  it('marks appended messages and closed approvals within the same Host epoch only', async () => {
    const before = { ...view(1), epoch: 'e1' }
    const after: CodexHostSessionView = {
      ...view(0),
      epoch: 'e1',
      turns: [
        {
          id: 'turn',
          state: 'completed',
          items: [
            { kind: 'user', id: 'local', text: 'hello' },
            { kind: 'user', id: 'new', text: 'hello' },
          ],
        },
      ],
    }
    const readSession = vi
      .fn()
      .mockResolvedValueOnce({ success: true, value: before })
      .mockResolvedValueOnce({ success: true, value: after })
      .mockResolvedValueOnce({ success: true, value: { ...after, epoch: 'e2' } })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const store = useCodexHostSessionStore.getState()
    await store.loadSession('th1')
    store.trackLocalSend('th1', 'hello')
    await store.loadSession('th1')
    expect(useCodexHostSessionStore.getState().syncNotices.th1).toEqual({
      messageIds: [JSON.stringify(['turn', 'new'])],
      closedApproval: 'Allow?',
    })
    await store.loadSession('th1')
    expect(useCodexHostSessionStore.getState().syncNotices.th1).toEqual({ messageIds: [] })
  })

  it('reports an approval closed elsewhere only, and only during its turn', async () => {
    const turns = (id: string): CodexHostSessionView['turns'] => [
      { id, state: 'completed', items: [] },
    ]
    const open = { ...view(1), epoch: 'e1', turns: turns('t1') }
    const closed = { ...view(0), epoch: 'e1', turns: turns('t1') }
    const next = { ...view(0), epoch: 'e1', turns: turns('t2') }
    const readSession = vi.fn()
    for (const value of [open, closed, closed, next, open, closed])
      readSession.mockResolvedValueOnce({ success: true, value })
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const read = async () => {
      await useCodexHostSessionStore.getState().loadSession('th1')
      return useCodexHostSessionStore.getState().syncNotices.th1?.closedApproval
    }
    expect([await read(), await read(), await read(), await read()]).toEqual([
      undefined,
      'Allow?',
      'Allow?',
      undefined,
    ])
    await read()
    const undo = settleHere('th1', open.interactions)
    expect(await read()).toBeUndefined()
    undo()
  })

  it.each(['first snapshot', 'expiry', 'forget', 'failed send'] as const)(
    'does not hide a later Web append after %s',
    async (cleanup) => {
      vi.useFakeTimers()
      try {
        const store = useCodexHostSessionStore.getState()
        const snapshot: CodexHostSessionView = { ...view(0), epoch: 'e1', turns: [] }
        const turn = (id: string) => ({
          id,
          state: 'completed' as const,
          items: [{ kind: 'user' as const, id, text: 'same' }],
        })
        const cancel = store.trackLocalSend('th1', 'same')
        if (cleanup === 'first snapshot') snapshot.turns.push(turn('initial'))
        if (cleanup === 'expiry') vi.advanceTimersByTime(60_000)
        if (cleanup === 'forget') store.forgetView('th1')
        if (cleanup === 'failed send') cancel()
        const readSession = vi.fn(async () => ({
          success: true,
          value: { ...snapshot, turns: [...snapshot.turns] },
        }))
        vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
        await store.loadSession('th1')
        snapshot.turns.push(turn('web'))
        await store.loadSession('th1')
        expect(useCodexHostSessionStore.getState().syncNotices.th1?.messageIds).toEqual([
          JSON.stringify(['web', 'web']),
        ])
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it('keeps a newly submitted first turn unread when it finishes before the first read', async () => {
    const get = useCodexHostSessionStore.getState
    const readSession = vi.fn(async () => ({
      success: true,
      value: {
        ...view(0),
        turns: [
          {
            id: 'fast',
            state: 'completed',
            items: [
              { kind: 'user', id: 'u', text: '任务' },
              { kind: 'assistant', id: 'a', text: '结果' },
            ],
          },
        ],
      },
    }))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const draft = 'new:' + workspaceRefKey(ref)
    const submission = get().submitDraft(draft, { text: '任务', images: [] }, 'scope')
    submission.accept('th1', 'fast')
    await get().readAfterSend('th1')
    const badge = () => codexHostActivityBadge(get().activities.th1, get().seenTurns.th1, 'online')
    expect(badge()).toBe('新完成')
    await get().loadSession('th1')
    expect(badge()).toBe('新完成')
    get().markSeen('th1', 'fast')
    expect(badge()).toBeNull()
  })

  it('reports a turn that finishes after the user looked at it and moved on', async () => {
    let state: 'running' | 'completed' = 'completed'
    let id = 'old'
    const readSession = vi.fn(async () => ({
      success: true,
      value: { ...view(0), turns: [{ id, state, items: [] }] },
    }))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
    const badge = () => {
      const { activities, seenTurns } = useCodexHostSessionStore.getState()
      return codexHostActivityBadge(activities.th1, seenTurns.th1, 'online')
    }
    const { refreshActivity, markSeen } = useCodexHostSessionStore.getState()
    await refreshActivity('th1')
    expect(badge()).toBeNull() // ended before Studio first looked
    id = 'next'
    state = 'running'
    await refreshActivity('th1')
    markSeen('th1', id)
    expect(badge()).toBe('运行中')
    state = 'completed'
    await refreshActivity('th1')
    expect(badge()).toBe('新完成')
    markSeen('th1', 'previous-turn')
    expect(badge()).toBe('新完成')
    markSeen('th1', id)
    expect(badge()).toBeNull()
  })

  it('keeps the link state from notifications over an older session list', async () => {
    const listSessions = vi.fn(async () => ({
      success: true,
      value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [] },
    }))
    vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { listSessions } } })
    useCodexHostSessionStore.setState({ links: { 'machine-1': 'offline' } })
    await useCodexHostSessionStore.getState().loadWorkspace(ref)
    expect(useCodexHostSessionStore.getState().links['machine-1']).toBe('offline')
  })

  it('persists seenTurnId baselines and restores unread badges after a restart', async () => {
    const persisted = new Map<string, string>()
    const updateSession = vi.fn(
      async ({ sessionId, seenTurnId }: { sessionId: string; seenTurnId?: string }) => {
        if (seenTurnId !== undefined) persisted.set(sessionId, seenTurnId)
        return { success: true, value: { ...view(0).session, id: sessionId, seenTurnId } }
      },
    )
    const turnsById: Record<string, { id: string; state: 'running' | 'completed' }[]> = {
      // Pre-existing thread that later finishes a new turn.
      th1: [{ id: 'old', state: 'completed' }],
      // Thread observed while running (e.g. newly created or delegated child) that finishes before restart.
      th2: [{ id: 'first', state: 'running' }],
      // Thread whose latest turn is already viewed before restart.
      th3: [{ id: 'done', state: 'completed' }],
    }
    const readSession = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      success: true,
      value: {
        ...view(0),
        session: {
          ...view(0).session,
          id: sessionId,
          ...(persisted.has(sessionId) ? { seenTurnId: persisted.get(sessionId) } : {}),
        },
        turns: turnsById[sessionId]!.map((t) => ({ ...t, items: [] })),
      },
    }))
    const listSessions = vi.fn(async () => ({
      success: true,
      value: {
        machineName: 'Mac',
        chatEnabled: true,
        link: 'online' as const,
        sessions: (['th1', 'th2', 'th3'] as const).map((id) => ({
          ...view(0).session,
          id,
          origin: 'other' as const,
          ...(persisted.has(id) ? { seenTurnId: persisted.get(id) } : {}),
        })),
      },
    }))
    vi.stubGlobal('window', {
      cclinkStudio: { codexHostWorkspace: { readSession, listSessions, updateSession } },
    })
    const badge = (id: string) => {
      const { activities, seenTurns } = useCodexHostSessionStore.getState()
      return codexHostActivityBadge(activities[id], seenTurns[id], 'online')
    }

    // Initial session: establish baselines on disk.
    await useCodexHostSessionStore.getState().refreshActivity('th1')
    await useCodexHostSessionStore.getState().refreshActivity('th2')
    await useCodexHostSessionStore.getState().refreshActivity('th3')
    expect(persisted.get('th1')).toBe('old')
    expect(persisted.get('th2')).toBe('')
    expect(persisted.get('th3')).toBe('done')
    expect(badge('th1')).toBeNull()
    expect(badge('th2')).toBe('运行中')
    expect(badge('th3')).toBeNull()

    // th1 finishes a new turn, th2 finishes its first turn, neither is viewed before restart.
    turnsById.th1 = [{ id: 'next', state: 'completed' }]
    turnsById.th2 = [{ id: 'first', state: 'completed' }]
    await useCodexHostSessionStore.getState().refreshActivity('th1')
    await useCodexHostSessionStore.getState().refreshActivity('th2')
    expect(badge('th1')).toBe('新完成')
    expect(badge('th2')).toBe('新完成')

    // Simulate app restart (wipe in-memory renderer store, keep persisted session-notes).
    useCodexHostSessionStore.setState({
      workspaces: {},
      views: {},
      activities: {},
      seenTurns: {},
      localSends: {},
      links: {},
    })
    updateSession.mockClear()

    await useCodexHostSessionStore.getState().loadWorkspace(ref)
    await useCodexHostSessionStore.getState().refreshActivities(ref)
    expect(badge('th1')).toBe('新完成')
    expect(badge('th2')).toBe('新完成')
    expect(badge('th3')).toBeNull()
    // Hydrated baselines must not trigger redundant writes on restart.
    expect(updateSession).not.toHaveBeenCalled()

    // Viewing th1 persists the new cursor and stays read even if a stale list arrives.
    useCodexHostSessionStore.getState().markSeen('th1', 'next')
    expect(badge('th1')).toBeNull()
    expect(persisted.get('th1')).toBe('next')

    // Stale list response carrying the old seenTurnId must not regress in-memory seenTurns.
    listSessions.mockResolvedValueOnce({
      success: true,
      value: {
        machineName: 'Mac',
        chatEnabled: true,
        link: 'online' as const,
        sessions: [{ ...view(0).session, id: 'th1', origin: 'other' as const, seenTurnId: 'old' }],
      },
    })
    await useCodexHostSessionStore.getState().loadWorkspace(ref, true)
    expect(useCodexHostSessionStore.getState().seenTurns.th1).toBe('next')
    expect(badge('th1')).toBeNull()
  })

  it('persists empty baseline for 0-turn threads and refreshes auto-selected session in listOnly mode', async () => {
    const persisted = new Map<string, string>()
    const updateSession = vi.fn(
      async ({ sessionId, seenTurnId }: { sessionId: string; seenTurnId?: string }) => {
        if (seenTurnId !== undefined) persisted.set(sessionId, seenTurnId)
        return { success: true, value: { ...view(0).session, id: sessionId, seenTurnId } }
      },
    )
    let turns: { id: string; state: 'completed'; items: [] }[] = []
    const readSession = vi.fn(async ({ sessionId }: { sessionId: string }) => ({
      success: true,
      value: {
        ...view(0),
        session: {
          ...view(0).session,
          id: sessionId,
          origin: 'studio' as const,
          ...(persisted.has(sessionId) ? { seenTurnId: persisted.get(sessionId) } : {}),
        },
        turns,
      },
    }))
    const listSessions = vi.fn(async () => ({
      success: true,
      value: {
        machineName: 'Mac',
        chatEnabled: true,
        link: 'online' as const,
        sessions: [
          {
            ...view(0).session,
            id: 'th-empty',
            origin: 'studio' as const,
            ...(persisted.has('th-empty') ? { seenTurnId: persisted.get('th-empty') } : {}),
          },
        ],
      },
    }))
    vi.stubGlobal('window', {
      cclinkStudio: { codexHostWorkspace: { readSession, listSessions, updateSession } },
    })

    // First read sees 0 turns -> records '' baseline on disk.
    await useCodexHostSessionStore.getState().refreshActivity('th-empty')
    expect(persisted.get('th-empty')).toBe('')

    // Fast completion happens without being seen before restart.
    turns = [{ id: 't1', state: 'completed', items: [] }]
    useCodexHostSessionStore.setState({
      workspaces: {},
      views: {},
      activities: {},
      seenTurns: {},
      localSends: {},
      links: {},
    })

    // listOnly (e.g. left sidebar with right panel closed) auto-selects th-empty AND still refreshes its activity.
    await useCodexHostSessionStore.getState().loadWorkspace(ref, true)
    await vi.waitFor(() =>
      expect(useCodexHostSessionStore.getState().activities['th-empty']?.turnId).toBe('t1'),
    )
    const { activities, seenTurns } = useCodexHostSessionStore.getState()
    expect(codexHostActivityBadge(activities['th-empty'], seenTurns['th-empty'], 'online')).toBe(
      '新完成',
    )
  })

  describe('first session list interrupted by a reconnect', () => {
    async function firstLoad(listOnly: boolean | null = false) {
      vi.resetModules()
      let emit!: (event: CodexHostSessionChangedEvent) => void
      const lists: Array<(sessions: CodexHostSessionView['session'][] | Error) => void> = []
      const listSessions = vi.fn(
        () =>
          new Promise((resolve, reject) => {
            lists.push((sessions) =>
              sessions instanceof Error
                ? reject(sessions)
                : resolve({
                    success: true,
                    value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions },
                  }),
            )
          }),
      )
      const readSession = vi.fn(async () => ({ success: true, value: view(0) }))
      vi.stubGlobal('window', {
        cclinkStudio: {
          codexHostWorkspace: {
            listSessions,
            readSession,
            updateSession: vi.fn(async () => ({ success: true, value: view(0).session })),
            watch: vi.fn(async () => ({ success: true, value: null })),
            onSessionChanged: (cb: typeof emit) => {
              emit = cb
              return () => {}
            },
          },
        },
      })
      const [{ useCodexHostSessionStore: store, startCodexHostSessionSync }, projects] =
        await Promise.all([
          import('./codexhost-session-store'),
          import('../../stores/open-projects-store'),
        ])
      projects.useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [ref] })
      store.setState({ links: { [ref.endpointId]: 'online' } })
      startCodexHostSessionSync()
      if (listOnly === null) await Promise.resolve()
      else void store.getState().loadWorkspace(ref, listOnly)
      expect(listSessions).toHaveBeenCalledTimes(1)
      const send = (event: Partial<CodexHostSessionChangedEvent>) =>
        emit({ machineId: ref.endpointId, link: 'online', sessionIds: 'all', ...event })
      const entry = () => store.getState().workspaces[workspaceRefKey(ref)!]
      return { store, lists, listSessions, readSession, send, entry }
    }
    const own = { ...view(0).session, origin: 'studio' as const }
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

    it.each([
      ['host reset', [{ refreshFiles: true }]],
      ['deferred recovery', [{ refreshFiles: true, deferBackground: true }]],
      ['drop and reconnect', [{ link: 'reconnecting', sessionIds: [] }, {}]],
    ] as [string, Partial<CodexHostSessionChangedEvent>[]][])(
      'redoes the whole first load once after a %s',
      async (_name, events) => {
        const { store, lists, listSessions, readSession, send, entry } = await firstLoad()
        for (const event of events) send(event)
        expect(listSessions).toHaveBeenCalledTimes(2)
        // The interrupted answer may be from the old Host and must stay ignored.
        lists[0]!([])
        await settle()
        expect(entry()).toBeUndefined()
        lists[1]!([own])
        await vi.waitFor(() => expect(store.getState().views.th1).toBeDefined())
        expect(entry()?.selectedSessionId).toBe('th1')
        expect(readSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'th1' }))
        await settle()
        expect(listSessions).toHaveBeenCalledTimes(2)
      },
    )

    it('lists restored refs once without opening, switching or advancing the saved cursor', async () => {
      const { store, lists, listSessions, readSession, entry } = await firstLoad(null)
      const { useWorkspaceStore } = await import('../../stores/workspace-store')
      const { useOpenProjectsStore } = await import('../../stores/open-projects-store')
      const before = useWorkspaceStore.getState().activeWorkspaceRef
      const current = view(0)
      current.turns = [{ id: 'new', state: 'completed', items: [] }]
      readSession.mockResolvedValue({ success: true, value: current })
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [{ ...ref }] })
      lists[0]!([{ ...own, seenTurnId: 'old' }])
      await settle()
      useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [ref] })
      await settle()
      expect(listSessions).toHaveBeenCalledOnce()
      expect(entry().selectedSessionId).toBe('th1')
      expect(store.getState().views).toEqual({})
      expect(store.getState().seenTurns.th1).toBe('old')
      expect(window.cclinkStudio.codexHostWorkspace.updateSession).not.toHaveBeenCalled()
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(before)
      const activate = store.getState().loadWorkspace(ref)
      lists[1]!([own])
      await activate
      expect(store.getState().views.th1).toBeDefined()
    })

    it('retries a failed background first list on reconnect only', async () => {
      const { lists, listSessions, send, store } = await firstLoad(null)
      lists[0]!(Error('offline'))
      await settle()
      expect(listSessions).toHaveBeenCalledOnce()
      send({ link: 'reconnecting', sessionIds: [] })
      send({})
      lists[1]!([own])
      await settle()
      expect(listSessions).toHaveBeenCalledTimes(2)
      expect(store.getState().activities.th1).toBeDefined()
      expect(store.getState().views).toEqual({})
    })

    it('rechecks a listed background run after disconnect even with an unchanged directory', async () => {
      const { store, lists, readSession, send } = await firstLoad(true)
      const current = view(0)
      current.turns = [{ id: 'turn', state: 'running', items: [] }]
      readSession.mockResolvedValue({ success: true, value: current })
      lists[0]!([current.session])
      await settle()
      expect(store.getState().activities.th1.state).toBe('running')
      send({ link: 'reconnecting', sessionIds: [] })
      current.turns = [{ id: 'turn', state: 'completed', items: [] }]
      send({})
      lists[1]!([current.session])
      await settle()
      expect(store.getState().activities.th1.state).toBe('completed')
      expect(store.getState().views.th1).toBeUndefined()
    })

    it('keeps a new conversation chosen while loading and does not refresh the list twice', async () => {
      const { store, lists, listSessions, send, entry } = await firstLoad()
      store.getState().select(ref, null)
      send({ refreshFiles: true })
      expect(listSessions).toHaveBeenCalledTimes(2)
      lists[1]!([own])
      await vi.waitFor(() => expect(entry()?.data?.sessions).toHaveLength(1))
      expect(entry()?.selectedSessionId).toBeNull()
    })

    it('stays list-only and survives repeated resets without piling up', async () => {
      const { lists, listSessions, send, entry } = await firstLoad(true)
      send({ refreshFiles: true })
      send({ refreshFiles: true })
      expect(listSessions).toHaveBeenCalledTimes(3)
      lists[1]!([])
      lists[2]!([own])
      await vi.waitFor(() => expect(entry()?.selectedSessionId).toBe('th1'))
      // Once loaded, a reset is an ordinary refresh again.
      send({ refreshFiles: true })
      expect(listSessions).toHaveBeenCalledTimes(4)
    })

    it('shows the error when the redone load fails instead of retrying forever', async () => {
      const { lists, listSessions, send, entry } = await firstLoad()
      send({ refreshFiles: true })
      lists[1]!(new Error('offline'))
      await vi.waitFor(() => expect(entry()?.error).toBe('远端会话列表刷新失败，请重新刷新'))
      await settle()
      expect(listSessions).toHaveBeenCalledTimes(2)
    })
  })

  it('skips listSessions on contentOnly events and throttles background session refreshes until focused', async () => {
    vi.useFakeTimers()
    vi.resetModules()
    try {
      let emitChanged!: (event: {
        machineId: string
        link: 'online' | 'reconnecting'
        sessionIds: string[] | 'all'
        contentOnly?: boolean
        urgent?: boolean
        deferBackground?: boolean
      }) => void
      const listResolvers: Array<
        (value: {
          success: true
          value: {
            machineName: string
            chatEnabled: boolean
            link: 'online'
            sessions: Array<ReturnType<typeof view>['session']>
          }
        }) => void
      > = []
      const listSessions = vi.fn(
        () =>
          new Promise<{
            success: true
            value: {
              machineName: string
              chatEnabled: boolean
              link: 'online'
              sessions: Array<ReturnType<typeof view>['session']>
            }
          }>((resolve) => {
            listResolvers.push(resolve)
          }),
      )
      const resolveList = (value: {
        success: true
        value: {
          machineName: string
          chatEnabled: boolean
          link: 'online'
          sessions: Array<ReturnType<typeof view>['session']>
        }
      }) => listResolvers.shift()?.(value)
      const readSession = vi.fn(async () => ({ success: true as const, value: view(0) }))
      const watch = vi.fn(async () => ({ success: true as const, value: null }))
      vi.stubGlobal('window', {
        cclinkStudio: {
          codexHostWorkspace: {
            listSessions,
            readSession,
            watch,
            onSessionChanged: (cb: typeof emitChanged) => {
              emitChanged = cb
              return () => {}
            },
          },
        },
      })

      const [{ useCodexHostSessionStore: freshStore, startCodexHostSessionSync }, wsMod, openMod] =
        await Promise.all([
          import('./codexhost-session-store'),
          import('../../stores/workspace-store'),
          import('../../stores/open-projects-store'),
        ])
      const key = workspaceRefKey(ref)!
      const session = view(0).session
      freshStore.setState({
        links: { [ref.endpointId]: 'online' },
        workspaces: {
          [key]: {
            data: {
              machineName: 'Mac',
              chatEnabled: true,
              link: 'online',
              sessions: [session],
            },
            selectedSessionId: 'th1',
          },
        },
        views: { th1: view(0) },
      })
      openMod.useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [ref] })
      // Active workspace is a local project -> th1 is in background.
      wsMod.useWorkspaceStore.setState({
        activeWorkspaceRef: { kind: 'local', path: '/tmp/local-project' },
      })
      startCodexHostSessionSync()
      // Seed workspaceRefs via initial loadWorkspace or direct state + event.
      const loadPromise = freshStore.getState().loadWorkspace(ref, true)
      resolveList({
        success: true,
        value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [session] },
      })
      await loadPromise
      listSessions.mockClear()
      readSession.mockClear()

      // contentOnly delta must NOT trigger listSessions, and background read waits 2000ms.
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })
      expect(listSessions).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(200)
      expect(readSession).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1800)
      expect(readSession).toHaveBeenCalledTimes(1)

      // A background session with a pending approval still refreshes promptly (150ms).
      readSession.mockClear()
      freshStore.setState({ views: { th1: view(1) } })
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)
      freshStore.setState({ views: { th1: view(0) } })

      // A turn known to run in a project that is not on screen is only checked occasionally,
      // even with a queued follow-up: the end of the turn arrives as an urgent event.
      readSession.mockClear()
      const idle = freshStore.getState()
      freshStore.setState({
        activities: { th1: { ...idle.activities.th1!, state: 'running', waiting: false } },
        outboxes: { th1: { items: [{ id: 'q1', content: 'next', pendingImages: [] }] } } as never,
      })
      for (let i = 0; i < 140; i++) {
        emitChanged({
          machineId: ref.endpointId,
          link: 'online',
          sessionIds: ['th1'],
          contentOnly: true,
        })
        await vi.advanceTimersByTimeAsync(100)
      }
      expect(readSession).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1000)
      expect(readSession).toHaveBeenCalledTimes(1)
      readSession.mockClear()
      freshStore.setState({
        activities: { th1: { ...idle.activities.th1!, state: 'running', waiting: false } },
      })
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
        urgent: true,
      })
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)
      freshStore.setState({ activities: idle.activities, outboxes: idle.outboxes })

      // An urgent contentOnly transition (approval / turn completion) skips listSessions but reads promptly (150ms).
      readSession.mockClear()
      listSessions.mockClear()
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
        urgent: true,
      })
      expect(listSessions).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)

      // If an urgent event arrives while a background read is already in flight, the follow-up keeps urgent (150ms).
      readSession.mockClear()
      let releaseRead!: () => void
      readSession.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRead = () => resolve({ success: true as const, value: view(0) })
          }),
      )
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })
      await vi.advanceTimersByTimeAsync(2000)
      expect(readSession).toHaveBeenCalledTimes(1)
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
        urgent: true,
      })
      releaseRead()
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(2)

      // Returning to the CodexHost workspace promotes a pending background refresh to foreground 150ms.
      readSession.mockClear()
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: ['th1'],
        contentOnly: true,
      })
      await vi.advanceTimersByTimeAsync(100)
      expect(readSession).not.toHaveBeenCalled()
      wsMod.useWorkspaceStore.setState({ activeWorkspaceRef: ref })
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)

      // Non-contentOnly list events trigger listSessions and coalesce while in-flight.
      emitChanged({ machineId: ref.endpointId, link: 'online', sessionIds: ['th1'] })
      emitChanged({ machineId: ref.endpointId, link: 'online', sessionIds: ['th1'] })
      emitChanged({ machineId: ref.endpointId, link: 'online', sessionIds: ['th1'] })
      expect(listSessions).toHaveBeenCalledTimes(1)
      resolveList({
        success: true,
        value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [session] },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(listSessions).toHaveBeenCalledTimes(2)
      resolveList({
        success: true,
        value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [session] },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(listSessions).toHaveBeenCalledTimes(2)

      // A hung listSessions from before a disconnect must not block the fresh listSessions after reconnect.
      listSessions.mockClear()
      emitChanged({ machineId: ref.endpointId, link: 'online', sessionIds: ['th1'] })
      expect(listSessions).toHaveBeenCalledTimes(1)
      const { codexHostModelCatalogKey, useRuntimeModelStore } =
        await import('../agent-composer/runtime-model-store')
      const catalogKey = codexHostModelCatalogKey(ref, 'codex')
      await useRuntimeModelStore.getState().load(catalogKey, async () => ({
        runtimeKey: 'codex',
        status: 'ready',
        models: [],
        fetchedAt: 1,
      }))
      const releaseOld = freshStore.getState().beginAction('th1', 'model')!
      emitChanged({ machineId: ref.endpointId, link: 'reconnecting', sessionIds: [] })
      expect(useRuntimeModelStore.getState().catalogs[catalogKey]).toBeUndefined()
      expect(freshStore.getState().pendingActions.th1).toBeUndefined()
      const releaseNew = freshStore.getState().beginAction('th1', 'submit')!
      releaseOld()
      expect(freshStore.getState().pendingActions.th1.kind).toBe('submit')
      releaseNew()
      emitChanged({ machineId: ref.endpointId, link: 'online', sessionIds: 'all' })
      expect(listSessions).toHaveBeenCalledTimes(2)
      // Late resolution of the stale pre-disconnect request does not re-trigger another list refresh.
      resolveList({
        success: true,
        value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [session] },
      })
      resolveList({
        success: true,
        value: { machineName: 'Mac', chatEnabled: true, link: 'online', sessions: [session] },
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(listSessions).toHaveBeenCalledTimes(2)

      // When already online in deferBackground mode, a same-epoch lag resync (sessionIds: 'all'
      // without refreshFiles) must not re-enter recovering mode or flash restoring spinners.
      emitChanged({
        machineId: ref.endpointId,
        link: 'reconnecting',
        sessionIds: [],
      })
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: 'all',
        deferBackground: true,
      })
      await vi.advanceTimersByTimeAsync(0)
      readSession.mockClear()
      emitChanged({
        machineId: ref.endpointId,
        link: 'online',
        sessionIds: 'all',
        deferBackground: true,
      })
      expect(freshStore.getState().restoring['th1']).not.toBe(true)
      // Uses normal debounced refresh instead of immediate recovering loadSession.
      expect(readSession).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(150)
      expect(readSession).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('prepends older turns from a slower full-history read onto a newer recent refresh and preserves full STALE retries', async () => {
    const resolvers: Array<(value: unknown) => void> = []
    const readSession = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve)
        }),
    )
    vi.stubGlobal('window', {
      cclinkStudio: { codexHostWorkspace: { readSession } },
    })

    const store = useCodexHostSessionStore.getState()
    const full = store.loadSession('th-full')
    const concurrentRecent = store.loadSession('th-full', true)
    expect(readSession).toHaveBeenNthCalledWith(1, { sessionId: 'th-full' })
    expect(readSession).toHaveBeenNthCalledWith(2, { sessionId: 'th-full', recent: true })

    const base = {
      ...view(0),
      epoch: 'e1',
      session: { ...view(0).session, id: 'th-full' },
    }
    // Newer recent-only streaming refresh lands first with fresher tail + historyIncomplete: true.
    resolvers[1]!({
      success: true,
      value: {
        ...base,
        historyIncomplete: true,
        turns: [
          { id: 't2', state: 'completed', items: [{ id: 'u2', kind: 'user', text: 'second' }] },
          { id: 't3', state: 'running', items: [{ id: 'u3', kind: 'user', text: 'streaming' }] },
        ],
      },
    })
    await concurrentRecent
    expect(useCodexHostSessionStore.getState().views['th-full']?.historyIncomplete).toBe(true)

    // Slower full-history read finishes afterwards: prepends t1 without clobbering fresher t3.
    resolvers[0]!({
      success: true,
      value: {
        ...base,
        turns: [
          { id: 't1', state: 'completed', items: [{ id: 'u1', kind: 'user', text: 'older' }] },
          { id: 't2', state: 'completed', items: [{ id: 'u2', kind: 'user', text: 'second' }] },
        ],
      },
    })
    await full
    const merged = useCodexHostSessionStore.getState().views['th-full']
    expect(merged?.historyIncomplete).toBeUndefined()
    expect(merged?.turns.map((turn) => turn.id)).toEqual(['t1', 't2', 't3'])

    // A STALE error during a full-history read retries as a full read, not recent-only.
    readSession.mockClear()
    resolvers.length = 0
    const retryFull = store.loadSession('th-full')
    expect(readSession).toHaveBeenNthCalledWith(1, { sessionId: 'th-full' })
    resolvers[0]!({ success: false, error: { code: 'STALE', message: 'stale' } })
    await vi.waitFor(() => expect(readSession).toHaveBeenCalledTimes(2))
    expect(readSession).toHaveBeenNthCalledWith(2, { sessionId: 'th-full' })
    resolvers[1]!({ success: true, value: base })
    await retryFull
  })
})
