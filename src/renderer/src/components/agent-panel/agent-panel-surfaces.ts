import type { ReactElement } from 'react'
import { create } from 'zustand'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

/**
 * A feature that shows its own conversations in the Agent panel. The panel keeps its frame
 * (placement, width, collapse); a surface only decides what goes inside for the conversations it
 * claims. `useClaim` is a React hook called on every render of the panel, so it must call the same
 * hooks each time. It returns a renderer that receives the standard conversation view, or null to
 * leave the panel unchanged.
 */
export interface AgentPanelSurface {
  id: string
  /** Release a transient overlay when a user explicitly selects a project session. */
  leave?: () => void
  useClaim: () => ((standard: ReactElement) => ReactElement) | null
}

const surfaces: AgentPanelSurface[] = []

/** Registered once at module load; later registrations with the same id replace the earlier one. */
export function registerAgentPanelSurface(surface: AgentPanelSurface): void {
  const index = surfaces.findIndex((item) => item.id === surface.id)
  if (index >= 0) surfaces[index] = surface
  else surfaces.push(surface)
}

export function agentPanelSurfaces(): readonly AgentPanelSurface[] {
  return surfaces
}

/**
 * In a remote project the panel shows the remote Agent's conversation, and the local conversations
 * a surface claims may belong to an affair. A claim is shown over
 * the remote conversation only after the user asked for it there: the pin records which project
 * and which local conversation that was. Switching to another project or another conversation
 * leaves the pin behind, so the remote conversation comes back; nothing about either conversation
 * is copied, and the remote one stays mounted underneath.
 */
export interface ClaimOverRemotePin {
  /** `workspaceRefKey` of the project; null is the global workspace. */
  workspaceKey: string | null
  conversationId: string
}

export const useClaimOverRemote = create<{ pin: ClaimOverRemotePin | null }>(() => ({
  pin: null,
}))

export function isClaimPinned(
  pin: ClaimOverRemotePin | null,
  workspaceKey: string | null,
  activeConversationId: string | null | undefined,
): boolean {
  return !!pin && pin.workspaceKey === workspaceKey && pin.conversationId === activeConversationId
}

function currentWorkspaceKey(): string | null {
  return workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
}

/** Call after switching to the conversation a surface claims: show it in this project too. */
export function pinClaimOverRemote(): void {
  useClaimOverRemote.setState({
    pin: {
      workspaceKey: currentWorkspaceKey(),
      conversationId: useAgentStore.getState().activeConversationId,
    },
  })
}

/** Whether a claim is shown over the remote conversation right now. */
export function claimPinnedNow(): boolean {
  return isClaimPinned(
    useClaimOverRemote.getState().pin,
    currentWorkspaceKey(),
    useAgentStore.getState().activeConversationId,
  )
}

export function clearClaimOverRemote(): void {
  if (useClaimOverRemote.getState().pin) useClaimOverRemote.setState({ pin: null })
}
