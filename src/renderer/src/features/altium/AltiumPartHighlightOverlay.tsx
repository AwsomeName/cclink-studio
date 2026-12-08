import { useEffect, useState } from 'react'
import type {
  AltiumBoardComponent,
  AltiumSheetText,
} from '@shared/altium-preview'
import type { TextBox } from '../../components/workbench/altium-text-overlaps'
import {
  boxesOverlap,
  computeCalloutBadgePosition,
  computeComponentFocusGeometry,
} from './altium-part-focus'
import type { PartCandidate } from './altium-part-matcher'
import { navigateToAltiumPart } from './altium-part-navigation'
import './altium-part-links.css'

export interface AltiumPartHighlightOverlayProps {
  component: AltiumBoardComponent
  board: { width: number; height: number }
  documentKind: 'schematic' | 'pcb'
  filePath: string
  showHidden: boolean
  sheetTexts?: readonly AltiumSheetText[]
  sheetTextBoxes?: readonly TextBox[]
  view: { scale: number; x: number; y: number }
  stageElement: HTMLDivElement | null
  pulseRequestId: number | null
  candidates: readonly PartCandidate[]
  onClear: () => void
}

export function AltiumPartHighlightOverlay({
  component,
  board,
  documentKind,
  filePath,
  showHidden,
  sheetTexts,
  sheetTextBoxes,
  view,
  stageElement,
  pulseRequestId,
  candidates,
  onClear,
}: AltiumPartHighlightOverlayProps): React.ReactElement {
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(() => ({
    width: stageElement?.clientWidth ?? 0,
    height: stageElement?.clientHeight ?? 0,
  }))

  useEffect(() => {
    if (!stageElement) return
    const update = (): void => {
      const rect = stageElement.getBoundingClientRect()
      setStageSize({ width: rect.width, height: rect.height })
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(stageElement)
    return () => observer.disconnect()
  }, [stageElement])

  const focusGeometry = computeComponentFocusGeometry(
    component,
    board,
    documentKind,
    sheetTexts
      ? { texts: sheetTexts, boxes: sheetTextBoxes }
      : undefined,
  )

  const { symbolBox, labelBoxes, focusBox, hasVisibleLabels } = focusGeometry
  const symCx = symbolBox.x + symbolBox.width / 2
  const symCy = symbolBox.y + symbolBox.height / 2
  const transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`

  const calloutPos = computeCalloutBadgePosition({
    focusBox,
    board,
    stageWidth: stageSize.width,
    stageHeight: stageSize.height,
    view,
  })

  const alternateCandidate = candidates.find((item) => item.path !== filePath)
  const metaParts = [component.comment, component.footprint]
    .map((value) => value?.trim())
    .filter(Boolean)
  const showHiddenNotice =
    documentKind === 'schematic' && !hasVisibleLabels && !showHidden

  return (
    <>
      <svg
        className="altium-part-highlight-svg"
        data-testid="altium-part-highlight-layer"
        viewBox={`0 0 ${board.width} ${board.height}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ transform, ['--altium-part-px' as string]: 1 / view.scale }}
        aria-hidden="true"
      >
        {/* L2: Owned visible designator & parameter text boxes (RECORD 34/41) */}
        {labelBoxes.map((label, index) => {
          const lcx = label.x + label.width / 2
          const lcy = label.y + label.height / 2
          const needsLeader = !boxesOverlap(symbolBox, label)
          return (
            <g key={`${label.kind}-${label.text}-${index}`} className="altium-hl-label-group">
              {needsLeader && (
                <line
                  className="altium-hl-leader-line"
                  x1={symCx}
                  y1={symCy}
                  x2={lcx}
                  y2={lcy}
                />
              )}
              <rect
                className="altium-hl-label-box"
                data-label-kind={label.kind}
                data-label-text={label.text}
                x={label.x}
                y={label.y}
                width={label.width}
                height={label.height}
                rx={2}
              />
            </g>
          )
        })}

        {/* L1: Primary component symbol / footprint highlight + 1.2s locate pulse */}
        {pulseRequestId !== null && (
          <rect
            key={`pulse-${pulseRequestId}`}
            className="altium-hl-pulse-ring"
            x={symbolBox.x - 4}
            y={symbolBox.y - 4}
            width={symbolBox.width + 8}
            height={symbolBox.height + 8}
            rx={5}
          />
        )}
        <rect
          className="altium-hl-symbol-box"
          data-highlighted-designator={component.designator}
          x={symbolBox.x}
          y={symbolBox.y}
          width={symbolBox.width}
          height={symbolBox.height}
          rx={3}
        />
      </svg>

      {/* L3: Floating identity callout badge */}
      {calloutPos && (
        <div
          className={`altium-part-callout${calloutPos.placement === 'below' ? ' below' : ''}`}
          data-testid="altium-part-callout"
          role="status"
          aria-live="polite"
          style={{ left: `${calloutPos.left}px`, top: `${calloutPos.top}px` }}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <span className="altium-callout-desig">{component.designator}</span>
          {metaParts.length > 0 && (
            <span className="altium-callout-value">· {metaParts.join(' · ')}</span>
          )}
          {showHiddenNotice && (
            <span className="altium-callout-hidden-tag">原图已隐藏位号</span>
          )}
          {alternateCandidate && (
            <button
              type="button"
              className="altium-callout-switch"
              onClick={() => {
                void navigateToAltiumPart(alternateCandidate, [...candidates])
              }}
            >
              在 {alternateCandidate.fileName} 查看 ↗
            </button>
          )}
          <button
            type="button"
            className="altium-callout-close"
            title="清除高亮 (Esc)"
            aria-label="清除高亮"
            onClick={onClear}
          >
            ×
          </button>
        </div>
      )}
    </>
  )
}
