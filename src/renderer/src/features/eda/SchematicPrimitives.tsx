import { memo } from 'react'
import type { KicadSchematic } from '@shared/eda/kicad-schematic'
import {
  KICAD_COLORS,
  unescapeKicad,
  arcPath,
  type DrawnItem,
  type Primitive,
} from '@shared/eda/kicad-schematic-render'

/** KiCad text size is the glyph height; a sans font's cap height is ~0.72 of its em size. */
export const FONT_SCALE = 1.4

const ANCHOR = { left: 'start', center: 'middle', right: 'end' } as const
const BASELINE = { top: 'text-before-edge', center: 'central', bottom: 'text-after-edge' } as const

interface PrimitiveViewProps {
  primitive: Primitive
  /** Draw everything in one colour (removed items in review, hover outlines). */
  color?: string
  dashed?: boolean
}

export function PrimitiveView({
  primitive,
  color,
  dashed,
}: PrimitiveViewProps): React.ReactElement | null {
  const stroke = color ?? ('color' in primitive ? primitive.color : '#000')
  const dash = dashed ? '0.6 0.4' : undefined
  switch (primitive.kind) {
    case 'polyline':
      return (
        <polyline
          points={primitive.points.map((point) => `${point.x},${point.y}`).join(' ')}
          fill={color ? 'none' : (primitive.fill ?? 'none')}
          stroke={primitive.width === 0 && !color ? 'none' : stroke}
          strokeWidth={primitive.width || 0.1524}
          strokeDasharray={dash ?? (primitive.dash ? '0.8 0.4' : undefined)}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )
    case 'circle':
      return (
        <circle
          cx={primitive.center.x}
          cy={primitive.center.y}
          r={primitive.radius}
          fill={color ? 'none' : (primitive.fill ?? 'none')}
          stroke={primitive.width === 0 && !color ? 'none' : stroke}
          strokeWidth={primitive.width || 0.1524}
          strokeDasharray={dash}
        />
      )
    case 'arc':
      return (
        <path
          d={arcPath(primitive.start, primitive.mid, primitive.end)}
          fill={color ? 'none' : (primitive.fill ?? 'none')}
          stroke={primitive.width === 0 && !color ? 'none' : stroke}
          strokeWidth={primitive.width || 0.1524}
          strokeDasharray={dash}
        />
      )
    case 'text':
      if (!primitive.text) return null
      return (
        <text
          x={primitive.at.x}
          y={primitive.at.y}
          fontSize={primitive.size * FONT_SCALE}
          fill={stroke}
          textAnchor={ANCHOR[primitive.hAlign]}
          dominantBaseline={BASELINE[primitive.vAlign]}
          fontWeight={primitive.bold ? 700 : 400}
          fontStyle={primitive.italic ? 'italic' : undefined}
          transform={
            primitive.angle ? `rotate(-90 ${primitive.at.x} ${primitive.at.y})` : undefined
          }
        >
          {primitive.text}
        </text>
      )
  }
}

/** One schematic item; memoised so an edit redraws only the items whose drawing changed. */
export const DrawnItemView = memo(function DrawnItemView({
  item,
  color,
  dashed,
  offset,
}: {
  item: DrawnItem
  color?: string
  dashed?: boolean
  offset?: { x: number; y: number }
}): React.ReactElement {
  return (
    <g data-uuid={item.uuid} transform={offset ? `translate(${offset.x} ${offset.y})` : undefined}>
      {item.primitives.map((primitive, index) => (
        <PrimitiveView key={index} primitive={primitive} color={color} dashed={dashed} />
      ))}
    </g>
  )
})

function SheetFrame({
  width,
  height,
  title,
}: {
  width: number
  height: number
  title: string
}): React.ReactElement {
  const margin = 10
  const blockWidth = 110
  const blockHeight = 32
  const right = width - margin
  const bottom = height - margin
  return (
    <g stroke={KICAD_COLORS.frame} strokeWidth={0.15} fill="none" pointerEvents="none">
      <rect x={margin} y={margin} width={width - margin * 2} height={height - margin * 2} />
      <rect
        x={right - blockWidth}
        y={bottom - blockHeight}
        width={blockWidth}
        height={blockHeight}
      />
      {title && (
        <text
          x={right - blockWidth + 2}
          y={bottom - blockHeight + 6}
          fontSize={2.2}
          fill={KICAD_COLORS.frame}
          stroke="none"
        >
          {unescapeKicad(title)}
        </text>
      )}
    </g>
  )
}

export function SchematicSheet({
  schematic,
  items,
  moving,
}: {
  schematic: KicadSchematic
  items: DrawnItem[]
  moving?: ReadonlySet<string> | null
}) {
  return (
    <>
      <rect x={-10000} y={-10000} width={20000} height={20000} fill={KICAD_COLORS.background} />
      <rect
        x={0}
        y={0}
        width={schematic.paper.width}
        height={schematic.paper.height}
        fill={KICAD_COLORS.paper}
        stroke="#c8c6bd"
        strokeWidth={0.2}
      />
      <SheetFrame
        width={schematic.paper.width}
        height={schematic.paper.height}
        title={schematic.title}
      />
      {items.map((item) =>
        moving?.has(item.uuid) ? null : <DrawnItemView key={item.uuid} item={item} />,
      )}
    </>
  )
}
