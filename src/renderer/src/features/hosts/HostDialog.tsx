import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { openHostDialog } from './hosts-store'
import '../workspace-open/fixed-spaces.css'
import './hosts.css'

export function HostDialog({
  title,
  busy = false,
  close = () => openHostDialog(null),
  children,
  footer,
}: {
  title: string
  close?: () => void
  busy?: boolean
  children: ReactNode
  footer: ReactNode
}): React.ReactElement {
  const heading = useRef<HTMLHeadingElement>(null)
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, () => {
    if (!busy) close()
  })
  useEffect(() => {
    const dialog = heading.current?.closest('[role="dialog"]')
    const first = dialog?.querySelector<HTMLElement>('[data-autofocus]')
    ;(first ?? heading.current)?.focus()
  }, [])
  return createPortal(
    <div className="fixed-space-overlay">
      <div
        className="fixed-space-dialog hosts-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <header>
          <h2 ref={heading} tabIndex={-1}>
            {title}
          </h2>
        </header>
        {children}
        <footer>{footer}</footer>
      </div>
    </div>,
    document.body,
  )
}
