import { ASSET_LIBRARY } from '@shared/promotion-assets'
import { manuscriptRoot } from '@shared/promotion-writing'
import { workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  getWorkspaceOwnerRevision,
  useWorkspacePersistenceStore,
} from '../../utils/workspace-state'

export function promotionKey(ref: ProjectRef) {
  return JSON.stringify([workspaceRefKey(ref), ref.path])
}
export function notifyPromotionFiles() {
  window.dispatchEvent(new Event('promotion:remote-refresh'))
}
// A stage's sidebar and tab mount independently but share one store per workspace activation.
export function createPromotionProjection<T>(
  create: (
    ref: ProjectRef,
    generation: number,
    ownerRevision: number,
    ownerKey: string | null,
  ) => T,
) {
  const projections = new WeakMap<
    ProjectRef,
    { generation: number; ownerRevision: number; store: T }
  >()
  function getStore(ref: ProjectRef) {
    const { generation } = useWorkspaceStore.getState()
    const ownerKey = useWorkspacePersistenceStore.getState().ownerKey
    const ownerRevision = getWorkspaceOwnerRevision()
    let entry = projections.get(ref)
    if (!entry || entry.generation !== generation || entry.ownerRevision !== ownerRevision) {
      entry = { generation, ownerRevision, store: create(ref, generation, ownerRevision, ownerKey) }
      projections.set(ref, entry)
    }
    return entry.store
  }
  function useProjection(ref: ProjectRef) {
    useWorkspaceStore((s) => s.generation)
    const committing = useWorkspaceStore((s) => s.committing)
    useWorkspacePersistenceStore((s) => s.ownerKey)
    return { store: getStore(ref), committing }
  }
  return Object.assign(useProjection, { getStore })
}

// One recursive watcher while S02, S03 or S04 is visible. Coalesce atomic renames
// without treating filesystem events as proof that a write succeeded.
type Change = 'assets' | 'schedule' | 'writing'
type Listener = (changes: ReadonlySet<Change>) => void
function observeFiles(ref: ProjectRef) {
  const listeners = new Set<Listener>()
  const pending = new Set<Change>()
  const prefix = ref.path.replaceAll('\\', '/').replace(/\/+$/u, '') + '/'
  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = window.cclinkStudio.fs
    ?.watchDir?.(ref.path, ({ filePath, invalidated }) => {
      if (!listeners.size) return
      const path = filePath.replaceAll('\\', '/')
      if (!invalidated && !path.startsWith(prefix)) return
      const relative = path.slice(prefix.length)
      const root = relative.split('/')[0]
      if (invalidated || root === ASSET_LIBRARY) pending.add('assets')
      if (invalidated || relative === '宣发/选题与排期.json') pending.add('schedule')
      if (invalidated || relative === '宣发/写稿.json' || root === manuscriptRoot)
        pending.add('writing')
      if (!pending.size || timer) return
      timer = setTimeout(() => {
        timer = undefined
        for (const notify of listeners) notify(pending)
        pending.clear()
      }, 80)
    })
    .catch(() => undefined)
  return (listener: Listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (!listeners.size) {
        watchers.delete(ref)
        clearTimeout(timer)
        void stop?.then((release) => release?.())
      }
    }
  }
}
const watchers = new WeakMap<ProjectRef, ReturnType<typeof observeFiles>>()
export function watchPromotionFiles(ref: ProjectRef, listener: Listener) {
  if (ref.kind === 'remote') {
    const refresh = () => listener(new Set(['writing', 'assets', 'schedule']))
    const stop = useWorkspaceStore.subscribe((s, old) => {
      if (
        s.remoteStatus?.state === 'online' &&
        old.remoteStatus?.state !== 'online' &&
        s.activeWorkspaceRef === ref
      )
        refresh()
    })
    window.addEventListener('promotion:remote-refresh', refresh)
    window.addEventListener('online', refresh)
    return () => {
      stop()
      window.removeEventListener('promotion:remote-refresh', refresh)
      window.removeEventListener('online', refresh)
    }
  }
  let subscribe = watchers.get(ref)
  if (!subscribe) {
    subscribe = observeFiles(ref)
    watchers.set(ref, subscribe)
  }
  return subscribe(listener)
}
