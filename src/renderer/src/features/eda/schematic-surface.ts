/**
 * Lets workbench commands (workbench.save / workbench.find, ⌘S / ⌘F) reach an open schematic
 * editor tab, the same way they reach Markdown editors, instead of the editor binding keys itself.
 */
export interface SchematicSurface {
  save: () => Promise<void>
  openFind: () => void
}

const surfaces = new Map<string, SchematicSurface>()

export function registerSchematicSurface(tabId: string, surface: SchematicSurface): () => void {
  surfaces.set(tabId, surface)
  return () => {
    if (surfaces.get(tabId) === surface) surfaces.delete(tabId)
  }
}

export function getSchematicSurface(tabId: string): SchematicSurface | null {
  return surfaces.get(tabId) ?? null
}
