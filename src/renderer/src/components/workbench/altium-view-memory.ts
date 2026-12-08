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
  /** 整理文字（只读） was on. */
  tidy?: boolean
  view: { scale: number; x: number; y: number }
}

const memories = new Map<string, AltiumViewMemory>()
/** Tabs the user closed: their views are gone for good (Tab ids are never reused). */
const closed = new Set<string>()
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) listener()
}

/**
 * Views of Tabs that are merely out of sight (another Tab, another project) are kept; this caps
 * how many big drawings stay in memory, dropping the least recently left one.
 */
export const MAX_REMEMBERED_VIEWS = 16

export function recallAltiumView(tabId: string, path: string): AltiumViewMemory | null {
  const memory = memories.get(tabId)
  return memory && memory.path === path ? memory : null
}

/** Store (or with `null`, drop) one Tab's view as it is left. */
export function rememberAltiumView(tabId: string, memory: AltiumViewMemory | null): void {
  memories.delete(tabId)
  if (!memory || closed.has(tabId)) {
    emitChange()
    return
  }
  memories.set(tabId, memory)
  while (memories.size > MAX_REMEMBERED_VIEWS) {
    const oldest = memories.keys().next().value
    if (oldest === undefined) break
    memories.delete(oldest)
  }
  emitChange()
}

/** The user closed this Tab (not a project switch): forget its view, now and when it unmounts. */
export function forgetClosedAltiumTab(tabId: string): void {
  closed.add(tabId)
  memories.delete(tabId)
  emitChange()
}

/** What a mounted drawing shows right now, so a copy (◫ 向右拆分) can start from it. */
const live = new Map<string, () => AltiumViewMemory | null>()

export function trackLiveAltiumView(
  tabId: string,
  read: () => AltiumViewMemory | null,
): () => void {
  live.set(tabId, read)
  emitChange()
  return () => {
    if (live.get(tabId) === read) {
      live.delete(tabId)
      emitChange()
    }
  }
}

/** Read a tab's live or remembered drawing projection without triggering any re-parse or IPC. */
export function readOpenAltiumTabDrawing(
  tabId: string,
  expectedPath?: string,
): AltiumDrawingPreview | null {
  const current = live.get(tabId)?.() ?? memories.get(tabId) ?? null
  if (!current) return null
  if (expectedPath && current.path !== expectedPath) return null
  return current.drawing
}

export function notifyLiveAltiumDrawingChanged(): void {
  emitChange()
}

export function subscribeAltiumViewMemory(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetAltiumViewMemoryForTests(): void {
  memories.clear()
  closed.clear()
  live.clear()
  emitChange()
}

/** Start a copied Tab at the same drawing, layer, zoom and position as its source. */
export function copyAltiumView(fromTabId: string, toTabId: string): void {
  const memory = live.get(fromTabId)?.() ?? memories.get(fromTabId)
  if (memory) rememberAltiumView(toTabId, memory)
}
