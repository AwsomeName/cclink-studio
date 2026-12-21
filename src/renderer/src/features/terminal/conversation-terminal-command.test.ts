import { afterEach, describe, expect, it } from 'vitest'
import { createAgentConversationState } from '../agent-conversations/conversation-state'
import { useAgentStore } from '../../stores/agent-store'
import {
  createConversationTerminalCommands,
  findCodeBlockSession,
} from './conversation-terminal-command'
import type { CommandContext } from '../context-actions/context-target'

import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { remoteAgentComposerKey } from '../cclink-remote/remote-message-queue-state'

const original = useAgentStore.getState()
const originalWorkspace = useWorkspaceStore.getState()
const originalCclink = useCclinkStore.getState()
afterEach(() => {
  useAgentStore.setState(original, true)
  useWorkspaceStore.setState(originalWorkspace, true)
  useCclinkStore.setState(originalCclink, true)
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
    conversation.hubSource = 'readonly'
    expect(command.enabled?.(context)).toBe(false)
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
})
