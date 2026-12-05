import { useEffect } from 'react'
import { create } from 'zustand'
import type { HomeLocation } from '@shared/owner/affair'
import { useOwners } from './owner-store'
import { homeKey } from './affair-home'

// Where each affair's home is now (ADR 0042 §2.7). Only the main process can tell whether a
// project moved or is gone; the renderer keeps its answer here and refreshes it when the homes
// change or the window comes back to the front. Until it answers, homes match by stored path.

type State = { map: Record<string, HomeLocation>; signature: string | null }
export const useHomeLocationStore = create<State>(() => ({ map: {}, signature: null }))

let asked: string | null = null
async function sync(signature: string, force = false) {
  if (!force && (asked === signature || useHomeLocationStore.getState().signature === signature))
    return
  const api = typeof window === 'undefined' ? undefined : window.cclinkStudio?.ownerDirectories
  if (!api?.locateHomes) return
  asked = signature
  try {
    const map = await api.locateHomes()
    if (asked === signature) useHomeLocationStore.setState({ map, signature })
  } catch {
    // Keep the last answer; stored paths still work.
  } finally {
    if (asked === signature) asked = null
  }
}

let focusHooked = false
/** Checks the homes again, for example after a project was moved outside Studio. */
export function recheckHomes() {
  const signature = signatureOf(useOwners.getState().items)
  if (signature) void sync(signature, true)
}

const signatureOf = (items: ReturnType<typeof useOwners.getState>['items']) =>
  items
    .filter((a) => a.directory && a.workspaceHome && a.workspaceHome.kind !== 'personal')
    .map((a) => a.id + '=' + homeKey(a.workspaceHome!))
    .sort()
    .join('|')

/** Every affair's checked location, keyed by id; missing entries mean "not checked yet". */
export function useHomeLocations(): Record<string, HomeLocation> {
  const signature = useOwners((s) => signatureOf(s.items))
  useEffect(() => {
    if (!signature) return
    void sync(signature)
    if (!focusHooked && typeof window !== 'undefined') {
      focusHooked = true
      window.addEventListener('focus', recheckHomes)
    }
  }, [signature])
  return useHomeLocationStore((s) => (signature ? s.map : EMPTY))
}
const EMPTY: Record<string, HomeLocation> = {}
