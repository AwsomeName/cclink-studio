import { remoteAgentComposerKey } from '../features/cclink-remote/remote-message-queue-state'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CclinkRemoteSession } from '@shared/cclink'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from './workspace-store'
import { useCclinkStore } from './cclink-store'

const workspaceRef = remoteWorkspaceRef({
  endpointId: 'endpoint-1',
  workspaceId: 'workspace-1',
  path: '/workspace',
})

function session(id: string): CclinkRemoteSession {
  return {
    id,
    name: '远程会话',
    workspaceId: workspaceRef.workspaceId,
    workspacePath: workspaceRef.path,
    serverId: workspaceRef.endpointId,
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
    messageCount: 0,
    contextUsage: 0,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  useCclinkStore.setState(useCclinkStore.getInitialState(), true)
})

describe('cclink session selection ownership', () => {
  it('updates a timed-out question in place without moving it after later conversation text', () => {
    const question = {
      type: 'userQuestion' as const,
      id: 'question-1',
      timestamp: 1,
      requestId: 'run-1',
      toolUseId: 'tool-1',
      questions: [{ id: 'market', question: '哪个市场？' }],
    }
    useCclinkStore.setState({
      sessions: [session('session-1')],
      messages: {
        [remoteAgentComposerKey(workspaceRef, 'session-1')]: [
          question,
          { type: 'agentText', id: 'text-1', timestamp: 2, content: '请选择' },
        ],
      },
    })
    useCclinkStore.getState().handleRealtimeEvent({
      type: 'conversation',
      serverId: workspaceRef.endpointId,
      sessionId: 'session-1',
      phase: 'message',
      message: { ...question, status: 'expired' },
    })
    expect(
      useCclinkStore
        .getState()
        .messages[remoteAgentComposerKey(workspaceRef, 'session-1')].map((item) => item.id),
    ).toEqual(['question-1', 'text-1'])
    expect(
      useCclinkStore.getState().messages[remoteAgentComposerKey(workspaceRef, 'session-1')][0],
    ).toMatchObject({ status: 'expired' })
    expect(useCclinkStore.getState().sessions[0].status).toBe('idle')
  })

  it('restores a signed-in session without starting the realtime connection', async () => {
    const connectRealtime = vi.fn()
    vi.stubGlobal('window', {
      cclinkStudio: {
        auth: {
          getServiceStatus: vi.fn().mockResolvedValue({ configured: true }),
          checkSession: vi.fn().mockResolvedValue({
            loggedIn: true,
            user: { id: 'user-1', phone: '13800000000' },
          }),
          onSessionChanged: vi.fn(() => () => undefined),
        },
        cclink: {
          connectRealtime,
          onRealtimeStatus: vi.fn(() => () => undefined),
          onRealtimeEvent: vi.fn(() => () => undefined),
        },
      },
    })
    useCclinkStore.setState(useCclinkStore.getInitialState(), true)

    await useCclinkStore.getState().initialize()

    expect(useCclinkStore.getState().session.loggedIn).toBe(true)
    expect(useCclinkStore.getState().realtime.state).toBe('idle')
    expect(connectRealtime).not.toHaveBeenCalled()
  })

  it('blocks background connections after signing in from the title bar', async () => {
    const phoneLogin = vi.fn().mockResolvedValue({ success: true, user: { id: 'user-1' } })
    const connectRealtime = vi.fn().mockResolvedValue({ state: 'online' })
    const listServers = vi.fn().mockResolvedValue([])
    vi.stubGlobal('window', {
      cclinkStudio: { auth: { phoneLogin }, cclink: { connectRealtime, listServers } },
    })
    useCclinkStore.setState({ initialized: true, service: { configured: true } })
    const store = useCclinkStore.getState()
    await expect(store.login('13800000000', '123456', 'account')).resolves.toBe(true)
    expect(phoneLogin).toHaveBeenCalledWith('13800000000', '123456', 'account')
    await expect(store.connectRealtime()).resolves.toBe(false)
    expect(connectRealtime).not.toHaveBeenCalled()
    expect(listServers).not.toHaveBeenCalled()
    await expect(store.connectRealtime('register-device')).resolves.toBe(true)
    expect(connectRealtime).toHaveBeenCalledWith('register-device')
    expect(listServers).toHaveBeenCalledOnce()
  })

  it('starts the realtime connection only after an explicit request', async () => {
    const connectRealtime = vi.fn().mockResolvedValue({ state: 'online' })
    const listServers = vi.fn().mockResolvedValue([])
    vi.stubGlobal('window', {
      cclinkStudio: {
        cclink: { connectRealtime, listServers },
      },
    })
    useCclinkStore.setState({
      initialized: true,
      service: { configured: true },
      session: {
        loggedIn: true,
        user: {
          id: 'user-1',
          nickname: '测试用户',
          avatarUrl: '',
          phone: '13800000000',
          loginMethod: 'phone',
          lastLoginAt: 1,
        },
      },
      realtime: { state: 'idle' },
    })

    await expect(useCclinkStore.getState().connectRealtime()).resolves.toBe(true)

    expect(connectRealtime).toHaveBeenCalledOnce()
    expect(listServers).toHaveBeenCalledOnce()
    expect(useCclinkStore.getState().realtime.state).toBe('online')
  })

  it('can create an idle session without changing the visible selection', async () => {
    const created = session('created')
    vi.stubGlobal('window', {
      cclinkStudio: { cclink: { createSession: vi.fn().mockResolvedValue(created) } },
    })
    useCclinkStore.setState({ selectedSessionId: 'visible-session' })

    await useCclinkStore.getState().createSession(workspaceRef, '新远程会话', { select: false })

    expect(useCclinkStore.getState().sessions).toContainEqual(created)
    expect(useCclinkStore.getState().selectedSessionId).toBe('visible-session')
  })

  it('preserves the existing create-and-select behavior for other callers', async () => {
    const created = session('created-and-selected')
    vi.stubGlobal('window', {
      cclinkStudio: { cclink: { createSession: vi.fn().mockResolvedValue(created) } },
    })

    await useCclinkStore.getState().createSession(workspaceRef, '新远程会话')

    expect(useCclinkStore.getState().selectedSessionId).toBe(created.id)
  })

  it.each([true, false])(
    '创建回执保留用户后选的会话（切换工作空间=%s）',
    async (switchWorkspace) => {
      const previous = useWorkspaceStore.getState()
      let finish!: (value: CclinkRemoteSession) => void
      vi.stubGlobal('window', {
        cclinkStudio: {
          cclink: {
            createSession: () =>
              new Promise((resolve) => {
                finish = resolve
              }),
          },
        },
      })
      try {
        useWorkspaceStore.setState({ activeWorkspaceRef: workspaceRef, generation: 1 })
        const creating = useCclinkStore.getState().createSession(workspaceRef)
        if (switchWorkspace)
          useWorkspaceStore.setState({
            activeWorkspaceRef: { ...workspaceRef, workspaceId: 'b' },
            generation: 2,
          })
        useCclinkStore.getState().selectSession('user-selected')
        finish(session('created'))
        await creating
        const result = useCclinkStore.getState()
        expect(result.selectedSessionId).toBe('user-selected')
        expect(result.sessions.some((s) => s.id === 'created')).toBe(!switchWorkspace)
      } finally {
        useWorkspaceStore.setState(previous, true)
      }
    },
  )

  it('keeps remote Agent drafts scoped by workspace and only clears the submitted version', () => {
    const store = useCclinkStore.getState()
    store.setRemoteAgentDraft('workspace-a', 'first draft')
    store.setRemoteAgentDraft('workspace-b', 'other project')
    store.setRemoteAgentDraft('workspace-a', 'edited while sending')

    store.clearRemoteAgentDraft('workspace-a', 'first draft')
    expect(useCclinkStore.getState().remoteAgentDrafts).toEqual({
      'workspace-a': 'edited while sending',
      'workspace-b': 'other project',
    })

    store.clearRemoteAgentDraft('workspace-a', 'edited while sending')
    expect(useCclinkStore.getState().remoteAgentDrafts).toEqual({
      'workspace-b': 'other project',
    })
  })

  it('keeps transient remote images scoped by workspace and clears only submitted attachments', () => {
    const first = {
      id: 'image-1',
      name: 'first.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    const second = { ...first, id: 'image-2', name: 'second.png' }
    const later = { ...first, id: 'image-3', name: 'later.png' }
    const store = useCclinkStore.getState()

    store.addRemoteAgentImages('workspace-a', [first, second])
    store.addRemoteAgentImages('workspace-b', [later])
    store.clearRemoteAgentImages('workspace-a', [first.id])

    expect(useCclinkStore.getState().remoteAgentImages).toEqual({
      'workspace-a': [second],
      'workspace-b': [later],
    })
    store.removeRemoteAgentImage('workspace-a', second.id)
    expect(useCclinkStore.getState().remoteAgentImages).toEqual({
      'workspace-b': [later],
    })
  })

  it('sends remote image bytes only through the bounded CCLink message IPC', async () => {
    const image = {
      id: 'image-1',
      name: 'screen.png',
      mediaType: 'image/png' as const,
      data: 'AQID',
      size: 3,
    }
    const sendAgentMessage = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', { cclinkStudio: { cclink: { sendAgentMessage } } })

    await expect(
      useCclinkStore
        .getState()
        .sendAgentMessage(
          workspaceRef,
          'session-1',
          '',
          [image],
          '6e168c6e-82d8-4c8c-8092-1a3666704368',
        ),
    ).resolves.toBe(true)

    expect(sendAgentMessage).toHaveBeenCalledWith({
      ref: workspaceRef,
      sessionId: 'session-1',
      content: '',
      images: [image],
      imageUploadId: '6e168c6e-82d8-4c8c-8092-1a3666704368',
    })
  })

  it('releases the local active projection after the user stops remote tracking', async () => {
    const stopTrackingAgentRun = vi.fn().mockResolvedValue({ success: true })
    const listMessages = vi.fn().mockResolvedValue([
      {
        type: 'system',
        id: 'tracking-stopped',
        content: '已停止在 Studio 中跟踪这条远程任务；这不代表远端已取消。',
        timestamp: 2,
      },
    ])
    vi.stubGlobal('window', {
      cclinkStudio: { cclink: { stopTrackingAgentRun, listMessages } },
    })
    useCclinkStore.setState({ sessions: [{ ...session('session-1'), status: 'active' }] })

    await expect(
      useCclinkStore.getState().stopTrackingAgentRun(workspaceRef, 'session-1'),
    ).resolves.toBe(true)

    expect(stopTrackingAgentRun).toHaveBeenCalledWith({ ref: workspaceRef, sessionId: 'session-1' })
    expect(useCclinkStore.getState().sessions[0]?.status).toBe('idle')
    expect(
      useCclinkStore.getState().messages[remoteAgentComposerKey(workspaceRef, 'session-1')]?.[0],
    ).toMatchObject({
      type: 'system',
      id: 'tracking-stopped',
    })
  })

  it('keeps a remote session active when tool and text message events arrive', () => {
    useCclinkStore.setState({ sessions: [{ ...session('session-1'), status: 'active' }] })

    useCclinkStore.getState().handleRealtimeEvent({
      type: 'conversation',
      serverId: workspaceRef.endpointId,
      sessionId: 'session-1',
      phase: 'message',
      message: {
        type: 'agentTool',
        id: 'tool-1',
        timestamp: 2,
        tool: { id: 'use-1', name: 'Bash', state: 'executing' },
      },
    })

    expect(useCclinkStore.getState().sessions[0]?.status).toBe('active')
    expect(
      useCclinkStore.getState().messages[remoteAgentComposerKey(workspaceRef, 'session-1')],
    ).toHaveLength(1)
  })

  it('only releases the active projection for a lifecycle terminal event', () => {
    useCclinkStore.setState({ sessions: [{ ...session('session-1'), status: 'active' }] })

    useCclinkStore.getState().handleRealtimeEvent({
      type: 'conversation',
      serverId: workspaceRef.endpointId,
      sessionId: 'session-1',
      phase: 'completed',
    })

    expect(useCclinkStore.getState().sessions[0]?.status).toBe('idle')
  })
})

describe('CCLink history shared by the sidebar and a pinned tab', () => {
  const tool = {
    type: 'agentTool' as const,
    id: 'tool',
    timestamp: 1,
    tool: {
      id: 'edit',
      name: 'edit',
      state: 'pending' as const,
      requestId: 'r',
      requiresApproval: true,
    },
  }
  const resolved = {
    ...tool,
    tool: { ...tool.tool, requiresApproval: false, approvalResolved: true },
  }
  const text = { type: 'agentText' as const, id: 'reply', content: '最新', timestamp: 2 }
  const store = useCclinkStore.getState
  function pendingRead() {
    let finish!: (messages: unknown[]) => void
    const listMessages = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
      .mockResolvedValue([resolved])
    vi.stubGlobal('window', {
      cclinkStudio: { cclink: { listMessages }, auth: { logout: async () => {} } },
    })
    useCclinkStore.setState({
      sessions: [session('a')],
      messages: { [remoteAgentComposerKey(workspaceRef, 'a')]: [tool] },
    })
    return (messages: unknown[]) => finish(messages)
  }

  it('drops late history and clears old selection while the same remote id resolves another path', async () => {
    const finish = pendingRead()
    useCclinkStore.setState({ activeSessionsRef: workspaceRef, selectedSessionId: 'a' })
    const old = store().loadMessages('a')
    const next = { ...workspaceRef, path: '/elsewhere' }
    window.cclinkStudio.cclink.listSessions = vi.fn(async () => [session('a')])
    const loading = store().loadSessions(next)
    expect(store().sessions).toEqual([])
    expect(store().selectedSessionId).toBeNull()
    finish([text])
    await Promise.all([old, loading])
    expect(store().sessions).toEqual([])
    expect(store().messages[remoteAgentComposerKey(workspaceRef, 'a')]).not.toContainEqual(text)
  })
  it('keeps a late stop receipt and message out of a rebound session', async () => {
    let finish!: () => void
    const stopTrackingAgentRun = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ success: true })
        }),
    )
    const listMessages = vi.fn().mockResolvedValue([text])
    vi.stubGlobal('window', { cclinkStudio: { cclink: { stopTrackingAgentRun, listMessages } } })
    const active = { ...session('a'), status: 'active' as const }
    const next = { ...workspaceRef, path: '/other' }
    const rebound = { ...active, workspacePath: next.path }
    useCclinkStore.setState({ activeSessionsRef: workspaceRef, sessions: [active] })
    const pending = store().stopTrackingAgentRun(workspaceRef, 'a')
    useCclinkStore.setState({ activeSessionsRef: next, sessions: [rebound] })
    finish()
    await pending
    expect(store().sessions).toEqual([rebound])
    expect(listMessages).not.toHaveBeenCalled()
    store().handleRealtimeEvent({
      type: 'conversation',
      serverId: workspaceRef.endpointId,
      sessionId: 'a',
      ref: workspaceRef,
      phase: 'completed',
      message: tool,
    })
    expect(store().sessions).toEqual([rebound])
    expect(store().messages[remoteAgentComposerKey(next, 'a')]).toBeUndefined()
    expect(store().messages[remoteAgentComposerKey(workspaceRef, 'a')]).toEqual([tool])
  })

  it('restores each directory’s own history after switching back to a reused id', async () => {
    const next = { ...workspaceRef, path: '/elsewhere' }
    const listMessages = vi.fn(async (_id: string, ref: typeof next) =>
      ref.path === next.path ? [text] : [tool],
    )
    const listSessions = vi.fn(async (ref: typeof next) => [
      { ...session('a'), workspacePath: ref.path },
    ])
    vi.stubGlobal('window', { cclinkStudio: { cclink: { listSessions, listMessages } } })
    await store().loadSessions(workspaceRef)
    await store().loadSessions(next)
    expect(listMessages).toHaveBeenLastCalledWith('a', next)
    expect(store().messages[remoteAgentComposerKey(next, 'a')]).toEqual([text])
    await store().loadSessions(workspaceRef)
    expect(store().messages[remoteAgentComposerKey(workspaceRef, 'a')]).toEqual([tool])
    expect(store().messages[remoteAgentComposerKey(next, 'a')]).toEqual([text])
  })

  it('does not reopen an approved tool after a slower initial history read', async () => {
    const finish = pendingRead()
    const tab = store().loadMessages('a')
    await store().loadMessages('a')
    finish([tool])
    await tab
    expect(store().messages[remoteAgentComposerKey(workspaceRef, 'a')]).toEqual([resolved])
  })
  it('retains streaming updates that arrived while the approval was being refreshed', async () => {
    const finish = pendingRead()
    const refresh = store().loadMessages('a')
    store().handleRealtimeEvent({
      type: 'conversation',
      serverId: workspaceRef.endpointId,
      sessionId: 'a',
      phase: 'streaming',
      message: text,
    })
    finish([resolved, { ...text, content: '较早' }])
    await refresh
    expect(store().messages[remoteAgentComposerKey(workspaceRef, 'a')]).toEqual([resolved, text])
  })
  it('does not resurrect a closed account’s history from a late read', async () => {
    const finish = pendingRead()
    const refresh = store().loadMessages('a')
    await store().logout()
    finish([tool])
    await refresh
    expect(store().messages).toEqual({})
  })
})
