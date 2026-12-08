import type { AltiumSchDoc } from 'altiumts'
import {
  ALTIUM_MAX_SHEET_NETS,
  ALTIUM_MAX_SHEET_NET_SEGMENTS,
  type AltiumSheetNet,
} from '../../shared/altium-preview'
import { sheetFrame } from './altium-sheet-components'

type SheetRecord = AltiumSchDoc['records'][number]

function numberOf(record: SheetRecord, key: string): number | undefined {
  const raw = record.getCaseInsensitive(key)
  if (raw === undefined || raw === '') return undefined
  const whole = Number(raw)
  const fraction = Number(record.getCaseInsensitive(`${key}_FRAC`) ?? 0) / 100_000
  return Number.isFinite(whole) ? whole + (Number.isFinite(fraction) ? fraction : 0) : undefined
}

const hidden = (record: SheetRecord): boolean =>
  ['t', 'true', '1'].includes(record.getCaseInsensitive('ISHIDDEN')?.trim().toLowerCase() ?? '')

// PINCONGLOMERATE bits 0-1: the direction the pin points away from its body.
const DIRECTIONS: Array<[number, number]> = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
]
// Sheet units are 10 mil; Altium snaps to the grid, so a small tolerance only absorbs fractions.
const TOLERANCE = 0.5

type Segment = [number, number, number, number]

function onSegment(x: number, y: number, [x1, y1, x2, y2]: Segment): boolean {
  if (x < Math.min(x1, x2) - TOLERANCE || x > Math.max(x1, x2) + TOLERANCE) return false
  if (y < Math.min(y1, y2) - TOLERANCE || y > Math.max(y1, y2) + TOLERANCE) return false
  const length = Math.hypot(x2 - x1, y2 - y1)
  if (length === 0) return Math.hypot(x - x1, y - y1) <= TOLERANCE
  return Math.abs((x2 - x1) * (y - y1) - (y2 - y1) * (x - x1)) / length <= TOLERANCE
}

/**
 * Electrical connectivity of one sheet: wires join at shared points, junctions and T-joins;
 * pins join at their outer end; net labels and power ports join everything carrying the same
 * name. Read-only and limited to this sheet (no ports, sheet entries or buses).
 */
export function sheetNets(
  document: AltiumSchDoc,
  svg: string,
  warnings: Set<string>,
): AltiumSheetNet[] | undefined {
  const frame = sheetFrame(svg)
  if (!frame) return undefined
  const parent: number[] = []
  const add = (): number => parent.push(parent.length) - 1
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]]
    return index
  }
  const join = (a: number, b: number): void => {
    parent[find(a)] = find(b)
  }

  const wires: Array<{ node: number; segments: Segment[]; points: Array<[number, number]> }> = []
  const labels: Array<{ node: number; name: string; x: number; y: number }> = []
  const junctions: Array<[number, number]> = []
  for (const record of document.records) {
    const kind = record.getCaseInsensitive('RECORD')
    if (kind === '27') {
      const count = Math.min(Number(record.getCaseInsensitive('LOCATIONCOUNT') ?? 0), 1024)
      const points: Array<[number, number]> = []
      for (let index = 1; index <= count; index++) {
        const x = numberOf(record, `X${index}`)
        const y = numberOf(record, `Y${index}`)
        if (x !== undefined && y !== undefined) points.push([x, y])
      }
      if (points.length < 2) continue
      const segments: Segment[] = []
      for (let index = 1; index < points.length; index++)
        segments.push([...points[index - 1], ...points[index]])
      wires.push({ node: add(), segments, points })
    } else if ((kind === '25' || kind === '17') && !hidden(record)) {
      const name = record.getCaseInsensitive('TEXT')?.trim()
      const x = numberOf(record, 'LOCATION.X')
      const y = numberOf(record, 'LOCATION.Y')
      if (name && x !== undefined && y !== undefined)
        labels.push({ node: add(), name: name.slice(0, 120), x, y })
    } else if (kind === '29') {
      const x = numberOf(record, 'LOCATION.X')
      const y = numberOf(record, 'LOCATION.Y')
      if (x !== undefined && y !== undefined) junctions.push([x, y])
    }
  }

  const pins: Array<{
    node: number
    designator: string
    pin: string
    name?: string
    x: number
    y: number
  }> = []
  for (const component of document.components) {
    const owned = document.getOwnedRecords(component)
    const designator = owned
      .find((record) => record.getCaseInsensitive('RECORD') === '34')
      ?.getCaseInsensitive('TEXT')
      ?.trim()
    if (!designator) continue
    const part = String(component.currentPartId ?? 1)
    for (const record of owned) {
      if (record.getCaseInsensitive('RECORD') !== '2' || hidden(record)) continue
      const owner = record.getCaseInsensitive('OWNERPARTID')
      if (owner && owner !== part && owner !== '-1' && owner !== '0') continue
      const x = numberOf(record, 'LOCATION.X')
      const y = numberOf(record, 'LOCATION.Y')
      if (x === undefined || y === undefined) continue
      const length = numberOf(record, 'PINLENGTH') ?? 0
      const [dx, dy] = DIRECTIONS[Number(record.getCaseInsensitive('PINCONGLOMERATE') ?? 0) & 3]
      const number = record.getCaseInsensitive('DESIGNATOR')?.trim() ?? ''
      const name = record.getCaseInsensitive('NAME')?.trim().replace(/\\/g, '')
      pins.push({
        node: add(),
        designator: designator.slice(0, 64),
        pin: number.slice(0, 32),
        ...(name && name !== number ? { name: name.slice(0, 64) } : {}),
        x: x + dx * length,
        y: y + dy * length,
      })
    }
  }

  // Anything that sits on a wire belongs to it; a wire's own vertices join wires they touch.
  const touch = (x: number, y: number, node: number | null): void => {
    for (const wire of wires) {
      if (!wire.segments.some((segment) => onSegment(x, y, segment))) continue
      if (node === null) node = wire.node
      else join(node, wire.node)
    }
  }
  for (const wire of wires) for (const [x, y] of wire.points) touch(x, y, wire.node)
  for (const [x, y] of junctions) touch(x, y, null)
  for (const item of [...labels, ...pins]) touch(item.x, item.y, item.node)
  // Pins and labels that meet directly, without a wire between them.
  const byPoint = new Map<string, number>()
  for (const item of [...pins, ...labels]) {
    const key = `${Math.round(item.x)},${Math.round(item.y)}`
    const other = byPoint.get(key)
    if (other === undefined) byPoint.set(key, item.node)
    else join(other, item.node)
  }
  const byName = new Map<string, number>()
  for (const label of labels) {
    const other = byName.get(label.name)
    if (other === undefined) byName.set(label.name, label.node)
    else join(other, label.node)
  }

  const groups = new Map<
    number,
    { names: Set<string>; pins: AltiumSheetNet['pins']; segments: Segment[] }
  >()
  const group = (node: number) => {
    const root = find(node)
    let entry = groups.get(root)
    if (!entry) groups.set(root, (entry = { names: new Set(), pins: [], segments: [] }))
    return entry
  }
  for (const label of labels) group(label.node).names.add(label.name)
  for (const pin of pins)
    group(pin.node).pins.push({
      designator: pin.designator,
      pin: pin.pin,
      ...(pin.name ? { name: pin.name } : {}),
    })
  for (const wire of wires) group(wire.node).segments.push(...wire.segments)

  const toSvg = ([x1, y1, x2, y2]: Segment): Segment => [
    frame.originX + x1,
    frame.originY - y1,
    frame.originX + x2,
    frame.originY - y2,
  ]
  const nets: AltiumSheetNet[] = []
  let segmentBudget = ALTIUM_MAX_SHEET_NET_SEGMENTS
  let truncatedSegments = false
  for (const entry of groups.values()) {
    // A lone pin or a stray wire carries no connection worth showing.
    if (entry.pins.length === 0 && entry.names.size === 0) continue
    if (entry.pins.length === 1 && entry.segments.length === 0 && entry.names.size === 0) continue
    if (nets.length >= ALTIUM_MAX_SHEET_NETS) {
      warnings.add(`网络超过 ${ALTIUM_MAX_SHEET_NETS} 条，只列出前面的部分`)
      break
    }
    entry.pins.sort(
      (a, b) =>
        a.designator.localeCompare(b.designator, undefined, { numeric: true }) ||
        a.pin.localeCompare(b.pin, undefined, { numeric: true }),
    )
    const names = [...entry.names].sort()
    const first = entry.pins[0]
    const segments = entry.segments.slice(0, Math.max(0, segmentBudget)).map(toSvg)
    segmentBudget -= segments.length
    if (segments.length < entry.segments.length) truncatedSegments = true
    nets.push({
      // Altium names an unlabeled net after its first pin, e.g. NetR10_2.
      name: names[0] ?? `Net${first.designator}_${first.pin}`,
      named: names.length > 0,
      ...(names.length > 1 ? { aliases: names.slice(1) } : {}),
      pins: entry.pins,
      segments: segments.flat(),
    })
  }
  if (truncatedSegments) warnings.add('导线段过多，部分网络只高亮引脚')
  nets.sort((a, b) => Number(b.named) - Number(a.named) || a.name.localeCompare(b.name))
  return nets
}
