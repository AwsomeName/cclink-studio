import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentConversationState } from '../agent-conversations/conversation-state'
import { useAgentStore } from '../../stores/agent-store'
import {
  createConversationTerminalCommands,
  findCodeBlockSession,
} from './conversation-terminal-command'
import type { CommandContext } from '../context-actions/context-target'

import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { TerminalSessionSnapshot, TerminalSubmitCommandResult } from '@shared/ipc/terminal'
import type { CodexHostSessionView } from '@shared/codexhost-session'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { useTabStore } from '../../stores/tab-store'
import { useAppPageStore } from '../../stores/app-page-store'
import { remoteAgentComposerKey } from '../cclink-remote/remote-message-queue-state'

const original = useAgentStore.getState()
const originalWorkspace = useWorkspaceStore.getState()
const originalCclink = useCclinkStore.getState()
const originalCodexHost = useCodexHostSessionStore.getState()
const originalTerminal = useTerminalStore.getState()
const originalTabs = useTabStore.getState()
const originalAppPage = useAppPageStore.getState()
afterEach(() => {
  useAgentStore.setState(original, true)
  useWorkspaceStore.setState(originalWorkspace, true)
  useCclinkStore.setState(originalCclink, true)
  useCodexHostSessionStore.setState(originalCodexHost, true)
  useTerminalStore.setState(originalTerminal, true)
  useTabStore.setState(originalTabs, true)
  useAppPageStore.setState(originalAppPage, true)
  vi.unstubAllGlobals()
})

describe('conversation terminal command boundary', () => {
  it('locates duplicate message and code coordinates only within the original project', () => {
    const source = { conversationId: 'c', messageId: 'm', contentIndex: 0, line: 1 }
    const session = (path: string) => ({
      sessionId: path,
      createdAt: 1,
      updatedAt: 1,
      status: 'running' as const,
      codeBlockSource: source,
      runtime: {
        location: 'local' as const,
        transport: 'local' as const,
        backend: 'local-shell' as const,
        workspaceRef: { kind: 'local' as const, path },
      },
    })
    const sessions = [session('/a'), session('/b')]
    expect(findCodeBlockSession(source, '/b', sessions)?.sessionId).toBe('/b')
    expect(findCodeBlockSession(source, '/c', sessions)).toBeUndefined()
  })
  it('only enables a finished assistant shell block in its local Codex or Claude workspace', () => {
    const conversation = createAgentConversationState('chat', {
      workspaceRef: { kind: 'local', path: '/workspace/a' },
    })
    const message = {
      id: 'message',
      role: 'assistant' as const,
      rawText: '',
      timestamp: 1,
      content: [{ type: 'text' as const, text: '```sh\npwd\n```' }],
    }
    conversation.messages = [message]
    useAgentStore.setState({ conversations: { chat: conversation } })
    const command = createConversationTerminalCommands()[0]
    const context: CommandContext = {
      source: 'toolbar',
      target: {
        kind: 'message',
        conversationId: 'chat',
        messageId: 'message',
        workspaceKey: '/workspace/a',
        codeBlock: { contentIndex: 0, line: 0 },
      },
    }
    expect(command.enabled?.(context)).toBe(true)
    expect(
      command.enabled?.({
        ...context,
        target: { ...context.target!, workspaceKey: '/workspace/b' } as typeof context.target,
      }),
    ).toBe(false)
    conversation.messages = [{ ...message, isStreaming: true }]
    expect(command.enabled?.(context)).toBe(false)
    conversation.messages = [{ ...message, role: 'user' }]
    expect(command.enabled?.(context)).toBe(false)
    conversation.messages = [message]
    conversation.runtimeBinding = { kind: 'acp', implementationId: 'codex-acp' }
    expect(command.enabled?.(context)).toBe(false)
    conversation.runtimeBinding = { kind: 'codex' }
    expect(command.enabled?.(context)).toBe(true)
    conversation.hubSource = 'example/hub'
    expect(command.enabled?.(context)).toBe(true)
    conversation.hubSource = null
    conversation.runtimeBinding = { kind: 'claude-local' }
    expect(command.enabled?.(context)).toBe(true)
    conversation.runtimeBinding = { kind: 'claude-code' }
    expect(command.enabled?.(context)).toBe(true)
    conversation.runtime.workspaceRef = { kind: 'global' }
    expect(command.enabled?.(context)).toBe(false)
  })
})

describe('remote conversation command ownership', () => {
  const ref: RemoteWorkspaceRef = {
    kind: 'remote',
    transport: 'cclink',
    endpointId: 'device',
    workspaceId: 'project',
    path: '/root/a',
  }
  const source = {
    conversationId: 'chat',
    messageId: 'reply',
    contentIndex: 0,
    line: 0,
    inlineIndex: 0,
  }
  const otherRoots = [
    { ...ref, path: '/root/b' },
    { ...ref, endpointId: 'other' },
  ]
  it('keeps identical message coordinates separate when the device or bound root changes', () => {
    const session = {
      sessionId: 'existing',
      status: 'running' as const,
      createdAt: 1,
      updatedAt: 1,
      codeBlockSource: source,
      runtime: {
        location: 'remote' as const,
        transport: 'cclink' as const,
        backend: 'remote-shell' as const,
        workspaceRef: ref,
        endpointId: ref.endpointId,
        cwd: ref.path,
      },
    }
    expect(findCodeBlockSession(source, workspaceRefKey(ref), [session], ref)).toBe(session)
    for (const other of otherRoots)
      expect(findCodeBlockSession(source, workspaceRefKey(other), [session], other)).toBeUndefined()
  })

  it('requires a live PTY and the completed original reply, never a draft or a different device', () => {
    const message = { id: 'reply', type: 'agentText' as const, content: '`pwd`', timestamp: 1 }
    const session = {
      id: 'chat',
      serverId: ref.endpointId,
      workspacePath: ref.path,
      workspaceId: ref.workspaceId,
      status: 'idle' as const,
      name: 'chat',
      createdAt: 1,
      updatedAt: 1,
      contextUsage: 0,
      messageCount: 1,
    }
    const key = remoteAgentComposerKey(ref, 'chat')
    const online = {
      state: 'online' as const,
      compatibility: 'compatible' as const,
      capabilities: {
        file: { read: true, tree: true, write: false, create: false, rename: false, delete: false },
        shell: { pty: true },
        agent: { session: true, stream: true },
      },
    }
    useWorkspaceStore.setState({ activeWorkspaceRef: ref, remoteStatus: online })
    useCclinkStore.setState({
      session: { loggedIn: true, user: null },
      realtime: { state: 'online' },
      sessions: [session],
      messages: { [key]: [message] },
    })
    const command = createConversationTerminalCommands()[0]
    const enabled = (workspaceKey = workspaceRefKey(ref)) =>
      command.enabled?.({
        source: 'toolbar',
        target: {
          kind: 'message',
          workspaceKey,
          conversationId: 'chat',
          messageId: 'reply',
          remoteCommandWorkspace: ref,
          codeBlock: { contentIndex: 0, line: 0, inlineIndex: 0 },
        },
      })
    expect(enabled()).toBe(true)
    expect(enabled(key)).toBe(false)
    for (const activeWorkspaceRef of otherRoots) {
      useWorkspaceStore.setState({ activeWorkspaceRef })
      expect(enabled()).toBe(false)
    }
    useWorkspaceStore.setState({
      activeWorkspaceRef: ref,
      remoteStatus: { ...online, capabilities: { ...online.capabilities, shell: { pty: false } } },
    })
    expect(enabled()).toBe(false)
    useWorkspaceStore.setState({ remoteStatus: online })
    for (const status of ['active', 'archived'] as const) {
      useCclinkStore.setState({ sessions: [{ ...session, status }] })
      expect(enabled()).toBe(false)
    }
    useCclinkStore.setState({ sessions: [session], realtime: { state: 'offline' } })
    expect(enabled()).toBe(false)
    useCclinkStore.setState({
      realtime: { state: 'online' },
      messages: { [key]: [{ ...message, type: 'user' }] },
    })
    expect(enabled()).toBe(false)
  })

  it('supports CodexHost remote replies and enforces device, PTY, session and link guards', () => {
    const codexRef: RemoteWorkspaceRef = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'mac-mini',
      workspaceId: '/srv/repo',
      path: '/srv/repo',
    }
    const online = {
      state: 'online' as const,
      compatibility: 'compatible' as const,
      capabilities: {
        file: { read: true, tree: true, write: false, create: false, rename: false, delete: false },
        shell: { pty: true },
        agent: { session: true, stream: true },
      },
    }
    const session = {
      id: 'host-chat',
      machineId: codexRef.endpointId,
      workspacePath: codexRef.path,
      harness: 'codex' as const,
      title: 'Host chat',
      origin: 'studio' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    const messageId = JSON.stringify(['turn-1', 'reason-1'])
    const makeView = (overrides?: Partial<CodexHostSessionView>): CodexHostSessionView => ({
      session,
      link: 'online',
      epoch: 'e1',
      interactions: [],
      turns: [
        {
          id: 'turn-1',
          state: 'completed',
          startedAt: 1,
          items: [
            { kind: 'reasoning', id: 'reason-1', text: 'check branch' },
            {
              kind: 'assistant',
              id: 'reply-1',
              text: '```sh\ngit push origin cla-signatures && git branch -D cla-signatures\n```',
            },
          ],
        },
      ],
      ...overrides,
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: codexRef, remoteStatus: online })
    useCodexHostSessionStore.setState({
      links: { [codexRef.endpointId]: 'online' },
      workspaces: {
        [workspaceRefKey(codexRef)!]: {
          selectedSessionId: session.id,
          data: {
            link: 'online',
            machineName: 'Mac Mini',
            chatEnabled: true,
            sessions: [session],
            harnesses: [],
          },
        },
      },
      views: { [session.id]: makeView() },
    })
    const command = createConversationTerminalCommands()[0]
    const context = (workspaceKey = workspaceRefKey(codexRef)!): CommandContext => ({
      source: 'toolbar',
      target: {
        kind: 'message',
        workspaceKey,
        conversationId: session.id,
        messageId,
        remoteCommandWorkspace: codexRef,
        codeBlock: { contentIndex: 1, line: 0 },
      },
    })
    expect(command.enabled?.(context())).toBe(true)
    expect(command.enabled?.(context('/srv/other'))).toBe(false)

    useWorkspaceStore.setState({
      activeWorkspaceRef: codexRef,
      remoteStatus: { ...online, capabilities: { ...online.capabilities, shell: { pty: false } } },
    })
    expect(command.enabled?.(context())).toBe(false)

    useWorkspaceStore.setState({ activeWorkspaceRef: codexRef, remoteStatus: online })
    useCodexHostSessionStore.setState({ links: { [codexRef.endpointId]: 'offline' } })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      links: { [codexRef.endpointId]: 'online' },
      localOffline: { [codexRef.endpointId]: true },
    })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      localOffline: {},
      restoring: { [session.id]: true },
    })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      restoring: {},
      viewErrors: { [session.id]: 'load failed' },
    })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      viewErrors: {},
      views: { [session.id]: makeView({ removed: true }) },
    })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      views: { [session.id]: makeView({ session: { ...session, archivedAt: 10 } }) },
    })
    expect(command.enabled?.(context())).toBe(false)

    useCodexHostSessionStore.setState({
      views: {
        [session.id]: makeView({
          turns: [{ ...makeView().turns[0], state: 'running' }],
        }),
      },
    })
    expect(command.enabled?.(context())).toBe(false)
  })

  it('starts a CodexHost remote terminal tab and cancels stale confirmations when link drops', async () => {
    const codexRef: RemoteWorkspaceRef = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'mac-mini',
      workspaceId: '/srv/repo',
      path: '/srv/repo',
    }
    const online = {
      state: 'online' as const,
      compatibility: 'compatible' as const,
      capabilities: {
        file: { read: true, tree: true, write: false, create: false, rename: false, delete: false },
        shell: { pty: true },
        agent: { session: true, stream: true },
      },
    }
    const session = {
      id: 'host-chat',
      machineId: codexRef.endpointId,
      workspacePath: codexRef.path,
      harness: 'codex' as const,
      title: 'Host chat',
      origin: 'studio' as const,
      createdAt: 1,
      updatedAt: 1,
    }
    const messageId = JSON.stringify(['turn-1', 'reply-1'])
    let sessions: TerminalSessionSnapshot[] = []
    const recordLifecycleEvent = vi.fn(async (input) => {
      sessions = [
        {
          sessionId: input.terminalSessionId,
          runtime: input.runtime,
          codeBlockSource: input.codeBlockSource,
          permissionPolicy: input.permissionPolicy,
          closePolicy: input.closePolicy,
          status: 'idle',
          createdAt: 1,
          updatedAt: 1,
          attachable: false,
        },
      ]
      return { success: true }
    })
    const resolveCommandConfirmation = vi.fn(async () => ({ success: true }))
    const submitCommand = vi.fn(async (input): Promise<TerminalSubmitCommandResult> => {
      sessions = sessions.map((item) =>
        item.sessionId === input.terminalSessionId
          ? {
              ...item,
              status: 'running',
              processId: 'codexhost:term-1',
              attachable: true,
              updatedAt: 2,
            }
          : item,
      )
      return {
        success: true,
        status: 'accepted',
        risk: 'network',
        execution: 'started',
        message: 'started',
      }
    })
    vi.stubGlobal('window', {
      cclinkStudio: {
        remote: {
          getStatus: vi.fn(async () => ({ ref: codexRef, ...online })),
        },
        terminal: {
          listSessions: vi.fn(async () => sessions),
          recordLifecycleEvent,
          submitCommand,
          resolveCommandConfirmation,
        },
      },
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: codexRef, remoteStatus: online })
    useCodexHostSessionStore.setState({
      links: { [codexRef.endpointId]: 'online' },
      workspaces: {
        [workspaceRefKey(codexRef)!]: {
          selectedSessionId: session.id,
          data: {
            link: 'online',
            machineName: 'Mac Mini',
            chatEnabled: true,
            sessions: [session],
            harnesses: [],
          },
        },
      },
      views: {
        [session.id]: {
          session,
          link: 'online',
          epoch: 'e1',
          interactions: [],
          turns: [
            {
              id: 'turn-1',
              state: 'completed',
              startedAt: 1,
              items: [
                {
                  kind: 'assistant',
                  id: 'reply-1',
                  text: '```sh\ngit push origin cla-signatures && git branch -D cla-signatures\n```',
                },
              ],
            },
          ],
        },
      },
    })
    const command = createConversationTerminalCommands()[0]
    await command.action({
      source: 'toolbar',
      target: {
        kind: 'message',
        workspaceKey: workspaceRefKey(codexRef)!,
        conversationId: session.id,
        messageId,
        remoteCommandWorkspace: codexRef,
        codeBlock: { contentIndex: 0, line: 0 },
      },
    })
    expect(recordLifecycleEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'created',
        runtime: expect.objectContaining({
          location: 'remote',
          transport: 'codexhost',
          backend: 'remote-shell',
          cwd: codexRef.path,
          endpointId: codexRef.endpointId,
        }),
      }),
    )
    expect(submitCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'git push origin cla-signatures && git branch -D cla-signatures',
        actor: 'user',
        workspaceKey: workspaceRefKey(codexRef),
      }),
    )
    const opened = useTabStore.getState().tabs.find((tab) => tab.type === 'terminal')
    expect(opened?.terminal?.runtime).toMatchObject({
      location: 'remote',
      transport: 'codexhost',
      backend: 'remote-shell',
      cwd: codexRef.path,
      endpointId: codexRef.endpointId,
    })

    // Dropping the CodexHost link during confirmation must reject the stale request.
    sessions = []
    useTerminalStore.setState({ sessions: [], pendingConfirmations: [] })
    let releaseSubmit!: () => void
    submitCommand.mockImplementationOnce(
      (input) =>
        new Promise((resolve) => {
          useTerminalStore.getState().addPendingConfirmation({
            id: 'confirm-1',
            terminalSessionId: input.terminalSessionId,
            workspaceKey: workspaceRefKey(codexRef)!,
            command: input.command,
            actor: 'user',
            risk: 'network',
            reason: 'network push',
            cwd: codexRef.path,
            runtime: {
              location: 'remote',
              transport: 'codexhost',
              backend: 'remote-shell',
              workspaceRef: codexRef,
              cwd: codexRef.path,
              endpointId: codexRef.endpointId,
            },
            createdAt: 1,
            expiresAt: Date.now() + 60_000,
          })
          releaseSubmit = () => resolve({ success: false, status: 'denied', error: '已取消' })
        }),
    )
    const run = command.action({
      source: 'toolbar',
      target: {
        kind: 'message',
        workspaceKey: workspaceRefKey(codexRef)!,
        conversationId: session.id,
        messageId,
        remoteCommandWorkspace: codexRef,
        codeBlock: { contentIndex: 0, line: 0 },
      },
    })
    await vi.waitFor(() => {
      expect(useTerminalStore.getState().pendingConfirmations).toHaveLength(1)
    })
    useCodexHostSessionStore.setState({ links: { [codexRef.endpointId]: 'offline' } })
    expect(resolveCommandConfirmation).toHaveBeenCalledWith('confirm-1', false)
    releaseSubmit()
    await expect(run).rejects.toThrow('已取消')
  })
})
