import { useState, useSyncExternalStore } from 'react'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import type { Affair } from './affair'
import { legacyState } from './owner-status'
import { useOwnerProfiles } from './owner-profiles-store'
import { affairTitle } from './owner-workbench'
import { homeGroups } from './affair-home'
import { useHomeLocations } from './home-locations'
import { HomeSelect } from './affair-home-bar'
import { affairBadge } from './owner-affair-card'
import { openAffair } from './owner-quick-actions'
import './owner.css'

/**
 * 交办 · 全部 (ADR 0042 §3; shown in the project's 交办): every affair once, grouped by its home, including closed projects,
 * projects that cannot be found, and old affairs (My Space). A summary, not a second home.
 */
export function AllAffairs({ renderClaim }: { renderClaim: (a: Affair) => React.ReactNode }) {
  const [error, setError] = useState('')
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const affairs = useOwners((s) => s.items)
  const profiles = useOwnerProfiles((s) => s.items)
  const groups = homeGroups(affairs, useHomeLocations())
  if (!affairs.length) return <small className="own-side-note">还没有交办。</small>
  return (
    <div className="own-contact-list own-all-affairs" role="list" aria-label="全部交办">
      {error && (
        <small className="own-side-note" role="alert">
          {error}
        </small>
      )}
      {groups.map((g) => (
        <div key={g.key} role="listitem" data-home-group={g.key}>
          <div className={'own-home-group-head' + (g.missing ? ' missing' : '')}>
            <span>{g.title}</span>
            <small>{g.items.length}</small>
          </div>
          {g.items.map((a) => {
            const owner = profiles.find((p) => p.id === a.ownerId)
            const badge = affairBadge(a, active.has(a.id), owner)
            const row = (
              <button
                key={a.id}
                type="button"
                className="own-home-row"
                data-all-affair={a.id}
                onClick={openAffair(a)}
                title={affairTitle(a)}
              >
                <span>{affairTitle(a)}</span>
                <small className={'own-badge ' + badge.tone}>{badge.text}</small>
              </button>
            )
            // A project that cannot be found: 改归属 right on the row (ADR 0042 §2.7).
            return g.missing ? (
              <div key={a.id} className="own-home-row-lost" data-home-lost={a.id}>
                {row}
                <HomeSelect a={a} onError={setError} compact />
              </div>
            ) : legacyState(a, active.has(a.id)) === 'assign' ? (
              <div key={a.id} className="own-home-row-actions">
                {row}
                {renderClaim(a)}
              </div>
            ) : (
              row
            )
          })}
        </div>
      ))}
    </div>
  )
}
