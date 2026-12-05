import type { AltiumSchDoc } from 'altiumts'
import { ALTIUM_MAX_BOARD_COMPONENTS, type AltiumBoardComponent } from '../../shared/altium-preview'

type SheetRecord = AltiumSchDoc['records'][number]

// Parameter-like records (designator 34, parameters 41, implementation lists 44-48) sit anywhere
// on the sheet, often hidden; only drawn graphics and pins outline the symbol a person clicks.
const NON_GRAPHIC_RECORDS = new Set(['34', '41', '44', '45', '46', '47', '48'])

function numberOf(record: SheetRecord, key: string): number | undefined {
  const raw = record.getCaseInsensitive(key)
  if (raw === undefined || raw === '') return undefined
  const whole = Number(raw)
  const fraction = Number(record.getCaseInsensitive(`${key}_FRAC`) ?? 0) / 100_000
  return Number.isFinite(whole) ? whole + (Number.isFinite(fraction) ? fraction : 0) : undefined
}

function textOf(record: SheetRecord | undefined): string | undefined {
  const text = record?.getCaseInsensitive('TEXT')?.trim()
  return text && text !== '*' ? text : undefined
}

/**
 * Sheet origin inside the serialized SVG: altiumts draws the paper as a clip rect and flips Y,
 * so sheet (x, y) lands at (paperX + x, paperY + paperHeight - y).
 */
export function sheetFrame(
  svg: string,
): { width: number; height: number; originX: number; originY: number } | null {
  const viewBox = svg.match(/<svg[^>]*\sviewBox="0 0 ([\d.]+) ([\d.]+)"/)
  const paper = svg.match(
    /<clipPath id="altium-sheet-paper"><rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="([\d.]+)"/,
  )
  if (!viewBox || !paper) return null
  const [width, height, x, y, paperHeight] = [viewBox[1], viewBox[2], ...paper.slice(1)].map(Number)
  if (![width, height, x, y, paperHeight].every(Number.isFinite)) return null
  return { width, height, originX: x, originY: y + paperHeight }
}

/** Schematic symbols as clickable boxes, in the same SVG units as the rendered sheet. */
export function sheetComponents(
  document: AltiumSchDoc,
  svg: string,
  warnings: Set<string>,
): { width: number; height: number; components: AltiumBoardComponent[] } | undefined {
  const frame = sheetFrame(svg)
  if (!frame) return undefined
  const components: AltiumBoardComponent[] = []
  for (const component of document.components) {
    if (components.length >= ALTIUM_MAX_BOARD_COMPONENTS) {
      warnings.add(`元件超过 ${ALTIUM_MAX_BOARD_COMPONENTS} 个，只标出前面的部分`)
      break
    }
    const owned = document.getOwnedRecords(component)
    const named = (name: string): SheetRecord | undefined =>
      owned.find((record) => record.getCaseInsensitive('NAME')?.toLowerCase() === name)
    const designator =
      textOf(owned.find((record) => record.getCaseInsensitive('RECORD') === '34')) ??
      textOf(named('designator'))
    if (!designator) continue
    // A multi-part symbol only draws its current part (plus records shared by all parts).
    const part = String(component.currentPartId ?? 1)
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
    const add = (x: number | undefined, y: number | undefined): void => {
      if (x === undefined || y === undefined) return
      minX = Math.min(minX, x)
      maxX = Math.max(maxX, x)
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
    }
    for (const record of owned) {
      if (NON_GRAPHIC_RECORDS.has(record.getCaseInsensitive('RECORD') ?? '')) continue
      const owner = record.getCaseInsensitive('OWNERPARTID')
      if (owner && owner !== part && owner !== '-1' && owner !== '0') continue
      add(numberOf(record, 'LOCATION.X'), numberOf(record, 'LOCATION.Y'))
      add(numberOf(record, 'CORNER.X'), numberOf(record, 'CORNER.Y'))
      const count = Number(record.getCaseInsensitive('LOCATIONCOUNT') ?? 0)
      for (let index = 1; index <= Math.min(count, 256); index++)
        add(numberOf(record, `X${index}`), numberOf(record, `Y${index}`))
    }
    const position = component.position
    if (!Number.isFinite(minX)) {
      if (!position) continue
      ;[minX, minY, maxX, maxY] = [position.x - 5, position.y - 5, position.x + 5, position.y + 5]
    }
    // Pad thin parts (a resistor drawn as a line) so they stay clickable.
    const pad = 3
    const left = frame.originX + minX - pad
    const right = frame.originX + maxX + pad
    const top = frame.originY - maxY - pad
    const bottom = frame.originY - minY + pad
    const comment = textOf(named('comment'))
    const footprint =
      owned
        .filter((record) => record.getCaseInsensitive('MODELTYPE') === 'PCBLIB')
        .map((record) => record.getCaseInsensitive('MODELNAME')?.trim())
        .find(Boolean) ?? textOf(named('pcb footprint'))
    components.push({
      designator: designator.slice(0, 64),
      ...(comment ? { comment: comment.slice(0, 200) } : {}),
      ...(footprint ? { footprint: footprint.slice(0, 200) } : {}),
      side: 'unknown',
      x: (left + right) / 2,
      y: (top + bottom) / 2,
      rotation: 0,
      box: { x: left, y: top, width: right - left, height: bottom - top },
    })
  }
  return { width: frame.width, height: frame.height, components }
}
