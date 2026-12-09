import { useState } from 'react'
import { ownerLocalSlots, type OwnerWorkType } from '@shared/ipc/owner-preferences'
import { acceptDirectory } from './owner-store'
import { slotTitle } from './owner-slots'
import type { Affair } from './affair'

const WORK: [OwnerWorkType, string][] = [
  ['coordinate', '统筹'],
  ['research', '检索取证'],
]

/**
 * 指定算力位 in the affair's detail (ADR 0043 §3): pins one slot per work type for this affair
 * only. A pinned slot is used alone, without fallback; only sessions opened later are affected.
 */
export function AffairSlotBar({ a }: { a: Affair }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!a.directory) return null
  const pin = (type: OwnerWorkType, slot: string | null) => {
    setBusy(true)
    setError('')
    void window.cclinkStudio.ownerDirectories
      .setAgentPin(a.id, type, slot)
      .then(acceptDirectory)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false))
  }
  const pinned = WORK.some(([type]) => a.agentPins?.[type])
  return (
    <div className="own-home-bar" role="group" aria-label="算力位" data-affair-slot-bar={a.id}>
      <span>算力位</span>
      {WORK.map(([type, title]) => {
        const current = a.agentPins?.[type] ?? ''
        return (
          <label key={type}>
            {title}{' '}
            <select
              aria-label={title + '指定算力位'}
              value={current}
              disabled={busy}
              onChange={(e) => pin(type, e.target.value || null)}
            >
              <option value="">跟随 Bot 全局默认</option>
              {ownerLocalSlots.map((slot) => (
                <option key={slot} value={slot}>
                  {slotTitle(slot)}
                </option>
              ))}
              {current && !ownerLocalSlots.includes(current) && (
                <option value={current}>{slotTitle(current)}</option>
              )}
            </select>
          </label>
        )
      })}
      <small>
        {pinned
          ? '只对这件交办生效，指定的算力位不可用时停下等你处理，不回落；已开的会话不换。'
          : '跟随 Bot 全局默认的顺序；在这里指定后只影响这件交办之后新开的会话。'}
      </small>
      {error && (
        <small role="alert" className="own-owner-bar-error">
          {error}
        </small>
      )}
    </div>
  )
}
