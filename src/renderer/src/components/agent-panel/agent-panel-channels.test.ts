import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../../features/agent-conversations/view-model'
import {
  conversationInChannel,
  registerAgentPanelChannel,
  resetAgentPanelChannelsForTests,
  showChannel,
  showSessionChannel,
  useChannelOverride,
} from './agent-panel-channels'
import { clearClaimOverRemote, useClaimOverRemote } from './agent-panel-surfaces'

const agentState = useAgentStore.getState()
const uiState = useUIStore.getState()
const workspaceState = useWorkspaceStore.getState()
const project = localWorkspaceRef('/Users/me/project-a')
const other = localWorkspaceRef('/Users/me/project-b')

let defaults: string[] = []
let left = 0

function register(): void {
  registerAgentPanelChannel({
    id: 'bot',
    label: 'Bot',
    owns: (id) => id.startsWith('owner-'),
    useClaimsActive: () => false,
    useBadge: () => 0,
    openDefault: () => {
      const id = defaults.shift()
      if (!id) return false
      useAgentStore.getState().createConversation({ id, activate: true })
      return true
    },
    leave: () => {
      left += 1
    },
    List: () => null as never,
  })
}

function conversation(id: string, ref = project): void {
  useAgentStore.getState().createConversation({
    id,
    activate: false,
    runtime: createConversationRuntimeForWorkspace(ref),
  })
}

const active = () => useAgentStore.getState().activeConversationId

beforeEach(() => {
  resetAgentPanelChannelsForTests()
  defaults = []
  left = 0
  useWorkspaceStore.setState({ activeWorkspaceRef: project })
  useUIStore.setState({ agentContentMode: 'chat' })
  register()
})

afterEach(() => {
  resetAgentPanelChannelsForTests()
  useAgentStore.setState(agentState, true)
  useUIStore.setState(uiState, true)
  useWorkspaceStore.setState(workspaceState, true)
  clearClaimOverRemote()
})

describe('right panel 会话 | Bot channels', () => {
  it('Bot goes back to the last Bot conversation, and 会话 back to the project conversation', () => {
    conversation('plain')
    conversation('owner-desk-1', localWorkspaceRef('/Users/me/my-space'))
    useAgentStore.getState().switchConversation('plain')
    useAgentStore.getState().switchConversation('owner-desk-1')
    expect(conversationInChannel(active())).toBe(true)

    showSessionChannel()
    expect(active()).toBe('plain')
    expect(left).toBe(1)

    showChannel('bot')
    expect(active()).toBe('owner-desk-1')
    expect(useUIStore.getState().agentContentMode).toBe('chat')
  })

  it('会话 picks a conversation of the current project, never one from another project', () => {
    conversation('in-b', other)
    conversation('in-a')
    conversation('owner-desk-1')
    useAgentStore.getState().switchConversation('in-b')
    useAgentStore.getState().switchConversation('owner-desk-1')

    showSessionChannel()
    expect(active()).toBe('in-a')
  })

  it('会话 starts a project conversation when the project has none', () => {
    conversation('owner-desk-1')
    useAgentStore.getState().switchConversation('owner-desk-1')
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/Users/me/empty') })

    showSessionChannel()
    expect(conversationInChannel(active())).toBe(false)
    expect(useAgentStore.getState().conversations[active()]?.runtime.workspaceRef).toEqual(
      localWorkspaceRef('/Users/me/empty'),
    )
  })

  it('Bot with no Bot conversation yet opens the default one on the chat page', () => {
    conversation('plain')
    useAgentStore.getState().switchConversation('plain')
    defaults = ['owner-desk-first']

    showChannel('bot')
    expect(active()).toBe('owner-desk-first')
    expect(useChannelOverride.getState().id).toBeNull()
  })

  it('Bot with no Bot at all shows the Bot list, and leaving the list drops it', () => {
    conversation('plain')
    useAgentStore.getState().switchConversation('plain')

    showChannel('bot')
    expect(active()).toBe('plain')
    expect(useUIStore.getState().agentContentMode).toBe('list')
    expect(useChannelOverride.getState().id).toBe('bot')

    useUIStore.getState().setAgentContentMode('chat')
    expect(useChannelOverride.getState().id).toBeNull()
  })

  it('on the list page, Bot keeps the list and swaps the conversation behind it', () => {
    conversation('plain')
    conversation('owner-desk-1')
    useAgentStore.getState().switchConversation('owner-desk-1')
    useAgentStore.getState().switchConversation('plain')
    useUIStore.setState({ agentContentMode: 'list' })

    showChannel('bot')
    expect(active()).toBe('owner-desk-1')
    expect(useUIStore.getState().agentContentMode).toBe('list')
  })

  it('in a remote project, Bot pins the Bot chat over the remote one and 会话 unpins it', () => {
    const remote = remoteWorkspaceRef({ endpointId: 'mac', workspaceId: 'ws', path: '/srv' })
    conversation('owner-desk-1')
    useAgentStore.getState().switchConversation('owner-desk-1')
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    clearClaimOverRemote()

    showChannel('bot')
    expect(useClaimOverRemote.getState().pin?.conversationId).toBe('owner-desk-1')

    showSessionChannel()
    expect(useClaimOverRemote.getState().pin).toBeNull()
  })
})
