import type { AltiumBoardComponent, AltiumSheetNet } from '@shared/altium-preview'

export type SheetSearchHit =
  | { kind: 'component'; designator: string; detail?: string }
  | { kind: 'net'; index: number; name: string; detail: string }

const naturally = (a: string, b: string): number =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })

/** Parts by designator or comment, nets by name or alias; exact and prefix matches first. */
export function searchSheet(
  query: string,
  components: AltiumBoardComponent[],
  nets: AltiumSheetNet[],
  limit = 20,
): SheetSearchHit[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const rank = (values: Array<string | undefined>): number => {
    let best = Infinity
    for (const value of values) {
      if (!value) continue
      const text = value.toLowerCase()
      if (text === needle) best = Math.min(best, 0)
      else if (text.startsWith(needle)) best = Math.min(best, 1)
      else if (text.includes(needle)) best = Math.min(best, 2)
    }
    return best
  }
  const hits: Array<{ hit: SheetSearchHit; score: number; key: string }> = []
  for (const component of components) {
    // The designator outranks a comment that merely mentions the query.
    const score = Math.min(rank([component.designator]), rank([component.comment]) + 1)
    if (Number.isFinite(score))
      hits.push({
        hit: {
          kind: 'component',
          designator: component.designator,
          ...(component.comment ? { detail: component.comment } : {}),
        },
        score,
        key: component.designator,
      })
  }
  nets.forEach((net, index) => {
    const score = rank([net.name, ...(net.aliases ?? [])])
    if (Number.isFinite(score))
      hits.push({
        hit: { kind: 'net', index, name: net.name, detail: `${net.pins.length} 个引脚` },
        score,
        key: net.name,
      })
  })
  return hits
    .sort((a, b) => a.score - b.score || naturally(a.key, b.key))
    .slice(0, limit)
    .map((entry) => entry.hit)
}

/** Each pin of a part with the net it is on (index into nets), in pin order. */
export function pinsOf(
  designator: string,
  nets: AltiumSheetNet[],
): Array<{ pin: string; name?: string; net: number }> {
  const pins: Array<{ pin: string; name?: string; net: number }> = []
  nets.forEach((net, index) => {
    for (const pin of net.pins)
      if (pin.designator === designator)
        pins.push({ pin: pin.pin, ...(pin.name ? { name: pin.name } : {}), net: index })
  })
  return pins.sort((a, b) => naturally(a.pin, b.pin))
}

/** Bounds of a net's wires in SVG units, for centering it. */
export function netBounds(
  net: AltiumSheetNet,
): { x1: number; y1: number; x2: number; y2: number } | null {
  if (net.segments.length < 4) return null
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity]
  for (let index = 0; index + 1 < net.segments.length; index += 2) {
    x1 = Math.min(x1, net.segments[index])
    x2 = Math.max(x2, net.segments[index])
    y1 = Math.min(y1, net.segments[index + 1])
    y2 = Math.max(y2, net.segments[index + 1])
  }
  return { x1, y1, x2, y2 }
}
