import { memo } from 'react'
import { arcPath } from '@shared/eda/kicad-schematic-render'
import {
  layerColor,
  PCB_COLORS,
  type BoardDrawnItem,
  type BoardLayerPrimitive,
} from '@shared/eda/kicad-pcb-render'

const points = (list: Array<{ x: number; y: number }>): string =>
  list.map((point) => `${point.x},${point.y}`).join(' ')

function BoardPrimitiveView({
  entry,
  color,
}: {
  entry: BoardLayerPrimitive
  color?: string
}): React.ReactElement | null {
  const { primitive, layer } = entry
  const stroke = color ?? layerColor(layer === 'pad' ? 'pad' : layer === 'via' ? 'via' : layer)
  const zone =
    layer.endsWith('.Cu') && primitive.kind === 'polygon' && primitive.fill && primitive.width === 0
  switch (primitive.kind) {
    case 'line':
      return (
        <polyline
          points={points(primitive.points)}
          fill="none"
          stroke={stroke}
          strokeWidth={primitive.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )
    case 'polygon':
      return (
        <polygon
          points={points(primitive.points)}
          fill={primitive.fill ? stroke : 'none'}
          fillOpacity={zone && !color ? 0.85 : 1}
          stroke={primitive.width > 0 ? stroke : 'none'}
          strokeWidth={primitive.width}
          strokeLinejoin="round"
        />
      )
    case 'circle':
      return (
        <circle
          cx={primitive.center.x}
          cy={primitive.center.y}
          r={primitive.radius}
          fill={primitive.fill ? stroke : 'none'}
          stroke={primitive.width > 0 ? stroke : 'none'}
          strokeWidth={primitive.width}
        />
      )
    case 'arc':
      return (
        <path
          d={arcPath(primitive.start, primitive.mid, primitive.end)}
          fill="none"
          stroke={stroke}
          strokeWidth={primitive.width}
          strokeLinecap="round"
        />
      )
    case 'hole':
      return (
        <circle
          cx={primitive.center.x}
          cy={primitive.center.y}
          r={primitive.radius}
          fill={color ? 'none' : PCB_COLORS.background}
          stroke={color ?? 'none'}
          strokeWidth={0.05}
        />
      )
    case 'text': {
      const transform = [
        `rotate(${-primitive.angle} ${primitive.at.x} ${primitive.at.y})`,
        primitive.mirrored ? `translate(${primitive.at.x * 2} 0) scale(-1 1)` : '',
      ]
        .filter(Boolean)
        .join(' ')
      return (
        <text
          x={primitive.at.x}
          y={primitive.at.y}
          fontSize={primitive.size * 1.4}
          fill={stroke}
          textAnchor="middle"
          dominantBaseline="central"
          transform={transform}
        >
          {primitive.text}
        </text>
      )
    }
  }
}

/** One board item, drawing only the layers currently shown. */
export const BoardItemView = memo(function BoardItemView({
  item,
  visible,
  color,
  offset,
}: {
  item: BoardDrawnItem
  visible: (layer: string) => boolean
  color?: string
  offset?: { x: number; y: number }
}): React.ReactElement {
  return (
    <g data-uuid={item.uuid} transform={offset ? `translate(${offset.x} ${offset.y})` : undefined}>
      {item.primitives
        .filter((entry) => visible(entry.layer))
        .map((entry, index) => (
          <BoardPrimitiveView key={index} entry={entry} color={color} />
        ))}
    </g>
  )
})
