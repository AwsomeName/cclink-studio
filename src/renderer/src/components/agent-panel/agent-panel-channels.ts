import type { ReactElement } from 'react'
import { create } from 'zustand'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { conversationWorkspaceKey } from '../../features/agent-conversations/conversation-workspace-state'
import { createConversationRuntimeForWorkspace } from '../../features/agent-conversations/view-model'
import {
  clearClaimOverRemote,
  isClaimPinned,
  pinClaimOverRemote,
  useClaimOverRemote,
} from './agent-panel-surfaces'

/**
 * The top bar's「会话 | …」switch (docs/design/right-channel-switch-2026-12-05). 会话 is the
 * project's own conversations; a feature registers another channel for the conversations it owns
 * (Bot: a Bot's main chat and its affairs' conversations). There is no channel state to keep in
 * step: which channel shows follows the active conversation (agent store) and, in a remote project,
 * whether a claim is pinned over the remote conversation. The one extra fact is a passing
 * override for a channel's list opened while none of its conversations is active (no Bot chat yet),
 * cleared as soon as the active conversation, the page or the project changes.
 */
export interface AgentPanelChannel {
  id: string
  label: string
  /** Whether a conversation belongs to this channel. Pure: used outside React. */
  owns: (conversationId: string) => boolean
  /** Hook: whether the panel shows this channel's content now (may cover more than `owns`). */
  useClaimsActive: () => boolean
  /** Hook: the red count shown on the switch. */
  useBadge: () => number
  /** Opens some conversation of this channel when none was open before; false when there is none. */
  openDefault: () => boolean
  /** The top bar's 新建 while this channel shows (新建 Bot); without it 新建 starts a 会话. */
  create?: { label: string; run: () => Promise<void> }
  /** Called when the user leaves this channel for 会话, to drop anything that covers the panel. */
  leave?: () => void
  /** The channel's list, shown in place of the conversation list. */
  List: () => ReactElement
}

const channels: AgentPanelChannel[] = []
/** Last conversation opened in each channel, by channel id. */
const lastInChannel = new Map<string, string>()
/** Last 会话 conversation per project, by `conversationWorkspaceKey` (null is global). */
const lastSession = new Map<string | null, string>()

export const useChannelOverride = create<{ id: string | null }>(() => ({ id: null }))

let subscribed = false

function owningChannel(conversationId: string): AgentPanelChannel | undefined {
  return channels.find((channel) => channel.owns(conversationId))
}

function record(conversationId: string): void {
  const channel = owningChannel(conversationId)
  if (channel) {
    lastInChannel.set(channel.id, conversationId)
    return
  }
  const conversation = useAgentStore.getState().conversations[conversationId]
  if (conversation) lastSession.set(conversationWorkspaceKey(conversation), conversationId)
}

function clearOverride(): void {
  if (useChannelOverride.getState().id) useChannelOverride.setState({ id: null })
}

function subscribe(): void {
  if (subscribed) return
  subscribed = true
  record(useAgentStore.getState().activeConversationId)
  useAgentStore.subscribe((state, previous) => {
    if (state.activeConversationId === previous.activeConversationId) return
    record(state.activeConversationId)
    clearOverride()
  })
  useUIStore.subscribe((state, previous) => {
    if (state.agentContentMode !== previous.agentContentMode && state.agentContentMode !== 'list')
      clearOverride()
  })
  useWorkspaceStore.subscribe((state, previous) => {
    if (state.activeWorkspaceRef !== previous.activeWorkspaceRef) clearOverride()
  })
}

/** Registered once at module load; a later registration with the same id replaces the earlier. */
export function registerAgentPanelChannel(channel: AgentPanelChannel): void {
  const index = channels.findIndex((item) => item.id === channel.id)
  if (index >= 0) channels[index] = channel
  else channels.push(channel)
  subscribe()
}

export function agentPanelChannels(): readonly AgentPanelChannel[] {
  return channels
}

/** Whether a conversation belongs to a registered channel rather than to 会话. */
export function conversationInChannel(conversationId: string | null | undefined): boolean {
  return !!conversationId && !!owningChannel(conversationId)
}

/** Hook: the channel the panel shows now, or null for 会话. Calls every channel's hooks each render. */
export function useActiveChannelId(): string | null {
  const activeId = useAgentStore((state) => state.activeConversationId)
  const listMode = useUIStore((state) => state.agentContentMode === 'list')
  const override = useChannelOverride((state) => state.id)
  const workspace = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const pin = useClaimOverRemote((state) => state.pin)
  // The registry is filled at module load and never shrinks, so the hook count is stable.
  const claims = channels.map((channel) => channel.useClaimsActive())
  if (override && listMode) return override
  const index = claims.findIndex(Boolean)
  if (index < 0) return null
  if (workspace.kind === 'remote' && !isClaimPinned(pin, workspaceRefKey(workspace), activeId))
    return null
  return channels[index]!.id
}

function usable(conversationId: string | undefined): conversationId is string {
  const conversation = conversationId
    ? useAgentStore.getState().conversations[conversationId]
    : undefined
  return !!conversation && !conversation.archivedAt
}

/** 会话: back to this project's last conversation. The page (chat or list) stays as it is. */
export function showSessionChannel(): void {
  clearOverride()
  for (const channel of channels) channel.leave?.()
  const workspace = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspace.kind === 'remote') {
    clearClaimOverRemote()
    return
  }
  const agent = useAgentStore.getState()
  if (!conversationInChannel(agent.activeConversationId)) return
  const key = workspaceRefKey(workspace)
  const inProject = (id: string) => {
    const conversation = agent.conversations[id]
    return (
      !!conversation &&
      !conversation.archivedAt &&
      !conversationInChannel(id) &&
      conversationWorkspaceKey(conversation) === key
    )
  }
  const remembered = lastSession.get(key)
  const target =
    remembered && inProject(remembered) ? remembered : agent.conversationOrder.find(inProject)
  if (target) agent.switchConversation(target)
  else agent.createConversation({ runtime: createConversationRuntimeForWorkspace(workspace) })
}

/**
 * Another channel: its last conversation, kept on the page that shows now. With none yet, the chat
 * page opens the channel's default conversation, and otherwise the channel's list shows.
 */
export function showChannel(id: string): void {
  const channel = channels.find((item) => item.id === id)
  if (!channel) return
  const ui = useUIStore.getState()
  const remembered = lastInChannel.get(id)
  if (usable(remembered) && channel.owns(remembered)) {
    clearOverride()
    useAgentStore.getState().switchConversation(remembered)
    pinClaimOverRemote()
    return
  }
  if (ui.agentContentMode !== 'list' && channel.openDefault()) {
    clearOverride()
    return
  }
  if (ui.agentContentMode !== 'list') ui.setAgentContentMode('list')
  useChannelOverride.setState({ id })
}

export function resetAgentPanelChannelsForTests(): void {
  channels.length = 0
  lastInChannel.clear()
  lastSession.clear()
  useChannelOverride.setState({ id: null })
}
