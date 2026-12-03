import type { ReactElement } from 'react'

/**
 * A feature that shows its own conversations in the Agent panel. The panel keeps its frame
 * (placement, width, collapse); a surface only decides what goes inside for the conversations it
 * claims. `useClaim` is a React hook called on every render of the panel, so it must call the same
 * hooks each time. It returns a renderer that receives the standard conversation view, or null to
 * leave the panel unchanged.
 */
export interface AgentPanelSurface {
  id: string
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
