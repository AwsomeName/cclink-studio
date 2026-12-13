import { useState, type ReactNode } from 'react'
import type { AffairPresentation } from '@shared/owner/affair-presentation'
import type { Affair } from '@shared/owner/affair'
import { decideDeskRevision } from './owner-store'

export function DeskRevisionCard({
  a,
  presentation,
  actions,
}: {
  a: Affair
  presentation: AffairPresentation
  actions?: ReactNode
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const directory = a.directory
  const proposal = directory?.deskRevision
  if (!directory || !proposal) return null
  const rows = presentation.deskRevision?.rows
  const canAccept = presentation.primaryAction.kind === 'acceptDesk'
  async function decide(accept: boolean) {
    setBusy(true)
    setError('')
    try {
      await decideDeskRevision(a, accept)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="own-revision" aria-label="主聊天修订提议">
      <div>
        <b>
          {presentation.secondaryAction?.kind === 'rejectDesk' ? presentation.label : '方案修订'}
        </b>
        <p>
          {proposal.source === 'board' ? '看板修改 · 按新版继续吗？' : 'Bot 主聊天提议 ·'}
          采纳后按新版执行，撤回保留原方案。
        </p>
        {!rows ? (
          <p>提议已过期或交办已更新，请在主聊天重新提议。</p>
        ) : (
          <dl>
            {rows.map((row, i) => (
              <div key={i}>
                <dt>{row.label}</dt>
                <dd>
                  {row.before && <del>{row.before}</del>}
                  {row.before && row.after && ' → '}
                  {row.after && <ins>{row.after}</ins>}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {actions && !canAccept && <button disabled>采纳</button>}
        {actions ?? (
          <>
            <button
              disabled={!canAccept || !rows || busy || !!directory.error}
              onClick={() => void decide(true)}
            >
              采纳
            </button>
            <button disabled={busy || !!directory.error} onClick={() => void decide(false)}>
              拒绝
            </button>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  )
}
