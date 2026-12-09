import { useState } from 'react'
import { revisedAgreement } from '@shared/owner/desk-revision'
import type { Affair } from '@shared/owner/affair'
import { acceptDirectory, refreshAffair } from './owner-store'

export function DeskRevisionCard({ a }: { a: Affair }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const directory = a.directory
  const proposal = directory?.deskRevision
  if (!directory || !proposal) return null
  let rows: ReturnType<typeof revisedAgreement>['rows'] | undefined
  if (
    proposal.revision === directory.revision &&
    proposal.expiresAt > Date.now() &&
    a.research?.plan
  ) {
    try {
      rows = revisedAgreement(a.research.plan, a.writableSubdirs ?? [], proposal.changes).rows
    } catch {
      // A persisted proposal may refer to an outcome or directory that no longer exists.
    }
  }
  async function decide(accept: boolean) {
    setBusy(true)
    setError('')
    try {
      const saved = acceptDirectory(
        await window.cclinkStudio.ownerDirectories.decideDeskRevision(
          a.id,
          proposal!.id,
          directory!.revision,
          accept,
        ),
      )
      if (saved.directory?.error) throw Error(saved.directory.error)
    } catch (e) {
      setError(String(e))
      await refreshAffair(a.id)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="own-banner amber" aria-label="主聊天修订提议">
      <div>
        <b>主聊天提议的修订</b>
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
        <button disabled={!rows || busy || !!directory.error} onClick={() => void decide(true)}>
          采纳
        </button>
        <button disabled={busy || !!directory.error} onClick={() => void decide(false)}>
          拒绝
        </button>
        {error && <p role="alert">{error}</p>}
      </div>
    </section>
  )
}
