/**
 * Lets workbench commands (workbench.save / workbench.find, ⌘S / ⌘F) reach an open schematic
 * editor tab, the same way they reach Markdown editors, instead of the editor binding keys itself.
 */
export interface KicadSurface {
  save: () => Promise<void>
  openFind: () => void
}

const surfaces = new Map<string, KicadSurface>()

export function registerKicadSurface(tabId: string, surface: KicadSurface): () => void {
  surfaces.set(tabId, surface)
  return () => {
    if (surfaces.get(tabId) === surface) surfaces.delete(tabId)
  }
}

export function getKicadSurface(tabId: string): KicadSurface | null {
  return surfaces.get(tabId) ?? null
}
