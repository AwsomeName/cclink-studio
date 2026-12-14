import { useEffect, useRef } from 'react'
import { useCommandShortcutLabel } from '../shortcuts/use-command-shortcut-label'
import { useEditorGroupsStore, setRatio, setSnapshot } from './editor-groups-store'
import { MAX_RATIO, MIN_RATIO } from './editor-groups'
import './editor-groups.css'

/** Minimum width of one group in pixels (two of them must fit before the ratio is honoured). */
export const MIN_GROUP_WIDTH = 280

function SplitIcon(): React.ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" />
      <path d="M8 2.5v11" stroke="currentColor" />
    </svg>
  )
}

/** 切页栏右侧分栏按钮：单栏时向右拆分，已分栏时合并分栏。 */
export function GroupActions({
  canSplit,
  split = false,
  disabledReason,
  onSplit,
  onJoin,
}: {
  canSplit: boolean
  split?: boolean
  disabledReason?: string
  onSplit: () => void
  onJoin?: () => void
  onMenu?: (anchor: HTMLElement) => void
}): React.ReactElement {
  const splitShortcut = useCommandShortcutLabel('workbench.splitRight')
  if (split && onJoin) {
    return (
      <div className="editor-group-actions" role="group" aria-label="分栏">
        <button
          type="button"
          className="editor-group-action"
          title="合并分栏"
          aria-label="合并分栏"
          onClick={onJoin}
        >
          <SplitIcon />
        </button>
      </div>
    )
  }
  const title = canSplit
    ? `向右拆分${splitShortcut ? `（${splitShortcut}）` : ''}`
    : (disabledReason ?? '项目首页和固定标签不能拆分')
  return (
    <div className="editor-group-actions" role="group" aria-label="分栏">
      <span title={!canSplit ? title : undefined}>
        <button
          type="button"
          className="editor-group-action"
          disabled={!canSplit}
          style={
            !canSplit ? { opacity: 0.4, cursor: 'default', background: 'transparent' } : undefined
          }
          title={title}
          aria-label="向右拆分"
          onClick={canSplit ? onSplit : undefined}
        >
          <SplitIcon />
        </button>
      </span>
    </div>
  )
}

/** The bar between the groups: drag to resize, double-click for equal widths. */
export function GroupSash({
  containerRef,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
}): React.ReactElement {
  const dragging = useRef(false)
  const ratioAt = (clientX: number): number | null => {
    const rect = containerRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return null
    const minShare = Math.min(0.5, MIN_GROUP_WIDTH / rect.width)
    const share = (clientX - rect.left) / rect.width
    return Math.min(Math.max(share, minShare, MIN_RATIO), 1 - minShare, MAX_RATIO)
  }
  return (
    <div
      className="editor-group-sash"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整左右宽度，双击均分"
      title="拖动调整宽度，双击均分"
      onPointerDown={(event) => {
        if (event.button !== 0) return
        dragging.current = true
        event.currentTarget.setPointerCapture(event.pointerId)
        event.currentTarget.classList.add('active')
      }}
      onPointerMove={(event) => {
        if (!dragging.current) return
        const ratio = ratioAt(event.clientX)
        if (ratio !== null) setRatio(ratio)
      }}
      onPointerUp={(event) => {
        dragging.current = false
        event.currentTarget.classList.remove('active')
      }}
      onLostPointerCapture={(event) => {
        dragging.current = false
        event.currentTarget.classList.remove('active')
      }}
      onDoubleClick={() => setRatio(0.5)}
    />
  )
}

export type DropZone =
  | { kind: 'split'; rect: DOMRect }
  | { kind: 'group'; side: 'left' | 'right'; rect: DOMRect }

/** Blue drop preview while a Tab or file is dragged over the workbench. */
export function DropOverlay({
  zone,
  hostRef,
}: {
  zone: DropZone | null
  hostRef: React.RefObject<HTMLDivElement | null>
}): React.ReactElement | null {
  const host = hostRef.current?.getBoundingClientRect()
  if (!zone || !host) return null
  const { rect } = zone
  const left = zone.kind === 'split' ? rect.left + rect.width / 2 : rect.left
  const width = zone.kind === 'split' ? rect.width / 2 : rect.width
  return (
    <div
      className="editor-group-drop"
      style={{ left: left - host.left, top: rect.top - host.top, width, height: rect.height }}
      aria-hidden="true"
    >
      <span>
        {zone.kind === 'split'
          ? '松手：在右侧并排打开'
          : `松手：移到${zone.side === 'left' ? '左' : '右'}侧组`}
      </span>
    </div>
  )
}

/**
 * The unfocused group's web page: only one live page can show at a time, so this group shows the
 * last picture of it; a click focuses the group and the live page comes back.
 */
export function BrowserSnapshot({
  tabId,
  title,
}: {
  tabId: string
  title: string
}): React.ReactElement {
  const image = useEditorGroupsStore((state) => state.snapshots[tabId])
  useEffect(() => {
    if (image) return
    // Right after a restart the page may still be loading in the background: try a few times.
    let cancelled = false
    let attempt = 0
    let timer: number | undefined
    const tryCapture = (): void => {
      attempt += 1
      void window.cclinkStudio.browser
        .capturePage(tabId)
        .then((url) => {
          if (cancelled) return
          if (url) setSnapshot(tabId, url)
          else if (attempt < 6) timer = window.setTimeout(tryCapture, 1500)
        })
        .catch(() => {
          if (!cancelled && attempt < 6) timer = window.setTimeout(tryCapture, 1500)
        })
    }
    tryCapture()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [image, tabId])
  return (
    <div className="editor-group-snapshot" data-testid="editor-group-snapshot">
      {image && <img src={image} alt={`${title} 网页快照`} draggable={false} />}
      <div className="editor-group-snapshot-hint">
        {image ? '网页快照 · 点击切换到这里查看实时网页' : '点击切换到这里查看网页'}
      </div>
    </div>
  )
}

/** Refresh the picture of the focused web page (before the pointer moves to the other group). */
export function captureForSnapshot(tabId: string): void {
  void window.cclinkStudio.browser
    .capturePage(tabId)
    .then((url) => {
      if (url) setSnapshot(tabId, url)
    })
    .catch(() => undefined)
}
