import type { AltiumSheetText, AltiumSheetTextOwner } from '@shared/altium-preview'

export interface TextBox {
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface OverlapCluster {
  /** Indexes into the sheet's text list, in reading order. */
  members: number[]
  box: TextBox
}

/** Width of `text` in SVG units for a CSS font shorthand like `10px Arial`. */
export type MeasureText = (text: string, font: string) => number

// Vertical em-box per dominant-baseline (y grows downwards), before trimming line gaps.
const EM: Record<string, [number, number]> = {
  'text-after-edge': [-1, 0],
  'text-before-edge': [0, 1],
  hanging: [-0.1, 0.9],
  central: [-0.5, 0.5],
  middle: [-0.5, 0.5],
}
const ALPHABETIC: [number, number] = [-0.8, 0.2]
// Glyphs fill about the middle 70% of the em box; neighbouring pins at one font size of pitch
// must not count as touching.
const TRIM = 0.15
// Ignore grazing contact: both overlap sides must exceed this, in sheet units (10 mil).
const MIN_OVERLAP = 2

export function textBox(text: AltiumSheetText, measure: MeasureText): TextBox {
  const width = text.width ?? measure(text.text, `${text.size}px ${text.font}`)
  const [u1, u2] =
    text.anchor === 'middle'
      ? [-width / 2, width / 2]
      : text.anchor === 'end'
        ? [-width, 0]
        : [0, width]
  const [top, bottom] = EM[text.baseline] ?? ALPHABETIC
  const v1 = (top + TRIM) * text.size
  const v2 = (bottom - TRIM) * text.size
  // Rotate the local box (u along the text, v down) by the drawn rotation.
  const angle = (text.rotation * Math.PI) / 180
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const xs: number[] = []
  const ys: number[] = []
  for (const [u, v] of [
    [u1, v1],
    [u2, v1],
    [u1, v2],
    [u2, v2],
  ]) {
    xs.push(text.x + u * cos - v * sin)
    ys.push(text.y + u * sin + v * cos)
  }
  return { x1: Math.min(...xs), y1: Math.min(...ys), x2: Math.max(...xs), y2: Math.max(...ys) }
}

/** Groups texts whose drawn boxes overlap; the source coordinates are never changed. */
export function findOverlapClusters(
  texts: AltiumSheetText[],
  measure: MeasureText,
): { boxes: TextBox[]; clusters: OverlapCluster[] } {
  const boxes = texts.map((text) => textBox(text, measure))
  const parent = texts.map((_, index) => index)
  const find = (index: number): number => {
    while (parent[index] !== index) index = parent[index] = parent[parent[index]]
    return index
  }
  // Sweep along x so a large sheet does not compare every pair.
  const order = boxes.map((_, index) => index).sort((a, b) => boxes[a].x1 - boxes[b].x1)
  let touched = false
  const linked = new Set<number>()
  for (let i = 0; i < order.length; i++) {
    const a = boxes[order[i]]
    for (let j = i + 1; j < order.length; j++) {
      const b = boxes[order[j]]
      if (b.x1 > a.x2 - MIN_OVERLAP) break
      const width = Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)
      const height = Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1)
      if (width > MIN_OVERLAP && height > MIN_OVERLAP) {
        parent[find(order[i])] = find(order[j])
        linked.add(order[i]).add(order[j])
        touched = true
      }
    }
  }
  if (!touched) return { boxes, clusters: [] }
  const groups = new Map<number, number[]>()
  for (const index of linked) {
    const root = find(index)
    groups.set(root, [...(groups.get(root) ?? []), index])
  }
  const clusters = [...groups.values()].map((members) => {
    members.sort((a, b) => boxes[a].y1 - boxes[b].y1 || boxes[a].x1 - boxes[b].x1)
    return {
      members,
      box: {
        x1: Math.min(...members.map((index) => boxes[index].x1)),
        y1: Math.min(...members.map((index) => boxes[index].y1)),
        x2: Math.max(...members.map((index) => boxes[index].x2)),
        y2: Math.max(...members.map((index) => boxes[index].y2)),
      },
    }
  })
  clusters.sort((a, b) => a.box.y1 - b.box.y1 || a.box.x1 - b.box.x1)
  return { boxes, clusters }
}

export function describeOwner(owner: AltiumSheetTextOwner | undefined): string {
  if (!owner) return '归属未知'
  if (owner.kind === 'net') return owner.role === 'power-port' ? '电源端口' : '网络标签'
  if (owner.kind === 'note') return '图纸注释'
  if (owner.role === 'designator') return `${owner.designator} 位号`
  if (owner.role === 'pin') return `${owner.designator} 引脚${owner.name ? ` ${owner.name}` : ''}`
  return `${owner.designator} ${owner.name ? `参数 ${owner.name}` : '参数'}`
}

/** Canvas text metrics resolve fonts exactly as the sheet image does. */
export function canvasMeasure(): MeasureText {
  const context = document.createElement('canvas').getContext('2d')
  const cache = new Map<string, number>()
  return (text, font) => {
    const key = `${font}\u0000${text}`
    let width = cache.get(key)
    if (width === undefined) {
      if (context) {
        context.font = font
        width = context.measureText(text).width
      } else width = text.length * 0.55 * (Number.parseFloat(font) || 10)
      cache.set(key, width)
    }
    return width
  }
}
