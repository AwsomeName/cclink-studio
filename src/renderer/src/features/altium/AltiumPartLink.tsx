import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { PartCandidate, ResolvedPartMatch } from './altium-part-matcher'
import {
  getActiveAltiumLocatedPart,
  navigateToAltiumPart,
  subscribeAltiumPartNavigation,
} from './altium-part-navigation'
import './altium-part-links.css'

export interface AltiumPartLinkProps {
  text: string
  match: ResolvedPartMatch
  isInlineCode?: boolean
}

function summarizeCandidateMeta(candidate: PartCandidate): string {
  const parts = [candidate.comment, candidate.footprint].map((s) => s?.trim()).filter(Boolean)
  if (candidate.partCount && candidate.partCount > 1 && candidate.partId) {
    parts.push(`Part ${String.fromCharCode(64 + candidate.partId)}`)
  }
  return parts.join(' · ')
}

export function AltiumPartLink({
  text,
  match,
  isInlineCode = false,
}: AltiumPartLinkProps): React.ReactElement {
  const activeLocated = useSyncExternalStore(
    subscribeAltiumPartNavigation,
    getActiveAltiumLocatedPart,
    () => null,
  )
  const primary = match.candidates[0]
  const isActive =
    activeLocated !== null &&
    activeLocated.designator.toUpperCase() === match.normalizedKey

  const linkBtnRef = useRef<HTMLButtonElement>(null)
  const multiBtnRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const tooltipId = useId()

  const [tooltipPos, setTooltipPos] = useState<{ left: number; top: number } | null>(null)
  const [popoverState, setPopoverState] = useState<{
    left: number
    top: number
    activeIndex: number
    returnFocusTo: 'link' | 'multi'
  } | null>(null)

  const openPopover = useCallback(
    (anchorEl: HTMLElement | null, returnFocusTo: 'link' | 'multi') => {
      if (!anchorEl) return
      setTooltipPos(null)
      const rect = anchorEl.getBoundingClientRect()
      const viewportW = typeof window !== 'undefined' ? window.innerWidth : 1024
      const viewportH = typeof window !== 'undefined' ? window.innerHeight : 768
      const left = Math.min(viewportW - 316, Math.max(12, rect.left - 72))
      const top =
        rect.bottom + 220 > viewportH
          ? Math.max(12, rect.top - Math.min(220, match.candidates.length * 52 + 44))
          : rect.bottom + 6
      setPopoverState({ left, top, activeIndex: 0, returnFocusTo })
    },
    [match.candidates.length],
  )

  const closePopover = useCallback((restoreFocus = false) => {
    setPopoverState((current) => {
      if (current && restoreFocus) {
        const target =
          current.returnFocusTo === 'multi' ? multiBtnRef.current : linkBtnRef.current
        requestAnimationFrame(() => target?.focus())
      }
      return null
    })
  }, [])

  useEffect(() => {
    if (!popoverState) return
    const firstItem = popoverRef.current?.querySelector<HTMLButtonElement>(
      `.altium-popover-item[data-index="${popoverState.activeIndex}"]`,
    )
    firstItem?.focus()
  }, [popoverState])

  useEffect(() => {
    if (!popoverState) return
    const onPointerDown = (event: MouseEvent): void => {
      const node = event.target as Node | null
      if (!node) return
      if (
        popoverRef.current?.contains(node) ||
        linkBtnRef.current?.contains(node) ||
        multiBtnRef.current?.contains(node)
      ) {
        return
      }
      closePopover(false)
    }
    const onScrollOrResize = (): void => closePopover(false)
    window.addEventListener('mousedown', onPointerDown)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [popoverState, closePopover])

  const showTooltip = useCallback(() => {
    if (popoverState || !linkBtnRef.current || typeof window === 'undefined') return
    const rect = linkBtnRef.current.getBoundingClientRect()
    const left = Math.min(window.innerWidth - 310, Math.max(10, rect.left))
    const top = rect.top > 84 ? rect.top - 74 : rect.bottom + 6
    setTooltipPos({ left, top })
  }, [popoverState])

  const hideTooltip = useCallback(() => {
    setTooltipPos(null)
  }, [])

  const triggerLocate = useCallback(
    (candidate: PartCandidate, focusStageAfter: boolean) => {
      closePopover(false)
      hideTooltip()
      void navigateToAltiumPart(candidate, match.candidates).then((ok) => {
        if (ok && focusStageAfter && typeof document !== 'undefined') {
          requestAnimationFrame(() => {
            document.querySelector<HTMLElement>('.altium-stage')?.focus()
          })
        }
      })
    },
    [closePopover, hideTooltip, match.candidates],
  )

  const primaryMeta = summarizeCandidateMeta(primary)
  const kindLabel = primary.documentKind === 'pcb' ? 'PCB' : '原理图'
  const extraCount = match.candidates.length - 1
  const ariaLabel = `定位器件 ${primary.designator}（${[primaryMeta, primary.fileName].filter(Boolean).join('，')}）`
  const canPortal = typeof document !== 'undefined' && Boolean(document.body)

  return (
    <span className="conversation-markdown-part-group">
      <button
        ref={linkBtnRef}
        type="button"
        className={`conversation-markdown-part-link${isActive ? ' active-part' : ''}`}
        data-part-designator={match.normalizedKey}
        data-part-target={primary.fileName}
        aria-label={ariaLabel}
        aria-describedby={tooltipPos ? tooltipId : undefined}
        onMouseEnter={showTooltip}
        onMouseLeave={hideTooltip}
        onFocus={showTooltip}
        onBlur={hideTooltip}
        onClick={(event) => {
          if (match.requiresDisambiguation && match.candidates.length > 1) {
            openPopover(linkBtnRef.current, 'link')
            return
          }
          triggerLocate(primary, event.shiftKey)
        }}
      >
        <svg
          className="part-chip-icon"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <rect x="4" y="4" width="8" height="8" rx="1" />
          <path d="M6 1v3M10 1v3M6 12v3M10 12v3M1 6h3M1 10h3M12 6h3M12 10h3" />
        </svg>
        {isInlineCode ? <code>{text}</code> : text}
      </button>

      {match.candidates.length > 1 && (
        <button
          ref={multiBtnRef}
          type="button"
          className="conversation-markdown-part-multi"
          data-part-multi={match.normalizedKey}
          title={`在 ${match.candidates.length} 份图纸中存在 ${primary.designator}，点击选择`}
          aria-label={`选择 ${primary.designator} 所在图纸`}
          aria-haspopup="menu"
          aria-expanded={popoverState !== null}
          onClick={(event) => {
            event.stopPropagation()
            if (popoverState) closePopover(true)
            else openPopover(multiBtnRef.current ?? linkBtnRef.current, 'multi')
          }}
        >
          ▾
        </button>
      )}

      {canPortal &&
        tooltipPos &&
        !popoverState &&
        createPortal(
          <div
            id={tooltipId}
            role="tooltip"
            className="altium-part-tooltip"
            style={{ left: `${tooltipPos.left}px`, top: `${tooltipPos.top}px` }}
          >
            <div className="altium-part-tooltip-top">
              <span className="altium-part-tooltip-desig">{primary.designator}</span>
              {primaryMeta && <span className="altium-part-tooltip-val">{primaryMeta}</span>}
            </div>
            <div className="altium-part-tooltip-sub">
              {match.requiresDisambiguation
                ? `存在于 ${match.candidates.length} 份同等图纸`
                : `默认定位：${primary.fileName}（${kindLabel}）`}
            </div>
            <div className="altium-part-tooltip-hint">
              {match.requiresDisambiguation
                ? '点击选择要定位的图纸'
                : extraCount > 0
                  ? `点击居中放大高亮 · 另有 ${extraCount} 处候选（点 ▾ 切换）`
                  : '点击在左侧居中放大高亮'}
            </div>
          </div>,
          document.body,
        )}

      {canPortal &&
        popoverState &&
        createPortal(
          <div
            ref={popoverRef}
            className="altium-candidate-popover"
            data-testid="altium-candidate-popover"
            role="menu"
            aria-label={`选择 ${primary.designator} 所在图纸`}
            style={{ left: `${popoverState.left}px`, top: `${popoverState.top}px` }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                closePopover(true)
                return
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const delta = event.key === 'ArrowDown' ? 1 : -1
                setPopoverState((current) =>
                  current
                    ? {
                        ...current,
                        activeIndex:
                          (current.activeIndex + delta + match.candidates.length) %
                          match.candidates.length,
                      }
                    : null,
                )
              }
            }}
          >
            <div className="altium-popover-header">
              <span>
                选择 <strong>{primary.designator}</strong> 所在图纸
              </span>
              <span>↑↓ / Enter / Esc</span>
            </div>
            <div className="altium-popover-list">
              {match.candidates.map((cand, index) => {
                const meta = summarizeCandidateMeta(cand)
                const isSch = cand.documentKind === 'schematic'
                return (
                  <button
                    key={`${cand.path}-${cand.partId ?? 0}-${index}`}
                    type="button"
                    role="menuitem"
                    className="altium-popover-item"
                    data-index={index}
                    data-active={popoverState.activeIndex === index}
                    onClick={(event) => triggerLocate(cand, event.shiftKey)}
                  >
                    <span className={`altium-popover-kind ${isSch ? 'sch' : 'pcb'}`}>
                      {isSch ? 'SCH' : 'PCB'}
                    </span>
                    <div className="altium-popover-info">
                      <div className="altium-popover-file">
                        <span>{cand.fileName}</span>
                        {cand.isOpenTab ? (
                          <span className="altium-popover-open-tag">已打开</span>
                        ) : (
                          <span className="altium-popover-cold-tag">按需打开</span>
                        )}
                      </div>
                      <div className="altium-popover-path">
                        {[meta, cand.path].filter(Boolean).join(' · ')}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>,
          document.body,
        )}
    </span>
  )
}
