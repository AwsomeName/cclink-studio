import type { AltiumBoardComponent, AltiumSheetText } from '@shared/altium-preview'
import {
  canvasMeasure,
  textBox,
  type MeasureText,
  type TextBox,
} from '../../components/workbench/altium-text-overlaps'

export interface AltiumRectBox {
  x: number
  y: number
  width: number
  height: number
}

export interface AltiumComponentLabelBox extends AltiumRectBox {
  kind: 'designator' | 'comment' | 'parameter'
  text: string
}

export interface MeasuredSheetTextsInput {
  texts: readonly AltiumSheetText[]
  boxes?: readonly TextBox[]
  measure?: MeasureText
}

export interface ComponentFocusGeometry {
  symbolBox: AltiumRectBox
  labelBoxes: AltiumComponentLabelBox[]
  focusBox: AltiumRectBox
  hasVisibleLabels: boolean
}

const MIN_FLYAWAY_RADIUS = 80
const FLYAWAY_SPAN_MULTIPLIER = 2.5

function isWithinComponentNeighborhood(
  symbolBox: AltiumRectBox,
  textBox: AltiumRectBox,
): boolean {
  const symCx = symbolBox.x + symbolBox.width / 2
  const symCy = symbolBox.y + symbolBox.height / 2
  const txtCx = textBox.x + textBox.width / 2
  const txtCy = textBox.y + textBox.height / 2
  const maxDistance = Math.max(
    Math.max(symbolBox.width, symbolBox.height) * FLYAWAY_SPAN_MULTIPLIER,
    MIN_FLYAWAY_RADIUS,
  )
  return Math.hypot(txtCx - symCx, txtCy - symCy) <= maxDistance
}

function collectCanvasMeasuredComponentLabels(
  designator: string,
  symbolBox: AltiumRectBox,
  measured: MeasuredSheetTextsInput,
): AltiumComponentLabelBox[] {
  const out: AltiumComponentLabelBox[] = []
  let lazyMeasure: MeasureText | null = measured.measure ?? null
  for (let i = 0; i < measured.texts.length; i++) {
    const entry = measured.texts[i]
    const owner = entry.owner
    if (
      !owner ||
      owner.kind !== 'component' ||
      owner.designator !== designator ||
      (owner.role !== 'designator' && owner.role !== 'parameter')
    ) {
      continue
    }
    const raw =
      measured.boxes && i < measured.boxes.length
        ? measured.boxes[i]
        : textBox(entry, (lazyMeasure ??= canvasMeasure()))
    const padX = 1.5
    const padY = 1.5
    const candidate: AltiumComponentLabelBox = {
      kind:
        owner.role === 'designator'
          ? 'designator'
          : owner.name?.toLowerCase() === 'comment'
            ? 'comment'
            : 'parameter',
      text: entry.text,
      x: raw.x1 - padX,
      y: raw.y1 - padY,
      width: Math.max(2, raw.x2 - raw.x1 + padX * 2),
      height: Math.max(2, raw.y2 - raw.y1 + padY * 2),
    }
    if (isWithinComponentNeighborhood(symbolBox, candidate)) {
      out.push(candidate)
    }
  }
  return out
}

/**
 * Builds the highlight and focus bounding boxes for a schematic symbol or PCB component.
 * Reuses `drawing.texts[i].owner` (`kind: 'component', role: 'designator' | 'parameter'`)
 * and `textBox(text, canvasMeasure())` from `altium-text-overlaps.ts`.
 */
export function computeComponentFocusGeometry(
  component: AltiumBoardComponent,
  board: { width: number; height: number },
  documentKind: 'schematic' | 'pcb',
  measuredSheetTexts?: MeasuredSheetTextsInput,
): ComponentFocusGeometry {
  if (documentKind === 'schematic' && component.box) {
    const symbolBox = component.box
    const labelBoxes =
      measuredSheetTexts && measuredSheetTexts.texts.length > 0
        ? collectCanvasMeasuredComponentLabels(component.designator, symbolBox, measuredSheetTexts)
        : []
    let minX = symbolBox.x
    let minY = symbolBox.y
    let maxX = symbolBox.x + symbolBox.width
    let maxY = symbolBox.y + symbolBox.height
    for (const label of labelBoxes) {
      minX = Math.min(minX, label.x)
      minY = Math.min(minY, label.y)
      maxX = Math.max(maxX, label.x + label.width)
      maxY = Math.max(maxY, label.y + label.height)
    }
    return {
      symbolBox,
      labelBoxes,
      focusBox: {
        x: minX,
        y: minY,
        width: Math.max(1, maxX - minX),
        height: Math.max(1, maxY - minY),
      },
      hasVisibleLabels: labelBoxes.length > 0,
    }
  }

  const fallbackSpan = Math.max(
    1,
    Math.min(board.width, board.height) * (documentKind === 'pcb' ? 0.06 : 0.05),
  )
  const symbolBox = component.box ?? {
    x: component.x - fallbackSpan / 2,
    y: component.y - fallbackSpan / 2,
    width: fallbackSpan,
    height: fallbackSpan,
  }
  return {
    symbolBox,
    labelBoxes: [],
    focusBox: symbolBox,
    hasVisibleLabels: documentKind === 'pcb',
  }
}

/**
 * Computes adaptive zoom and centered pan offsets for a component's focus bounding box,
 * replacing hardcoded scale=3 on chat-link navigation while keeping neighbor wire/pin context.
 */
export function computeAdaptivePartView(input: {
  focusBox: AltiumRectBox
  board: { width: number; height: number }
  stageWidth: number
  stageHeight: number
  documentKind: 'schematic' | 'pcb'
}): {
  scale: number
  x: number
  y: number
  fitScale: number
} {
  const { focusBox, board, stageWidth, stageHeight, documentKind } = input
  if (stageWidth <= 0 || stageHeight <= 0 || board.width <= 0 || board.height <= 0) {
    return { scale: 1, x: 0, y: 0, fitScale: 1 }
  }
  const fitScale = Math.min(stageWidth / board.width, stageHeight / board.height)
  const minSpan =
    Math.min(board.width, board.height) * (documentKind === 'pcb' ? 0.16 : 0.14)
  const contextW = Math.max(focusBox.width * 1.9, minSpan, 1)
  const contextH = Math.max(focusBox.height * 1.9, minSpan, 1)
  const rawScale = Math.min(stageWidth / contextW, stageHeight / contextH) / fitScale

  const [minScale, maxScale] = documentKind === 'pcb' ? [2.2, 8.0] : [1.6, 6.5]
  let scale = Math.max(minScale, Math.min(maxScale, rawScale))

  // Never clip an oversized symbol if minScale would overflow 92% of the stage.
  const maxContainScale =
    (0.92 *
      Math.min(
        stageWidth / Math.max(focusBox.width, 1),
        stageHeight / Math.max(focusBox.height, 1),
      )) /
    fitScale
  if (scale > maxContainScale) {
    scale = Math.max(1, Math.min(scale, maxContainScale))
  }

  const centerX = focusBox.x + focusBox.width / 2
  const centerY = focusBox.y + focusBox.height / 2
  return {
    scale,
    x: -(centerX - board.width / 2) * fitScale * scale,
    y: -(centerY - board.height / 2) * fitScale * scale,
    fitScale,
  }
}

/** Screen-space anchor for the floating L3 identity badge inside `.altium-stage`. */
export function computeCalloutBadgePosition(input: {
  focusBox: AltiumRectBox
  board: { width: number; height: number }
  stageWidth: number
  stageHeight: number
  view: { scale: number; x: number; y: number }
}): { left: number; top: number; placement: 'above' | 'below' } | null {
  const { focusBox, board, stageWidth, stageHeight, view } = input
  if (stageWidth <= 0 || stageHeight <= 0 || board.width <= 0 || board.height <= 0) {
    return null
  }
  const fitScale = Math.min(stageWidth / board.width, stageHeight / board.height)
  const cx = focusBox.x + focusBox.width / 2
  const screenX = stageWidth / 2 + (cx - board.width / 2) * fitScale * view.scale + view.x
  const topEdgeY =
    stageHeight / 2 + (focusBox.y - board.height / 2) * fitScale * view.scale + view.y - 10
  const bottomEdgeY =
    stageHeight / 2 +
    (focusBox.y + focusBox.height - board.height / 2) * fitScale * view.scale +
    view.y +
    10

  let placement: 'above' | 'below' = 'above'
  let rawY = topEdgeY
  if (topEdgeY < 46) {
    placement = 'below'
    rawY = bottomEdgeY
  }

  const horizontalMargin = Math.min(130, Math.floor(stageWidth * 0.35))
  const left = Math.max(horizontalMargin, Math.min(stageWidth - horizontalMargin, screenX))
  const top = Math.max(14, Math.min(stageHeight - 38, rawY))
  return { left, top, placement }
}

export function boxesOverlap(a: AltiumRectBox, b: AltiumRectBox): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  )
}
