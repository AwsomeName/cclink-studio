import { useRef, useState, type RefObject } from 'react'
import type { Tab } from '../../types'
import { TabTypeIcon } from '../../features/tab-identity/TabIdentityIcon'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconChevronDown } from '../common/Icons'

export function TabOverflowMenu({
  buttonRef,
  count,
  tabs,
  activeTabId,
  titleFor,
  onActivate,
}: {
  buttonRef: RefObject<HTMLButtonElement | null>
  count: number
  tabs: Tab[]
  activeTabId: string | null
  titleFor: (tab: Tab) => string
  onActivate: (id: string) => void
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const initialFocus = useRef<HTMLButtonElement>(null)
  const close = (): void => {
    setOpen(false)
    buttonRef.current?.focus({ preventScroll: true })
  }
  const label = `全部标签（${count} 个未完整显示）`
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tab-overflow-trigger"
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        +{count}
        <IconChevronDown size={11} />
      </button>
      <FloatingSurface
        open={open}
        anchorRef={buttonRef}
        initialFocusRef={initialFocus}
        placement="bottom-end"
        className="tab-overflow-popover"
        style={{ maxHeight: 'min(360px, calc(100vh - 16px))' }}
        onRequestClose={close}
      >
        <div
          role="menu"
          aria-label="全部标签"
          onKeyDown={(event) => {
            if (event.key === 'Tab') {
              close()
              return
            }
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
            event.preventDefault()
            const items = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            items[
              (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
            ]?.focus()
          }}
        >
          {tabs.map((tab, index) => {
            const selected = tab.id === activeTabId
            const title = titleFor(tab)
            return (
              <button
                key={tab.id}
                type="button"
                tabIndex={-1}
                role="menuitemradio"
                ref={selected || (!activeTabId && index === 0) ? initialFocus : undefined}
                aria-checked={selected}
                title={title}
                aria-label={title}
                onClick={() => {
                  close()
                  onActivate(tab.id)
                }}
              >
                <TabTypeIcon tab={tab} />
                <span>{title}</span>
              </button>
            )
          })}
        </div>
      </FloatingSurface>
    </>
  )
}
