import { sameHome } from '@shared/owner/affair'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import type { ContextTarget } from '../context-actions/context-target'
import type { Affair } from './affair'
import { useOwners } from './owner-store'

type Target = Extract<ContextTarget, { kind: 'owner-affair' }>
type Row = Pick<Affair, 'id' | 'ownerId' | 'workspaceHome'>
const surfaces = new Map<string, ReadonlyMap<string, Row>>()

export function registerAffairRows(surfaceId: string, rows: Row[]): () => void {
  surfaces.set(surfaceId, new Map(rows.map((row) => [row.id, row])))
  return () => {
    surfaces.delete(surfaceId)
  }
}

export function affairMenuTarget(surfaceId: string, affairIds: string[]): Target {
  const rows = surfaces.get(surfaceId)
  return {
    kind: 'owner-affair',
    workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
    surfaceId,
    affairIds,
    ownersAtOpen: Object.fromEntries(affairIds.map((id) => [id, rows?.get(id)?.ownerId ?? null])),
  }
}

// Read the directory owner again: another window can reassign or remove an affair while the
// menu is open. Recheck rendered membership after IPC (fold, tab switch, project switch).
export async function resolveAffairMenuIds(target: Target): Promise<string[]> {
  const current = () => surfaces.get(target.surfaceId)
  const matches = (row: Row | undefined) =>
    !!row && (row.ownerId ?? null) === target.ownersAtOpen[row.id]
  const checked = await Promise.all(
    target.affairIds.map(async (id) => {
      if (!matches(current()?.get(id))) return false
      const row = await window.cclinkStudio.ownerDirectories.get(id).catch(() => undefined)
      return (
        row?.id === id &&
        matches(row) &&
        sameHome(row.workspaceHome, current()?.get(id)?.workspaceHome)
      )
    }),
  )
  const latest = new Map(useOwners.getState().items.map((a) => [a.id, a]))
  return target.affairIds.filter(
    (id, i) => checked[i] && matches(current()?.get(id)) && matches(latest.get(id)),
  )
}
