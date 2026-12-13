import { useAffairSelection } from './use-affair-selection'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useEffect, useRef, useState } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeGroups, homeMatches, homeOf, homePath } from './affair-home'
import { HomeSelect } from './affair-home-bar'
import { recheckHomes, useHomeLocations } from './home-locations'
import { useAffairPresentations } from './use-affair-presentations'
import { useOwners } from './owner-store'
import { affairTitle, openOwnerAffair, openOwnerDesk } from './owner-workbench'
import type { Affair } from './affair'

export function EmployeeStatusItem() {
  const anchor = useRef<HTMLDivElement>(null)
  const generation = useWorkspaceStore((s) => s.generation)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const items = useOwners((s) => s.items)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const views = useAffairPresentations()
  const locations = useHomeLocations()
  useEffect(() => setOpen(false), [generation])
  const blocked = items.filter(
    (a) =>
      views[a.id].notifyOutsideDesk && !homeMatches(homeOf(a), workspace, spaces, locations[a.id]),
  )
  const groups = homeGroups(blocked, locations)
  const selection = useAffairSelection(open ? blocked : [], 'attention')
  if (!blocked.length) return null
  async function visit(a: Affair) {
    setBusy(true)
    setError('')
    try {
      const api = window.cclinkStudio.ownerDirectories
      const fresh = a.directory ? await api.get(a.id) : a
      const home = homeOf(fresh)
      const at = home.kind === 'personal' ? undefined : (await api.locateHomes())[a.id]
      if (home.kind !== 'personal' && !at) throw Error('项目位置尚未核实')
      const path = homePath(home, useFixedSpacesStore.getState().spaces, at)
      if (!path) throw Error('项目目录不可用，请先修复归属')
      const current = () => useWorkspaceStore.getState().activeWorkspaceRef
      const before = current()
      if (before.kind !== 'local' || before.path !== path)
        await openWorkspaceRef({ kind: 'local', path })
      const after = current()
      if (after.kind !== 'local' || after.path !== path) throw Error('项目切换已中断')
      useAppPageStore.getState().showWorkbench()
      openOwnerAffair(a.id)
      if (fresh.ownerId) {
        await openOwnerDesk(fresh.ownerId)
        requestAnimationFrame(() =>
          document.querySelector<HTMLElement>('[data-desk-ask="' + a.id + '"]')?.focus(),
        )
      }
      setOpen(false)
    } catch (e) {
      setError(String(e))
      recheckHomes()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div
        ref={anchor}
        className="status-bar-item status-bar-employees"
        data-employee-status={blocked.length}
      >
        <button
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            recheckHomes()
            setError('')
            setOpen(!open)
          }}
        >
          其他项目待决 · {blocked.length}
        </button>
      </div>
      <FloatingSurface
        anchorRef={anchor}
        open={open}
        onRequestClose={() => {
          if (!useContextMenuStore.getState().open) setOpen(false)
        }}
        placement="top-start"
        role="dialog"
        className="own-attention"
        style={{ width: 380, maxHeight: '65vh' }}
      >
        <section aria-label="其他项目待决">
          {error && <p role="alert">{error}</p>}
          {groups.map((g) => (
            <section key={g.key} data-home-group={g.key}>
              <h3>{g.title}</h3>
              {g.items.map((a) => (
                <div key={a.id} {...selection.row(a.id)}>
                  <button
                    disabled={busy || g.missing}
                    data-attention-affair={a.id}
                    onClick={() => void visit(a)}
                  >
                    {views[a.id].ownerName} · {affairTitle(a)} · {views[a.id].label}
                  </button>
                  {g.missing && <HomeSelect a={a} onError={setError} compact />}
                </div>
              ))}
            </section>
          ))}
        </section>
      </FloatingSurface>
    </>
  )
}
