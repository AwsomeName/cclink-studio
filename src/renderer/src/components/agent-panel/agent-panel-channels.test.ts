import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { createConversationRuntimeForWorkspace } from '../../features/agent-conversations/view-model'
import {
  isFeatureConversation,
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
    id: 'demo',
    label: 'demo channel',
    owns: (id) => id.startsWith('demo-'),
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

describe('optional right-panel channels', () => {
  it('keeps owner desks out of ordinary sessions without a registered Bot channel', () => {
    resetAgentPanelChannelsForTests()
    conversation('ordinary-a')
    conversation('owner-desk-1')
    useAgentStore.getState().switchConversation('owner-desk-1')
    expect(isFeatureConversation(active())).toBe(true)
    showSessionChannel()
    expect(active()).toBe('ordinary-a')
  })

  it('remembers the last conversation in each channel', () => {
    conversation('plain')
    conversation('demo-1', localWorkspaceRef('/Users/me/my-space'))
    useAgentStore.getState().switchConversation('plain')
    useAgentStore.getState().switchConversation('demo-1')
    expect(isFeatureConversation(active())).toBe(true)

    showSessionChannel()
    expect(active()).toBe('plain')
    expect(left).toBe(1)

    showChannel('demo')
    expect(active()).toBe('demo-1')
    expect(useUIStore.getState().agentContentMode).toBe('chat')
  })

  it('会话 picks a conversation of the current project, never one from another project', () => {
    conversation('in-b', other)
    conversation('in-a')
    conversation('demo-1')
    useAgentStore.getState().switchConversation('in-b')
    useAgentStore.getState().switchConversation('demo-1')

    showSessionChannel()
    expect(active()).toBe('in-a')
  })

  it('会话 starts a project conversation when the project has none', () => {
    conversation('demo-1')
    useAgentStore.getState().switchConversation('demo-1')
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/Users/me/empty') })

    showSessionChannel()
    expect(isFeatureConversation(active())).toBe(false)
    expect(useAgentStore.getState().conversations[active()]?.runtime.workspaceRef).toEqual(
      localWorkspaceRef('/Users/me/empty'),
    )
  })

  it('opens the default conversation when the channel has no recent chat', () => {
    conversation('plain')
    useAgentStore.getState().switchConversation('plain')
    defaults = ['demo-first']

    showChannel('demo')
    expect(active()).toBe('demo-first')
    expect(useChannelOverride.getState().id).toBeNull()
  })

  it('shows the channel list when empty and clears the override on exit', () => {
    conversation('plain')
    useAgentStore.getState().switchConversation('plain')

    showChannel('demo')
    expect(active()).toBe('plain')
    expect(useUIStore.getState().agentContentMode).toBe('list')
    expect(useChannelOverride.getState().id).toBe('demo')

    useUIStore.getState().setAgentContentMode('chat')
    expect(useChannelOverride.getState().id).toBeNull()
  })

  it('preserves the list page while switching the active conversation', () => {
    conversation('plain')
    conversation('demo-1')
    useAgentStore.getState().switchConversation('demo-1')
    useAgentStore.getState().switchConversation('plain')
    useUIStore.setState({ agentContentMode: 'list' })

    showChannel('demo')
    expect(active()).toBe('demo-1')
    expect(useUIStore.getState().agentContentMode).toBe('list')
  })

  it('releases the pinned chat on return to the remote session', () => {
    const remote = remoteWorkspaceRef({ endpointId: 'mac', workspaceId: 'ws', path: '/srv' })
    conversation('demo-1')
    useAgentStore.getState().switchConversation('demo-1')
    useWorkspaceStore.setState({ activeWorkspaceRef: remote })
    clearClaimOverRemote()

    showChannel('demo')
    expect(useClaimOverRemote.getState().pin?.conversationId).toBe('demo-1')

    showSessionChannel()
    expect(useClaimOverRemote.getState().pin).toBeNull()
  })
})
