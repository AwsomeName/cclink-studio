import { useAffairPresentations } from './use-affair-presentations'
import { useState } from 'react'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import {
  PAUSED_BY_USER,
  applyAffairAction,
  type BatchAction,
  type AffairFailure,
} from './owner-affair-actions'

export function OwnerLifecycleActions({ p }: { p: OwnerProfile }) {
  const items = useOwners((s) => s.items)
  const affairs = items.filter((a) => a.ownerId === p.id)
  const views = useAffairPresentations()
  const running = affairs.some((a) => views[a.id].primaryAction.kind === 'pause')
  const unfinished = affairs.filter(
    (a) => a.directory && !a.closedAt && views[a.id].group !== 'done',
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<{ action: BatchAction; items: AffairFailure[] }>()
  async function run(action: BatchAction | 'enable', retry?: AffairFailure[]) {
    setBusy(true)
    setError('')
    try {
      if (action === 'enable') {
        await useOwnerProfiles.getState().setStatus(p.id, 'active')
        setFailed(undefined)
      } else {
        const items = await applyAffairAction(
          p.id,
          action,
          retry && new Set(retry.map((item) => item.id)),
        )
        setFailed(items.length ? { action, items } : undefined)
      }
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
        <button disabled={busy || p.status !== 'active'} onClick={() => void run('pause')}>
          暂停名下全部交办
        </button>
      )}
      {unfinished.some((a) => a.paused?.reason.startsWith(PAUSED_BY_USER)) && (
        <button disabled={busy || p.status !== 'active'} onClick={() => void run('resume')}>
          恢复名下已暂停交办
        </button>
      )}
      <button
        disabled={busy}
        onClick={() => void run(p.status === 'active' ? 'disable' : 'enable')}
      >
        {p.status === 'active' ? '停用' : '恢复启用'}
      </button>
      {failed && (failed.action === 'disable') === (p.status === 'disabled') && (
        <div role="alert">
          <p>
            {failed.action === 'disable' ? '已停用。' : ''}
            {failed.items.length} 件交办{failed.action === 'resume' ? '恢复' : '暂停'}失败
          </p>
          {failed.items.map((item) => (
            <p key={item.id}>
              {item.title} · {item.message}
            </p>
          ))}
          <button disabled={busy} onClick={() => void run(failed.action, failed.items)}>
            重试失败项
          </button>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
