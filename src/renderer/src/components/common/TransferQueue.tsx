import type { ReactNode } from 'react'
import './transfer-queue.css'

export function TransferQueue({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <section className="drive-transfers">
      <b>{title}</b>
      {children}
    </section>
  )
}
export function TransferRow({
  name,
  status,
  offset,
  total,
  actions,
  children,
  detail,
}: {
  name: ReactNode
  status: ReactNode
  offset: number
  total: number
  actions?: ReactNode
  children?: ReactNode
  detail?: ReactNode
}) {
  return (
    <article>
      <div className="drive-row">
        <b>{name}</b>
        {status}
        {actions}
      </div>
      {children}
      <progress value={offset} max={total || 1} />
      {detail && <small>{detail}</small>}
    </article>
  )
}
