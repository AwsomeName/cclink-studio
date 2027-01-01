import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  setWorkspaceRestoreBlocked,
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  getWorkspaceStatePath,
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  flushPendingWorkspaceStateWrites,
  flushPendingWorkspaceSectionWrites,
  isWorkspaceStateRestoring,
  persistWorkspaceSection,
  persistWorkspaceSectionNow,
  setConversationSaveBatchLimitsForTests,
  setWorkspaceStateOwnerKey,
  setWorkspaceStatePath,
  setWorkspaceStateRef,
  useWorkspacePersistenceStore,
  WorkspaceStatePersistenceError,
} from './workspace-state'
import { AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION } from '@shared/agent-conversation-persistence'
import { createAgentConversationState } from '../features/agent-conversations/conversation-state'
import { buildAgentConversationWorkspaceSnapshot } from '../features/agent-conversations/conversation-workspace-state'
import {
  markConversationDelta,
  utf8ByteLength,
} from '../features/agent-conversations/conversation-save-batches'
import { CONVERSATION_CHUNK_BYTES, type ConversationChunk } from '@shared/ipc/workspace-state'

afterEach(() => {
  setConversationSaveBatchLimitsForTests(undefined)
  useWorkspacePersistenceStore.setState({ ownerKey: null, sections: {} })
  vi.unstubAllGlobals()
  setWorkspaceStatePath(null)
  setWorkspaceStateOwnerKey(null)
  while (isWorkspaceStateRestoring()) endWorkspaceStateRestore()
})

it('isolates failed restore writes by both workspace and owner, then resumes after recovery', async () => {
  const setSection = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
  const save = (root: string, owner: string) =>
    persistWorkspaceSectionNow('editorDrafts', { files: {} }, root, owner)
  setWorkspaceRestoreBlocked('/a', 'one', true)
  try {
    await expect(save('/a', 'one')).rejects.toThrow('未恢复')
    await save('/b', 'one')
    await save('/a', 'two')
    expect(setSection).toHaveBeenCalledTimes(2)
  } finally {
    setWorkspaceRestoreBlocked('/a', 'one', false)
  }
  await save('/a', 'one')
  expect(setSection).toHaveBeenCalledTimes(3)
})

it('rechecks recovery before dispatching a queued write', async () => {
  let release!: () => void
  const setSection = vi.fn(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ success: true })
      }),
  )
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
  const save = () => persistWorkspaceSectionNow('editorDrafts', { files: {} }, '/a', 'one')
  const first = save()
  const queued = save()
  setWorkspaceRestoreBlocked('/a', 'one', true)
  try {
    release()
    await first
    await expect(queued).rejects.toThrow('未恢复')
    expect(setSection).toHaveBeenCalledTimes(1)
  } finally {
    setWorkspaceRestoreBlocked('/a', 'one', false)
  }
})

it('切换等待已排队的会话写入，后续流式保存只阻塞全局刷新', async () => {
  const releases: Array<() => void> = []
  const setSection = vi.fn(
    () =>
      new Promise((resolve) => {
        releases.push(() => resolve({ success: true }))
      }),
  )
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
  const save = (revision: number) =>
    persistWorkspaceSectionNow('agentConversations', { revision }, '/a', 'owner')
  const switching = () => flushPendingWorkspaceSectionWrites('agentConversations', '/a', 'owner')
  const first = save(1)
  const currentDone = vi.fn()
  void switching().then(currentDone)
  const second = save(2)
  const pendingDone = vi.fn()
  void switching().then(pendingDone)
  expect(currentDone).not.toHaveBeenCalled()
  releases[0]!()
  await first
  await vi.waitFor(() => expect(currentDone).toHaveBeenCalledOnce())
  expect(pendingDone).not.toHaveBeenCalled()
  const third = save(3)
  const shutdownDone = vi.fn()
  const shutdown = flushPendingWorkspaceStateWrites().then(shutdownDone)
  releases[1]!()
  await second
  try {
    await vi.waitFor(() => expect(pendingDone).toHaveBeenCalledOnce())
    expect(shutdownDone).not.toHaveBeenCalled()
    expect(setSection).toHaveBeenCalledTimes(3)
  } finally {
    releases[2]!()
    await Promise.all([third, shutdown])
  }
})

describe('workspace-state utils', () => {
  it.each(['delete-conversation', 'clear-messages'] as const)(
    '普通自动保存不能覆盖连续的 %s',
    async (type) => {
      let release!: (value: { success: boolean }) => void
      const setSection = vi.fn().mockResolvedValue({ success: true })
      setSection.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve
          }),
      )
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
      const save = (revision: number, conversationId?: string) =>
        persistWorkspaceSectionNow(
          'agentConversations',
          { revision },
          '/workspace/a',
          null,
          conversationId ? { conversationHistoryMutation: { type, conversationId } } : undefined,
        )
      const writes = [save(0), save(1, 'a'), save(2), save(3, 'b'), save(4), save(5)]
      release({ success: true })
      await Promise.all(writes)
      expect(
        setSection.mock.calls.map((call) => [
          call[2].revision,
          call[4]?.conversationHistoryMutation?.conversationId,
        ]),
      ).toEqual([
        [0, undefined],
        [1, 'a'],
        [2, undefined],
        [3, 'b'],
        [5, undefined],
      ])
    },
  )
  it('does not treat a failed draft write as flushed, and clears failure only after a successful retry', async () => {
    const setSection = vi.fn().mockResolvedValue({ success: false, error: '磁盘已满' })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
    persistWorkspaceSection('editorDrafts', { files: { draft: { currentContent: 'keep me' } } })
    await expect(flushPendingWorkspaceStateWrites()).rejects.toThrow('磁盘已满')
    setSection.mockResolvedValue({ success: true })
    await persistWorkspaceSectionNow('editorDrafts', {
      files: { draft: { currentContent: 'keep me' } },
    })
    await expect(flushPendingWorkspaceStateWrites()).resolves.toBeUndefined()
  })
  it('重试已离开项目的失败草稿，磁盘恢复后不再一直报失败', async () => {
    const setSection = vi.fn().mockResolvedValue({ success: false, error: '磁盘已满' })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
    const value = { files: { draft: { currentContent: 'left behind' } } }
    persistWorkspaceSection('editorDrafts', value, '/left', 'one')
    await expect(flushPendingWorkspaceStateWrites()).rejects.toThrow('磁盘已满')
    setSection.mockResolvedValue({ success: true })
    await expect(flushPendingWorkspaceStateWrites()).resolves.toBeUndefined()
    expect(setSection).toHaveBeenLastCalledWith('/left', 'editorDrafts', value, 'one')
    const calls = setSection.mock.calls.length
    await flushPendingWorkspaceStateWrites()
    expect(setSection).toHaveBeenCalledTimes(calls)
  })
  it('目标分区 flush 等待 running 和合并后的 pending，只等待指定 workspace/owner/section', async () => {
    let releaseAll = false
    const blocked: Array<{
      key: string | null | undefined
      section: string
      owner: string | null | undefined
      value: unknown
      finish: () => void
    }> = []
    const setSection = vi.fn(
      (
        key: string | null | undefined,
        section: string,
        value: unknown,
        owner: string | null | undefined,
      ) => {
        if (releaseAll) return Promise.resolve({ success: true })
        return new Promise<{ success: boolean }>((resolve) =>
          blocked.push({ key, section, owner, value, finish: () => resolve({ success: true }) }),
        )
      },
    )
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
    const writes = [
      persistWorkspaceSectionNow('layout', { width: 200 }, '/workspace/a', 'owner-a'),
      persistWorkspaceSectionNow('layout', { width: 300 }, '/workspace/a', 'owner-a'),
      persistWorkspaceSectionNow('layout', { width: 400 }, '/workspace/a', 'owner-a'),
      persistWorkspaceSectionNow('layout', { width: 900 }, '/workspace/a', 'owner-b'),
      persistWorkspaceSectionNow('layout', { width: 800 }, '/workspace/b', 'owner-a'),
      persistWorkspaceSectionNow('editorDrafts', { files: {} }, '/workspace/a', 'owner-a'),
    ]
    let flushed = false
    const flush = flushPendingWorkspaceSectionWrites('layout', '/workspace/a', 'owner-a').then(
      () => {
        flushed = true
      },
    )
    try {
      expect(flushed).toBe(false)
      blocked
        .find(
          (entry) =>
            entry.key === '/workspace/a' && entry.owner === 'owner-a' && entry.section === 'layout',
        )!
        .finish()
      await writes[0]
      expect(flushed).toBe(false)
      await vi.waitFor(() =>
        expect(blocked.some((entry) => JSON.stringify(entry.value) === '{"width":400}')).toBe(true),
      )
      blocked.find((entry) => JSON.stringify(entry.value) === '{"width":400}')!.finish()
      await flush
      expect(flushed).toBe(true)
      // 三条无关写入仍被阻塞，目标 layout flush 不依赖它们。
      expect(
        blocked.filter(
          (entry) =>
            entry.key !== '/workspace/a' || entry.owner !== 'owner-a' || entry.section !== 'layout',
        ),
      ).toHaveLength(3)
      expect(
        setSection.mock.calls
          .filter(
            ([key, section, , owner]) =>
              key === '/workspace/a' && section === 'layout' && owner === 'owner-a',
          )
          .map(([, , value]) => value),
      ).toEqual([{ width: 200 }, { width: 400 }])
    } finally {
      releaseAll = true
      for (const entry of blocked) entry.finish()
      await Promise.all(writes)
      await flush
    }
  })

  it('默认使用当前工作区路径持久化 section', () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    setWorkspaceStatePath('/workspace/a')
    persistWorkspaceSection('layout', { sidebarVisible: false })

    expect(getWorkspaceStatePath()).toBe('/workspace/a')
    expect(getWorkspaceStateKey()).toBe('/workspace/a')
    expect(setSection).toHaveBeenCalledWith(
      '/workspace/a',
      'layout',
      { sidebarVisible: false },
      null,
    )
  })

  it('显式传入 workspacePath 时覆盖默认路径', () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    setWorkspaceStatePath('/workspace/a')
    persistWorkspaceSection('fileTree', { selectedPath: '/workspace/b/file.md' }, '/workspace/b')

    expect(setSection).toHaveBeenCalledWith(
      '/workspace/b',
      'fileTree',
      {
        selectedPath: '/workspace/b/file.md',
      },
      null,
    )
  })

  it('默认携带当前本机身份 ownerKey', () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    setWorkspaceStateOwnerKey('local:abc')
    persistWorkspaceSection('layout', { agentPanelMode: 'right' })

    expect(getWorkspaceStateOwnerKey()).toBe('local:abc')
    expect(setSection).toHaveBeenCalledWith(
      null,
      'layout',
      { agentPanelMode: 'right' },
      'local:abc',
    )
  })

  it('支持通过 WorkspaceRef 设置本地工作空间状态 key', () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    setWorkspaceStateRef({ kind: 'local', path: '/Users/app/project' })
    persistWorkspaceSection('tabs', { tabs: [] })

    expect(getWorkspaceStateKey()).toBe('/Users/app/project')
    expect(setSection).toHaveBeenCalledWith(
      '/Users/app/project',
      'tabs',
      {
        tabs: [],
      },
      null,
    )
  })

  it('恢复事务期间跳过 section 持久化', () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    beginWorkspaceStateRestore()
    persistWorkspaceSection('tabs', { tabs: [] })
    endWorkspaceStateRestore()

    expect(setSection).not.toHaveBeenCalled()
  })

  it('同一项目的同一 section 严格按调用顺序提交', async () => {
    const completions: Array<(value: { success: boolean }) => void> = []
    const setSection = vi.fn(
      (
        _workspaceKey: string | null | undefined,
        _section: string,
        _value: unknown,
        _ownerKey?: string | null,
      ) =>
        new Promise<{ success: boolean }>((resolve) => {
          completions.push(resolve)
        }),
    )
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    const first = persistWorkspaceSectionNow('agentConversations', { revision: 1 }, '/workspace/a')
    const second = persistWorkspaceSectionNow('agentConversations', { revision: 2 }, '/workspace/a')

    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(1))
    expect(setSection.mock.calls[0]?.[2]).toEqual({ revision: 1 })

    completions[0]({ success: true })
    await first
    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))
    expect(setSection.mock.calls[1]?.[2]).toEqual({ revision: 2 })
    completions[1]({ success: true })
    await second
  })

  it('高频快照写入只保留一个最新待写值，避免流式消息形成无界队列', async () => {
    const completions: Array<(value: { success: boolean }) => void> = []
    const setSection = vi.fn(
      (
        _workspaceKey: string | null | undefined,
        _section: string,
        _value: unknown,
        _ownerKey?: string | null,
      ) =>
        new Promise<{ success: boolean }>((resolve) => {
          completions.push(resolve)
        }),
    )
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    const first = persistWorkspaceSectionNow('agentConversations', { revision: 1 }, '/workspace/a')
    const superseded = persistWorkspaceSectionNow(
      'agentConversations',
      { revision: 2 },
      '/workspace/a',
    )
    const latest = persistWorkspaceSectionNow('agentConversations', { revision: 3 }, '/workspace/a')

    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(1))
    completions[0]({ success: true })
    await first
    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))

    expect(setSection.mock.calls.map((call) => call[2])).toEqual([{ revision: 1 }, { revision: 3 }])
    completions[1]({ success: true })
    await expect(Promise.all([superseded, latest])).resolves.toEqual([undefined, undefined])
  })

  it('退出 flush 会等待正在写入和最新待写快照全部完成', async () => {
    const completions: Array<(value: { success: boolean }) => void> = []
    const setSection = vi.fn(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          completions.push(resolve)
        }),
    )
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    void persistWorkspaceSectionNow('agentConversations', { revision: 1 }, '/workspace/a')
    void persistWorkspaceSectionNow('agentConversations', { revision: 2 }, '/workspace/a')
    let flushed = false
    const flush = flushPendingWorkspaceStateWrites().then(() => {
      flushed = true
    })

    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(1))
    expect(flushed).toBe(false)
    completions[0]({ success: true })
    await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))
    expect(flushed).toBe(false)
    completions[1]({ success: true })
    await flush
    expect(flushed).toBe(true)
  })

  it('写入前按 JSON 语义移除运行态对象里的 undefined 可选字段', async () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    await persistWorkspaceSectionNow(
      'tabs',
      {
        tabs: [{ id: 'browser-a', title: 'A', optional: undefined }],
        activeTabId: 'browser-a',
      },
      '/workspace/a',
    )

    expect(setSection).toHaveBeenCalledWith(
      '/workspace/a',
      'tabs',
      {
        tabs: [{ id: 'browser-a', title: 'A' }],
        activeTabId: 'browser-a',
      },
      null,
    )
  })

  it('拒绝无法表示为 JSON 的顶层工作空间状态', async () => {
    const setSection = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

    await expect(persistWorkspaceSectionNow('tabs', undefined, '/workspace/a')).rejects.toThrow(
      '可序列化 JSON',
    )
    expect(setSection).not.toHaveBeenCalled()
  })

  describe('agentConversations 分批与合并', () => {
    function snapshotForIds(ids: string[], includeIds?: string[]) {
      const conversations = Object.fromEntries(
        ids.map((id, idx) => {
          const base = createAgentConversationState(id)
          return [
            id,
            {
              ...base,
              title: `会话 ${id}`,
              createdAt: 1_000 + idx,
              updatedAt: 2_000 + idx,
              messages: [
                {
                  id: `msg-${id}`,
                  role: 'user' as const,
                  rawText: `正文-${id}-${'字'.repeat(80)}`,
                  content: [{ type: 'text' as const, text: `正文-${id}-${'字'.repeat(80)}` }],
                  timestamp: 3_000 + idx,
                },
              ],
            },
          ]
        }),
      )
      return buildAgentConversationWorkspaceSnapshot(
        {
          conversations,
          conversationOrder: ids,
          activeConversationId: ids[0] ?? '',
        },
        null,
        includeIds ? { includeConversationIds: new Set(includeIds) } : undefined,
      )
    }

    it('单条工具结果超过 32 MiB 时分块传输，未确认末块不能算作保存成功', async () => {
      const snapshot = snapshotForIds(['c1'])
      const conversation = snapshot.conversations.c1!
      const old = conversation.messages.slice()
      const result = '图🙂'.repeat(5_000_000)
      conversation.messages.push({
        id: 'large',
        role: 'assistant',
        timestamp: 4000,
        content: [{ type: 'tool_result', tool_use_id: 'call', content: result }],
      })
      markConversationDelta(conversation, conversation.messages, () => old)
      const setSection = vi.fn()
      let retry = false
      let firstTransfer = ''
      const parts: Uint8Array[] = []
      async function saveConversationChunk(
        workspace: string,
        owner: string,
        chunk: ConversationChunk,
      ) {
        expect([workspace, owner]).toEqual(['/workspace/a', 'owner'])
        expect(chunk.data.length).toBeLessThanOrEqual(CONVERSATION_CHUNK_BYTES)
        const receivedBytes = chunk.offset + chunk.data.length
        if (!retry) {
          firstTransfer = chunk.transferId
          return { receivedBytes }
        }
        expect(chunk.transferId).not.toBe(firstTransfer)
        expect(chunk.offset).toBe(parts.length * CONVERSATION_CHUNK_BYTES)
        parts.push(chunk.data)
        if (receivedBytes < chunk.totalBytes) return { receivedBytes }
        return { success: true }
      }
      vi.stubGlobal('window', {
        cclinkStudio: { workspaceState: { setSection, saveConversationChunk } },
      })
      const write = () =>
        persistWorkspaceSectionNow('agentConversations', snapshot, '/workspace/a', 'owner')
      await expect(write()).rejects.toMatchObject({ failedConversationIds: ['c1'] })
      retry = true
      await write()
      expect(setSection).not.toHaveBeenCalled()
      const decoder = new TextDecoder('utf-8', { fatal: true })
      const json =
        parts.map((part) => decoder.decode(part, { stream: true })).join('') + decoder.decode()
      const restored = JSON.parse(json).conversations.c1
      expect(restored.messageDelta).toBe(true)
      expect(restored.messageOrder).toEqual(['msg-c1', 'large'])
      expect(restored.messages.length).toBe(1)
      expect(restored.messages[0].content[0].content === result).toBe(true)
    }, 20_000)

    it('uses a single chunk lease for multiple changed batches and never retries a structure rejection as full', async () => {
      const snapshot = snapshotForIds(['chat'])
      const chat = snapshot.conversations.chat!
      const old = chat.messages.slice()
      const message = chat.messages[0]!
      chat.messages.push({ ...message, id: 'new1' }, { ...message, id: 'new2' })
      markConversationDelta(chat, chat.messages, () => old)
      setConversationSaveBatchLimitsForTests({ maxBytes: 1 })
      const setSection = vi.fn()
      const saveConversationChunk = vi
        .fn()
        .mockResolvedValueOnce({
          success: false,
          rejectionReason: 'structure',
          errorCode: 'agent_conversations_too_large',
        })
        .mockResolvedValueOnce({ success: true, conversationVersions: [['chat', 'version', 2000]] })
      vi.stubGlobal('window', {
        cclinkStudio: { workspaceState: { setSection, saveConversationChunk } },
      })
      await expect(
        persistWorkspaceSectionNow('agentConversations', snapshot, '/w'),
      ).rejects.toMatchObject({ failedConversationIds: ['chat'] })
      expect(saveConversationChunk).toHaveBeenCalledOnce()
      await expect(
        persistWorkspaceSectionNow('agentConversations', snapshot, '/w'),
      ).resolves.toEqual([['chat', 'version', 2000]])
      expect(setSection).not.toHaveBeenCalled()
      const chunk = saveConversationChunk.mock.calls[1]![2] as ConversationChunk
      expect(chunk.totalBytes).toBe(chunk.data.length)
      const received = JSON.parse(new TextDecoder().decode(chunk.data)).conversations.chat
      expect(received.messageOrder).toEqual(['msg-chat', 'new1', 'new2'])
      expect(received.messages.map((m: { id: string }) => m.id)).toEqual(['new1', 'new2'])
      expect(received.messageDelta).toBe(true)
    })

    it('routes a small but node-heavy message through the file-backed validation path', async () => {
      const snapshot = snapshotForIds(['chat'])
      const message = snapshot.conversations.chat!.messages[0]!
      message.content = Array(34000).fill({ type: 'text', text: 'x' })
      const setSection = vi.fn()
      const saveConversationChunk = vi.fn().mockResolvedValue({ success: true })
      vi.stubGlobal('window', {
        cclinkStudio: { workspaceState: { setSection, saveConversationChunk } },
      })
      await persistWorkspaceSectionNow('agentConversations', snapshot, '/w')
      expect(setSection).not.toHaveBeenCalled()
      expect(saveConversationChunk).toHaveBeenCalledOnce()
    })

    it('多批写入中间某批失败时继续写后续批，并抛出带 failedConversationIds 的错误', async () => {
      const snapshot = snapshotForIds(['c1', 'c2', 'c3'])
      const singleConvBytes = utf8ByteLength(
        JSON.stringify({
          schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
          conversations: { c1: snapshot.conversations.c1 },
          conversationOrder: snapshot.conversationOrder,
          activeConversationId: snapshot.activeConversationId,
        }),
      )
      setConversationSaveBatchLimitsForTests({ maxBytes: singleConvBytes + 20 })

      const setSection = vi
        .fn()
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({
          success: false,
          errorCode: 'agent_conversations_too_large',
          error: '单批超限',
        })
        .mockResolvedValueOnce({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      let caught: unknown
      try {
        await persistWorkspaceSectionNow('agentConversations', snapshot, '/workspace/a')
      } catch (error) {
        caught = error
      }

      expect(setSection).toHaveBeenCalledTimes(3)
      expect(caught).toBeInstanceOf(WorkspaceStatePersistenceError)
      expect(caught).toMatchObject({
        code: 'agent_conversations_too_large',
        message: '单批超限',
        failedConversationIds: ['c2'],
      })
    })

    it('mutation 仅附在目标会话所在首轮批次，且该批失败时中止后续批次', async () => {
      const snapshot = snapshotForIds(['c1', 'c2', 'c3'])
      const singleConvBytes = utf8ByteLength(
        JSON.stringify({
          schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
          conversations: { c1: snapshot.conversations.c1 },
          conversationOrder: snapshot.conversationOrder,
          activeConversationId: snapshot.activeConversationId,
        }),
      )
      setConversationSaveBatchLimitsForTests({ maxBytes: singleConvBytes + 20 })

      const setSection = vi
        .fn()
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValueOnce({ success: false, error: '清空失败' })
        .mockResolvedValueOnce({ success: true })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      let caught: unknown
      try {
        await persistWorkspaceSectionNow('agentConversations', snapshot, '/workspace/a', null, {
          conversationHistoryMutation: { type: 'clear-messages', conversationId: 'c2' },
        })
      } catch (error) {
        caught = error
      }

      expect(setSection).toHaveBeenCalledTimes(2)
      expect(setSection.mock.calls[0]?.[4]).toBeUndefined()
      expect(setSection.mock.calls[1]?.[4]).toEqual({
        conversationHistoryMutation: { type: 'clear-messages', conversationId: 'c2' },
      })
      expect(caught).toBeInstanceOf(WorkspaceStatePersistenceError)
      const persistenceError = caught as WorkspaceStatePersistenceError
      expect(persistenceError.failedConversationIds).toEqual(['c2', 'c3'])
    })

    it('delete-conversation 放在第一批且第一批失败时中止后续批次', async () => {
      const snapshot = snapshotForIds(['c2', 'c3'])
      const singleConvBytes = utf8ByteLength(
        JSON.stringify({
          schemaVersion: AGENT_CONVERSATION_SNAPSHOT_SCHEMA_VERSION,
          conversations: { c2: snapshot.conversations.c2 },
          conversationOrder: snapshot.conversationOrder,
          activeConversationId: snapshot.activeConversationId,
        }),
      )
      setConversationSaveBatchLimitsForTests({ maxBytes: singleConvBytes + 20 })

      const setSection = vi.fn().mockResolvedValueOnce({ success: false, error: '删除被拒绝' })
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      await expect(
        persistWorkspaceSectionNow('agentConversations', snapshot, '/workspace/a', null, {
          conversationHistoryMutation: { type: 'delete-conversation', conversationId: 'c1' },
        }),
      ).rejects.toThrow('删除被拒绝')

      expect(setSection).toHaveBeenCalledTimes(1)
      expect(setSection.mock.calls[0]?.[4]).toEqual({
        conversationHistoryMutation: { type: 'delete-conversation', conversationId: 'c1' },
      })
    })

    it('待写队列合并部分会话快照时保留双方会话，且不把已从顺序移除的会话带回来', async () => {
      const completions: Array<(value: { success: boolean }) => void> = []
      const setSection = vi.fn(
        (
          _workspaceKey: string | null | undefined,
          _section: string,
          _value: ReturnType<typeof snapshotForIds>,
          _ownerKey?: string | null,
          _options?: unknown,
        ) =>
          new Promise<{ success: boolean }>((resolve) => {
            completions.push(resolve)
          }),
      )
      vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })

      const inFlight = persistWorkspaceSectionNow(
        'agentConversations',
        snapshotForIds(['c1'], ['c1']),
        '/workspace/a',
      )
      const pendingFirst = persistWorkspaceSectionNow(
        'agentConversations',
        snapshotForIds(['deleted', 'c1', 'c2'], ['deleted', 'c1']),
        '/workspace/a',
      )
      const pendingSecond = persistWorkspaceSectionNow(
        'agentConversations',
        snapshotForIds(['c1', 'c2'], ['c2']),
        '/workspace/a',
      )

      await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(1))
      completions[0]!({ success: true })
      await inFlight

      await vi.waitFor(() => expect(setSection).toHaveBeenCalledTimes(2))
      const mergedPayload = setSection.mock.calls[1]?.[2]
      expect(mergedPayload).toBeDefined()
      expect(Object.keys(mergedPayload!.conversations).sort()).toEqual(['c1', 'c2'])
      expect(mergedPayload!.conversations.deleted).toBeUndefined()
      expect(mergedPayload!.conversationOrder).toEqual(['c1', 'c2'])

      completions[1]!({ success: true })
      await Promise.all([pendingFirst, pendingSecond])
    })
  })
})
it('replays only the latest project strip after nested restoration', async () => {
  const setSection = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('window', { cclinkStudio: { workspaceState: { setSection } } })
  beginWorkspaceStateRestore()
  beginWorkspaceStateRestore()
  persistWorkspaceSection('projectStrip', { openProjectPaths: ['a', 'b'] }, null, null)
  persistWorkspaceSection('projectStrip', { openProjectPaths: ['b'] }, null, null)
  endWorkspaceStateRestore()
  expect(setSection).not.toHaveBeenCalled()
  endWorkspaceStateRestore()
  await flushPendingWorkspaceStateWrites()
  expect(setSection).toHaveBeenCalledTimes(1)
  expect(JSON.stringify(setSection.mock.calls)).toContain('"openProjectPaths":["b"]')
})
