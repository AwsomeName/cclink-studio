import { insertReferenceAt, parseMessageParts } from '@shared/message-parts'
import { rememberTerminalChoice } from '../agent-composer/inline-terminal-grants'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyAgentErrorToStore,
  applyAgentRunStatusToStore,
  applyAgentStreamEventToStore,
} from '../../bootstrap/use-agent-stream-events'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { setWorkspaceStatePath } from '../../utils/workspace-state'
import { createConversationRunController } from './conversation-run-controller'
import { useBoundTab } from './bound-tab-context'
import { useWritingContext } from '../promotion/writing-context'
import { installConversationMessageQueue } from './conversation-message-queue'
import { EDIT_PAUSE, STOP_PAUSE } from './conversation-queue'
import { reviewMaterial } from './remote-review'
import {
  buildAgentConversationWorkspaceSnapshot,
  normalizeConversationSnapshot,
} from './conversation-workspace-state'
import type { AgentSendMessageInput } from '@shared/ipc/agent'
import type { AgentCommandResult } from '@shared/agent-protocol'

const id = 'agent-default'
let dispose: (() => void) | undefined
const settle = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) await Promise.resolve()
}
const conversation = () => useAgentStore.getState().conversations[id]

function harness(targetId = id) {
  const api = {
    saveMessageImages: vi.fn().mockResolvedValue({ success: true, assets: [] }),
    sendMessage: vi.fn(
      async (
        conversationId: string,
        payload: AgentSendMessageInput,
      ): Promise<AgentCommandResult> => ({
        success: true,
        configurationReceipt: {
          conversationId,
          runId: (typeof payload === 'string' ? undefined : payload.runId)!,
          configurationRevision: conversation().configuration.revision,
          configurationFingerprint: 'a'.repeat(64),
          runtimeSessionMode: 'new' as const,
          skills: [],
        },
      }),
    ),
    abort: vi.fn().mockResolvedValue({ accepted: true }),
    supplement: vi.fn().mockResolvedValue({ status: 'received' }),
    compactConversation: vi.fn().mockResolvedValue({ success: true }),
  }
  const createController = (conversationId: string) =>
    createConversationRunController({ conversationId, agentApi: api })
  dispose = installConversationMessageQueue(createController)
  return { api, controller: createController(targetId) }
}

beforeEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
})
afterEach(() => {
  dispose?.()
  dispose = undefined
})

const reading = { conversationId: id, label: '项目甲', materials: 'original reading' }

it('keeps reference labels separate from user text, title and persisted content', async () => {
  const { controller } = harness()
  await controller.send('原文', reading)
  const message = conversation().messages.find((m) => m.role === 'user')
  expect(message).toMatchObject({
    rawText: '原文',
    content: [{ type: 'text', text: '原文' }],
    referenceLabel: reading.label,
  })
  expect(conversation().title).toBe('原文')
  const snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
  expect(JSON.stringify(snapshot)).not.toContain(reading.materials)
  const restored = normalizeConversationSnapshot(snapshot)!.conversations[id]
  expect(restored.messages.find((m) => m.role === 'user')).toMatchObject({
    rawText: '原文',
    referenceLabel: reading.label,
  })
})

it.each(['ipc', 'runtime'])(
  'keeps the accepted reference snapshot when %s failure queues a direct draft',
  async (failure) => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    const page = { ...reading }
    if (failure === 'ipc') {
      api.sendMessage.mockImplementationOnce(async () => {
        store.setInput('下一条', id)
        return { success: false, error: 'offline' }
      })
    } else {
      store.addPendingImages(
        [{ id: 'image', name: 'test.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
        id,
      )
    }
    await controller.send('原文', page)
    page.materials = 'changed'
    if (failure === 'runtime') {
      store.setInput('下一条', id)
      store.cancelStreaming(id, 'error', conversation().activeRunId!)
    }
    expect(conversation().input).toBe('下一条')
    expect(conversation().queuedMessages).toMatchObject([{ content: '原文', reference: reading }])
    expect(conversation().messageQueuePauseReason).toBeTruthy()
  },
)

it('editing a queued row makes a new draft with the visible scope on resubmission', async () => {
  const { controller } = harness()
  const store = useAgentStore.getState()
  const row = store.enqueueMessage('旧问题', id, reading)!
  expect(store.editQueuedMessage(row, id)).toBe(true)
  const next = { ...reading, materials: 'updated' }
  await controller.send('新问题', next)
  expect(conversation().queuedMessages).toMatchObject([{ content: '新问题', reference: next }])
  expect(conversation().messageQueuePauseReason).toBe('已重新加入队列，点击继续队列后发送')
})

it('consumes the composer and projects the local message in the same update before attachment IO', async () => {
  const { controller, api } = harness()
  const store = useAgentStore.getState()
  const image = {
    id: 'photo',
    name: 'photo.png',
    mediaType: 'image/png' as const,
    data: 'AQID',
    size: 3,
  }
  store.setInput('first', id)
  store.addPendingImages([image], id)
  let save!: () => void
  api.saveMessageImages.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        save = () => resolve({ success: true, assets: [] })
      }),
  )
  const frames: { input: string; images: number; messages: string[] }[] = []
  const unsubscribe = useAgentStore.subscribe(({ conversations }) => {
    const current = conversations[id]
    frames.push({
      input: current.input,
      images: current.pendingImages?.length ?? 0,
      messages: current.messages.filter((m) => m.role === 'user').map((m) => m.rawText),
    })
  })
  const pending = controller.send('first')
  unsubscribe()
  expect(frames[0]).toEqual({ input: '', images: 0, messages: ['first'] })
  expect(api.sendMessage).not.toHaveBeenCalled()
  store.setInput('first', id)
  save()
  expect(await pending).toMatchObject({ status: 'accepted' })
  expect(conversation().input).toBe('first')
  expect(conversation().messages.filter((m) => m.role === 'user')).toHaveLength(1)
  expect(api.sendMessage).toHaveBeenCalledWith(id, expect.objectContaining({ images: [image] }))
})

describe('send a selected queue row now', () => {
  async function running() {
    const test = harness()
    const store = useAgentStore.getState()
    await test.controller.send('A')
    const runId = conversation().activeRunId!
    store.applyRuntimeRunStatus({
      conversationId: id,
      runId,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    store.setSupplementSupported(true, id)
    for (const text of ['B', 'C', 'D']) await test.controller.send(text)
    store.setInput('draft', id)
    return { ...test, store, runId, selected: conversation().queuedMessages![1].id }
  }
  const texts = () => conversation().queuedMessages?.map((item) => item.content)
  async function idleSelection(options: { others?: boolean; image?: boolean } = {}) {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    store.setMessageQueuePauseReason('paused', id)
    if (options.others) store.enqueueMessage('A', id)
    if (options.image)
      store.addPendingImages(
        [{ id: 'photo', name: 'photo.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
        id,
      )
    const selected = store.enqueueMessage('B', id)!
    if (options.others) store.enqueueMessage('C', id)
    store.setInput('draft', id)
    const rows = conversation().queuedMessages!
    const receipt = Promise.withResolvers<AgentCommandResult>()
    api.sendMessage.mockReturnValueOnce(receipt.promise)
    const sent = controller.sendQueuedNow(selected, null)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledOnce()
    const runId = conversation().activeRunId!
    const run = { conversationId: id, runId, workspaceKey: null, startedAt: 1, updatedAt: 2 }
    applyAgentRunStatusToStore({ ...run, status: 'running', completedAt: null })
    const output = (eventRun = runId) =>
      applyAgentStreamEventToStore({
        conversationId: id,
        runId: eventRun,
        protocol: 'studio-agent-event-v1',
        event: { type: 'thought-delta', text: '开始检查' },
      })
    const finish = async (success = false) => {
      receipt.resolve(
        success
          ? await api.sendMessage.getMockImplementation()!(...api.sendMessage.mock.calls[0])
          : { success: false, error: 'rejected' },
      )
      return sent
    }
    return { api, controller, store, rows, selected, run, output, finish }
  }

  it('waits through running, setup and stale output, then removes the last row on the first thought', async () => {
    const { run, selected, output, finish } = await idleSelection()
    const event = {
      conversationId: id,
      runId: run.runId,
      protocol: 'studio-agent-event-v1' as const,
    }
    applyAgentStreamEventToStore({ ...event, event: { type: 'session', sessionId: 'session' } })
    applyAgentStreamEventToStore({ ...event, event: { type: 'notice', text: '准备中' } })
    output('previous-run')
    const before = conversation()
    output()
    const after = conversation()
    await finish(true)
    expect(conversation().lastRunConfigurationReceipt?.runId).toBe(run.runId)
    expect(before.queuedMessageDispatchId).toBe(selected)
    expect(before.queuedMessages).toHaveLength(1)
    expect(after).toMatchObject({
      loading: true,
      queuedMessages: [],
      queuedMessageDispatchId: null,
      messageQueuePauseReason: null,
      input: 'draft',
    })
  })

  it('keeps the remaining rows paused and never reports an accepted send as unsent after stop', async () => {
    const { api, controller, run, output, finish } = await idleSelection({ others: true })
    output()
    const accepted = conversation()
    await controller.abort()
    applyAgentRunStatusToStore({ ...run, status: 'cancelled', completedAt: 2 })
    const result = await finish()
    await settle()
    expect(accepted.queuedMessages?.map((row) => row.content)).toEqual(['A', 'C'])
    expect(accepted.messageQueuePauseReason).toBe('paused')
    expect(accepted.queuedMessageDispatchId).toBeNull()
    expect(result.status).toBe('accepted')
    expect(texts()).toEqual(['A', 'C'])
    expect(conversation().input).toBe('draft')
    expect(conversation().messageQueuePauseReason).toBe(STOP_PAUSE)
    expect(api.sendMessage).toHaveBeenCalledOnce()
  })

  it.each([false, true])(
    'does not recover a selected row after a tool event and failure (image: %s)',
    async (image) => {
      const { api, run, finish } = await idleSelection({ others: true, image })
      applyAgentStreamEventToStore({
        ...run,
        protocol: 'studio-agent-event-v1',
        event: { type: 'tool', toolCallId: 'call' },
      })
      applyAgentErrorToStore({ ...run, message: 'backend failed' })
      await finish()
      await settle()
      expect(texts()).toEqual(['A', 'C'])
      expect(conversation().input).toBe('draft')
      expect(conversation().lastRunTerminalReason).toBe('error')
      expect(conversation().messageQueuePauseReason).toBe('paused')
      expect(conversation().queuedMessageDispatchId).toBeNull()
      expect(api.sendMessage).toHaveBeenCalledOnce()
    },
  )

  it.each(['rejected', 'cancelled', 'failed'] as const)(
    'keeps the original row if %s before output',
    async (status) => {
      const { rows, run, finish } = await idleSelection({ others: true, image: true })
      if (status !== 'rejected') applyAgentRunStatusToStore({ ...run, status, completedAt: 2 })
      await finish()
      expect(conversation().queuedMessages).toEqual(rows)
      expect(conversation().messageQueuePauseReason).toBeTruthy()
      expect(conversation().queuedMessageDispatchId).toBeNull()
    },
  )

  it('does not release a later supplement on more output or the original receipt', async () => {
    const { api, controller, store, rows, run, output, finish } = await idleSelection({
      others: true,
    })
    output()
    store.setSupplementSupported(true, id)
    const supplement = Promise.withResolvers<{ status: 'received' }>()
    api.supplement.mockReturnValueOnce(supplement.promise)
    const pending = controller.sendQueuedNow(rows[0].id, run.runId)
    output()
    await finish(true)
    const beforeReceipt = conversation()
    supplement.resolve({ status: 'received' })
    await pending
    expect(beforeReceipt.queuedMessageDispatchId).toBe(rows[0].id)
    expect(beforeReceipt.queuedMessages?.map((item) => item.content)).toEqual(['A', 'C'])
    expect(texts()).toEqual(['C'])
    expect(conversation().messageQueuePauseReason).toBe('paused')
  })

  it.each(['cancelled', 'failed'] as const)(
    'keeps a silent %s turn even if IPC resolves successfully',
    async (status) => {
      const { rows, run, finish } = await idleSelection()
      applyAgentRunStatusToStore({ ...run, status, completedAt: 2 })
      await finish(true)
      expect(conversation().queuedMessages).toEqual(rows)
      expect(conversation().messageQueuePauseReason).toBeTruthy()
    },
  )

  it('does not restore an accepted image when IPC fails first', async () => {
    const { output, finish, run } = await idleSelection({ image: true })
    output()
    expect((await finish()).status).toBe('accepted')
    expect(conversation().runStatus).toBe('failed')
    applyAgentRunStatusToStore({ ...run, status: 'failed', completedAt: 2 })
    expect(texts()).toEqual([])
    expect(conversation().messageQueuePauseReason).toBeNull()
    expect(conversation().input).toBe('draft')
  })

  it('preserves a different edit when Claude starts a reply for the last waiting row', async () => {
    const { store, rows, run, finish } = await idleSelection({ others: true })
    store.setInput('', id)
    store.editQueuedMessage(rows[0].id, id)
    store.removeQueuedMessage(rows[2].id, id)
    applyAgentStreamEventToStore({
      ...run,
      type: 'stream_event',
      event: { type: 'message_start', message: { id: 'reply' } },
    })
    const accepted = conversation()
    await finish(true)
    expect(accepted.queuedMessages).toEqual([])
    expect(accepted.input).toBe('A')
    expect(accepted.messageQueuePauseReason).toBe(EDIT_PAUSE)
  })

  it('keeps the edited draft paused after supplementing with the last remaining row', async () => {
    const { api, controller, store, runId, selected } = await running()
    store.setInput('', id)
    const [first, , last] = conversation().queuedMessages!
    store.removeQueuedMessage(last.id, id)
    expect(store.editQueuedMessage(first.id, id)).toBe(true)
    await controller.sendQueuedNow(selected, runId)
    expect(texts()).toEqual([])
    expect(conversation().input).toBe('B')
    expect(conversation().messageQueuePauseReason).toBe(EDIT_PAUSE)
    store.finishStreamingMessage(id, runId)
    await controller.send('edited B')
    await settle()
    expect(texts()).toEqual(['edited B'])
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
  })
  it('locks just the selected row across the original terminal event and waits for its receipt', async () => {
    const { api, controller, store, runId, selected } = await running()
    let accept!: () => void
    api.supplement.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ status: 'received' })
        }),
    )
    const sent = controller.sendQueuedNow(selected, runId)
    expect(api.supplement).toHaveBeenCalledWith(
      id,
      expect.objectContaining({ runId, content: 'C' }),
    )
    await controller.sendQueuedNow(selected, runId)
    expect(api.supplement).toHaveBeenCalledTimes(1)
    store.removeQueuedMessage(selected, id)
    expect(texts()).toEqual(['B', 'C', 'D'])
    expect(conversation().input).toBe('draft')
    store.finishStreamingMessage(id, runId)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    store.setMessageQueuePauseReason('paused', id)
    accept()
    await sent
    expect(texts()).toEqual(['B', 'D'])
    expect(conversation().messageQueuePauseReason).toBe('paused')
    expect(conversation().input).toBe('draft')
    expect(conversation().queuedMessageDispatchId).toBeNull()
  })
  it('never strips queued attachments or borrows images from a later draft', async () => {
    const { api, controller, store, runId, selected } = await running()
    const image = {
      id: 'img',
      name: 'a.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    store.addPendingImages([image], id)
    await controller.send('image')
    const imageId = conversation().queuedMessages!.at(-1)!.id
    await expect(controller.sendQueuedNow(imageId, runId)).resolves.toMatchObject({
      status: 'failed',
    })
    expect(api.supplement).not.toHaveBeenCalled()
    store.addPendingImages([{ ...image, id: 'new' }], id)
    await controller.sendQueuedNow(selected, runId)
    expect(api.supplement).toHaveBeenCalledTimes(1)
    expect(conversation().pendingImages?.[0].id).toBe('new')
    expect(conversation().queuedMessages!.at(-1)!.pendingImages).toEqual([image])
  })
  it('keeps a confirmed stream receipt if the later IPC result is ambiguous', async () => {
    const { api, controller, store, runId, selected } = await running()
    api.supplement.mockImplementationOnce(async () => {
      store.finishSupplement(conversation().messages.at(-1)!.id, { status: 'received' }, id)
      throw new Error('lost reply')
    })
    await expect(controller.sendQueuedNow(selected, runId)).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(texts()).toEqual(['B', 'D'])
    expect(conversation().messageQueuePauseReason).toBeFalsy()
    store.finishStreamingMessage(id, runId)
    await settle()
    expect(api.sendMessage).toHaveBeenLastCalledWith(id, expect.objectContaining({ message: 'B' }))
    store.finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenLastCalledWith(id, expect.objectContaining({ message: 'D' }))
    expect(api.sendMessage).toHaveBeenCalledTimes(3)
  })
  it('keeps an unconfirmed row paused and reconciles a late receipt exactly once', async () => {
    const { api, controller, store, runId, selected } = await running()
    api.supplement.mockResolvedValueOnce({ status: 'unknown', error: '未确认' })
    await controller.sendQueuedNow(selected, runId)
    expect(texts()).toEqual(['B', 'C', 'D'])
    expect(conversation().messageQueuePauseReason).toContain('未确认')
    const messageId = conversation().messages.at(-1)!.id
    store.finishSupplement(messageId, { status: 'received' }, id)
    store.finishSupplement(messageId, { status: 'received' }, id)
    expect(texts()).toEqual(['B', 'D'])
    expect(conversation().input).toBe('draft')
  })
  it('does not stop a task or redirect a stale click into a new turn', async () => {
    const { api, controller, store, runId, selected } = await running()
    store.setSupplementSupported(false, id, true)
    await controller.sendQueuedNow(selected, runId)
    expect(api.abort).not.toHaveBeenCalled()
    expect(api.supplement).not.toHaveBeenCalled()
    store.setMessageQueuePauseReason('paused', id)
    store.finishStreamingMessage(id, runId)
    await controller.sendQueuedNow(selected, runId)
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    await controller.sendQueuedNow(selected, null)
    expect(api.sendMessage).toHaveBeenLastCalledWith(id, expect.objectContaining({ message: 'C' }))
    expect(texts()).toEqual(['B', 'D'])
    expect(conversation().messageQueuePauseReason).toBe('paused')
    expect(conversation().input).toBe('draft')
  })
  it('retains the selected row on rejection and clears the pause after sending the last row', async () => {
    const { api, controller, store, runId, selected } = await running()
    store.setMessageQueuePauseReason('paused', id)
    store.finishStreamingMessage(id, runId)
    api.sendMessage.mockResolvedValueOnce({ success: false, error: 'rejected' })
    await controller.sendQueuedNow(selected, null)
    expect(texts()).toEqual(['B', 'C', 'D'])
    expect(conversation().messageQueuePauseReason).toBe('rejected')
    for (const item of conversation().queuedMessages!)
      if (item.id !== selected) store.removeQueuedMessage(item.id, id)
    await controller.sendQueuedNow(selected, null)
    expect(texts()).toEqual([])
    expect(conversation().messageQueuePauseReason).toBeNull()
    expect(conversation().input).toBe('draft')
  })
})

describe('browser targets during pending sends', () => {
  function mount(tabId: string) {
    useAgentStore.getState().addMountedResource(
      {
        id: tabId,
        kind: 'browser',
        label: tabId,
        ref: { type: 'browser', tabId },
      },
      id,
    )
  }
  const image = { id: 'img', name: 'a.png', mediaType: 'image/png' as const, data: 'AQID', size: 3 }
  beforeEach(() => {
    useTabStore.setState({
      tabs: ['a', 'b'].map((id) => ({ id, type: 'browser', title: id, icon: 'B' })),
    })
  })
  afterEach(() => {
    useTabStore.setState(useTabStore.getInitialState(), true)
    setWorkspaceStatePath(null)
  })

  it.each([false, true])(
    'requires editing a queued message after target loss (other page: %s)',
    async (other) => {
      const { controller, api } = harness()
      await controller.send('上一轮')
      if (other) mount('a')
      mount('b')
      await controller.send('查看指定页')
      useTabStore.getState().closeTab('b')
      useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
      await settle()
      expect(conversation().messageQueuePauseReason).toContain('目标网页已关闭')
      const queued = conversation().queuedMessages![0]
      expect(queued.browserTargetLost).toBe(true)
      expect(queued.mountedResources.map((r) => r.ref.tabId)).toEqual(other ? ['a'] : [])
      if (other) {
        const saved = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
        useAgentStore.setState(normalizeConversationSnapshot(saved)!)
      }
      useAgentStore.getState().setMessageQueuePauseReason(null, id)
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(1)
      expect(conversation().messageQueuePauseReason).toContain('目标网页已关闭')
      expect(useAgentStore.getState().editQueuedMessage(queued.id, id)).toBe(true)
      expect(conversation().input).toBe('查看指定页')
    },
  )

  it('still sends to b when only a background reference closed', async () => {
    const { controller, api } = harness()
    await controller.send('上一轮')
    mount('a')
    mount('b')
    await controller.send('查看指定页')
    useTabStore.getState().closeTab('a')
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({ resources: [expect.objectContaining({ id: 'b' })] }),
    )
  })

  it.each([false, true])(
    'does not retarget an image while saving (switch: %s)',
    async (switchWorkspace) => {
      const { controller, api } = harness()
      mount('a')
      mount('b')
      useAgentStore.getState().addPendingImages([image], id)
      api.saveMessageImages.mockImplementationOnce(async () => {
        useTabStore.getState().closeTab('b')
        if (switchWorkspace)
          useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
        return { success: true, assets: [] }
      })
      await expect(controller.send('检查网页')).resolves.toMatchObject({ status: 'failed' })
      expect(api.sendMessage).not.toHaveBeenCalled()
      expect(conversation().mountedResources.map((r) => r.ref.tabId)).toEqual(['a'])
      expect(conversation().input).toBe('检查网页')
      expect(conversation().pendingImages).toEqual([image])
      expect(conversation().queuedMessages ?? []).toEqual([])
      expect(conversation().messageQueuePauseReason).toBeNull()
      if (switchWorkspace) useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'global' })
      useTabStore.getState().closeTab('a')
      await expect(controller.send('打开新网页')).resolves.toMatchObject({ status: 'accepted' })
      expect(api.sendMessage).toHaveBeenCalledWith(id, expect.objectContaining({ resources: [] }))
    },
  )

  function failRuntime() {
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId: conversation().activeRunId!,
      status: 'failed',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
    })
  }

  it('preserves a manual queue pause when the running task later fails', async () => {
    const { controller, api } = harness()
    await controller.send('first')
    await controller.send('second')
    useAgentStore.getState().setMessageQueuePauseReason('manual', id)
    failRuntime()
    await settle()
    expect(conversation().messageQueuePauseReason).toBe('manual')
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
  })

  it.each(['empty', 'new draft', 'deleted', 'accepted'] as const)(
    'recovers the original queue item once when runtime failure precedes IPC (%s)',
    async (mode) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      await controller.send('上一轮')
      mount('a')
      mount('b')
      store.addPendingImages([image], id)
      await controller.send('检查图片')
      const original = conversation().queuedMessages![0]
      if (mode === 'new draft') store.setInput('稍后发送', id)
      const accept = api.sendMessage.getMockImplementation()!
      api.sendMessage.mockImplementationOnce(async (...args) => {
        useTabStore.getState().closeTab('b')
        failRuntime()
        if (mode === 'deleted') store.removeQueuedMessage(original.id, id)
        if (mode === 'accepted') return accept(...args)
        return { success: false, error: '启动失败' }
      })
      store.finishStreamingMessage(id, conversation().activeRunId!)
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(2)
      expect(conversation().input).toBe(mode === 'new draft' ? '稍后发送' : '')
      expect(conversation().pendingImages).toEqual([])
      if (mode === 'deleted') {
        expect(conversation().queuedMessages).toEqual([])
        expect(conversation().messageQueuePauseReason).toBeNull()
        return
      }
      expect(conversation().queuedMessages).toMatchObject([
        { ...original, browserTargetLost: true, mountedResources: [{ id: 'a' }] },
      ])
      expect(conversation().messageQueuePauseReason).toBeTruthy()
      store.setMessageQueuePauseReason(null, id)
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(2)
      expect(conversation().messageQueuePauseReason).toContain('目标网页已关闭')
    },
  )

  it.each(['switch', 'late failure', 'early failure', 'rejected'] as const)(
    'allows an explicit new page after an image failure with no waiting messages (%s)',
    async (mode) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      mount('b')
      store.addPendingImages([image], id)
      if (mode === 'switch') {
        api.saveMessageImages.mockImplementationOnce(async () => {
          useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
          return { success: true, assets: [] }
        })
      } else if (mode === 'early failure' || mode === 'rejected') {
        const accept = api.sendMessage.getMockImplementation()!
        api.sendMessage.mockImplementationOnce(async (...args) => {
          useTabStore.getState().closeTab('b')
          failRuntime()
          if (mode === 'rejected') throw new Error('发送失败')
          return accept(...args)
        })
      }
      const result = await controller.send('检查图片')
      expect(result.status).toBe(mode === 'late failure' ? 'accepted' : 'failed')
      if (mode === 'switch') {
        expect(api.sendMessage).not.toHaveBeenCalled()
        useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'global' })
      }
      useTabStore.getState().closeTab('b')
      if (mode === 'late failure') failRuntime()
      expect(conversation().input).toBe('检查图片')
      expect(conversation().pendingImages).toEqual([image])
      expect(conversation().queuedMessages ?? []).toEqual([])
      expect(conversation().messageQueuePauseReason).toBeNull()
      store.removePendingImage(image.id, id)
      await expect(controller.send('打开新网页')).resolves.toMatchObject({ status: 'accepted' })
      expect(api.sendMessage).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({ resources: [] }),
      )
    },
  )

  it('keeps the original row ahead of later work when IPC rejects before the runtime failure', async () => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    await controller.send('上一轮')
    mount('b')
    store.addPendingImages([image], id)
    await controller.send('检查图片')
    await controller.send('后续请求')
    const [first, later] = conversation().queuedMessages!
    let failedRunId = ''
    api.sendMessage.mockImplementationOnce(async () => {
      failedRunId = conversation().activeRunId!
      useTabStore.getState().closeTab('b')
      return { success: false, error: '拒绝接收' }
    })
    store.finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    store.cancelStreaming(id, 'error', failedRunId)
    await settle()
    expect(conversation().queuedMessages).toMatchObject([
      { id: first.id, browserTargetLost: true, pendingImages: [image], mountedResources: [] },
      { id: later.id, browserTargetLost: true, pendingImages: [], mountedResources: [] },
    ])
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    expect(conversation().pendingImages).toEqual([])
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('keeps a manual pause and newer input when an image fails after closing the page', async () => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    mount('b')
    store.addPendingImages([image], id)
    await controller.send('检查图片')
    useTabStore.getState().closeTab('b')
    await controller.send('后续请求')
    store.setMessageQueuePauseReason('用户暂停', id)
    store.setInput('新草稿', id)
    failRuntime()
    await settle()
    expect(conversation().input).toBe('新草稿')
    expect(conversation().queuedMessages).toMatchObject([
      {
        content: '检查图片',
        browserTargetLost: true,
        pendingImages: [image],
        mountedResources: [],
      },
      { content: '后续请求', pendingImages: [] },
    ])
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('keeps one paused queued image after the target closes during dispatch', async () => {
    const { controller, api } = harness()
    await controller.send('上一轮')
    mount('a')
    mount('b')
    useAgentStore.getState().addPendingImages([image], id)
    await controller.send('检查图片')
    api.saveMessageImages.mockImplementationOnce(async () => {
      useTabStore.getState().closeTab('b')
      useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'local', path: '/other' })
      return { success: true, assets: [] }
    })
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(conversation().queuedMessages).toMatchObject([
      {
        content: '检查图片',
        browserTargetLost: true,
        pendingImages: [image],
        mountedResources: [{ id: 'a' }],
      },
    ])
    expect(conversation().pendingImages).toEqual([])
    useWorkspaceStore.getState().commitActiveWorkspace({ kind: 'global' })
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().messageQueuePauseReason).toContain('目标网页已关闭')
  })
})

describe('message-only local files', () => {
  const file = {
    id: 'file:/tmp/note.pdf',
    label: 'note.pdf',
    kind: 'file' as const,
    ref: { type: 'file' as const, path: '/tmp/note.pdf' },
  }
  const attachment = { ...file, messageOnly: true as const }
  const resolveLocalFile = vi.fn()
  beforeEach(() => {
    resolveLocalFile.mockReset().mockResolvedValue({ path: file.ref.path })
    vi.stubGlobal('window', { cclinkStudio: { fs: { resolveLocalFile } } })
  })
  afterEach(() => vi.unstubAllGlobals())
  it.each([true, false])(
    'sends file-only messages exactly once and preserves pinned resources (busy %s)',
    async (busy) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      if (busy) await controller.send('上一轮')
      const pinned = { ...file, id: 'file:/tmp/pin', ref: { ...file.ref, path: '/tmp/pin' } }
      store.addMountedResource(pinned, id)
      store.addMountedResource(attachment, id)
      expect((await controller.send('')).status).toBe(busy ? 'queued' : 'accepted')
      expect(conversation().mountedResources).toEqual([pinned])
      if (busy) {
        store.finishStreamingMessage(id, conversation().activeRunId!)
        await settle()
      }
      expect(api.sendMessage).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({ resources: [pinned, file], message: '请查看我发送的文件。' }),
      )
      expect(
        conversation()
          .messages.filter((m) => m.role === 'user')
          .at(-1)?.resources,
      ).toEqual([attachment])
      store.finishStreamingMessage(id, conversation().activeRunId!)
      await controller.send('新一轮')
      expect(api.sendMessage).toHaveBeenLastCalledWith(
        id,
        expect.objectContaining({ resources: [pinned] }),
      )
    },
  )
  it('restores a missing original without submitting it', async () => {
    const { controller, api } = harness()
    resolveLocalFile.mockRejectedValueOnce(Error('missing'))
    useAgentStore.getState().addMountedResource(attachment, id)
    expect(await controller.send('请核对')).toMatchObject({ status: 'failed' })
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(conversation().mountedResources).toEqual([attachment])
    expect(conversation().input).toBe('请核对')
    expect(conversation().messages.filter((m) => m.role === 'user')).toEqual([])
  })
  it('keeps a cancelled mixed draft out of saved history and subsequent handoff material', async () => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    const title = conversation().title
    const image = {
      id: 'cancelled',
      name: 'pic.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    store.addMountedResource(attachment, id)
    store.addPendingImages([image], id)
    let release!: () => void
    resolveLocalFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ path: file.ref.path })
        }),
    )
    const sending = controller.send('未发送的内容')
    store.addSystemMessage('保留这条提示', id)
    await controller.abort()
    await sending
    release()
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(conversation().pendingImages).toEqual([image])
    expect(conversation().title).toBe(title)
    expect(conversation().messages.at(-1)?.rawText).toBe('保留这条提示')
    store.removeMountedResource(attachment.id, id)
    store.removePendingImage(image.id, id)
    store.setInput('新请求', id)
    expect(reviewMaterial(conversation())).not.toContain('未发送的内容')
    const snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
    expect(JSON.stringify(snapshot.conversations[id].messages)).not.toContain('未发送的内容')
  })
  it('restores the exact input and keeps only the retried message when the old file check finishes late', async () => {
    const { controller, api } = harness()
    useAgentStore.getState().addMountedResource(attachment, id)
    let release!: () => void
    resolveLocalFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ path: file.ref.path })
        }),
    )
    const first = controller.send('')
    await controller.abort()
    await first
    expect(conversation().input).toBe('')
    expect(conversation().mountedResources).toEqual([attachment])
    const retry = controller.send('')
    release()
    expect((await retry).status).toBe('accepted')
    expect(api.sendMessage).toHaveBeenCalledOnce()
    expect(conversation().messages.filter((m) => m.role === 'user')).toHaveLength(1)
  })
  it('retracts only the in-flight row and keeps newer edits when earlier text is identical', async () => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    store.addUserMessage('同样的内容', id)
    const original = conversation().messages.at(-1)!
    store.addMountedResource(attachment, id)
    let release!: () => void
    resolveLocalFile.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ path: file.ref.path })
        }),
    )
    const first = controller.send('同样的内容')
    store.renameConversation(id, '新的会话名')
    store.setInput('保留新草稿', id)
    await controller.abort()
    await first
    release()
    expect(conversation().messages.filter((m) => m.role === 'user')).toEqual([original])
    expect(conversation().title).toBe('新的会话名')
    expect(conversation().input).toBe('保留新草稿')
    expect(conversation().queuedMessages).toMatchObject([
      { content: '同样的内容', mountedResources: [attachment] },
    ])
    expect(api.sendMessage).not.toHaveBeenCalled()
  })
  it('restores a file-only message on a later runtime rejection', async () => {
    const { controller } = harness()
    const store = useAgentStore.getState()
    store.addMountedResource(attachment, id)
    await controller.send('请核对')
    store.cancelStreaming(id, 'error', conversation().activeRunId!)
    expect(conversation().mountedResources).toEqual([attachment])
  })
  it.each(['direct', 'selected'] as const)(
    'keeps a failed %s file message when a successful receipt arrives after failure',
    async (mode) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      if (mode === 'selected') await controller.send('上一轮')
      store.addMountedResource(attachment, id)
      if (mode === 'selected') {
        await controller.send('核对附件')
        store.setMessageQueuePauseReason('暂停', id)
        store.finishStreamingMessage(id, conversation().activeRunId!)
      }
      const row = conversation().queuedMessages?.[0]
      const accept = api.sendMessage.getMockImplementation()!
      api.sendMessage.mockImplementationOnce(async (...args) => {
        store.applyRuntimeRunStatus({
          conversationId: id,
          runId: conversation().activeRunId!,
          status: 'failed',
          workspaceKey: null,
          startedAt: 1,
          updatedAt: 2,
          completedAt: 2,
        })
        return accept(...args)
      })
      const result = row
        ? await controller.sendQueuedNow(row.id, null)
        : await controller.send('核对附件')
      if (row) {
        expect(conversation().queuedMessages).toEqual([row])
        expect(conversation().messageQueuePauseReason).toBeTruthy()
        expect((await controller.sendQueuedNow(row.id, null)).status).toBe('accepted')
        expect(conversation().queuedMessages).toEqual([])
      } else {
        expect(conversation().mountedResources).toEqual([attachment])
        expect(conversation().input).toBe('核对附件')
      }
      expect(result.status).toBe('failed')
    },
  )
  it.each(['direct', 'selected', 'auto'] as const)(
    'stops the %s file check locally and keeps its draft despite a delayed result',
    async (mode) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      let finish!: () => void
      resolveLocalFile.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () => resolve({ path: file.ref.path })
          }),
      )
      if (mode !== 'direct') await controller.send('上一轮')
      store.addMountedResource(attachment, id)
      if (mode !== 'direct') {
        await controller.send('核对附件')
        if (mode === 'selected') store.setMessageQueuePauseReason('暂停', id)
        store.finishStreamingMessage(id, conversation().activeRunId!)
      }
      api.sendMessage.mockClear()
      const row = conversation().queuedMessages?.[0]
      const sending =
        mode === 'direct'
          ? controller.send('核对附件')
          : mode === 'selected'
            ? controller.sendQueuedNow(row!.id, null)
            : undefined
      await settle()
      expect(resolveLocalFile).toHaveBeenCalledOnce()
      const otherView = createConversationRunController({ conversationId: id, agentApi: api })
      const stop = await otherView.abort()
      await settle()
      const stopped = conversation().runStatus
      finish()
      if (sending) await sending
      await settle()
      expect(api.sendMessage).not.toHaveBeenCalled()
      expect(api.abort).not.toHaveBeenCalled()
      expect(stop.status).toBe('accepted')
      expect(stopped).toBe('cancelled')
      expect(
        conversation()
          .messages.filter((m) => m.role === 'user')
          .map((m) => m.rawText),
      ).toEqual(row ? ['上一轮'] : [])
      if (row) {
        expect(conversation().queuedMessages).toEqual([row])
        expect(conversation().messageQueuePauseReason).toBeTruthy()
      } else {
        expect(conversation().input).toBe('核对附件')
        expect(conversation().mountedResources).toEqual([attachment])
      }
    },
  )
  it('pauses newer messages behind a cancelled mixed attachment and ignores late image saves', async () => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    const image = {
      id: 'mixed',
      name: 'mixed.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    let finish!: () => void
    api.saveMessageImages.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: true, assets: [] })
        }),
    )
    store.addMountedResource(attachment, id)
    store.addPendingImages([image], id)
    const sending = controller.send('核对附件')
    await settle()
    expect(api.saveMessageImages).toHaveBeenCalledOnce()
    expect((await controller.send('稍后处理')).status).toBe('queued')
    await controller.abort()
    await settle()
    expect(conversation().messageQueuePauseReason).toBe(STOP_PAUSE)
    expect(conversation().queuedMessages).toMatchObject([
      { content: '核对附件', mountedResources: [attachment], pendingImages: [image] },
      { content: '稍后处理', mountedResources: [], pendingImages: [] },
    ])
    finish()
    await sending
    await settle()
    expect(api.sendMessage).not.toHaveBeenCalled()
    expect(api.abort).not.toHaveBeenCalled()
    expect(conversation().queuedMessages).toHaveLength(2)
    expect(conversation().messages.filter((m) => m.role === 'user')).toHaveLength(0)
  })
  it('hands cancellation to main as soon as the file message has been dispatched', async () => {
    const { controller, api } = harness()
    const accept = api.sendMessage.getMockImplementation()!
    let finish!: () => void
    api.sendMessage.mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          finish = () => resolve(accept(...args))
        }),
    )
    useAgentStore.getState().addMountedResource(attachment, id)
    const sending = controller.send('已送出')
    await settle()
    expect(api.sendMessage).toHaveBeenCalledOnce()
    const runId = conversation().activeRunId
    await controller.abort()
    expect(api.abort).toHaveBeenCalledWith(id, runId)
    expect(conversation().mountedResources).toEqual([])
    finish()
    await sending
  })
})

describe('conversation message queue', () => {
  it.each([false, true])('sends a selection once without typed text (queued: %s)', async (busy) => {
    const { api, controller } = harness()
    if (busy) await controller.send('上一轮')
    const selection = {
      id: 'range-1',
      kind: 'file-range' as const,
      label: 'notes.md:L247-L257',
      ref: {
        type: 'file-range' as const,
        startLine: 247,
        endLine: 257,
        selectedText: '选中的段落',
        sourceSnapshot: '**选中的段落**',
      },
    }
    useAgentStore.getState().addMountedResource(selection, id)
    await expect(controller.send(busy ? ' \n ' : '')).resolves.toMatchObject({
      status: busy ? 'queued' : 'accepted',
    })
    expect(conversation().mountedResources).toEqual([])
    if (busy) {
      useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
      await settle()
    }
    expect(api.sendMessage).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({
        message: '请结合当前对话查看我选中的文本。',
        resources: [selection],
      }),
    )
    await expect(controller.send('')).resolves.toEqual({ status: 'ignored', reason: 'empty' })
    expect(conversation().queuedMessages ?? []).toEqual([])
  })

  it('keeps a failed direct send ahead of later messages even with a blank composer', async () => {
    const { api, controller } = harness()
    api.sendMessage.mockResolvedValueOnce({ success: false, error: 'offline' })
    const sending = controller.send('first')
    await controller.send('second')
    await sending
    await settle()
    expect(conversation().queuedMessages?.map((m) => m.content)).toEqual(['first', 'second'])
    expect(conversation().input).toBe('')
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    await settle()
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: 'first' })
  })

  it.each(['rejected', 'exception'])(
    'ignores a late %s receipt after confirmed completion',
    async (kind) => {
      const { api, controller } = harness()
      if (kind === 'exception') api.sendMessage.mockRejectedValueOnce(new Error('late'))
      else api.sendMessage.mockResolvedValueOnce({ success: false, error: 'late' })
      const sending = controller.send('first')
      const run = conversation().activeRunId!
      useAgentStore.getState().finishStreamingMessage(id, run)
      const completed = conversation().messages
      useAgentStore.getState().setInput('later', id)
      await expect(sending).resolves.toMatchObject({ status: 'accepted', runId: run })
      expect(conversation()).toMatchObject({
        runStatus: 'completed',
        input: 'later',
        backendState: 'connected',
      })
      expect(conversation().queuedMessages ?? []).toEqual([])
      expect(conversation().messages).toEqual(completed)
    },
  )

  it('does not let an old failure cancel a newer runtime run', async () => {
    const { api, controller } = harness()
    api.sendMessage.mockResolvedValueOnce({ success: false, error: 'late' })
    const sending = controller.send('first')
    const next = useAgentStore.getState().beginRun(id)
    await sending
    expect(conversation()).toMatchObject({
      activeRunId: next,
      runStatus: 'starting',
      input: '',
      loading: true,
    })
  })

  it('retries a rejected text draft immediately without requiring an empty queue to resume', async () => {
    const { api, controller } = harness()
    api.sendMessage.mockResolvedValueOnce({ success: false, error: 'busy' })
    await expect(controller.send('retry me')).resolves.toMatchObject({ status: 'failed' })
    expect(conversation().input).toBe('retry me')
    await expect(controller.send(conversation().input)).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    expect(conversation().queuedMessages ?? []).toEqual([])
  })

  it('sends the preserved draft immediately after switching away from a failed launch', async () => {
    const { api, controller } = harness()
    useAgentStore.getState().setRuntimeBinding({ kind: 'claude-code' }, id)
    api.sendMessage.mockRejectedValueOnce(new Error('Claude Code requires a Studio API Key'))
    await expect(controller.send('preserve this request')).resolves.toMatchObject({
      status: 'failed',
    })
    expect(conversation().input).toBe('preserve this request')
    expect(conversation().messageQueuePauseReason).toBeFalsy()
    expect(conversation().queuedMessages ?? []).toEqual([])

    expect(useAgentStore.getState().setRuntimeBinding({ kind: 'codex' }, id)).toBe(true)
    expect(conversation().messageQueuePauseReason).toBeNull()
    expect(conversation().input).toBe('preserve this request')
    await expect(controller.send(conversation().input)).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ runtimeBinding: { kind: 'codex' } })
    expect(conversation().queuedMessages ?? []).toEqual([])
  })

  it('keeps existing queued messages paused with their original runtime after switching a failed launch', async () => {
    const { api, controller } = harness()
    useAgentStore.getState().setRuntimeBinding({ kind: 'claude-code' }, id)
    let reject!: (error: Error) => void
    api.sendMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail
        }),
    )
    const sending = controller.send('first request')
    await settle()
    await expect(controller.send('queued request')).resolves.toMatchObject({ status: 'queued' })
    const original = conversation().queuedMessages![0]
    reject(new Error('Claude Code requires a Studio API Key'))
    await expect(sending).resolves.toMatchObject({ status: 'failed' })

    expect(useAgentStore.getState().setRuntimeBinding({ kind: 'codex' }, id)).toBe(true)
    await settle()
    expect(conversation().queuedMessages).toEqual([
      expect.objectContaining({ content: 'first request', contextKey: original.contextKey }),
      original,
    ])
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('keeps supplement receipts on their Run without clearing a later draft or changing the queue', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    const runId = conversation().activeRunId!
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    useAgentStore.getState().setSupplementSupported(true, id)
    await controller.send('B')
    useAgentStore.getState().setInput('correction', id)
    let receive!: (value: { status: string }) => void
    api.supplement.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          receive = resolve
        }),
    )
    const sending = controller.supplement('correction')
    expect(conversation().messages.at(-1)?.supplement).toMatchObject({ runId, status: 'pending' })
    const restored = normalizeConversationSnapshot(
      buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null),
    )!
    expect(restored.conversations[id].messages.at(-1)?.supplement?.status).toBe('unknown')
    useAgentStore.getState().setInput('later draft', id)
    await expect(controller.supplement('later draft')).resolves.toMatchObject({ status: 'failed' })
    receive({ status: 'received' })
    await expect(sending).resolves.toMatchObject({ status: 'accepted', runId })
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(api.supplement).toHaveBeenCalledTimes(1)
    expect(conversation().input).toBe('later draft')
    expect(conversation().queuedMessages?.map((item) => item.content)).toEqual(['B'])
    expect(conversation().messages.at(-1)?.supplement?.status).toBe('received')
  })

  it('retains an ambiguous supplement in history and refuses automatic or incompatible follow-up input', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    const runId = conversation().activeRunId!
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    useAgentStore.getState().setSupplementSupported(true, id)
    useAgentStore.getState().setInput('correction', id)
    useAgentStore
      .getState()
      .addPendingImages(
        [{ id: 'img', name: 'image.png', mediaType: 'image/png', size: 3, data: 'AQID' }],
        id,
      )
    await expect(controller.supplement('correction')).resolves.toMatchObject({ status: 'failed' })
    expect(api.supplement).not.toHaveBeenCalled()
    useAgentStore.getState().removePendingImage('img', id)
    api.supplement.mockRejectedValueOnce(new Error('transport lost'))
    await expect(controller.supplement('correction')).resolves.toMatchObject({ status: 'failed' })
    expect(conversation().messages.at(-1)).toMatchObject({
      rawText: 'correction',
      supplement: { status: 'unknown' },
    })
    useAgentStore.getState().setInput('retry', id)
    await expect(controller.supplement('retry')).resolves.toMatchObject({ status: 'failed' })
    expect(api.supplement).toHaveBeenCalledTimes(1)
    expect(conversation().input).toBe('retry')
  })

  it('does not mistake a later draft resource for the active queued Run context', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    await controller.send('B')
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...conversation(),
          mountedResources: [
            {
              id: 'new-file',
              kind: 'file',
              label: 'later.txt',
              ref: { type: 'file', path: '/later.txt' },
            },
          ],
        },
      },
    }))
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    const runId = conversation().activeRunId!
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    useAgentStore.getState().setSupplementSupported(true, id)
    useAgentStore.getState().setInput('correction', id)
    await expect(controller.supplement('correction')).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('上下文已变化'),
    })
    expect(api.supplement).not.toHaveBeenCalled()
    expect(conversation().input).toBe('correction')
  })

  it('can interrupt an active Codex run while sendMessage still owns its IPC guard', async () => {
    const { api, controller } = harness()
    let release!: () => void
    const original = api.sendMessage.getMockImplementation()!
    api.sendMessage.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return original(...args)
    })
    const sending = controller.send('A')
    await settle()
    const runId = conversation().activeRunId!
    const running = {
      conversationId: id,
      runId,
      status: 'running' as const,
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    }
    useAgentStore.getState().applyRuntimeRunStatus(running)
    await controller.send('B')
    const result = await controller.stopAndSend('D')
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    expect(conversation().queuedMessages?.[0]?.afterCancellation?.phase).toBe('waiting')
    useAgentStore
      .getState()
      .applyRuntimeRunStatus({ ...running, status: 'cancelled', completedAt: 2 })
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    release()
    await sending
    await settle()
    expect(result.status).toBe('queued')
    expect(api.abort).toHaveBeenCalledWith(id, runId)
    expect(api.sendMessage.mock.calls[1]?.[1]).toMatchObject({ message: 'D' })
    expect(conversation().queuedMessages?.map((m) => m.content)).toEqual(['B'])
    expect(conversation().messageQueuePauseReason).toBeTruthy()
  })

  it('starts a replacement only after exact cancellation and leaves the original queue paused', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    useAgentStore.getState().setBackendState('connected', id)
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId: conversation().activeRunId!,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    const runId = conversation().activeRunId!
    await controller.send('B')
    await controller.send('C')
    useAgentStore.getState().setInput('D', id)
    await controller.stopAndSend('D')
    useAgentStore.getState().setInput('later draft', id)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().queuedMessages?.map((item) => item.content)).toEqual(['D', 'B', 'C'])
    const terminal = {
      conversationId: id,
      runId,
      status: 'cancelled' as const,
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
    }
    useAgentStore.getState().applyRuntimeRunStatus({ ...terminal, runId: 'different-run' })
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    useAgentStore.getState().applyRuntimeRunStatus(terminal)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: 'D' })
    expect(conversation().queuedMessages?.map((item) => item.content)).toEqual(['B', 'C'])
    expect(conversation().input).toBe('later draft')
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    useAgentStore.getState().applyRuntimeRunStatus(terminal)
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    await settle()
    expect(api.sendMessage.mock.calls[2][1]).toMatchObject({ message: 'B' })
  })

  it('preserves a rejected replacement and never auto-resumes it after a late terminal', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    useAgentStore.getState().setBackendState('connected', id)
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId: conversation().activeRunId!,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    const runId = conversation().activeRunId!
    api.abort.mockResolvedValueOnce({ accepted: false })
    await expect(controller.stopAndSend('D')).resolves.toMatchObject({ status: 'failed' })
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId,
      status: 'cancelled',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 2,
      completedAt: 2,
    })
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().queuedMessages?.[0].content).toBe('D')
    expect(conversation().queuedMessages?.[0].afterCancellation?.phase).toBe('paused')
    const restored = normalizeConversationSnapshot(
      buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null),
    )!
    expect(restored.conversations[id].queuedMessages?.[0].afterCancellation).toBeUndefined()
    expect(restored.conversations[id].messageQueuePauseReason).toContain('已恢复')
  })

  it('rejects duplicate replacement clicks and keeps later queued messages isolated', async () => {
    const { api, controller } = harness()
    await controller.send('A')
    useAgentStore.getState().setBackendState('connected', id)
    useAgentStore.getState().applyRuntimeRunStatus({
      conversationId: id,
      runId: conversation().activeRunId!,
      status: 'running',
      workspaceKey: null,
      startedAt: 1,
      updatedAt: 1,
      completedAt: null,
    })
    await controller.stopAndSend('D')
    await expect(controller.stopAndSend('D')).resolves.toMatchObject({ status: 'failed' })
    await controller.send('later')
    expect(conversation().queuedMessages?.map((item) => item.content)).toEqual(['D', 'later'])
    expect(api.abort).toHaveBeenCalledTimes(1)
  })

  it.each(['archive', 'workspace', 'timeout', 'manual pause', 'editing another item'])(
    'never auto-starts a replacement after %s invalidates it',
    async (reason) => {
      const { api, controller } = harness()
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/original' } })
      useAgentStore.setState((state) => ({
        conversations: {
          ...state.conversations,
          [id]: {
            ...conversation(),
            runtime: {
              ...conversation().runtime,
              workspaceRef: { kind: 'local', path: '/original' },
            },
          },
        },
      }))
      await controller.send('A')
      const runId = conversation().activeRunId!
      const record = {
        conversationId: id,
        runId,
        status: 'running' as const,
        workspaceKey: '/original',
        startedAt: 1,
        updatedAt: 1,
        completedAt: null,
      }
      useAgentStore.getState().applyRuntimeRunStatus(record)
      if (reason === 'editing another item') await controller.send('B')
      await controller.stopAndSend('D')
      if (reason === 'editing another item') {
        const other = conversation().queuedMessages![1]
        expect(useAgentStore.getState().editQueuedMessage(other.id, id)).toBe(true)
        expect(conversation().input).toBe('B')
      }
      if (reason === 'archive') {
        await expect(useAgentStore.getState().archiveConversation(id)).rejects.toThrow('运行中')
        useAgentStore.getState().setMessageQueuePauseReason('等待归档', id)
      }
      if (reason === 'workspace')
        useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/other' } })
      if (reason === 'manual pause')
        useAgentStore.getState().setMessageQueuePauseReason('pause', id)
      if (reason === 'timeout')
        useAgentStore.setState((state) => ({
          conversations: {
            ...state.conversations,
            [id]: {
              ...conversation(),
              queuedMessages: conversation().queuedMessages?.map((item) => ({
                ...item,
                afterCancellation: { ...item.afterCancellation!, deadlineAt: 0 },
              })),
            },
          },
        }))
      await settle()
      useAgentStore
        .getState()
        .applyRuntimeRunStatus({ ...record, status: 'cancelled', updatedAt: 2, completedAt: 2 })
      if (reason === 'archive') {
        await useAgentStore.getState().archiveConversation(id)
        await useAgentStore.getState().restoreArchivedConversation(id)
      }
      useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/original' } })
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(1)
      expect(conversation().queuedMessages?.[0]).toMatchObject({
        content: 'D',
        afterCancellation: { phase: 'paused' },
      })
    },
  )

  it('waits for an outstanding acceptance even if its Runtime has already completed', async () => {
    const { api, controller } = harness()
    const original = api.sendMessage.getMockImplementation()!
    let accept!: () => void
    const gate = new Promise<void>((resolve) => {
      accept = resolve
    })
    api.sendMessage.mockImplementationOnce(async (...args) => {
      await gate
      return original(...args)
    })
    const sending = controller.send('first')
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await expect(controller.send('second')).resolves.toMatchObject({ status: 'queued' })
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    accept()
    await sending
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    expect(conversation().queuedMessages).toEqual([])
  })

  it('never clears attachments added while the previous acceptance is pending', async () => {
    const { api, controller } = harness()
    const image = (id: string) => ({
      id,
      name: `${id}.png`,
      mediaType: 'image/png' as const,
      size: 3,
      data: 'AQID',
    })
    useAgentStore.getState().addPendingImages([image('first')], id)
    const original = api.sendMessage.getMockImplementation()!
    let accept!: () => void
    const gate = new Promise<void>((resolve) => {
      accept = resolve
    })
    api.sendMessage.mockImplementationOnce(async (...args) => {
      await gate
      return original(...args)
    })
    const sending = controller.send('first')
    await settle()
    useAgentStore.getState().addPendingImages([image('later')], id)
    useAgentStore.getState().setInput('later draft', id)
    accept()
    await sending
    expect(conversation().pendingImages).toEqual([image('later')])
    expect(conversation().input).toBe('later draft')
  })

  it('runs FIFO only after real completion and keeps each image/context separate from the next draft', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    const image = {
      id: 'image-2',
      name: 'second.png',
      mediaType: 'image/png' as const,
      size: 3,
      data: 'AQID',
    }
    useAgentStore.getState().addPendingImages([image], id)
    await expect(controller.send('second')).resolves.toMatchObject({ status: 'queued' })
    await controller.send('third')
    useAgentStore.getState().setInput('unsent draft', id)
    useAgentStore.getState().switchConversation(useAgentStore.getState().createConversation())
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().queuedMessages?.map((item) => item.content)).toEqual(['second', 'third'])
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: 'second', images: [image] })
    expect(conversation().input).toBe('unsent draft')
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage.mock.calls[2][1]).toMatchObject({ message: 'third', images: [] })
    expect(conversation().queuedMessages).toEqual([])
  })

  it('sends normally after deleting the last paused message', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    await controller.send('remove me')
    const store = useAgentStore.getState()
    store.setMessageQueuePauseReason('paused', id)
    store.finishStreamingMessage(id, conversation().activeRunId!)
    store.removeQueuedMessage(conversation().queuedMessages![0].id, id)
    await expect(controller.send('fresh')).resolves.toMatchObject({ status: 'accepted' })
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
  })

  it('protects a new text selection when editing a waiting message', async () => {
    const { controller } = harness()
    await controller.send('first')
    await controller.send('waiting')
    const store = useAgentStore.getState()
    const selection = {
      id: 'new-range',
      kind: 'file-range' as const,
      label: 'new selection',
      ref: { type: 'file-range' as const, startLine: 1, endLine: 1, selectedText: 'new' },
    }
    store.addMountedResource(selection, id)
    const item = conversation().queuedMessages![0]
    expect(store.editQueuedMessage(item.id, id)).toBe(false)
    expect(conversation().mountedResources).toEqual([selection])
    expect(conversation().queuedMessages).toEqual([item])
  })

  it('pauses on cancellation, allows editing/deleting, and resumes only on an explicit command', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    await controller.send('second')
    await controller.send('third')
    useAgentStore.getState().cancelStreaming(id, 'cancelled', conversation().activeRunId!)
    await settle()
    expect(conversation().messageQueuePauseReason).toBeTruthy()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    const [second, third] = conversation().queuedMessages!
    useAgentStore.getState().setInput('draft', id)
    expect(useAgentStore.getState().editQueuedMessage(second.id, id)).toBe(false)
    useAgentStore.getState().setInput('', id)
    expect(useAgentStore.getState().editQueuedMessage(second.id, id)).toBe(true)
    expect(conversation().input).toBe('second')
    useAgentStore.getState().removeQueuedMessage(third.id, id)
    await controller.send('edited second')
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    await settle()
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: 'edited second' })
  })

  it('retains a rejected queued entry and its attachments, without retrying or consuming a later draft', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    await controller.send('second')
    api.sendMessage.mockRejectedValueOnce(new Error('offline'))
    useAgentStore.getState().setInput('new draft', id)
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(2)
    expect(conversation().queuedMessages?.[0].content).toBe('second')
    expect(conversation().messageQueuePauseReason).toContain('offline')
    expect(conversation().input).toBe('new draft')
  })

  it('waits for the bound workspace and refuses changed role/skill/runtime context', async () => {
    const { api, controller } = harness()
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...conversation(),
          runtime: {
            ...conversation().runtime,
            workspaceRef: { kind: 'local', path: '/queue-test' },
          },
        },
      },
    }))
    await controller.send('first')
    await controller.send('second')
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    useAgentStore.setState((state) => ({
      conversations: {
        ...state.conversations,
        [id]: {
          ...conversation(),
          configuration: { ...conversation().configuration, revision: 2 },
        },
      },
    }))
    useWorkspaceStore.setState({ activeWorkspaceRef: { kind: 'local', path: '/queue-test' } })
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().messageQueuePauseReason).toContain('已变化')
  })

  it('persists text and references without image bodies, restores paused, and blocks missing images', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    useAgentStore
      .getState()
      .addPendingImages(
        [{ id: 'queued-image', name: 'image.png', mediaType: 'image/png', size: 3, data: 'AQID' }],
        id,
      )
    await controller.send('second')
    const snapshot = buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null)
    expect(snapshot.conversations[id].queuedMessages?.[0]).toMatchObject({
      pendingImages: [],
      missingImages: true,
      content: 'second',
    })
    const restored = normalizeConversationSnapshot(snapshot)!
    expect(restored.conversations[id].messageQueuePauseReason).toContain('已恢复')
    useAgentStore.setState(restored)
    useAgentStore.getState().cancelStreaming(id, 'runtime-lost', conversation().activeRunId!)
    useAgentStore.getState().setMessageQueuePauseReason(null, id)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
    expect(conversation().messageQueuePauseReason).toContain('图片附件需重新添加')
  })

  it('does not dispatch after consumer disposal or archive, and caps queue growth', async () => {
    const { api, controller } = harness()
    await controller.send('first')
    for (let i = 0; i < 20; i++) await controller.send(`queued-${i}`)
    await expect(controller.send('overflow')).resolves.toMatchObject({ status: 'failed' })
    expect(conversation().queuedMessages).toHaveLength(20)
    dispose?.()
    useAgentStore.getState().finishStreamingMessage(id, conversation().activeRunId!)
    await settle()
    expect(api.sendMessage).toHaveBeenCalledTimes(1)
  })

  it('preserves the failed active message in addition to a full queue and a newer draft on restore', async () => {
    const { api, controller } = harness()
    let reject!: (error: Error) => void
    api.sendMessage.mockImplementationOnce(
      () =>
        new Promise((_resolve, rejectSend) => {
          reject = rejectSend
        }),
    )
    const sending = controller.send('failed active message')
    for (let i = 0; i < 20; i++) await controller.send(`queued-${i}`)
    useAgentStore.getState().setInput('newer draft', id)
    reject(new Error('offline'))
    await sending
    expect(conversation().input).toBe('newer draft')
    expect(conversation().queuedMessages).toHaveLength(21)
    const restored = normalizeConversationSnapshot(
      buildAgentConversationWorkspaceSnapshot(useAgentStore.getState(), null),
    )!
    expect(restored.conversations[id].queuedMessages).toHaveLength(21)
    expect(restored.conversations[id].queuedMessages?.at(-1)?.content).toBe('queued-19')
  })
})

it('restores a rejected product send to the originating screen after switching to an empty screen', async () => {
  const { api, controller } = harness()
  const a = { key: 'read', name: '阅读页', path: 'product/a', target: 'screen-a', round: 'r1' }
  const b = { ...a, key: 'list', name: '列表', target: 'screen-b' }
  const store = useAgentStore.getState()
  store.setProductContext(id, a)
  store.setInput('核对收藏', id)
  api.sendMessage.mockImplementationOnce(async () => {
    store.setProductContext(id, b)
    return { success: false, error: 'busy' }
  })
  await expect(controller.send('核对收藏')).resolves.toMatchObject({ status: 'failed' })
  expect(api.sendMessage).toHaveBeenCalledOnce()
  expect(JSON.stringify(api.sendMessage.mock.calls[0])).toContain('screen-a')
  expect(conversation().productContext).toEqual(b)
  expect(conversation().input).toEqual('')
  store.setProductContext(id, a)
  expect(conversation().input).toEqual('核对收藏')
})

it('keeps typing on the same object during a rescan, pausing new sends until verified', async () => {
  const { api, controller } = harness()
  const context = { key: 'a', target: 'feature', name: '离线收藏', path: 'product/a', round: 'r1' }
  const store = useAgentStore.getState()
  store.setProductContext(id, context)
  store.setInput('核对', id)
  store.setProductContext(id, { ...context, checking: true })
  store.setInput(conversation().input + '离线体验', id)
  await expect(controller.send(conversation().input)).resolves.toMatchObject({
    status: 'failed',
    error: expect.stringContaining('核对产品目录'),
  })
  expect(api.sendMessage).not.toHaveBeenCalled()
  store.setProductContext(id, context)
  expect(conversation().input).toBe('核对离线体验')
  await expect(controller.send(conversation().input)).resolves.toMatchObject({ status: 'accepted' })
  expect(api.sendMessage).toHaveBeenCalledOnce()
})

describe('bound queue', () => {
  const ref = { kind: 'local' as const, path: '/project' }
  const video = {
    projectId: 'A',
    title: 'A',
    versionId: 'v2',
    versionLabel: '二',
    platform: 'douyin',
    aspectRatio: '9:16',
    seconds: 12,
    scene: { id: 'clip', number: 2 },
  }
  beforeEach(() => {
    useWorkspaceStore.setState({ activeWorkspaceRef: ref })
    useAgentStore.setState({
      conversations: {
        [id]: { ...conversation(), runtime: { ...conversation().runtime, workspaceRef: ref } },
      },
    })
    useBoundTab.setState(
      {
        conversationId: id,
        tabId: 'A',
        workspacePath: ref.path,
        current: () => true,
        retry: vi.fn(),
        video: () => video,
        phase: 'ready',
      },
      true,
    )
  })
  afterEach(() => {
    useBoundTab.setState(null, true)
    useWritingContext.setState(null, true)
  })
  it.each(['failed', 'rechecking'] as const)(
    'holds the actual consumer while %s',
    async (phase) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      await controller.send('第一条')
      await controller.send('排队')
      useBoundTab.setState({ phase, error: phase === 'failed' ? '工程已移除' : undefined })
      store.finishStreamingMessage(id, conversation().activeRunId!)
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(1)
      expect(conversation().queuedMessages).toHaveLength(1)
      if (phase === 'failed') expect(conversation().messageQueuePauseReason).toContain('工程已移除')
      else expect(conversation().messageQueuePauseReason).toBeFalsy()
      useBoundTab.setState({ phase: 'ready', error: undefined })
      if (phase === 'failed') store.setMessageQueuePauseReason(null, id)
      await settle()
      expect(api.sendMessage).toHaveBeenCalledTimes(2)
    },
  )
  it('preserves the attachment prompt for a retry even with an empty composer', async () => {
    const target = 'video-' + 'd'.repeat(64)
    const store = useAgentStore.getState()
    useAgentStore.setState({
      conversations: { ...store.conversations, [target]: { ...conversation(), id: target } },
    })
    useBoundTab.setState({ conversationId: target })
    const { controller, api } = harness(target)
    const current = () => useAgentStore.getState().conversations[target]
    store.addPendingImages(
      [{ id: 'image', name: 'x.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
      target,
    )
    await controller.send('改这段')
    const original = api.sendMessage.mock.calls[0][1] as { message: string }
    useBoundTab.setState({ video: () => ({ ...video, versionId: 'v3' }) })
    store.cancelStreaming(target, 'error', current().activeRunId!)
    expect(current().queuedMessages?.[0].content).toBe(original.message)
    store.setMessageQueuePauseReason(null, target)
    await settle()
    expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: original.message })
  })
  it.each(['ipc', 'runtime', 'writing'])(
    'retries the captured prompt once after %s failure',
    async (failure) => {
      const { controller, api } = harness()
      const store = useAgentStore.getState()
      if (failure === 'writing') {
        useBoundTab.setState({ video: undefined })
        useWritingContext.setState(
          {
            tabId: 'A',
            workspacePath: ref.path,
            conversationId: id,
            topic: '主题',
            platformId: 'zhihu',
            mode: 'body',
            folder: '文稿',
          },
          true,
        )
      }
      if (failure === 'runtime')
        store.addPendingImages(
          [{ id: 'image', name: 'x.png', mediaType: 'image/png', data: 'AQID', size: 3 }],
          id,
        )
      else
        api.sendMessage.mockImplementationOnce(async () => {
          store.setInput('下一条', id)
          return { success: false, error: 'offline' }
        })
      await controller.send('改这段')
      const original = api.sendMessage.mock.calls[0][1] as { message: string }
      expect(original.message).toContain(failure === 'writing' ? '写稿上下文' : '仅修改主版本')
      useBoundTab.setState({ video: () => ({ ...video, versionId: 'v3' }) })
      if (failure === 'runtime') {
        store.setInput('下一条', id)
        store.cancelStreaming(id, 'error', conversation().activeRunId!)
      }
      expect(conversation().input).toBe('下一条')
      expect(conversation().queuedMessages?.[0].content).toBe(original.message)
      store.setMessageQueuePauseReason(null, id)
      await settle()
      expect(api.sendMessage.mock.calls[1][1]).toMatchObject({ message: original.message })
    },
  )
})

it.each(['success', 'rejected', 'queued', 'runtime'])(
  'keeps a cross-page reference with its exact message on %s',
  async (mode) => {
    const { controller, api } = harness()
    const store = useAgentStore.getState()
    const workspaceRef = { kind: 'local' as const, path: '/ws' }
    useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef })
    useAgentStore.setState({
      conversations: {
        [id]: { ...conversation(), runtime: { ...conversation().runtime, workspaceRef } },
      },
    })
    const productNode = { productId: 'P', kind: 'screen' as const, featureId: 'F', nodeId: 'S' }
    const pin = {
      kind: 'file' as const,
      id: 'pin',
      label: 'pin',
      ref: { type: 'file' as const, path: '/ws/pin' },
    }
    const resource = {
      kind: 'product-node' as const,
      id: 'node',
      label: '页面',
      lifetime: 'next-message' as const,
      ref: { type: 'product-node' as const, workspaceKey: '/ws', productNode },
    }
    if (mode === 'queued') await controller.send('之前')
    const a = { key: 'a', target: 'a', name: '甲', path: 'product/a', round: null }
    const b = { ...a, key: 'b', target: 'b', name: '乙', path: 'product/b' }
    store.setProductContext(id, a)
    store.addMountedResource(pin, id)
    store.addMountedResource(resource, id)
    store.setProductContext(id, b)
    expect(conversation().mountedResources).toEqual([pin, resource])
    if (mode === 'rejected')
      api.sendMessage.mockImplementationOnce(async () => {
        store.setProductContext(id, a)
        return { success: false, error: '拒绝' }
      })
    const result = await controller.send('只参考这次')
    if (mode === 'queued') {
      expect(result.status).toBe('queued')
      expect(conversation().queuedMessages?.[0].mountedResources).toEqual([pin, resource])
      store.setProductContext(id, a)
      store.finishStreamingMessage(id, conversation().activeRunId!)
      await settle()
    }
    expect(api.sendMessage).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({ resources: [pin, expect.objectContaining({ ref: resource.ref })] }),
    )
    if (mode === 'runtime') store.cancelStreaming(id, 'error', conversation().activeRunId!)
    if (mode === 'rejected' || mode === 'runtime') {
      expect(conversation().mountedResources).toEqual([pin, resource])
      return
    }
    expect(conversation().mountedResources).toEqual([pin])
    store.finishStreamingMessage(id, conversation().activeRunId!)
    store.setProductContext(id, a)
    await controller.send('下一次')
    expect(api.sendMessage).toHaveBeenLastCalledWith(
      id,
      expect.objectContaining({ resources: [pin] }),
    )
  },
)

it.each(['terminal', 'file'] as const)(
  'stops an inline %s before dispatch and ignores late completion',
  async (kind) => {
    const { controller, api } = harness()
    const pending = Promise.withResolvers<string>()
    const access = vi.fn(async ({ action }) => (action === 'mount' ? pending.promise : undefined))
    const stat = vi.fn(() => pending.promise)
    const original = useTabStore.getState()
    vi.stubGlobal('window', { cclinkStudio: { terminal: { access }, fs: { stat } } })
    try {
      useTabStore.setState({
        tabs: [
          {
            id: 'tab',
            type: 'terminal',
            terminal: { sessionId: 'pty', runtime: { workspaceRef: { kind: 'global' } } },
          },
        ] as never,
      })
      const value = insertReferenceAt(
        '看',
        kind === 'terminal'
          ? { kind, label: 'shell', ref: { type: kind, workspaceKey: null, tabId: 'tab' } }
          : { kind, label: 'note', ref: { type: kind, path: '/note' } },
        { start: 1, end: 1 },
      ).value
      const ref = parseMessageParts(value).refs[0]
      expect(ref).toBeDefined()
      if (kind === 'terminal') rememberTerminalChoice(ref, id)
      useAgentStore.getState().setInput(value, id)
      const sending = controller.send(value, undefined, { fromComposer: true })
      await settle()
      expect(kind === 'terminal' ? access : stat).toHaveBeenCalledOnce()
      const other = createConversationRunController({ conversationId: id, agentApi: api })
      expect((await other.abort()).status).toBe('accepted')
      await settle()
      expect(api.abort).not.toHaveBeenCalled()
      expect(conversation().runStatus).toBe('cancelled')
      expect(conversation().input).toBe(value)
      expect(conversation().messages.some((m) => m.role === 'user')).toBe(false)
      expect((await sending).status).toBe('ignored')
      pending.resolve('late')
      await settle()
      if (kind === 'terminal') {
        expect(access).toHaveBeenCalledTimes(2)
        expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'late' })
      }
      expect(api.sendMessage).not.toHaveBeenCalled()
      expect(conversation().input).toBe(value)
      expect(conversation().mountedResources).toEqual([])
    } finally {
      pending.resolve('late')
      await settle()
      useTabStore.setState(original, true)
      vi.unstubAllGlobals()
    }
  },
)
