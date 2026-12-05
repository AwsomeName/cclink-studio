import { useState } from 'react'
import type { WorkspaceHome } from '@shared/owner/affair'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { acceptDirectory } from './owner-store'
import { homeKey, homeLabel, homeOf, homeOptions, homeTitle } from './affair-home'
import { recheckHomes, useHomeLocations } from './home-locations'
import type { Affair } from './affair'

/**
 * The affair's home in its detail (ADR 0042 §2): which project's 交办 lists it, changeable at any
 * time, also while it is being advanced. Changing it moves nothing else: it grants no access and
 * leaves the agreement, the output folder and the run as they are.
 */
export function AffairHomeBar({ a }: { a: Affair }) {
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const openPaths = useOpenProjectsStore((s) => s.openProjectPaths)
  const at = useHomeLocations()[a.id]
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const home = homeOf(a)
  const options = homeOptions(spaces, openPaths, home)
  const move = (next: WorkspaceHome) => {
    setBusy(true)
    setError('')
    void window.cclinkStudio.ownerDirectories
      .setHome(a.id, next)
      .then((saved) => {
        acceptDirectory(saved)
        recheckHomes()
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  return (
    <div
      className={'own-home-bar' + (at?.status === 'missing' ? ' missing' : '')}
      role="group"
      aria-label="归属"
      data-affair-home-bar={a.id}
      data-home-status={at?.status ?? 'unchecked'}
    >
      <span>
        归属 <b>{homeTitle(home, at)}</b>
      </span>
      {a.directory ? (
        <select
          aria-label="改归属"
          value={homeKey(home)}
          disabled={busy}
          onChange={(e) => {
            const next = options.find((h) => homeKey(h) === e.target.value)
            if (next && homeKey(next) !== homeKey(home)) move(next)
          }}
        >
          {options.map((h) => (
            <option key={homeKey(h)} value={homeKey(h)}>
              {homeKey(h) === homeKey(home) ? homeTitle(h, at) : homeLabel(h)}
            </option>
          ))}
        </select>
      ) : null}
      <small>
        {at?.status === 'missing'
          ? '原项目已移走或删除，认不出来了。选一个新的归属，它就回到那个项目的交办里。'
          : at?.status === 'moved'
            ? '项目已移到 ' + at.path + '，交办跟着过去了。'
            : '只决定出现在哪个项目的交办里，不给 Bot 读这个项目的权限；能读什么看约定。'}
      </small>
      {error && (
        <small role="alert" className="own-owner-bar-error">
          {error}
        </small>
      )}
    </div>
  )
}
