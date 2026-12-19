import { useRef, type ReactNode } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'

/** A toolbar can contain native selects and checkboxes. Keep the palette open
 * for those settings, and dismiss it after a command or Escape. */
export function ToolbarMore({
  label,
  open,
  onOpenChange,
  trigger = '•••',
  buttonClass = 'page-bar-button',
  surfaceClass = 'page-bar-overflow-menu',
  children,
}: {
  label: string
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger?: ReactNode
  buttonClass?: string
  surfaceClass?: string
  children: ReactNode
}) {
  const button = useRef<HTMLButtonElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  return (
    <>
      <button
        type="button"
        className={buttonClass}
        title={label}
        aria-label={label}
        ref={button}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => onOpenChange(!open)}
      >
        {trigger}
      </button>
      <FloatingSurface
        anchorRef={button}
        open={open}
        placement="bottom-end"
        className={surfaceClass}
        initialFocusRef={dialog}
        onRequestClose={() => onOpenChange(false)}
        onEscape={() => {
          onOpenChange(false)
          button.current?.focus()
        }}
      >
        <div
          role="dialog"
          aria-label={label}
          tabIndex={-1}
          ref={dialog}
          onClick={(event) => {
            if (!(event.target as Element).closest('button:enabled')) return
            if (dialog.current?.contains(document.activeElement)) button.current?.focus()
            onOpenChange(false)
          }}
        >
          {children}
        </div>
      </FloatingSurface>
    </>
  )
}
