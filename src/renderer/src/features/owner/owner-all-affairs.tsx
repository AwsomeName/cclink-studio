import { useAffairSelection } from './use-affair-selection'
import { useState, useSyncExternalStore } from 'react'
import { useOwners } from './owner-store'
import { activeWork, subscribeWork } from './research-work'
import type { Affair } from './affair'
import { legacyState } from './owner-status'
import { useOwnerProfiles } from './owner-profiles-store'
import { affairTitle } from './owner-workbench'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { homeGroups, homeMatches, homeOf, homePath } from './affair-home'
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
  const locations = useHomeLocations()
  const groups = homeGroups(affairs, locations)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const selection = useAffairSelection(
    groups.flatMap((group) => group.items),
    'all',
  )
  if (!affairs.length) return <small className="own-side-note">还没有交办。</small>
  return (
    <div className="own-contact-list own-all-affairs" role="list" aria-label="全部交办">
      {error && (
        <small className="own-side-note" role="alert">
          {error}
        </small>
      )}
      {groups.map((g) => {
        const first = g.items[0]
        const home = homeOf(first)
        const at = locations[first.id]
        const path = homePath(home, spaces, at)
        return (
          <div key={g.key} role="listitem" data-home-group={g.key}>
            <div className={'own-home-group-head' + (g.missing ? ' missing' : '')}>
              <span>{g.title}</span>
              <small>{g.items.length}</small>
              {path && !homeMatches(home, workspace, spaces, at) && (
                <button
                  type="button"
                  className="own-link"
                  aria-label={'切到「' + g.title + '」'}
                  onClick={() =>
                    void openWorkspaceRef({ kind: 'local', path }).catch((e) =>
                      setError('切换项目失败：' + String(e)),
                    )
                  }
                >
                  切到项目
                </button>
              )}
            </div>
            {g.items.map((a) => {
              const owner = profiles.find((p) => p.id === a.ownerId)
              const badge = affairBadge(a, active.has(a.id), owner)
              const row = (
                <div key={a.id} className="own-all-affair-choice" {...selection.row(a.id)}>
                  {selection.checkbox(a)}
                  <button
                    type="button"
                    className="own-home-row"
                    data-all-affair={a.id}
                    onClick={openAffair(a)}
                    title={affairTitle(a)}
                  >
                    <span>{affairTitle(a)}</span>
                    <small className={'own-badge ' + badge.tone}>{badge.text}</small>
                  </button>
                </div>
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
        )
      })}
    </div>
  )
}
