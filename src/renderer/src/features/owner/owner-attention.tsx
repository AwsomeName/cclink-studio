import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeMatches, homeLabel, homeOf, homePath } from './affair-home'
import { useProfileLocations } from './home-locations'
import { useOwnerProfiles } from './owner-profiles-store'
import { useAffairPresentations } from './use-affair-presentations'
import { useOwners } from './owner-store'
import { affairTitle, openOwnerAffair, openOwnerDesk } from './owner-workbench'
import type { Affair } from './affair'

export function useOwnerAttention() {
  const items = useOwners((s) => s.items)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const views = useAffairPresentations()
  const profiles = useOwnerProfiles((s) => s.items)
  const locations = useProfileLocations()
  const location = (home: ReturnType<typeof homeOf>) => homePath(home, spaces) ?? homeLabel(home)
  return {
    items,
    workspace,
    owners: items.map((affair) => ({
      affair,
      title: affairTitle(affair),
      path: location(homeOf(affair)),
      bot: views[affair.id].ownerName,
      current: homeMatches(homeOf(affair), workspace, spaces),
      notifyOutsideDesk: views[affair.id].notifyOutsideDesk,
    })),
    bots: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      path: location(p.workspaceHome),
      updatedAt: p.updatedAt,
      missing: locations[p.id]?.status === 'missing',
    })),
  }
}

export async function visitOwnerAffair(a: Affair) {
  const api = window.cclinkStudio.ownerDirectories
  const fresh = a.directory ? await api.get(a.id) : a
  // The affair's home is the project its folder is in, as the main process just read it.
  const path = homePath(homeOf(fresh), useFixedSpacesStore.getState().spaces)
  if (!path) throw Error('交办所在的项目目录不可用')
  const current = () => useWorkspaceStore.getState().activeWorkspaceRef
  const before = current()
  if (before.kind !== 'local' || before.path !== path)
    await openWorkspaceRef({ kind: 'local', path })
  const after = current()
  if (after.kind !== 'local' || after.path !== path) throw Error('项目切换已中断')
  useAppPageStore.getState().showWorkbench({ restoreWorkspace: false })
  openOwnerAffair(a.id)
  if (fresh.ownerId) {
    await openOwnerDesk(fresh.ownerId)
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[data-desk-ask="' + a.id + '"]')?.focus(),
    )
  }
}
