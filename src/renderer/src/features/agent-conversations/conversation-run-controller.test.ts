import { useWritingContext } from '../promotion/writing-context'
import { describe, expect, it, vi } from 'vitest'
import type { AgentConversationState } from '../../stores/agent-store'
import { useTabStore } from '../../stores/tab-store'
import {
  insertReferenceAt,
  parseMessageParts,
  plainMessage,
  withMessageParts,
} from '@shared/message-parts'
import { createConversationRunController } from './conversation-run-controller'
import { conversationQueueContextKey, type QueuedAgentMessage } from './conversation-state'
import { cancelImageImport, startImageImport } from './image-import-jobs'

const SESSION_COMPATIBILITY_FINGERPRINT = 'a'.repeat(64)

function createConversation(updates: Partial<AgentConversationState> = {}): AgentConversationState {
  return {
    id: 'agent-1',
    title: '测试会话',
    surface: 'assistant-panel',
    runtime: {
      location: 'local',
      transport: 'local',
      backend: 'cclink-studio-agent',
    },
    configuration: {
      schemaVersion: 1,
      revision: 1,
      updatedAt: 1,
    },
    lastRunConfigurationReceipt: null,
    messages: [],
    input: 'hello',
    loading: false,
    backendState: 'connected',
    runStatus: 'idle',
    activeRunId: null,
    lastRunEventAt: null,
    lastRunTerminalReason: null,
    sessionId: 'session-1',
    sessionCompatibilityFingerprint: SESSION_COMPATIBILITY_FINGERPRINT,
    streamingMessageId: null,
    lastCost: null,
    contextUsage: null,
    contextCompaction: {
      status: 'idle',
      trigger: null,
      preTokens: null,
      postTokens: null,
      error: null,
      updatedAt: null,
    },
    scope: { kind: 'all' },
    mountedResources: [],
    mountedSkills: [],
    createdAt: 1,
    updatedAt: 1,
    archivedAt: null,
    ...updates,
  }
}

function createHarness(conversation = createConversation()) {
  const store = {
    conversations: { 'agent-1': conversation },
    updateHandoff: vi.fn(),
    beginSupplement: vi.fn(),
    finishSupplement: vi.fn(),
    setQueuedMessageDispatchId: vi.fn(),
    enqueueMessage: vi.fn<
      ReturnType<typeof import('../../stores/agent-store').useAgentStore.getState>['enqueueMessage']
    >(() => 'queued-1'),
    enqueueReplacement: vi.fn(() => 'replacement-1'),
    removeQueuedMessage: vi.fn(),
    restoreQueuedMessage: vi.fn(),
    setMessageQueuePauseReason: vi.fn(),
    restoreFailedMessage: vi.fn(),
    submitUserMessage: vi.fn(),
    addUserMessage: vi.fn(),
    setMessageImageAssets: vi.fn(),
    addSystemMessage: vi.fn(),
    beginRun: vi.fn(() => {
      store.conversations['agent-1'] = {
        ...store.conversations['agent-1'],
        activeRunId: 'run-1',
        lastRunId: 'run-1',
        runStatus: 'starting',
      }
      return 'run-1'
    }),
    cancelStreaming: vi.fn(),
    markRunCancelling: vi.fn(),
    applyRuntimeRunStatus: vi.fn(),
    setBackendState: vi.fn(),
    beginContextCompaction: vi.fn(() => 'compact-1'),
    finishContextCompaction: vi.fn(),
    setRunConfigurationReceipt: vi.fn(() => true),
  }
  const agentApi = {
    saveMessageImages: vi.fn().mockResolvedValue({
      success: true,
      assets: [{ id: 'image-1', assetId: `${'a'.repeat(64)}.png` }],
    }),
    sendMessage: vi.fn().mockResolvedValue({
      success: true,
      configurationReceipt: {
        conversationId: 'agent-1',
        runId: 'run-1',
        configurationRevision: conversation.configuration.revision,
        configurationFingerprint: SESSION_COMPATIBILITY_FINGERPRINT,
        runtimeSessionMode: 'resumed',
        skills: [],
      },
    }),
    abort: vi.fn().mockResolvedValue({
      accepted: true,
      run: {
        conversationId: 'agent-1',
        runId: 'run-active',
        status: 'cancelling',
        workspaceKey: null,
        startedAt: 1,
        updatedAt: 2,
        completedAt: null,
      },
    }),
    supplement: vi.fn().mockResolvedValue({ status: 'received' }),
    compactConversation: vi.fn().mockResolvedValue({ success: true }),
  }
  const controller = createConversationRunController({
    conversationId: 'agent-1',
    getStore: () => store,
    agentApi,
  })
  return { store, agentApi, controller }
}

describe('conversation-run-controller', () => {
  it('snapshots the manuscript context for immediate and queued turns without changing the input', async () => {
    const chat = createConversation()
    chat.runtime.workspaceRef = { kind: 'local', path: '/project' }
    useWritingContext.setState(
      {
        tabId: 'tab',
        workspacePath: '/project',
        conversationId: chat.id,
        topic: '新手入门',
        platformId: 'zhihu',
        mode: 'body',
        folder: '宣发稿件/知乎/文章',
      },
      true,
    )
    try {
      const { controller, agentApi, store } = createHarness(chat)
      await controller.send('修改')
      expect(agentApi.sendMessage).toHaveBeenCalledWith(
        chat.id,
        expect.objectContaining({
          message: expect.stringMatching(/新手入门.*问答体.*正文模式.*正文\.md.*\n修改/),
        }),
      )
      expect(store.submitUserMessage).toHaveBeenCalledWith('修改', chat.id, [], undefined)
      const queued = createHarness({ ...chat, loading: true })
      await queued.controller.send('再改')
      expect(queued.store.enqueueMessage).toHaveBeenCalledWith(
        expect.stringContaining('正文.md'),
        chat.id,
        undefined,
      )
    } finally {
      useWritingContext.setState(null, true)
    }
  })

  it('quotes external prompts once and keeps an already quoted composer draft intact', async () => {
    const fake = insertReferenceAt(
      '',
      { kind: 'file', label: 'note', ref: { type: 'file', path: 'note' } },
      { start: 0, end: 0 },
    )
    expect(fake.status).toBe('inserted')
    const draft = plainMessage(fake.value)
    for (const fromComposer of [false, true]) {
      const { controller, agentApi, store } = createHarness(
        createConversation({ input: fromComposer ? draft : '' }),
      )
      await controller.send(fromComposer ? draft : fake.value, undefined, { fromComposer })
      expect(agentApi.sendMessage).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ message: draft }),
      )
      expect(store.submitUserMessage).toHaveBeenCalledWith(draft, 'agent-1', [], undefined)
      expect(parseMessageParts(draft)).toEqual({ body: fake.value, refs: [], files: [] })
    }
  })

  it('submits a local pasted file as complete text and restores the same draft on failure', async () => {
    const input = withMessageParts({
      body: '找原因',
      refs: [],
      files: [{ id: 1, text: '第一行\n' + '内容\r\n'.repeat(40) + '  ' }],
    })
    const { controller, store, agentApi } = createHarness(createConversation({ input }))
    agentApi.sendMessage.mockResolvedValueOnce({ success: false, error: 'rejected' })
    await expect(controller.send(input, undefined, { fromComposer: true })).resolves.toMatchObject({
      status: 'failed',
    })
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({ message: input }),
    )
    expect(store.restoreFailedMessage).toHaveBeenCalledWith(
      input,
      expect.objectContaining({ originalInput: input }),
      'agent-1',
    )
  })

  it('consumes affair references once and drops only the stale ones from a rejected draft', async () => {
    const mounts = ['first', 'second'].map((id) => ({
      id: 'owner-affair:' + id,
      label: id,
      kind: 'owner-affair' as const,
      ref: { type: 'owner-affair' as const, affairId: id },
    }))
    const { controller, store, agentApi } = createHarness(
      createConversation({ mountedResources: mounts }),
    )
    agentApi.sendMessage.mockResolvedValueOnce({
      success: false,
      error: '交办已改派',
      invalidAffairIds: ['first'],
    })
    await expect(controller.send('讨论')).resolves.toMatchObject({ status: 'failed' })
    expect(store.submitUserMessage).toHaveBeenCalledWith('讨论', 'agent-1', mounts, undefined)
    expect(store.restoreFailedMessage).toHaveBeenCalledWith(
      '讨论',
      expect.objectContaining({ mountedResources: [mounts[1]] }),
      'agent-1',
    )
    expect(store.addSystemMessage).toHaveBeenCalledWith(
      expect.stringContaining('已移除失效'),
      'agent-1',
    )
  })

  it('blocks send, supplement and replacement during image preparation without clearing text', async () => {
    const { controller, store, agentApi } = createHarness(
      createConversation({ loading: true, activeRunId: 'run-active' }),
    )
    startImageImport(
      'local:agent-1',
      [],
      () => [],
      () => {},
      () => new Promise(() => {}),
    )
    try {
      for (const action of [controller.send, controller.supplement, controller.stopAndSend]) {
        await expect(action('保留文字')).resolves.toMatchObject({
          status: 'failed',
          error: expect.stringContaining('图片正在处理'),
        })
      }
      expect(store.submitUserMessage).not.toHaveBeenCalled()
      expect(store.enqueueMessage).not.toHaveBeenCalled()
      expect(store.enqueueReplacement).not.toHaveBeenCalled()
      expect(agentApi.sendMessage).not.toHaveBeenCalled()
    } finally {
      cancelImageImport('local:agent-1')
    }
  })
  it('挂载未保存登录环境的浏览器 Tab 时可启动 Agent', async () => {
    const conversation = createConversation({
      scope: { kind: 'browser', instanceId: 'draft-tab' },
      mountedResources: [
        {
          id: 'browser:draft-tab',
          kind: 'browser',
          label: '百度登录',
          ref: { type: 'browser', tabId: 'draft-tab' },
        },
      ],
    })
    const { store, agentApi, controller } = createHarness(conversation)

    const previous = useTabStore.getState()
    try {
      useTabStore.setState({
        tabs: [{ id: 'draft-tab', type: 'browser', title: '登录', icon: '' }],
      })
      await expect(controller.send('看看当前页面')).resolves.toMatchObject({ status: 'accepted' })
      expect(store.addSystemMessage).not.toHaveBeenCalled()
      expect(agentApi.sendMessage).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({ resources: conversation.mountedResources }),
      )
    } finally {
      useTabStore.setState(previous, true)
    }
  })

  it('旧会话只剩已关闭的网页时，新请求不携带失效目标', async () => {
    const { controller, agentApi } = createHarness(
      createConversation({
        mountedResources: [
          {
            id: 'browser:old-popup',
            kind: 'browser',
            label: '腾讯云',
            ref: { type: 'browser', tabId: 'old-popup' },
          },
        ],
      }),
    )
    await expect(controller.send('打开阿里云')).resolves.toMatchObject({ status: 'accepted' })
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({ resources: [] }),
    )
  })

  it('保存图片期间关闭网页，发送和失败恢复都不再携带该网页', async () => {
    const { controller, agentApi, store } = createHarness(
      createConversation({
        pendingImages: [
          { id: 'image-1', name: 'a.png', mediaType: 'image/png', data: 'AQID', size: 3 },
        ],
        mountedResources: [
          { id: 'web', kind: 'browser', label: '旧网页', ref: { type: 'browser', tabId: 'old' } },
        ],
      }),
    )
    const previous = useTabStore.getState()
    try {
      useTabStore.setState({ tabs: [{ id: 'old', type: 'browser', title: '旧网页', icon: '' }] })
      agentApi.saveMessageImages.mockImplementationOnce(async () => {
        useTabStore.getState().closeTab('old')
        return { success: true, assets: [] }
      })
      await expect(controller.send('打开新网页')).resolves.toMatchObject({
        status: 'failed',
        error: expect.stringContaining('目标网页已关闭'),
      })
      expect(agentApi.sendMessage).not.toHaveBeenCalled()
      expect(store.restoreFailedMessage).toHaveBeenCalledWith(
        '打开新网页',
        expect.objectContaining({ mountedResources: [] }),
        'agent-1',
      )
    } finally {
      useTabStore.setState(previous, true)
    }
  })

  it('发送消息时原子写入投影、启动 run 并调用后端', async () => {
    const { store, agentApi, controller } = createHarness()

    await expect(controller.send('  你好  ')).resolves.toEqual({
      status: 'accepted',
      runId: 'run-1',
    })
    expect(store.submitUserMessage).toHaveBeenCalledWith('你好', 'agent-1', [], undefined)
    expect(store.beginRun).toHaveBeenCalledWith('agent-1')
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({ message: '你好', runId: 'run-1', sessionId: 'session-1' }),
    )
    expect(store.setRunConfigurationReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        configurationRevision: 1,
      }),
    )
  })

  it('同一会话连续发送时每一轮都携带并确认同一份会话配置', async () => {
    const { store, agentApi, controller } = createHarness()

    await expect(controller.send('第一轮')).resolves.toMatchObject({ status: 'accepted' })
    await expect(controller.send('第二轮')).resolves.toMatchObject({ status: 'accepted' })

    expect(agentApi.sendMessage).toHaveBeenCalledTimes(2)
    expect(agentApi.sendMessage.mock.calls.map((call) => call[1].configuration)).toEqual([
      createConversation().configuration,
      createConversation().configuration,
    ])
    expect(store.setRunConfigurationReceipt).toHaveBeenCalledTimes(2)
  })

  it('主进程没有返回会话配置回执时停止本轮运行', async () => {
    const { agentApi, controller } = createHarness()
    agentApi.sendMessage.mockResolvedValue({ success: true })

    await expect(controller.send('检查配置')).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringContaining('实际会话配置'),
    })
    expect(agentApi.abort).toHaveBeenCalledWith('agent-1', 'run-1')
  })

  it('allows an image-only turn and detaches its image data from the next draft', async () => {
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    const { store, agentApi, controller } = createHarness(
      createConversation({ input: '', pendingImages: [image] }),
    )

    await expect(controller.send('')).resolves.toEqual({
      status: 'accepted',
      runId: 'run-1',
    })
    expect(store.submitUserMessage).toHaveBeenCalledWith(
      '请查看我发送的图片。',
      'agent-1',
      [
        expect.objectContaining({
          kind: 'image',
          label: 'screen.png',
          ref: { type: 'image', mediaType: 'image/png', size: 3 },
        }),
      ],
      undefined,
    )
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({
        message: '请查看我发送的图片。',
        images: [image],
      }),
    )
    expect(agentApi.saveMessageImages).toHaveBeenCalledWith('agent-1', [image])
    expect(store.setMessageImageAssets).toHaveBeenCalledWith('agent-1', [
      { id: 'image-1', assetId: `${'a'.repeat(64)}.png` },
    ])
  })

  it('keeps immediate image previews and sends the turn when attachment persistence fails', async () => {
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    const { controller, store, agentApi } = createHarness(
      createConversation({ pendingImages: [image] }),
    )
    agentApi.saveMessageImages.mockResolvedValue({ success: false, error: '图片保存失败' })
    await expect(controller.send('看看图片')).resolves.toMatchObject({ status: 'accepted' })
    expect(store.addSystemMessage).toHaveBeenCalledWith('图片保存失败', 'agent-1')
    expect(store.submitUserMessage).toHaveBeenCalledWith(
      '看看图片',
      'agent-1',
      [expect.objectContaining({ previewDataUrl: 'data:image/png;base64,AQID' })],
      undefined,
    )
    expect(store.setMessageImageAssets).not.toHaveBeenCalled()
    expect(agentApi.sendMessage).toHaveBeenCalledOnce()
  })

  it.each([
    ['空消息', '   ', createConversation(), 'empty'],
    ['归档会话', 'hello', createConversation({ archivedAt: 2 }), 'archived'],
  ])('%s 不启动发送事务', async (_label, content, conversation, reason) => {
    const { store, agentApi, controller } = createHarness(conversation)

    await expect(controller.send(content)).resolves.toEqual({ status: 'ignored', reason })
    expect(store.beginRun).not.toHaveBeenCalled()
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
  })

  it.each([
    createConversation({ loading: true }),
    createConversation({
      contextCompaction: {
        status: 'compacting',
        trigger: 'manual',
        preTokens: null,
        postTokens: null,
        error: null,
        updatedAt: 1,
      },
    }),
  ])('queues messages while a run or compaction is active', async (conversation) => {
    const { store, agentApi, controller } = createHarness(conversation)
    await expect(controller.send('稍后执行')).resolves.toEqual({
      status: 'queued',
      messageId: 'queued-1',
    })
    expect(store.enqueueMessage).toHaveBeenCalledWith('稍后执行', 'agent-1', undefined)
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
  })

  it('attaches reading references only on the explicit text turn and leaves them out of the user transcript', async () => {
    const { controller, store, agentApi } = createHarness(
      createConversation({ hubSource: 'example/hub' }),
    )
    const reference = {
      scope: 'all',
      source: 'example/hub',
      conversationId: 'agent-1',
      materials: '{"source":"registry.json"}',
      label: '示例产品',
    }
    await expect(controller.send('查阅资料', reference)).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({
        message: expect.stringContaining(reference.materials),
      }),
    )
    expect(store.submitUserMessage.mock.calls[0][0]).toBe('查阅资料')
    expect(store.enqueueMessage).not.toHaveBeenCalled()
  })

  const reference = {
    scope: 'all',
    source: 'example/hub',
    conversationId: 'agent-1',
    materials: '{"record":"sample"}',
    label: '示例',
  }
  const screenshot = {
    id: 'image-1',
    name: 'sample.png',
    mediaType: 'image/png' as const,
    data: 'AQID',
    size: 3,
  }
  it.each(['', '核对截图'])(
    'sends reading images with the shared message assets and scope for "%s"',
    async (text) => {
      const { controller, store, agentApi } = createHarness(
        createConversation({ hubSource: reference.source, pendingImages: [screenshot] }),
      )
      await expect(controller.send(text, reference)).resolves.toMatchObject({ status: 'accepted' })
      expect(agentApi.saveMessageImages).toHaveBeenCalledWith('agent-1', [screenshot])
      expect(store.submitUserMessage).toHaveBeenCalledWith(
        text || '请查看我发送的图片。',
        'agent-1',
        [expect.objectContaining({ kind: 'image' })],
        reference.label,
      )
      expect(agentApi.sendMessage).toHaveBeenCalledWith(
        'agent-1',
        expect.objectContaining({
          message: expect.stringContaining(reference.materials),

          images: [screenshot],
        }),
      )
      expect(store.enqueueMessage).not.toHaveBeenCalled()
    },
  )

  it('keeps images in place for text-only research', async () => {
    const { controller, store, agentApi } = createHarness(
      createConversation({ pendingImages: [screenshot] }),
    )
    await expect(controller.send('调研', 'text-only-now')).resolves.toMatchObject({
      status: 'failed',
    })
    expect(store.submitUserMessage).not.toHaveBeenCalled()
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
  })

  it.each([
    undefined,
    { ...reference, materials: '' },
    { ...reference, source: 'other' },
    { ...reference, conversationId: 'other' },
  ])('sends normally without matching material %o', async (value) => {
    const { controller, agentApi } = createHarness(
      createConversation({ hubSource: reference.source }),
    )
    await expect(controller.send('继续', value)).resolves.toMatchObject({ status: 'accepted' })
    const payload = agentApi.sendMessage.mock.calls[0][1]
    expect(payload.message).toBe('继续')
    expect(payload).not.toHaveProperty('toolAccess')
  })

  it('preserves native command syntax and keeps references on ordinary paths', async () => {
    const command = '/review src/main'
    const direct = createHarness(createConversation({ hubSource: reference.source }))
    await direct.controller.send(command, reference)
    expect(direct.agentApi.sendMessage.mock.calls[0][1].message).toBe(command)
    expect(direct.store.updateHandoff).not.toHaveBeenCalled()
    const path = createHarness(createConversation({ hubSource: reference.source }))
    await path.controller.send('/tmp/plan.md', reference)
    expect(path.agentApi.sendMessage.mock.calls[0][1].message).toContain(reference.materials)
  })

  it('keeps commands intact on follow-up, replacement and dispatch of older queued rows', async () => {
    const command = '/claude:review src/main'
    const chat = createConversation({
      hubSource: reference.source,
      loading: true,
      activeRunId: 'run-active',
      runStatus: 'running',
      supplementSupported: true,
    })
    chat.activeRunSupplementContextKey = JSON.stringify([conversationQueueContextKey(chat), []])
    const { controller, store, agentApi } = createHarness(chat)
    store.beginSupplement.mockReturnValue('supplement')
    await controller.supplement(command, reference)
    expect(agentApi.supplement.mock.calls[0][1].content).toBe(command)
    await controller.send(command, reference)
    expect(store.enqueueMessage).toHaveBeenCalledWith(command, chat.id, undefined)
    await controller.stopAndSend(command, reference)
    expect(store.enqueueReplacement).toHaveBeenCalledWith(command, chat.id, undefined)
    const item = {
      id: 'q',
      content: command,
      reference,
      mountedResources: [],
      pendingImages: [],
      createdAt: 1,
      contextKey: conversationQueueContextKey(chat),
    }
    const waiting = createHarness(
      createConversation({ hubSource: reference.source, queuedMessages: [item] }),
    )
    await waiting.controller.sendQueued(item)
    expect(waiting.agentApi.sendMessage.mock.calls[0][1].message).toBe(command)
  })

  it('attaches the same reference to a supplement or a replacement', async () => {
    const chat = createConversation({
      hubSource: reference.source,
      loading: true,
      activeRunId: 'run-active',
      runStatus: 'running',
      supplementSupported: true,
    })
    chat.activeRunSupplementContextKey = JSON.stringify([conversationQueueContextKey(chat), []])
    const { controller, store, agentApi } = createHarness(chat)
    store.beginSupplement.mockReturnValue('supplement')
    await expect(controller.supplement('补充', reference)).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(agentApi.supplement.mock.calls[0][1].content).toContain(reference.materials)
    await expect(controller.stopAndSend('替换', reference)).resolves.toMatchObject({
      status: 'queued',
    })
    expect(store.enqueueReplacement).toHaveBeenCalledWith(
      '替换',
      chat.id,
      expect.objectContaining(reference),
    )
  })

  it('keeps page data and journal paths with the original queued message', async () => {
    const chat = createConversation({ hubSource: reference.source, loading: true })
    chat.runtime.workspaceRef = { kind: 'local', path: '/project' }
    const { controller, store, agentApi } = createHarness(chat)
    const page = {
      ...reference,
      journal: { rulesPath: '/project/生成规则.md', todayPath: '/project/today.md' },
    }
    await expect(controller.send('排队', page)).resolves.toMatchObject({ status: 'queued' })
    const [content, , snapshot] = store.enqueueMessage.mock.calls[0]
    page.materials = 'another-page'
    chat.loading = false
    const item = {
      id: 'queued-1',
      createdAt: 1,
      content,
      reference: snapshot,
      contextKey: conversationQueueContextKey(chat),
      mountedResources: [],
      pendingImages: [],
    }
    chat.queuedMessages = [item]
    await expect(controller.sendQueued(item)).resolves.toMatchObject({ status: 'accepted' })
    const { message } = agentApi.sendMessage.mock.calls[0][1]
    for (const s of [reference.materials, '引用数据', '生成规则.md', 'today.md', '排队'])
      expect(message).toContain(s)
    expect(message).not.toContain('another-page')
  })

  it.each(['agy', 'opencode'] as const)(
    'uses ordinary resources and skills with %s',
    async (implementationId) => {
      const chat = createConversation({
        hubSource: reference.source,
        runtimeBinding: { kind: 'acp', implementationId },
        mountedResources: [
          { id: 'file', kind: 'file', label: 'example', ref: { type: 'file', path: '/example' } },
        ],
        mountedSkills: [{ skillId: 'demo', version: 1 }],
      })
      const { controller, agentApi } = createHarness(chat)
      await expect(controller.send('使用挂载', reference)).resolves.toMatchObject({
        status: 'accepted',
      })
      const payload = agentApi.sendMessage.mock.calls[0][1]
      expect(payload).toMatchObject({
        runtimeBinding: chat.runtimeBinding,
        resources: [{ id: 'file' }],
        skills: [{ skillId: 'demo' }],
      })
      expect(payload).not.toHaveProperty('toolAccess')
    },
  )

  it('refuses a text-only dispatch during running work instead of queuing a detached job', async () => {
    const { controller, store, agentApi } = createHarness(createConversation({ loading: true }))
    await expect(controller.send('调研', 'text-only-now')).resolves.toEqual({
      status: 'ignored',
      reason: 'busy',
    })
    expect(store.enqueueMessage).not.toHaveBeenCalled()
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
  })

  it('retries a text-only turn with an empty paused queue and preserves the chat draft', async () => {
    const { controller, store, agentApi } = createHarness(
      createConversation({ messageQueuePauseReason: '上次发送失败' }),
    )
    await expect(controller.send('调研', 'text-only-now')).resolves.toMatchObject({
      status: 'accepted',
    })
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({ toolAccess: 'none' }),
    )
    expect(store.submitUserMessage).not.toHaveBeenCalled()
    expect(store.enqueueMessage).not.toHaveBeenCalled()
  })

  function queuedConversation(): {
    conversation: AgentConversationState
    item: QueuedAgentMessage
  } {
    const base = createConversation({ input: '' })
    const item: QueuedAgentMessage = {
      id: 'queued-1',
      content: '对，就是这个',
      createdAt: 1,
      contextKey: conversationQueueContextKey(base),
      mountedResources: [],
      pendingImages: [],
    }
    return { conversation: { ...base, queuedMessages: [item] }, item }
  }

  it('队列消息写入对话后立即离开队列，不等待整轮 Runtime 结束', async () => {
    const { conversation, item } = queuedConversation()
    const { store, agentApi, controller } = createHarness(conversation)
    let finishTurn!: (value: unknown) => void
    agentApi.sendMessage.mockReturnValue(new Promise((resolve) => (finishTurn = resolve)))

    const pending = controller.sendQueued(item)
    await vi.waitFor(() => expect(agentApi.sendMessage).toHaveBeenCalled())
    expect(store.addUserMessage).toHaveBeenCalledWith(
      '对，就是这个',
      'agent-1',
      [],
      undefined,
      undefined,
    )
    expect(store.removeQueuedMessage).toHaveBeenCalledWith('queued-1', 'agent-1')
    expect(store.setQueuedMessageDispatchId).toHaveBeenLastCalledWith(null, 'agent-1')

    finishTurn({
      success: true,
      configurationReceipt: {
        conversationId: 'agent-1',
        runId: 'run-1',
        configurationRevision: conversation.configuration.revision,
        configurationFingerprint: SESSION_COMPATIBILITY_FINGERPRINT,
        runtimeSessionMode: 'resumed',
        skills: [],
      },
    })
    await expect(pending).resolves.toMatchObject({ status: 'accepted' })
    expect(store.restoreQueuedMessage).not.toHaveBeenCalled()
  })

  it('队列消息发送失败时放回队首并暂停队列', async () => {
    const { conversation, item } = queuedConversation()
    const { store, agentApi, controller } = createHarness(conversation)
    agentApi.sendMessage.mockResolvedValue({ success: false, error: 'runtime unavailable' })

    await expect(controller.sendQueued(item)).resolves.toMatchObject({ status: 'failed' })
    expect(store.removeQueuedMessage).toHaveBeenCalledWith('queued-1', 'agent-1')
    expect(store.restoreQueuedMessage).toHaveBeenCalledWith(item, 'agent-1')
    expect(store.setMessageQueuePauseReason).toHaveBeenCalledWith(
      '发送失败，请检查后继续队列',
      'agent-1',
    )
    expect(store.restoreFailedMessage).not.toHaveBeenCalled()
  })

  it.each(['conversationId', 'runId'])('拒绝写入其他任务的配置回执 %s', async (key) => {
    const { controller, store, agentApi } = createHarness()
    const receipt = await agentApi.sendMessage.getMockImplementation()!()
    agentApi.sendMessage.mockResolvedValueOnce({
      ...receipt,
      configurationReceipt: { ...receipt.configurationReceipt, [key]: 'another' },
    })
    await expect(controller.send('hello')).resolves.toMatchObject({ status: 'failed' })
    expect(store.setRunConfigurationReceipt).not.toHaveBeenCalled()
    expect(agentApi.abort).toHaveBeenCalledWith('agent-1', 'run-1')
  })

  it('后端拒绝发送命令时按 runId 收敛失败投影', async () => {
    const { store, agentApi, controller } = createHarness()
    agentApi.sendMessage.mockResolvedValue({ success: false, error: 'runtime unavailable' })

    await expect(controller.send('hello')).resolves.toEqual({
      status: 'failed',
      error: 'runtime unavailable',
      runId: 'run-1',
    })
    expect(store.cancelStreaming).toHaveBeenCalledWith('agent-1', 'error', 'run-1')
    expect(store.addSystemMessage).toHaveBeenCalledWith('发送失败: runtime unavailable', 'agent-1')
    expect(store.setBackendState).toHaveBeenCalledWith('error', 'agent-1')
    expect(store.restoreFailedMessage).toHaveBeenCalledWith('hello', expect.any(Object), 'agent-1')
  })

  it('Claude 运行时失效时在系统消息上附带启用 Studio 管理版本的入口', async () => {
    const { store, agentApi, controller } = createHarness()
    agentApi.sendMessage.mockResolvedValue({
      success: false,
      error: '自定义 Claude Code 路径不可用',
      runtimeErrorCode: 'CUSTOM_RUNTIME_INVALID',
    })

    await expect(controller.send('hello')).resolves.toMatchObject({ status: 'failed' })
    expect(store.addSystemMessage).toHaveBeenCalledWith(
      '发送失败: 自定义 Claude Code 路径不可用',
      'agent-1',
      { remedy: 'enable-managed-claude' },
    )
  })

  it('缺少 Key 时不把用户引到组件管理', async () => {
    const { store, agentApi, controller } = createHarness()
    agentApi.sendMessage.mockResolvedValue({
      success: false,
      error: '需要 API Key',
      runtimeErrorCode: 'AUTH_REQUIRED',
    })

    await controller.send('hello')
    expect(store.addSystemMessage).toHaveBeenCalledWith('发送失败: 需要 API Key', 'agent-1')
  })

  it('停止请求只进入 cancelling，且允许对同一 run 再次取消', async () => {
    const { store, agentApi, controller } = createHarness(
      createConversation({ loading: true, activeRunId: 'run-active' }),
    )

    await expect(controller.abort()).resolves.toEqual({
      status: 'accepted',
      runId: 'run-active',
    })
    await expect(controller.abort()).resolves.toEqual({
      status: 'accepted',
      runId: 'run-active',
    })
    expect(agentApi.abort).toHaveBeenCalledTimes(2)
    expect(agentApi.abort).toHaveBeenNthCalledWith(1, 'agent-1', 'run-active')
    expect(store.markRunCancelling).toHaveBeenCalledWith('agent-1', 'run-active')
    expect(store.cancelStreaming).not.toHaveBeenCalled()
    expect(store.addSystemMessage).not.toHaveBeenCalled()
  })

  it('取消失败时保留运行投影并返回错误', async () => {
    const { store, agentApi, controller } = createHarness(
      createConversation({ loading: true, activeRunId: 'run-active' }),
    )
    agentApi.abort.mockRejectedValue(new Error('abort failed'))

    await expect(controller.abort()).resolves.toEqual({
      status: 'failed',
      error: 'abort failed',
      runId: 'run-active',
    })
    expect(store.cancelStreaming).not.toHaveBeenCalled()
    expect(store.addSystemMessage).toHaveBeenCalledWith('中止失败: abort failed', 'agent-1')
  })

  it('压缩命令被拒绝时统一记录失败投影和系统消息', async () => {
    const { store, agentApi, controller } = createHarness()
    agentApi.compactConversation.mockResolvedValue({ success: false, error: 'compact failed' })

    await expect(controller.compact('  保留任务  ')).resolves.toEqual({
      status: 'failed',
      error: 'compact failed',
      runId: 'compact-1',
    })
    expect(agentApi.compactConversation).toHaveBeenCalledWith('agent-1', {
      runId: 'compact-1',
      sessionId: 'session-1',
      sessionCompatibilityFingerprint: SESSION_COMPATIBILITY_FINGERPRINT,
      configuration: createConversation().configuration,
      workspaceRef: undefined,
      instructions: '保留任务',
    })
    expect(store.finishContextCompaction).toHaveBeenCalledWith(
      false,
      'agent-1',
      'compact-1',
      'compact failed',
    )
    expect(store.addSystemMessage).toHaveBeenCalledWith('上下文压缩失败: compact failed', 'agent-1')
  })

  it('没有 session 时不启动压缩事务', async () => {
    const { store, agentApi, controller } = createHarness(createConversation({ sessionId: null }))

    await expect(controller.compact('')).resolves.toEqual({
      status: 'ignored',
      reason: 'missing-session',
    })
    expect(store.beginContextCompaction).not.toHaveBeenCalled()
    expect(agentApi.compactConversation).not.toHaveBeenCalled()
  })
})

it('only resumes the expected last turn and never re-adds its text as a new message', async () => {
  const { controller, store, agentApi } = createHarness(
    createConversation({ input: '', lastRunId: 'quota' }),
  )
  expect(await controller.resumeHandoff('检查', 'old')).toMatchObject({ status: 'ignored' })
  expect(agentApi.sendMessage).not.toHaveBeenCalled()
  await controller.resumeHandoff('检查', 'quota')
  expect(agentApi.sendMessage).toHaveBeenCalledWith(
    'agent-1',
    expect.objectContaining({ resendOf: 'quota', message: '检查' }),
  )
  expect(store.submitUserMessage).not.toHaveBeenCalled()
  expect(store.addUserMessage).not.toHaveBeenCalled()
})

const idleResume = {
  onlyIfIdle: true,
  delegationResume: { operationId: 'op', ids: [crypto.randomUUID()] },
}
it.each([
  { loading: true },
  { activeRunId: 'existing' },
  { contextCompaction: { status: 'compacting' } },
  { queuedMessages: [{ id: 'first' }] },
  { queuedMessageDispatchId: 'dispatch' },
  { handoff: { switching: true } },
  { messageQueuePauseReason: 'paused' },
])('never enqueues an idle-only send when busy %j', async (busy) => {
  const { controller, agentApi, store } = createHarness(
    createConversation({ input: '', ...busy } as Partial<AgentConversationState>),
  )
  const queue = store.conversations['agent-1'].queuedMessages?.slice()
  expect(await controller.send('continue', undefined, idleResume)).toEqual({
    status: 'ignored',
    reason: 'busy',
  })
  expect(store.conversations['agent-1'].queuedMessages).toEqual(queue)
  expect(store.enqueueMessage).not.toHaveBeenCalled()
  expect(agentApi.sendMessage).not.toHaveBeenCalled()
  expect(store.beginRun).not.toHaveBeenCalled()
})

it('passes only resume ids and refuses another send during pending acceptance', async () => {
  const { controller, agentApi, store } = createHarness(createConversation({ input: '' }))
  let release!: () => void
  agentApi.sendMessage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ success: false, reason: 'unknown', error: '请核对' })
      }),
  )
  const first = controller.send('', undefined, idleResume)
  expect(agentApi.sendMessage).toHaveBeenCalledWith(
    'agent-1',
    expect.objectContaining({ delegationResume: idleResume.delegationResume, runId: 'run-1' }),
  )
  store.conversations['agent-1'].activeRunId = null
  expect(await controller.send('again', undefined, { onlyIfIdle: true })).toEqual({
    status: 'ignored',
    reason: 'busy',
  })
  expect(store.enqueueMessage).not.toHaveBeenCalled()
  release()
  expect(await first).toMatchObject({ status: 'failed', reason: 'unknown' })
  expect(store.restoreFailedMessage).not.toHaveBeenCalled()
})

it('accepts an idle resume using the ordinary configuration receipt', async () => {
  const { controller, store } = createHarness(createConversation({ input: '' }))
  expect(await controller.send('', undefined, idleResume)).toEqual({
    status: 'accepted',
    runId: 'run-1',
  })
  expect(store.setRunConfigurationReceipt).toHaveBeenCalledOnce()
})

it('recognizes an idempotent receipt from a second window without aborting the first run', async () => {
  const { controller, agentApi, store } = createHarness(createConversation({ input: '' }))
  agentApi.sendMessage.mockResolvedValueOnce({
    success: true,
    resumeOperationId: idleResume.delegationResume.operationId,
    configurationReceipt: { conversationId: 'agent-1', runId: 'original' },
  })
  expect(await controller.send('', undefined, idleResume)).toEqual({
    status: 'accepted',
    runId: 'original',
  })
  expect(store.cancelStreaming).toHaveBeenCalledWith('agent-1', 'cancelled', 'run-1', undefined)
  expect(agentApi.abort).not.toHaveBeenCalled()
  expect(store.enqueueMessage).not.toHaveBeenCalled()
})

it('keeps renderer history and the draft out of a resume IPC payload', async () => {
  const { controller, agentApi } = createHarness(
    createConversation({
      input: '',
      messages: [
        { id: 'previous', role: 'user', rawText: 'previous-user-text', content: [], timestamp: 1 },
      ],
    }),
  )
  await controller.send('unsent-draft', undefined, idleResume)
  const payload = agentApi.sendMessage.mock.calls[0][1]
  expect(payload).not.toHaveProperty('continuity')
  expect(JSON.stringify(payload)).not.toMatch(/unsent-draft|previous-user-text/)
})

it.each([
  { input: '  draft  ' },
  { pendingImages: [{ id: 'pic', dataUrl: 'data:image/png;base64,AA==' }] },
  { mountedResources: [{ id: 'ref' }] },
  { mountedSkills: [{ skillId: 'example', version: 1 }] },
])('rechecks composer content at resume dispatch: %j', async (draft) => {
  const chat = createConversation({ input: '', ...draft } as Partial<AgentConversationState>)
  const { controller, store, agentApi } = createHarness(chat)
  const before = structuredClone(chat)
  expect(await controller.send('', undefined, idleResume)).toEqual({
    status: 'ignored',
    reason: 'busy',
  })
  expect(store.conversations['agent-1']).toEqual(before)
  expect(store.beginRun).not.toHaveBeenCalled()
  expect(store.addUserMessage).not.toHaveBeenCalled()
  expect(agentApi.sendMessage).not.toHaveBeenCalled()
})

it('treats a lost reply after cancellation and an invalid resume receipt as unknown', async () => {
  const { controller, store, agentApi } = createHarness(createConversation({ input: '' }))
  agentApi.sendMessage.mockImplementationOnce(async () => {
    store.conversations['agent-1'].runStatus = 'cancelled'
    throw Error('disconnected')
  })
  expect(await controller.send('', undefined, idleResume)).toMatchObject({
    status: 'failed',
    reason: 'unknown',
  })
  store.conversations['agent-1'].activeRunId = null
  store.setRunConfigurationReceipt.mockReturnValueOnce(false)
  expect(await controller.send('', undefined, idleResume)).toMatchObject({
    status: 'failed',
    reason: 'unknown',
  })
  expect(agentApi.abort).toHaveBeenCalledOnce()
})

it('captures the actual video once for direct, replacement and queued messages', async () => {
  const { useBoundTab } = await import('./bound-tab-context')
  const chat = createConversation()
  chat.runtime.workspaceRef = { kind: 'local', path: '/project' }
  const video = {
    projectId: 'A',
    title: '工程',
    versionId: 'second',
    versionLabel: 'v2',
    aspectRatio: '9:16',
    platform: 'douyin',
    scene: { id: 'clip', number: 3 },
    seconds: 12.5,
  }
  useBoundTab.setState(
    {
      tabId: 'a',
      workspacePath: '/project',
      conversationId: chat.id,
      current: () => true,
      retry: vi.fn(),
      phase: 'ready',
      video: () => video,
    },
    true,
  )
  try {
    const direct = createHarness(chat)
    await direct.controller.send('改这段')
    expect(direct.agentApi.sendMessage.mock.calls[0][1].message).toContain('仅修改主版本')
    const replacement = createHarness({
      ...chat,
      activeRunId: 'run-active',
      loading: true,
      runStatus: 'running',
    })
    await replacement.controller.stopAndSend('替换')
    expect(replacement.store.enqueueReplacement).toHaveBeenCalledWith(
      expect.stringContaining('"versionId":"second"'),
      chat.id,
      undefined,
    )
    chat.loading = true
    const { controller, store, agentApi } = createHarness(chat)
    await controller.send('排队')
    const [content] = store.enqueueMessage.mock.calls[0]
    const item = {
      id: 'queued-1',
      createdAt: 1,
      content,
      contextKey: conversationQueueContextKey(chat),
      mountedResources: [],
      pendingImages: [],
    }
    chat.queuedMessages = [item]
    chat.loading = false
    video.versionId = 'current'
    video.seconds = 77
    await controller.sendQueued(item)
    const message = agentApi.sendMessage.mock.calls[0][1].message
    expect(message.match(/视频工程上下文/g)).toHaveLength(1)
    expect(message).toContain('"seconds":12.5')
    expect(message).toContain('"versionId":"second"')
  } finally {
    useBoundTab.setState(null, true)
  }
})

it('blocks direct sends, enqueue, supplement and replacement during video revalidation', async () => {
  const { useBoundTab } = await import('./bound-tab-context')
  const chat = createConversation()
  const { controller, store, agentApi } = createHarness(chat)
  useBoundTab.setState(
    {
      tabId: 'a',
      workspacePath: '/project',
      conversationId: chat.id,
      current: () => true,
      phase: 'rechecking',
      retry: vi.fn(),
    },
    true,
  )
  try {
    const blocked = { status: 'failed', error: expect.stringContaining('核对') }
    expect(await controller.send('普通')).toEqual(blocked)
    Object.assign(chat, { loading: true, activeRunId: 'running', runStatus: 'running' })
    expect(await controller.send('排队')).toEqual(blocked)
    expect(await controller.supplement('补充')).toEqual(blocked)
    expect(await controller.stopAndSend('替换')).toEqual(blocked)
    expect(store.enqueueMessage).not.toHaveBeenCalled()
    expect(store.enqueueReplacement).not.toHaveBeenCalled()
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
  } finally {
    useBoundTab.setState(null, true)
  }
})

it('keeps the original asset when a queued message is dispatched after switching files', async () => {
  const { useBoundTab } = await import('./bound-tab-context')
  const chat = createConversation({ loading: true })
  chat.runtime.workspaceRef = { kind: 'local', path: '/project' }
  const { controller, store, agentApi } = createHarness(chat)
  let file = '宣发素材库/原图.png'
  useBoundTab.setState(
    {
      tabId: 'library',
      workspacePath: '/project',
      conversationId: chat.id,
      current: () => true,
      phase: 'ready',
      retry: vi.fn(),
      promotion: { stage: 'assets', read: () => ({ 相对路径: file, 类型: '图片', 大小: '9 KB' }) },
    },
    true,
  )
  try {
    await controller.send('整理')
    const [content] = store.enqueueMessage.mock.calls[0]
    const item = {
      id: 'queued-1',
      createdAt: 1,
      content,
      contextKey: conversationQueueContextKey(chat),
      mountedResources: [],
      pendingImages: [],
    }
    chat.queuedMessages = [item]
    chat.loading = false
    file = '宣发素材库/新图.png'
    await controller.sendQueued(item)
    const message = agentApi.sendMessage.mock.calls[0][1].message
    expect(message.match(/素材库上下文/g)).toHaveLength(1)
    expect(message).toContain('原图.png')
    expect(message).not.toContain('新图.png')
  } finally {
    useBoundTab.setState(null, true)
  }
})

it('keeps inline references and pasted files intact when binding and editing asset messages', async () => {
  const { useBoundTab, boundMessage, editableBoundText } = await import('./bound-tab-context')
  const id = 'assets-' + 'a'.repeat(64)
  const ref = { kind: 'local' as const, path: '/project' }
  const draft = insertReferenceAt(
    withMessageParts({ body: '整理', refs: [], files: [{ id: 1, text: '原文'.repeat(1200) }] }),
    { kind: 'file', label: 'note', ref: { type: 'file', path: 'note' } },
    { start: 0, end: 0 },
  )
  expect(draft.status).toBe('inserted')
  useBoundTab.setState(
    {
      tabId: 'library',
      conversationId: id,
      workspacePath: ref.path,
      phase: 'ready',
      current: () => true,
      retry: vi.fn(),
      promotion: {
        stage: 'assets',
        read: () => ({ 相对路径: '封面.png', 类型: '图片', 大小: '12 KB' }),
      },
    },
    true,
  )
  try {
    const queued = boundMessage(draft.value, id, ref)
    const parts = parseMessageParts(queued)
    expect(parts.body).toContain('封面.png')
    expect(parts.refs).toHaveLength(1)
    expect(parts.files).toHaveLength(1)
    expect(editableBoundText(queued, id)).toBe(draft.value)
  } finally {
    useBoundTab.setState(null, true)
  }
})

describe('inline draft isolation', () => {
  const value = insertReferenceAt(
    '看',
    {
      kind: 'file-range',
      label: '文件',
      ref: { type: 'file-range', path: 'a', selectedText: '快照', sourceSnapshot: '快照' },
    },
    { start: 1, end: 1 },
  ).value
  const mounted: AgentConversationState['mountedResources'] = [
    { id: 'stable', label: 'stable', kind: 'folder', ref: { type: 'folder', path: 'docs' } },
  ]
  it('sends anchors and snapshots but only the original mounts own run state and recovery', async () => {
    const { agentApi, controller, store } = createHarness(
      createConversation({ input: value, mountedResources: mounted }),
    )
    agentApi.sendMessage.mockResolvedValueOnce({ success: false, error: 'rejected' })
    const result = await controller.send(value, undefined, { fromComposer: true })
    expect(result.status).toBe('failed')
    expect(agentApi.sendMessage).toHaveBeenCalledWith(
      'agent-1',
      expect.objectContaining({
        message: '看[引用1: 文件]',
        resources: [
          mounted[0],
          expect.objectContaining({
            label: '[引用1: 文件]',
            ref: expect.objectContaining({ selectedText: '快照' }),
          }),
        ],
      }),
    )
    expect(store.beginRun).toHaveBeenCalledWith('agent-1')
    expect(store.submitUserMessage.mock.calls[0][0]).toBe(value)
    expect(store.restoreFailedMessage.mock.calls[0][1]).toMatchObject({
      mountedResources: mounted,
      originalInput: value,
    })
    expect(store.conversations['agent-1'].mountedResources).toEqual(mounted)
  })
  it('queues full text, dispatches a one-shot resource without changing the queue context', async () => {
    const chat = createConversation({ input: value, loading: true, mountedResources: mounted })
    const { controller, store, agentApi } = createHarness(chat)
    await controller.send(value, undefined, { fromComposer: true })
    expect(store.enqueueMessage.mock.calls[0][0]).toBe(value)
    expect(agentApi.sendMessage).not.toHaveBeenCalled()
    chat.loading = false
    const item = {
      id: 'queued-1',
      content: value,
      createdAt: 1,
      contextKey: conversationQueueContextKey(chat),
      mountedResources: mounted,
      pendingImages: [],
    }
    chat.queuedMessages = [item]
    agentApi.sendMessage.mockRejectedValueOnce(Error('disconnect'))
    await controller.sendQueued(item)
    expect(store.beginRun).toHaveBeenCalledWith(
      chat.id,
      JSON.stringify([item.contextKey, mounted]),
      mounted,
    )
    expect(store.restoreQueuedMessage.mock.calls[0][0]).toMatchObject(item)
  })
  it('blocks a 21st resource before consuming the draft', async () => {
    const { controller, store } = createHarness(
      createConversation({
        input: value,
        mountedResources: Array.from({ length: 20 }, (_, i) => ({
          ...mounted[0],
          id: 'dir' + i,
          ref: { ...mounted[0].ref, path: 'dir' + i },
        })),
      }),
    )
    expect(await controller.send(value, undefined, { fromComposer: true })).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('20'),
    })
    expect(store.submitUserMessage).not.toHaveBeenCalled()
  })
})
