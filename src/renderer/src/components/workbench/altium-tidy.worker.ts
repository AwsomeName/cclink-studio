import type { AltiumDrawingPreview, AltiumSheetText } from '@shared/altium-preview'
import { ALTIUM_MAX_BOARD_COMPONENTS, ALTIUM_MAX_SHEET_TEXTS } from '@shared/altium-preview'
import type { TextBox } from './altium-text-overlaps'
import {
  applyTidyToSvg,
  tidySheetGeometry,
  tidySheetText,
  type TidyResult,
} from './altium-text-tidy'

export interface TidyRequest {
  drawing: AltiumDrawingPreview
  boxes: TextBox[]
}

export type TidyReply =
  | { status: 'ready'; result: TidyResult; content: string; texts: AltiumSheetText[] }
  | { status: 'timeout' | 'unavailable' }

function buildTidyView({ drawing, boxes }: TidyRequest): TidyReply {
  const { texts, board, nets } = drawing
  if (
    !texts ||
    !board ||
    !nets ||
    texts.length >= ALTIUM_MAX_SHEET_TEXTS ||
    board.components.length >= ALTIUM_MAX_BOARD_COMPONENTS ||
    texts.some((t) => t.text.length >= 200)
  )
    return { status: 'unavailable' }
  const svg = new TextDecoder().decode(
    Uint8Array.from(atob(drawing.content), (c) => c.charCodeAt(0)),
  )
  const geometry = tidySheetGeometry(svg)
  if (!geometry) return { status: 'unavailable' }
  const result = tidySheetText({ texts, boxes, components: board.components, nets, ...geometry })
  if (result.degraded) return { status: 'timeout' }
  if (!result.moves.length) return { status: 'ready', result, content: drawing.content, texts }
  const bytes = new TextEncoder().encode(applyTidyToSvg(svg, texts, result.moves))
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  const movedTexts = [...texts]
  for (const { index, dx, dy } of result.moves) {
    const original = texts[index]
    movedTexts[index] = { ...original, x: original.x + dx, y: original.y + dy }
  }
  return { status: 'ready', result, content: btoa(binary), texts: movedTexts }
}

globalThis.onmessage = (event: MessageEvent<TidyRequest>) => {
  globalThis.postMessage(buildTidyView(event.data))
}
