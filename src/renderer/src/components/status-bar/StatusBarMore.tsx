import { useLayoutEffect, useRef, useState, type HTMLAttributes, type RefObject } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconChevronDown } from '../common/Icons'
import './status-layout.css'

// The host strip owns the chips within its allocation. The bar only reserves room
// for the highest priority host and the overview, independent of how many fit.
const layouts = [
  '',
  'trim',
  'trim tools',
  'trim tools compact',
  'trim tools compact media',
  'trim tools compact media small',
  'trim tools compact media small tiny',
  'trim tools compact media small tiny stacked',
]

export function useStatusBarLayout() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const bar = ref.current
    const right = bar?.querySelector<HTMLElement>('.status-bar-right')
    if (!bar || !right) return

    const fit = () => {
      if (!bar.clientWidth) return
      const end = bar.getBoundingClientRect().right
      for (const layout of layouts) {
        bar.dataset.fit = layout
        if (
          right.getBoundingClientRect().right <=
          end - parseFloat(getComputedStyle(bar).paddingRight) + 0.5
        )
          break
      }
    }
    const resize = new ResizeObserver(fit)
    resize.observe(bar, { box: 'border-box' })
    const changes = new MutationObserver((records) => {
      // Do not feed chip folding or recorder ticks back into overall layout.
      if (
        records.some(({ target }) => {
          const element = target instanceof Element ? target : target.parentElement
          if (element?.closest('.recording-duration, .git-status-popover, .recording-popover'))
            return false
          return !element?.closest('.rq-hosts') || element.classList.contains('rq-hosts')
        })
      )
        fit()
    })
    changes.observe(bar, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeFilter: ['class', 'data-overflow'],
    })
    fit()
    return () => {
      resize.disconnect()
      changes.disconnect()
    }
  }, [])
  return ref
}

type Entry = { button: HTMLButtonElement; label: string; disabled: boolean }

function foldedButtons(bar: HTMLElement): Entry[] {
  return Array.from(bar.querySelectorAll<HTMLButtonElement>('button[data-overflow]'))
    .filter((button) => getComputedStyle(button).visibility === 'hidden')
    .map((button) => ({ button, label: button.dataset.overflow!, disabled: button.disabled }))
}

export function StatusBarMore({
  bar,
  contextProps,
  onCopyVersion,
}: {
  bar: RefObject<HTMLDivElement | null>
  contextProps: (itemId: string) => HTMLAttributes<HTMLElement>
  onCopyVersion: () => void
}) {
  const anchor = useRef<HTMLButtonElement>(null)
  const first = useRef<HTMLButtonElement>(null)
  const [entries, setEntries] = useState<Entry[] | null>(null)
  const open = entries !== null

  useLayoutEffect(() => {
    const root = bar.current
    if (!open || !root) return
    const observer = new MutationObserver(() => {
      const next = foldedButtons(root)
      setEntries(next.length ? next : null)
    })
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributeFilter: ['data-fit', 'data-overflow', 'disabled'],
    })
    return () => observer.disconnect()
  }, [bar, open])

  function dismiss() {
    setEntries(null)
    anchor.current?.focus()
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="status-bar-item status-more"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="更多底栏操作"
        onClick={() => setEntries(!open && bar.current ? foldedButtons(bar.current) : null)}
      >
        更多 <IconChevronDown size={11} />
      </button>
      <FloatingSurface
        anchorRef={anchor}
        initialFocusRef={first}
        open={open}
        placement="top-end"
        className="status-more-panel"
        onRequestClose={() => setEntries(null)}
        onEscape={dismiss}
      >
        <div role="dialog" aria-label="更多底栏操作">
          {entries?.map(({ button, label, disabled }, i) => (
            <button
              key={label}
              type="button"
              ref={i === 0 ? first : undefined}
              disabled={disabled}
              title={button.title}
              {...(button.dataset.statusItem === 'edition' ? contextProps('edition') : {})}
              onClick={() => {
                dismiss()
                // Forward to the original, still mounted control, including its guards.
                // A check-for-updates item must never turn into install-and-restart mid-click.
                if (button.isConnected && button.dataset.overflow === label) button.click()
              }}
            >
              {label}
            </button>
          ))}
          {entries?.some(({ button }) => button.dataset.statusItem === 'edition') && (
            <button
              type="button"
              onClick={() => {
                dismiss()
                onCopyVersion()
              }}
            >
              复制版本信息
            </button>
          )}
        </div>
      </FloatingSurface>
    </>
  )
}
