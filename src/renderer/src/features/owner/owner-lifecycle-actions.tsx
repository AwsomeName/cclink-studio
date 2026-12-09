import { useAffairPresentations } from './use-affair-presentations'
import { useState } from 'react'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { PAUSED_BY_USER, pauseAffair, resumeAffair, disableOwner } from './owner-affair-actions'

/** Pauses every unfinished affair the employee holds; new ones handed over still start. */
async function pauseEmployee(ownerId: string) {
  for (const a of useOwners.getState().items)
    if (a.ownerId === ownerId && a.directory && !a.paused && a.research?.phase !== 'done')
      await pauseAffair(a, PAUSED_BY_USER)
}
async function resumeEmployee(ownerId: string) {
  for (const a of useOwners.getState().items)
    if (a.ownerId === ownerId && a.paused?.reason.startsWith(PAUSED_BY_USER)) await resumeAffair(a)
}

export function OwnerLifecycleActions({ p }: { p: OwnerProfile }) {
  const items = useOwners((s) => s.items)
  const affairs = items.filter((a) => a.ownerId === p.id)
  const views = useAffairPresentations()
  const running = affairs.some((a) => views[a.id].primaryAction.kind === 'pause')
  const unfinished = affairs.filter((a) => a.directory && views[a.id].group !== 'done')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <small>未完成交办 {unfinished.length} 件</small>
      {running && (
        <button
          disabled={busy || p.status !== 'active'}
          onClick={() => void run(() => pauseEmployee(p.id))}
        >
          暂停名下全部交办
        </button>
      )}
      {affairs.some((a) => a.paused?.reason.startsWith(PAUSED_BY_USER)) && (
        <button
          disabled={busy || p.status !== 'active'}
          onClick={() => void run(() => resumeEmployee(p.id))}
        >
          恢复名下已暂停交办
        </button>
      )}
      <button
        disabled={busy}
        onClick={() =>
          void run(() =>
            p.status === 'active'
              ? disableOwner(p.id)
              : useOwnerProfiles.getState().setStatus(p.id, 'active'),
          )
        }
      >
        {p.status === 'active' ? '停用' : '恢复启用'}
      </button>
      {error && <p role="alert">{error}</p>}
    </>
  )
}
