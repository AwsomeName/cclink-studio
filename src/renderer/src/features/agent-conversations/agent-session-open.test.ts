// @vitest-environment jsdom
import {
  applyAgentExternalRunToStore,
  applyAgentRunStatusToStore,
  localSessionView,
  localSessionList,
} from '../../bootstrap/use-agent-stream-events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  codexHostDraftKey,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'

const mocks = vi.hoisted(() => ({
  send: vi.fn(async () => ({ status: 'accepted' as const, runId: 'run-new' })),
  revealProjectChat: vi.fn(),
  revealAgentChatAndFocus: vi.fn(),
  createCodexHostSession: vi.fn(),
  loadWorkspace: vi.fn(async () => {}),
  loadSession: vi.fn(async () => {}),
}))

vi.mock('./conversation-run-controller', () => ({
  isConversationSendPending: () => false,
  createConversationRunController: () => ({
    send: mocks.send,
  }),
}))

vi.mock('./project-conversations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./project-conversations')>()
  return {
    ...actual,
    revealProjectChat: mocks.revealProjectChat,
    revealAgentChatAndFocus: mocks.revealAgentChatAndFocus,
  }
})

import { createConversationRuntimeForWorkspace } from './view-model'
import { handleAgentOpenSessionRequest } from './agent-session-open'

describe('handleAgentOpenSessionRequest', () => {
  const localRef = localWorkspaceRef('/tmp/demo-local')
  const localKey = workspaceRefKey(localRef)!
  const remoteRef = remoteWorkspaceRef(
    {
      endpointId: 'mac-mini',
      workspaceId: '/Users/me/demo-remote',
      path: '/Users/me/demo-remote',
      label: 'demo-remote',
      endpointName: '副 Mac',
    },
    'codexhost',
  )
  const remoteKey = workspaceRefKey(remoteRef)!

  beforeEach(() => {
    vi.clearAllMocks()
    useAgentStore.setState({
      conversations: {},
      conversationOrder: [],
      activeConversationId: '',
    })
    useOpenProjectsStore.setState({
      openWorkspaceRefs: [localRef, remoteRef],
    })
    useWorkspaceStore.setState({
      activeWorkspaceRef: localRef,
    })
    useCodexHostSessionStore.setState({
      workspaces: {},
      views: {},
      drafts: {},
      draftHarness: {},
      loadWorkspace: mocks.loadWorkspace,
      loadSession: mocks.loadSession,
    } as never)
    ;(window as unknown as Record<string, unknown>).cclinkStudio = {
      codexHostWorkspace: {
        createSession: mocks.createCodexHostSession,
      },
    }
  })

  it.each([undefined, 'demo/a'])(
    'creates and focuses a draft inheriting source %s',
    async (hubSource) => {
      const sourceId = useAgentStore.getState().createConversation({
        runtime: createConversationRuntimeForWorkspace(localRef),
        runtimeBinding: { kind: 'codex' },
        activate: true,
        hubSource,
      })

      const result = await handleAgentOpenSessionRequest({
        requestId: 'req-local-1',
        workspaceKind: 'local',
        workspaceKey: localKey,
        sourceConversationId: sourceId,
        title: 'Claude SDK 评估',
        prompt: '核查所有 @anthropic-ai/claude-agent-sdk 引用',
        send: true,
        harness: 'antigravity',
        focus: true,
      })

      expect(result).toMatchObject({
        requestId: 'req-local-1',
        ok: true,
        mode: 'draft',
        focused: true,
      })
      expect(result.sessionId).toBeTruthy()
      const created = useAgentStore.getState().conversations[result.sessionId!]
      expect(created.hubSource).toBe(hubSource ?? null)
      expect(created.title).toBe('Claude SDK 评估')
      expect(created.runtimeBinding).toEqual({ kind: 'acp', implementationId: 'agy' })
      expect(useAgentStore.getState().activeConversationId).toBe(result.sessionId)
      expect(mocks.send).not.toHaveBeenCalled()
      expect(created.input).toBe('核查所有 @anthropic-ai/claude-agent-sdk 引用')
      expect(mocks.revealAgentChatAndFocus).toHaveBeenCalledTimes(1)
    },
  )

  it('projects the main-issued branch on drafts before a run and on native branches without inventing delegation', async () => {
    const { parseAgentOpenSessionRequest } = await import('@shared/ipc/agent-session-open')
    const { parseAgentExternalRunEvent } = await import('@shared/ipc/agent')
    const worktree = 'delegate/task'
    const input = {
      requestId: '1-task',
      workspaceKind: 'local',
      workspaceKey: localKey,
      sourceConversationId: 'agent-2-parent',
      worktree,
      send: true,
      prompt: 'test',
      focus: false,
      harness: 'codex',
    }
    expect(parseAgentOpenSessionRequest({ ...input, workspaceKind: 'codexhost' })).toBeNull()
    expect(parseAgentOpenSessionRequest({ ...input, worktree: { path: '/tmp' } })).toBeNull()
    const result = await handleAgentOpenSessionRequest(parseAgentOpenSessionRequest(input)!)
    const id = result.sessionId!
    const source = useAgentStore.getState().conversations[id]
    expect(source.delegationWorktree).toBe(worktree)
    const branch = useAgentStore.getState().createConversation({
      runtime: source.runtime,
      branchSeed: {
        title: 'branch',
        messages: [],
        scope: source.scope,
        configuration: source.configuration,
        sessionId: 'native',
        sessionCompatibilityFingerprint: 'test',
        branch: { sourceId: id, messageId: 'm', initialTitle: 'branch' },
      },
    })
    const copy = useAgentStore.getState().conversations[branch]
    expect(copy.delegationWorktree).toBe(worktree)
    expect(copy.delegationParentId).toBeUndefined()
    const event = {
      conversationId: id,
      runId: 'turn',
      origin: 'session-delegation',
      workspacePath: localKey,
      managedBy: 'user',
      title: 'task',
      text: 'test',
      worktree: 'delegate/new',
    }
    expect(parseAgentExternalRunEvent({ ...event, worktree: '../forged' })).toBeNull()
    applyAgentExternalRunToStore(parseAgentExternalRunEvent(event)!)
    expect(useAgentStore.getState().conversations[id].delegationWorktree).toBe('delegate/new')
    expect(useAgentStore.getState().conversations[id].runtime.workspaceRef).toEqual(localRef)
  })

  it('keeps background delegation scoped to the caller after navigating to a different source', () => {
    const create = (hubSource: string) =>
      useAgentStore.getState().createConversation({
        runtime: createConversationRuntimeForWorkspace(localRef),
        runtimeBinding: { kind: 'codex' },
        hubSource,
      })
    const caller = create('demo/a')
    const child = create('demo/a')
    const other = create('demo/b')
    const view = (conversationId: string) =>
      localSessionView({
        requestId: 'view',
        workspacePath: localKey,
        sourceConversationId: caller,
        conversationId,
      })
    expect(localSessionList(localKey, caller).map((s) => s.sessionId)).toEqual([caller, child])
    expect(view(child)).toBeTruthy()
    expect(view(other)).toBeNull()
    expect(localSessionList(localKey, 'missing')).toEqual([])
  })

  it('shares the ordinary local filter and exposes no messages or hidden metadata', () => {
    const id = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(localRef),
      runtimeBinding: { kind: 'codex' },
    })
    const base = useAgentStore.getState().conversations[id]
    const patches: Partial<typeof base>[] = [
      { archivedAt: 123 },
      { managedBy: 'bot' },
      { supervisorRef: { scope: 'project', taskId: 'task', stepId: 'step' } },
      { hubSource: 'hub' },
      { surface: 'workbench-tab' },
      { runtime: createConversationRuntimeForWorkspace(remoteRef) },
      { runtime: createConversationRuntimeForWorkspace(localWorkspaceRef('/other')) },
      { runtimeBinding: undefined },
    ]
    const hidden = patches.map((patch, i) => ({
      ...base,
      id: 'agent-7-hidden' + i,
      title: '绝密' + i,
      ...patch,
    }))
    for (const special of ['owner-affair-1', 'owner-desk-1', 'bot-worker-x', 'work-task-1'])
      hidden.push({ ...base, id: special, title: '绝密' })
    useAgentStore.setState({
      conversations: {
        ...Object.fromEntries(hidden.map((c) => [c.id, c])),
        [id]: { ...base, title: '普通' },
      },
    })
    useAgentStore.getState().addUserMessage('隐藏正文', id)
    const rows = localSessionList(localKey)
    expect(rows).toMatchObject([{ sessionId: id, title: '普通' }])
    expect(JSON.stringify(rows)).not.toMatch(/绝密|隐藏正文|reply|continuity|messages/)
    for (const chat of hidden) {
      expect(JSON.stringify(rows)).not.toContain(chat.id)
      expect(
        localSessionView({ requestId: 'view', conversationId: chat.id, workspacePath: localKey }),
      ).toBeNull()
    }
  })

  it.each([remoteRef, { kind: 'global' } as const, localWorkspaceRef('/tmp/other')])(
    'submits in the source workspace when viewing %o',
    async (activeWorkspaceRef) => {
      const sourceConversationId = useAgentStore.getState().createConversation({
        runtime: createConversationRuntimeForWorkspace(localRef),
        activate: true,
      })
      useWorkspaceStore.setState({ activeWorkspaceRef })
      const result = await handleAgentOpenSessionRequest({
        requestId: '1-child',
        workspaceKind: 'local',
        workspaceKey: localKey,
        sourceConversationId,
        prompt: '列出文件',
        send: true,
        harness: 'codex',
        focus: true,
      })
      expect(result).toMatchObject({
        ok: true,
        mode: 'draft',
        sessionId: 'agent-1-child',
        focused: false,
      })
      applyAgentExternalRunToStore({
        conversationId: result.sessionId!,
        runId: 'child',
        parentId: sourceConversationId,
        origin: 'session-delegation',
        title: '检查',
        text: '列出文件',
        workspacePath: localKey,
        managedBy: 'user',
      })
      const chat = useAgentStore.getState().conversations[result.sessionId!]
      expect(chat.runtime.workspaceRef).toEqual(localRef)
      expect(chat.messages.at(-1)?.rawText).toBe('列出文件')
      expect(chat.input).toBe('')
      expect(chat.delegationParentId).toBe(sourceConversationId)
      const query = { requestId: 'view', conversationId: chat.id, workspacePath: localKey }
      expect(localSessionView(query)).toMatchObject({
        turnCount: 1,
        reply: '',
        continuity: {
          recentMessages: expect.arrayContaining([{ role: 'user', text: '列出文件' }]),
        },
      })
      expect(localSessionView({ ...query, workspacePath: '/second' })).toBeNull()
      expect(mocks.send).not.toHaveBeenCalled()
      expect(mocks.revealAgentChatAndFocus).not.toHaveBeenCalled()
      expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(activeWorkspaceRef)
    },
  )

  it('keeps wake links and reconciles a lost runtime as an interruption', () => {
    const conversationId = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(localRef),
      runtimeBinding: { kind: 'codex' },
    })
    const runId = 'wake1'
    applyAgentExternalRunToStore({
      origin: 'session-delegation',
      workspacePath: localKey,
      conversationId,
      runId,
      managedBy: 'user',
      text: '委派进展',
      title: '汇总',
      delegationLinks: ['agent-1-child'],
    })
    const record = {
      conversationId,
      runId,
      workspaceKey: localKey,
      startedAt: 1,
      updatedAt: 2,
      completedAt: null,
    }
    applyAgentRunStatusToStore({ ...record, status: 'running' })
    applyAgentRunStatusToStore({
      ...record,
      status: 'failed',
      errorCode: 'runtime_owner_lost',
      errorMessage: '进程已退出',
      completedAt: 2,
    })
    const chat = useAgentStore.getState().conversations[conversationId]
    expect(chat.messages.find((m) => m.role === 'user')?.delegationLinks).toEqual(['agent-1-child'])
    expect(chat.messages.at(-1)?.rawText).toContain('已中断')
    expect(chat).toMatchObject({
      runStatus: 'interrupted',
      loading: false,
      lastRunTerminalReason: 'runtime-lost',
    })
  })

  it('does not steal focus when user already switched to another local conversation', async () => {
    const sourceId = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(localRef),
      activate: true,
    })
    const otherId = useAgentStore.getState().createConversation({
      runtime: createConversationRuntimeForWorkspace(localRef),
      activate: true,
    })

    const result = await handleAgentOpenSessionRequest({
      requestId: 'req-local-bg',
      workspaceKind: 'local',
      workspaceKey: localKey,
      sourceConversationId: sourceId,
      prompt: '稍后讨论的草稿',
      send: false,
      focus: true,
    })

    expect(result).toMatchObject({ ok: true, mode: 'draft', focused: false })
    expect(useAgentStore.getState().activeConversationId).toBe(otherId)
    expect(useAgentStore.getState().conversations[result.sessionId!]?.input).toBe('稍后讨论的草稿')
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('creates a real CodexHost session and focuses it when send=true', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef })
    useCodexHostSessionStore.setState({
      workspaces: {
        [remoteKey]: {
          selectedSessionId: 'remote-src',
          data: {
            sessions: [
              {
                id: 'remote-src',
                machineId: 'mac-mini',
                workspacePath: remoteRef.path,
                title: '原会话',
                harness: 'antigravity',
                harnessName: 'Antigravity',
                createdAt: 1,
                updatedAt: 1,
              },
            ],
          } as never,
        },
      },
    })
    mocks.createCodexHostSession.mockResolvedValueOnce({
      success: true,
      value: { id: 'remote-new', turnId: 'turn-1' },
    })

    const result = await handleAgentOpenSessionRequest({
      requestId: 'req-remote-1',
      workspaceKind: 'codexhost',
      workspaceKey: remoteKey,
      sourceConversationId: 'remote-src',
      title: 'Claude SDK 评估',
      prompt: '请检查主进程依赖',
      send: true,
      focus: true,
    })

    expect(mocks.createCodexHostSession).toHaveBeenCalledWith({
      ref: remoteRef,
      harness: 'antigravity',
      text: '请检查主进程依赖',
    })
    expect(result).toEqual({
      requestId: 'req-remote-1',
      ok: true,
      mode: 'started',
      sessionId: 'remote-new',
      focused: true,
    })
    expect(useCodexHostSessionStore.getState().workspaces[remoteKey]?.selectedSessionId).toBe(
      'remote-new',
    )
    expect(mocks.revealAgentChatAndFocus).toHaveBeenCalledTimes(1)
  })

  it('opens CodexHost blank draft with prefilled prompt when send=false and protects existing drafts', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef })
    useCodexHostSessionStore.setState({
      workspaces: { [remoteKey]: { selectedSessionId: 'remote-src' } },
    })

    const draftResult = await handleAgentOpenSessionRequest({
      requestId: 'req-remote-draft',
      workspaceKind: 'codexhost',
      workspaceKey: remoteKey,
      sourceConversationId: 'remote-src',
      prompt: '先整理好的上下文',
      send: false,
      harness: 'claude-code',
      focus: true,
    })

    const draftKey = codexHostDraftKey(remoteRef, null)
    expect(draftResult).toMatchObject({ ok: true, mode: 'draft', sessionId: null, focused: true })
    expect(useCodexHostSessionStore.getState().drafts[draftKey]?.text).toBe('先整理好的上下文')
    expect(useCodexHostSessionStore.getState().draftHarness[remoteKey]).toEqual({
      id: 'claude-code',
      path: remoteRef.path,
    })
    expect(useCodexHostSessionStore.getState().workspaces[remoteKey]?.selectedSessionId).toBeNull()

    // Second request with different text must not clobber existing unsent draft.
    const conflictResult = await handleAgentOpenSessionRequest({
      requestId: 'req-remote-conflict',
      workspaceKind: 'codexhost',
      workspaceKey: remoteKey,
      sourceConversationId: 'remote-src',
      prompt: '另一段草稿内容',
      send: false,
      focus: true,
    })
    expect(conflictResult).toMatchObject({ ok: false, code: 'DRAFT_CONFLICT' })
    expect(useCodexHostSessionStore.getState().drafts[draftKey]?.text).toBe('先整理好的上下文')
  })

  it('does not steal focus if user switches CodexHost session while createSession is in flight', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef })
    useCodexHostSessionStore.setState({
      workspaces: { [remoteKey]: { selectedSessionId: 'remote-src' } },
    })
    let resolveCreate!: (value: unknown) => void
    mocks.createCodexHostSession.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCreate = resolve
        }),
    )

    const pending = handleAgentOpenSessionRequest({
      requestId: 'req-remote-race',
      workspaceKind: 'codexhost',
      workspaceKey: remoteKey,
      sourceConversationId: 'remote-src',
      prompt: '慢网络新建会话',
      send: true,
      focus: true,
    })

    // User switches to another session before RPC completes.
    useCodexHostSessionStore.setState({
      workspaces: { [remoteKey]: { selectedSessionId: 'remote-other' } },
    })
    resolveCreate({ success: true, value: { id: 'remote-new', turnId: 't-1' } })

    const result = await pending
    expect(result).toMatchObject({
      ok: true,
      mode: 'started',
      sessionId: 'remote-new',
      focused: false,
    })
    expect(useCodexHostSessionStore.getState().workspaces[remoteKey]?.selectedSessionId).toBe(
      'remote-other',
    )
  })

  it('holds createdSessionId on ambiguous remote delivery instead of duplicating into blank draft', async () => {
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteRef })
    useCodexHostSessionStore.setState({
      workspaces: { [remoteKey]: { selectedSessionId: 'remote-src' } },
      held: {},
    })
    mocks.createCodexHostSession.mockResolvedValueOnce({
      success: false,
      error: {
        code: 'DELIVERY_UNKNOWN',
        message: '送达待核对',
        createdSessionId: 'remote-partial',
        pendingMessageId: 'msg-99',
      },
    })

    const result = await handleAgentOpenSessionRequest({
      requestId: 'req-remote-partial',
      workspaceKind: 'codexhost',
      workspaceKey: remoteKey,
      sourceConversationId: 'remote-src',
      prompt: '待核对的首句',
      send: true,
      focus: true,
    })

    expect(result).toMatchObject({
      ok: false,
      mode: 'draft',
      sessionId: 'remote-partial',
      focused: true,
      code: 'CREATE_FAILED',
    })
    expect(useCodexHostSessionStore.getState().workspaces[remoteKey]?.selectedSessionId).toBe(
      'remote-partial',
    )
    expect(useCodexHostSessionStore.getState().held['remote-partial']).toMatchObject({
      messageId: 'msg-99',
      submitted: { text: '待核对的首句', images: [] },
    })
    expect(
      useCodexHostSessionStore.getState().drafts[codexHostDraftKey(remoteRef, null)],
    ).toBeUndefined()
  })
})
