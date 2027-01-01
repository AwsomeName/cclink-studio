import { remoteStorageKey } from '../remote-session/project-session-bindings'
import type { ProjectRef } from '@shared/workspace-ref'
export function productCacheKey(ref: ProjectRef, account?: string) {
  return ref.kind === 'local' ? ref.path : remoteStorageKey(ref, 'app-development', account)
}
import type { ProductSnapshot } from '@shared/app-development'

export interface CachedProduct {
  snapshot: ProductSnapshot
  /** The mockup origin is granted per workspace activation and is dead after a switch. */
  mockupOrigin?: string
  generation: number
  view?: { selectedKey: string; selectedState: string | null }
}

const MAX_PROJECTS = 8
const cache = new Map<string, CachedProduct>()

/** Last good scan per project, for instant display only. Every activation still rescans. */
export function rememberProduct(root: string, entry: CachedProduct): void {
  cache.delete(root)
  cache.set(root, entry)
  if (cache.size > MAX_PROJECTS) cache.delete(cache.keys().next().value!)
}

export function rememberProductView(root: string, view: CachedProduct['view']): void {
  const entry = cache.get(root)
  if (entry) entry.view = view
}

export function recallProduct(root: string, generation: number): CachedProduct | undefined {
  const entry = cache.get(root)
  if (!entry) return undefined
  cache.delete(root)
  cache.set(root, entry)
  return entry.generation === generation ? entry : { ...entry, mockupOrigin: undefined }
}
