import { create } from 'zustand'

/**
 * A place inside another Tab where an existing browser Tab's page is shown (W3 文章发布: the
 * publishing page in the top of a short work). Only the renderer's projection changes: the same
 * WebContentsView is shown at the slot's rectangle, and BrowserManager stays the only owner of
 * its bounds and zoom. No second view, no reload.
 */
export interface BrowserHostSlot {
  /** The Tab that hosts the page; the slot only counts while this Tab is the active one. */
  ownerTabId: string
  /** The browser Tab whose page is shown. */
  browserTabId: string
  element: HTMLElement
}

interface BrowserHostSlotState {
  slot: BrowserHostSlot | null
  setSlot: (slot: BrowserHostSlot) => void
  clearSlot: (element: HTMLElement) => void
}

export const useBrowserHostSlotStore = create<BrowserHostSlotState>((set, get) => ({
  slot: null,
  setSlot: (slot) => set({ slot }),
  // Only the element that registered may clear it, so a quick remount cannot drop the new slot.
  clearSlot: (element) => {
    if (get().slot?.element === element) set({ slot: null })
  },
}))

/** The browser Tab to project for the active Tab, or null when the active Tab hosts no page. */
export function slotBrowserTabFor(
  activeTabId: string | undefined,
  slot: BrowserHostSlot | null,
): string | null {
  return slot && activeTabId && slot.ownerTabId === activeTabId ? slot.browserTabId : null
}
