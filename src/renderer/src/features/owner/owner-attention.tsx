import { useAffairSelection } from './use-affair-selection'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { useEffect, useRef, useState } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeGroups, homeLabel, homeMatches, homeOf, homePath } from './affair-home'
import { useProfileLocations } from './home-locations'
import { useOwnerProfiles } from './owner-profiles-store'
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
  const profiles = useOwnerProfiles((s) => s.items)
  const locations = useProfileLocations()
  const lostBots = profiles.filter((p) => locations[p.id]?.status === 'missing')
  useEffect(() => setOpen(false), [generation])
  const blocked = items.filter(
    (a) => views[a.id].notifyOutsideDesk && !homeMatches(homeOf(a), workspace, spaces),
  )
  const groups = homeGroups(blocked, {})
  const selection = useAffairSelection(open ? blocked : [], 'attention')
  if (!blocked.length && !lostBots.length) return null
  async function visit(a: Affair) {
    setBusy(true)
    setError('')
    try {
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
            setError('')
            setOpen(!open)
          }}
        >
          {blocked.length > 0 && <span>其他项目待决 · {blocked.length}</span>}
          {lostBots.length > 0 && <span>需修复：{lostBots.length}</span>}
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
        <section aria-label="跨项目待处理">
          {!!lostBots.length && (
            <section aria-label="需修复归属">
              <h3>需修复归属 ({lostBots.length})</h3>
              {lostBots.map((p) => (
                <div key={p.id}>
                  <p>
                    {p.name} · 请恢复项目目录{' '}
                    {p.workspaceHome.kind === 'local'
                      ? p.workspaceHome.path
                      : homeLabel(p.workspaceHome)}
                    ，或从顶栏打开移动后的原项目。
                  </p>
                </div>
              ))}
            </section>
          )}
          {error && <p role="alert">{error}</p>}
          {groups.map((g) => (
            <section key={g.key} data-home-group={g.key}>
              <h3>{g.title}</h3>
              {g.items.map((a) => (
                <div key={a.id} {...selection.row(a.id)}>
                  <button
                    disabled={busy}
                    data-attention-affair={a.id}
                    onClick={() => void visit(a)}
                  >
                    {views[a.id].ownerName} · {affairTitle(a)} · {views[a.id].label}
                  </button>
                </div>
              ))}
            </section>
          ))}
        </section>
      </FloatingSurface>
    </>
  )
}
