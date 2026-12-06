import type { AltiumDrawingPreview } from '@shared/altium-preview'

/**
 * What an Altium drawing tab was showing when it was last on screen. Switching to another tab
 * unmounts the preview; coming back restores the same drawing, layer, zoom and position instead
 * of re-parsing the file and fitting it to the window again. Lives only while the tab is open
 * and the app runs — 重新加载 still reads the file fresh.
 */
export interface AltiumViewMemory {
  path: string
  drawing: AltiumDrawingPreview
  selectedLayer: string
  showHidden: boolean
  view: { scale: number; x: number; y: number }
}

const memories = new Map<string, AltiumViewMemory>()

export function recallAltiumView(tabId: string, path: string): AltiumViewMemory | null {
  const memory = memories.get(tabId)
  return memory && memory.path === path ? memory : null
}

/**
 * Store (or with `null`, drop) one tab's view. `openTabIds` also drops what closed tabs left
 * behind, so big drawings don't pile up.
 */
export function rememberAltiumView(
  tabId: string,
  memory: AltiumViewMemory | null,
  openTabIds: ReadonlySet<string>,
): void {
  for (const key of memories.keys()) if (!openTabIds.has(key)) memories.delete(key)
  if (memory) memories.set(tabId, memory)
  else memories.delete(tabId)
}

/** What a mounted drawing shows right now, so a copy (◫ 向右拆分) can start from it. */
const live = new Map<string, () => AltiumViewMemory | null>()

export function trackLiveAltiumView(
  tabId: string,
  read: () => AltiumViewMemory | null,
): () => void {
  live.set(tabId, read)
  return () => {
    if (live.get(tabId) === read) live.delete(tabId)
  }
}

/** Start a copied Tab at the same drawing, layer, zoom and position as its source. */
export function copyAltiumView(fromTabId: string, toTabId: string): void {
  const memory = live.get(fromTabId)?.() ?? memories.get(fromTabId)
  if (memory) memories.set(toTabId, memory)
}
