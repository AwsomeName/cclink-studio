import { useCclinkStore as cloud } from '../stores/cclink-store'
import {
  useCodexHostSessionStore as host,
  codexHostDraftKey,
} from '../features/codexhost-workspace/codexhost-session-store'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { queueMessage } from '../features/agent-conversations/conversation-queue'

import * as React from 'react'
import { useEditorStore } from '../stores/editor-store'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createConversationRunController } from '../features/agent-conversations/conversation-run-controller'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'
import { normalizeConversationSnapshot } from '../features/agent-conversations/conversation-workspace-state'
import { useAgentStore, useConversationSaveStatusStore } from '../stores/agent-store'
import { useTabStore } from '../stores/tab-store'
import {
  describeFlushFailure,
  inspectRendererUpdateImpacts,
  useWorkspaceStateFlush,
} from './use-workspace-state-flush'

afterEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
})

it('names the project, conversation and reason even when that project is not open', () => {
  const chat = createAgentConversationState('c1', {
    workspaceRef: { kind: 'local', path: '/code/shop' },
  })
  useAgentStore.setState({ conversations: { c1: { ...chat, title: '改价格' } } })
  useConversationSaveStatusStore.setState({
    buckets: {
      [JSON.stringify([null, '/code/shop'])]: { failedConversationIds: ['c1'], savingCount: 0 },
    },
  })
  try {
    expect(describeFlushFailure('会话', new Error('磁盘\n已满'))).toBe(
      '没存上的是：项目「shop」的会话《改价格》。原因：磁盘 已满。请打开该项目，在会话面板点“重试保存”后再试。',
    )
    expect(describeFlushFailure('标签页', undefined)).toBe('没存上的是：标签页。原因：未知错误。')
  } finally {
    useConversationSaveStatusStore.setState({ buckets: {} })
  }
})

describe('update readiness in the workbench', () => {
  it('does not turn a restored run projection into a second veto or discard unsaved edits', () => {
    const chat = createAgentConversationState('background', {
      workspaceRef: { kind: 'local', path: '/other' },
    })
    const snapshot = normalizeConversationSnapshot({
      conversations: { background: { ...chat, runStatus: 'running', activeRunId: 'previous' } },
      conversationOrder: ['background'],
      activeConversationId: 'background',
    })!
    expect(snapshot.conversations.background.backendState).toBe('connecting')
    useAgentStore.setState({ conversations: snapshot.conversations })
    useTabStore.setState({ tabs: [{ id: 'notes', title: 'notes.md', dirty: true } as never] })
    expect(inspectRendererUpdateImpacts()).toEqual([
      expect.objectContaining({ kind: 'editor', label: 'notes.md', severity: 'blocked' }),
    ])
    expect(useAgentStore.getState().conversations.background.activeRunId).toBe('previous')
  })

  it('protects sends that have not received an IPC receipt and releases them on failure', async () => {
    const conversationId = useAgentStore.getState().activeConversationId
    let reject!: (reason: Error) => void
    const sendMessage = vi.fn(
      () =>
        new Promise<never>((_, fail) => {
          reject = fail
        }),
    )
    const controller = createConversationRunController({
      conversationId,
      agentApi: { sendMessage } as never,
    })
    const pending = controller.send('测试')
    await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce())
    expect(inspectRendererUpdateImpacts()).toEqual([
      expect.objectContaining({
        kind: 'agent',
        severity: 'blocked',
        pendingSend: {
          conversationId,
          runId: useAgentStore.getState().conversations[conversationId].activeRunId,
        },
      }),
    ])
    reject(new Error('未发送'))
    await expect(pending).resolves.toMatchObject({ status: 'failed' })
    expect(inspectRendererUpdateImpacts()).toEqual([])
  })
})

vi.mock('react', async (original) => ({ ...(await original<typeof React>()), useEffect: vi.fn() }))

it.each(['window:close', 'quit:app'])(
  'waits for the last editor acknowledgement before replying to %s',
  async (requestId) => {
    let request!: (id: string) => void
    let release!: () => void
    let dispose!: () => void
    const unsubscribe = vi.fn()
    const acknowledgeFlush = vi.fn()
    const setSection = vi.fn(async (_key, section) => {
      if (section === 'editorDrafts')
        await new Promise<void>((resolve) => {
          release = resolve
        })
      return { success: true }
    })
    const effect = vi.mocked(React.useEffect).mockImplementationOnce((fn) => {
      dispose = fn() as () => void
    })
    const previous = useEditorStore.getState()
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      cclinkStudio: {
        workspaceState: {
          onFlushRequest: (fn: typeof request) => {
            request = fn
            return unsubscribe
          },
          setSection,
          acknowledgeFlush,
        },
      },
    })
    try {
      useWorkspaceStateFlush()
      useEditorStore.setState({
        files: {
          note: { savedContent: '', currentContent: requestId, dirty: true, loading: false },
        },
      })
      request(requestId)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(acknowledgeFlush).not.toHaveBeenCalled()
      release()
      await vi.waitFor(() =>
        expect(acknowledgeFlush).toHaveBeenCalledWith(
          expect.objectContaining({ requestId, success: true }),
        ),
      )
      expect(
        setSection.mock.calls.filter(([, section]) => section === 'editorDrafts'),
      ).toHaveLength(1)
    } finally {
      dispose?.()
      effect.mockRestore()
      vi.unstubAllGlobals()
      useEditorStore.setState(previous, true)
    }
    expect(unsubscribe).toHaveBeenCalledOnce()
  },
)

it('flushes remote composers on update, restores paused queues and reports write failures on quit', async () => {
  let request!: (id: string) => void
  let dispose!: () => void
  const saved = new Map<string, unknown>()
  const acknowledgeFlush = vi.fn()
  const conversationDrafts = vi.fn(async ({ transport, snapshot }) => {
    if (snapshot) saved.set(transport, structuredClone(snapshot))
    return saved.get(transport) ?? { version: 1, entries: [] }
  })
  const effect = vi.mocked(React.useEffect).mockImplementation((fn) => {
    dispose = fn() as () => void
  })
  vi.stubGlobal('window', {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    cclinkStudio: {
      remote: { conversationDrafts },
      workspaceState: {
        setSection: async () => ({ success: true }),
        onFlushRequest: (fn: typeof request) => {
          request = fn
          return vi.fn()
        },
        acknowledgeFlush,
      },
    },
  })
  const ref = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'proj', path: '/repo' })
  const key = remoteAgentComposerKey(ref, 'session')
  const newKey = codexHostDraftKey({ ...ref, transport: 'codexhost' }, null)
  const login = () =>
    cloud.setState({ session: { loggedIn: true, user: { id: 'private-owner' } as never } })
  const reset = () => {
    host.setState(host.getInitialState(), true)
    cloud.setState(cloud.getInitialState(), true)
  }
  try {
    login()
    useWorkspaceStateFlush()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const first = queueMessage('first', [{ data: 'image-secret' } as never])
    cloud.getState().setRemoteAgentDraft(key, 'later')
    cloud.setState({
      remoteMessageQueues: {
        [key]: {
          ref,
          sessionId: 'session',
          items: [first, queueMessage('second', [])],
          dispatchId: first.id,
          pauseReason: null,
          awaitingCompletion: true,
        },
      },
    })
    for (const suffix of ['', ':bound:panel', ':capability:page:chat'])
      host.getState().updateDraft(newKey + suffix, () => ({ text: 'hello' + suffix, images: [] }))
    request('update:install')
    await vi.waitFor(() =>
      expect(acknowledgeFlush).toHaveBeenCalledWith(expect.objectContaining({ success: true })),
    )
    expect(saved.size).toBe(2)
    expect(JSON.stringify([...saved.values()])).not.toMatch(/image-secret|private-owner/)
    dispose()
    reset()
    login()
    useWorkspaceStateFlush()
    await vi.waitFor(() => expect(cloud.getState().remoteAgentDrafts[key]).toBe('later'))
    expect(cloud.getState().remoteMessageQueues[key]).toMatchObject({
      pauseReason: expect.stringContaining('核对'),
      dispatchId: null,
      items: [
        { content: 'first', needsReview: true, missingImages: true, pendingImages: [] },
        { content: 'second' },
      ],
    })
    for (const suffix of ['', ':bound:panel', ':capability:page:chat'])
      expect(host.getState().drafts[newKey + suffix]?.text).toBe('hello' + suffix)
    conversationDrafts.mockRejectedValue(new Error('磁盘已满'))
    host.getState().updateDraft(newKey, () => ({ text: 'new', images: [] }))
    request('quit:app')
    await vi.waitFor(() =>
      expect(acknowledgeFlush).toHaveBeenLastCalledWith(
        expect.objectContaining({
          success: false,
          failureDetail: expect.stringContaining('远程会话'),
        }),
      ),
    )
  } finally {
    dispose?.()
    reset()
    effect.mockRestore()
    vi.unstubAllGlobals()
  }
})
