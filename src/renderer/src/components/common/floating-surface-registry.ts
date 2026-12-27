import { useEffect, useSyncExternalStore } from 'react'

type SurfaceKind = 'overlay' | 'page'
const activeSurfaces = new Set<{ kind: SurfaceKind }>()
const listeners = new Set<() => void>()

export function registerFloatingSurface(kind: SurfaceKind = 'overlay'): () => void {
  const surface = { kind }
  activeSurfaces.add(surface)
  emitChange()
  return () => {
    if (activeSurfaces.delete(surface)) emitChange()
  }
}

export function onlyPageSurfaceOpen(): boolean {
  return activeSurfaces.size === 1 && activeSurfaces.values().next().value?.kind === 'page'
}

export function useAnyFloatingSurfaceOpen(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

export function useFloatingSurfaceRegistration(open: boolean, kind: SurfaceKind = 'overlay'): void {
  useEffect(() => {
    if (!open) return
    return registerFloatingSurface(kind)
  }, [open, kind])
}

export function isAnyFloatingSurfaceOpen(): boolean {
  return activeSurfaces.size > 0
}

export function subscribeFloatingSurfaces(listener: () => void): () => void {
  return subscribe(listener)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function getSnapshot(): boolean {
  return activeSurfaces.size > 0
}

function getServerSnapshot(): boolean {
  return false
}

function emitChange(): void {
  for (const listener of listeners) listener()
}
