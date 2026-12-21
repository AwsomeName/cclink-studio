import { useRef, useState, type ButtonHTMLAttributes } from 'react'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import type { FloatingSurfacePlacement } from '../../components/common/floating-surface-position'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { HomeSyncDialog } from './HomeSyncDialog'
import '../workspace-open/workspace-home-toolbar.css'

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  placement?: FloatingSurfacePlacement
  busy?: boolean
  dirty?: boolean
  reread?: () => void | Promise<void>
}

export function ProjectSyncButton({ placement, dirty, busy, reread, ...props }: Props) {
  const generation = useWorkspaceStore((s) => s.generation)
  const [opened, setOpened] = useState<number>()
  const open = opened === generation
  const anchor = useRef<HTMLButtonElement>(null)
  const close = () => setOpened(undefined)
  return (
    <>
      <button
        type="button"
        {...props}
        ref={anchor}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpened(open ? undefined : generation)}
      />
      {open && (
        <FloatingSurface
          open
          anchorRef={anchor}
          placement={placement}
          onRequestClose={close}
          onEscape={() => {
            anchor.current?.focus()
            close()
          }}
          style={{ maxHeight: 'calc(100vh - 140px)' }}
          className="home-tools-popup"
        >
          <HomeSyncDialog close={close} dirty={dirty} busy={busy} reread={reread} />
        </FloatingSurface>
      )}
    </>
  )
}
