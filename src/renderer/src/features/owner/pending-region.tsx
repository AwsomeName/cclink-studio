import React, { type ReactNode } from 'react'

export function PendingRegion({ count, children }: { count: number; children: ReactNode }) {
  if (!count) return null
  return (
    <section className="own-pending" data-desk-asks={count} aria-label="待决">
      <h3>待决 · {count}</h3>
      {children}
    </section>
  )
}
