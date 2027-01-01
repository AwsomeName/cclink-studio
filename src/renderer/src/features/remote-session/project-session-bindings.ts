import { promotionBindingKey } from '@shared/promotion-remote'
import { promotionPage } from '../promotion/promotion-stages'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  workspaceRefLabel,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { isCapabilitySession, useCapabilities } from '../custom-capability/capability-projection'
import { useWorkspacePersistenceStore } from '../../utils/workspace-state'

// Manuscript scopes are paths below manuscriptRoot. Preserve their exact existing keys.
export const assetsScope = 'assets'
export function remoteStorageKey(ref: RemoteWorkspaceRef, scope: string, account?: string) {
  return promotionBindingKey(ref, scope, useWorkspacePersistenceStore.getState().ownerKey, account)
}

export function remoteScopes(ref: RemoteWorkspaceRef, account?: string) {
  const result = new Map<string, string>()
  if (typeof localStorage === 'undefined') return result
  const prefix = remoteStorageKey(ref, '', account).slice(0, -3)
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key?.startsWith(prefix) || !key.endsWith(']')) continue
    try {
      const scope = JSON.parse(key.slice('promotion:'.length))[4]
      if (
        scope === 'pending' ||
        typeof scope !== 'string' ||
        remoteStorageKey(ref, scope, account) !== key
      )
        continue
      const id = localStorage.getItem(key)
      if (id) result.set(id.replace(/^deleted:/, ''), scope)
    } catch {
      /* Ignore unrelated or malformed keys. */
    }
  }
  return result
}

// A missing list row can be stale or paginated. Only mark an acknowledged deletion,
// and only if the initiating owner's mapping still points to the removed session.
export function captureBindingDeletion(ref: RemoteWorkspaceRef, id: string, account?: string) {
  const scope = remoteScopes(ref, account).get(id)
  if (!scope) return
  const key = remoteStorageKey(ref, scope, account)
  return () => {
    if (localStorage.getItem(key) === id) localStorage.setItem(key, 'deleted:' + id)
  }
}

export function ordinaryRemoteFilter(ref: RemoteWorkspaceRef, account?: string) {
  const { root, sessionRead } = useCapabilities.getState()
  if (root && sessionRead && sameWorkspaceIdentity(ref, root)) return () => false
  const scopes = remoteScopes(ref, account)
  const key = workspaceRefKey(ref)
  return (id: string) => !scopes.has(id) && !isCapabilitySession(key, id)
}

export function remoteTitle(ref: RemoteWorkspaceRef, scope?: string) {
  const page = promotionPage(scope)
  if (page) return page.name + ' · ' + workspaceRefLabel(ref)
}
