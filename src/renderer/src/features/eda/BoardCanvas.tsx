/**
 * The board's base drawing on a canvas (copper, pads, zones, silkscreen, outline). A large
 * board has hundreds of thousands of primitives; as SVG nodes they made the page unusable.
 * The canvas draws only what is in view, skips detail too small to see at the current zoom,
 * and while the view is moving it transforms the last picture and redraws once it settles.
 * Selection, review, ratsnest and routing overlays stay in SVG above it (few elements).
 */
import { memo, useEffect, useMemo, useRef } from 'react'
import {
  layerColor,
  paintBounds,
  PCB_COLORS,
  type BoardDrawnItem,
  type BoardPrimitive,
} from '@shared/eda/kicad-pcb-render'
import type { Point } from '@shared/eda/kicad-schematic'

export interface CanvasView {
  x: number
  y: number
  scale: number
}

/** Back to front: what KiCad shows on top comes last. */
function layerRank(layer: string): number {
  if (layer.startsWith('B.') && layer !== 'B.Cu') return 0
  if (layer === 'B.Cu') return 1
  if (/^In\d+\.Cu$/.test(layer)) return 2
  if (layer === 'F.Cu') return 3
  if (layer === 'pad') return 4
  if (layer === 'via') return 5
  if (layer === 'hole') return 6
  if (layer === 'Edge.Cuts') return 8
  return 7
}

interface DrawEntry {
  layer: string
  primitive: BoardPrimitive
  /** Largest extent in mm, for level of detail. */
  extent: number
}

interface PreparedItem {
  uuid: string
  bounds: BoardDrawnItem['bounds']
  entries: DrawEntry[]
}

const CELL = 10
/** More changed items than this redraw the whole view. */
const MAX_REGION_ITEMS = 400
const cellKey = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768)
/** Prepared drawing per drawn item (items of unchanged board parts are kept across edits). */
const PREPARED = new WeakMap<BoardDrawnItem, PreparedItem>()

function extentOf(primitive: BoardPrimitive): number {
  switch (primitive.kind) {
    case 'line':
    case 'polygon': {
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const point of primitive.points) {
        minX = Math.min(minX, point.x)
        minY = Math.min(minY, point.y)
        maxX = Math.max(maxX, point.x)
        maxY = Math.max(maxY, point.y)
      }
      return Math.max(maxX - minX, maxY - minY) + primitive.width
    }
    case 'circle':
    case 'hole':
      return primitive.radius * 2
    case 'arc':
      return (
        Math.hypot(primitive.end.x - primitive.start.x, primitive.end.y - primitive.start.y) +
        primitive.width
      )
    case 'text':
      return primitive.size * Math.max(1, primitive.text.length) * 0.8
  }
}

/** Circle through three points (KiCad arcs are start / mid / end). */
function arcCircle(a: Point, b: Point, c: Point): { cx: number; cy: number; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y))
  if (Math.abs(d) < 1e-12) return null
  const ux =
    ((a.x * a.x + a.y * a.y) * (b.y - c.y) +
      (b.x * b.x + b.y * b.y) * (c.y - a.y) +
      (c.x * c.x + c.y * c.y) * (a.y - b.y)) /
    d
  const uy =
    ((a.x * a.x + a.y * a.y) * (c.x - b.x) +
      (b.x * b.x + b.y * b.y) * (a.x - c.x) +
      (c.x * c.x + c.y * c.y) * (b.x - a.x)) /
    d
  return { cx: ux, cy: uy, r: Math.hypot(a.x - ux, a.y - uy) }
}

function drawPrimitive(ctx: CanvasRenderingContext2D, entry: DrawEntry, scale: number): void {
  const { primitive, layer } = entry
  const color = layerColor(layer === 'pad' ? 'pad' : layer === 'via' ? 'via' : layer)
  const minimumWidth = 1 / scale
  switch (primitive.kind) {
    case 'line': {
      if (primitive.points.length < 2) return
      ctx.beginPath()
      ctx.moveTo(primitive.points[0].x, primitive.points[0].y)
      for (let index = 1; index < primitive.points.length; index += 1) {
        ctx.lineTo(primitive.points[index].x, primitive.points[index].y)
      }
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(primitive.width, minimumWidth)
      ctx.stroke()
      return
    }
    case 'polygon': {
      if (primitive.points.length < 2) return
      ctx.beginPath()
      ctx.moveTo(primitive.points[0].x, primitive.points[0].y)
      for (let index = 1; index < primitive.points.length; index += 1) {
        ctx.lineTo(primitive.points[index].x, primitive.points[index].y)
      }
      ctx.closePath()
      if (primitive.fill) {
        const zone = layer.endsWith('.Cu') && primitive.width === 0
        ctx.globalAlpha = zone ? 0.85 : 1
        ctx.fillStyle = color
        ctx.fill('evenodd')
        ctx.globalAlpha = 1
      }
      if (primitive.width > 0) {
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(primitive.width, minimumWidth)
        ctx.stroke()
      }
      return
    }
    case 'circle': {
      ctx.beginPath()
      ctx.arc(primitive.center.x, primitive.center.y, primitive.radius, 0, Math.PI * 2)
      if (primitive.fill) {
        ctx.fillStyle = color
        ctx.fill()
      }
      if (primitive.width > 0) {
        ctx.strokeStyle = color
        ctx.lineWidth = Math.max(primitive.width, minimumWidth)
        ctx.stroke()
      }
      return
    }
    case 'arc': {
      const circle = arcCircle(primitive.start, primitive.mid, primitive.end)
      ctx.beginPath()
      if (!circle) {
        ctx.moveTo(primitive.start.x, primitive.start.y)
        ctx.lineTo(primitive.end.x, primitive.end.y)
      } else {
        const start = Math.atan2(primitive.start.y - circle.cy, primitive.start.x - circle.cx)
        const end = Math.atan2(primitive.end.y - circle.cy, primitive.end.x - circle.cx)
        const cross =
          (primitive.mid.x - primitive.start.x) * (primitive.end.y - primitive.start.y) -
          (primitive.mid.y - primitive.start.y) * (primitive.end.x - primitive.start.x)
        ctx.arc(circle.cx, circle.cy, circle.r, start, end, cross > 0)
      }
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(primitive.width, minimumWidth)
      ctx.stroke()
      return
    }
    case 'hole': {
      ctx.beginPath()
      ctx.arc(primitive.center.x, primitive.center.y, primitive.radius, 0, Math.PI * 2)
      ctx.fillStyle = PCB_COLORS.background
      ctx.fill()
      return
    }
    case 'text': {
      ctx.save()
      ctx.translate(primitive.at.x, primitive.at.y)
      ctx.rotate((-primitive.angle * Math.PI) / 180)
      if (primitive.mirrored) ctx.scale(-1, 1)
      ctx.fillStyle = color
      ctx.font = `${primitive.size * 1.4}px "Helvetica Neue", Arial, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(primitive.text, 0, 0)
      ctx.restore()
    }
  }
}

export const BoardCanvas = memo(function BoardCanvas({
  revision,
  items,
  visible,
  view,
  width,
  height,
  hidden,
}: {
  revision?: number
  items: BoardDrawnItem[]
  visible: (layer: string) => boolean
  view: CanvasView | null
  width: number
  height: number
  /** Items drawn elsewhere right now (being dragged). */
  hidden: ReadonlySet<string> | null
}): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const cacheRef = useRef<{ bitmap: HTMLCanvasElement; view: CanvasView } | null>(null)
  const lastDrawMs = useRef(0)
  const settleTimer = useRef<number | null>(null)
  /** What the picture on the canvas shows, to redraw only what an edit changed. */
  const paintedRef = useRef<{
    prepared: { list: PreparedItem[] }
    visible: (layer: string) => boolean
    view: CanvasView
    width: number
    height: number
    hidden: ReadonlySet<string> | null
  } | null>(null)

  // Items grouped per layer once, with a coarse grid to find what is in view. Unchanged items
  // keep their drawn objects across edits, so their preparation is reused.
  const prepared = useMemo(() => {
    const list: PreparedItem[] = items.map((item) => {
      let entry = PREPARED.get(item)
      if (!entry) {
        entry = {
          uuid: item.uuid,
          bounds: paintBounds(item.primitives),
          entries: item.primitives
            .map((primitive) => ({
              layer: primitive.layer,
              primitive: primitive.primitive,
              extent: extentOf(primitive.primitive),
            }))
            .sort((a, b) => layerRank(a.layer) - layerRank(b.layer)),
        }
        PREPARED.set(item, entry)
      }
      return entry
    })
    const grid = new Map<number, number[]>()
    list.forEach((item, index) => {
      const { minX, minY, maxX, maxY } = item.bounds
      for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx += 1) {
        for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy += 1) {
          const key = cellKey(cx, cy)
          const bucket = grid.get(key)
          if (bucket) bucket.push(index)
          else grid.set(key, [index])
        }
      }
    })
    const layers = [
      ...new Set(list.flatMap((item) => item.entries.map((entry) => entry.layer))),
    ].sort((a, b) => layerRank(a) - layerRank(b))
    return { list, grid, layers }
  }, [items])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !view || width === 0 || height === 0) return
    const ratio = window.devicePixelRatio || 1
    if (
      canvas.width !== Math.round(width * ratio) ||
      canvas.height !== Math.round(height * ratio)
    ) {
      canvas.width = Math.round(width * ratio)
      canvas.height = Math.round(height * ratio)
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    type Region = { minX: number; minY: number; maxX: number; maxY: number }
    /** Draws the whole view, or only `region` (board mm) over the current picture. */
    const paint = (region: Region | null): void => {
      const started = performance.now()
      const transform = (): void =>
        ctx.setTransform(
          ratio * view.scale,
          0,
          0,
          ratio * view.scale,
          -view.x * ratio * view.scale,
          -view.y * ratio * view.scale,
        )
      let area: Region = {
        minX: view.x,
        minY: view.y,
        maxX: view.x + width / view.scale,
        maxY: view.y + height / view.scale,
      }
      ctx.save()
      if (region) {
        // Whole device pixels, so the redrawn patch meets the old picture without a seam.
        const unit = 1 / (ratio * view.scale)
        const snapDown = (value: number, origin: number): number =>
          origin + Math.floor((value - origin) / unit) * unit
        const snapUp = (value: number, origin: number): number =>
          origin + Math.ceil((value - origin) / unit) * unit
        area = {
          minX: snapDown(Math.max(area.minX, region.minX - unit), view.x),
          minY: snapDown(Math.max(area.minY, region.minY - unit), view.y),
          maxX: snapUp(Math.min(area.maxX, region.maxX + unit), view.x),
          maxY: snapUp(Math.min(area.maxY, region.maxY + unit), view.y),
        }
        transform()
        if (area.maxX > area.minX && area.maxY > area.minY) {
          ctx.beginPath()
          ctx.rect(area.minX, area.minY, area.maxX - area.minX, area.maxY - area.minY)
          ctx.clip()
          ctx.fillStyle = PCB_COLORS.background
          ctx.fillRect(area.minX, area.minY, area.maxX - area.minX, area.maxY - area.minY)
        }
      } else {
        ctx.setTransform(1, 0, 0, 1, 0, 0)
        ctx.fillStyle = PCB_COLORS.background
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        transform()
      }
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      // Items just outside the area still paint antialiased pixels at its edge: redraw them too.
      const margin = 3 / (ratio * view.scale)
      const inView = new Set<number>()
      if (area.maxX > area.minX && area.maxY > area.minY) {
        const x0 = Math.floor((area.minX - margin) / CELL)
        const x1 = Math.floor((area.maxX + margin) / CELL)
        const y0 = Math.floor((area.minY - margin) / CELL)
        const y1 = Math.floor((area.maxY + margin) / CELL)
        for (let cx = x0; cx <= x1; cx += 1) {
          for (let cy = y0; cy <= y1; cy += 1) {
            for (const index of prepared.grid.get(cellKey(cx, cy)) ?? []) inView.add(index)
          }
        }
      }
      const shown = [...inView]
        .sort((a, b) => a - b)
        .map((index) => prepared.list[index])
        .filter(
          (item) =>
            !hidden?.has(item.uuid) &&
            item.bounds.maxX >= area.minX - margin &&
            item.bounds.minX <= area.maxX + margin &&
            item.bounds.maxY >= area.minY - margin &&
            item.bounds.minY <= area.maxY + margin,
        )
      // Detail smaller than about half a pixel is invisible; text needs a few pixels.
      const tiny = 0.5 / view.scale
      const tinyText = 3 / view.scale
      for (const layer of prepared.layers) {
        if (!visible(layer)) continue
        for (const item of shown) {
          for (const entry of item.entries) {
            if (entry.layer !== layer) continue
            if (entry.extent < tiny) continue
            if (entry.primitive.kind === 'text' && entry.primitive.size < tinyText) continue
            drawPrimitive(ctx, entry, view.scale)
          }
        }
      }
      ctx.restore()
      const elapsed = performance.now() - started
      if (!region) lastDrawMs.current = elapsed
      // Diagnostics: how long the last picture took, whether it was a patch, and how many.
      if (revision !== undefined && !hidden) canvas.dataset.paintedRevision = String(revision)
      canvas.dataset.drawMs = String(Math.round(elapsed))
      canvas.dataset.drawKind = region ? 'region' : 'full'
      canvas.dataset.draws = String(Number(canvas.dataset.draws ?? 0) + 1)
      const bitmap = cacheRef.current?.bitmap ?? document.createElement('canvas')
      if (bitmap.width !== canvas.width || bitmap.height !== canvas.height) {
        bitmap.width = canvas.width
        bitmap.height = canvas.height
      }
      const copy = bitmap.getContext('2d')
      copy?.clearRect(0, 0, bitmap.width, bitmap.height)
      copy?.drawImage(canvas, 0, 0)
      cacheRef.current = { bitmap, view }
      paintedRef.current = { prepared, visible, view, width, height, hidden }
    }
    const drawFull = (): void => paint(null)

    // Only the board changed (an edit): redraw just the area of the items that changed.
    const painted = paintedRef.current
    if (
      painted &&
      painted.prepared !== prepared &&
      painted.visible === visible &&
      painted.hidden === hidden &&
      painted.width === width &&
      painted.height === height &&
      painted.view.x === view.x &&
      painted.view.y === view.y &&
      painted.view.scale === view.scale
    ) {
      const before = new Set(painted.prepared.list)
      const after = new Set(prepared.list)
      const changed = [
        ...prepared.list.filter((item) => !before.has(item)),
        ...painted.prepared.list.filter((item) => !after.has(item)),
      ]
      if (changed.length > 0 && changed.length <= MAX_REGION_ITEMS) {
        const region = changed.reduce<Region>(
          (box, item) => ({
            minX: Math.min(box.minX, item.bounds.minX),
            minY: Math.min(box.minY, item.bounds.minY),
            maxX: Math.max(box.maxX, item.bounds.maxX),
            maxY: Math.max(box.maxY, item.bounds.maxY),
          }),
          { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
        )
        paint(region)
        return
      }
      if (changed.length === 0) {
        // A metadata-only revision may reuse every prepared item. The visible
        // bitmap is already correct in this case, including for the paint gate.
        if (revision !== undefined && !hidden) canvas.dataset.paintedRevision = String(revision)
        paintedRef.current = { ...painted, prepared }
        return
      }
    }

    const cache = cacheRef.current
    const moving =
      cache &&
      (cache.view.x !== view.x || cache.view.y !== view.y || cache.view.scale !== view.scale)
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
    if (moving && lastDrawMs.current > 24) {
      // Slow board: show the last picture moved and scaled, redraw when the view settles.
      const factor = view.scale / cache.view.scale
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.fillStyle = PCB_COLORS.background
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.setTransform(
        factor,
        0,
        0,
        factor,
        (cache.view.x - view.x) * view.scale * ratio,
        (cache.view.y - view.y) * view.scale * ratio,
      )
      ctx.drawImage(cache.bitmap, 0, 0)
      settleTimer.current = window.setTimeout(() => {
        settleTimer.current = null
        drawFull()
      }, 160)
    } else {
      drawFull()
    }
    return () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current)
    }
  }, [prepared, visible, view, width, height, hidden, revision])

  return (
    <canvas
      ref={canvasRef}
      className="pcb-base"
      style={{ width, height }}
      data-testid="board-canvas"
    />
  )
})
