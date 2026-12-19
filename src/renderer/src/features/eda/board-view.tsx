import { useState, useCallback } from 'react'
import { boardBounds, type KicadBoard } from '@shared/eda/kicad-pcb'
import { PCB_COLORS, type BoardDrawnItem } from '@shared/eda/kicad-pcb-render'

const LAYER_GROUPS: Array<{ key: string; label: string; layers: string[]; on: boolean }> = [
  { key: 'F.Cu', label: '顶层铜', layers: ['F.Cu'], on: true },
  { key: 'In', label: '内层铜', layers: [], on: true },
  { key: 'B.Cu', label: '底层铜', layers: ['B.Cu'], on: true },
  { key: 'pad', label: '焊盘与过孔', layers: ['pad', 'via', 'hole'], on: true },
  { key: 'F.SilkS', label: '顶层丝印', layers: ['F.SilkS'], on: true },
  { key: 'B.SilkS', label: '底层丝印', layers: ['B.SilkS'], on: true },
  { key: 'Edge.Cuts', label: '板框', layers: ['Edge.Cuts'], on: true },
  { key: 'Fab', label: '装配层', layers: ['F.Fab', 'B.Fab'], on: false },
  { key: 'CrtYd', label: '占位框', layers: ['F.CrtYd', 'B.CrtYd'], on: false },
  {
    key: 'User',
    label: '用户层',
    layers: ['Dwgs.User', 'Cmts.User', 'Eco1.User', 'Eco2.User'],
    on: true,
  },
  {
    key: 'Mask',
    label: '阻焊/钢网',
    layers: ['F.Mask', 'B.Mask', 'F.Paste', 'B.Paste'],
    on: false,
  },
]

export function useBoardLayers() {
  const [shown, setShown] = useState<Record<string, boolean>>(
    Object.fromEntries(LAYER_GROUPS.map((group) => [group.key, group.on])),
  )
  const visibleLayer = useCallback(
    (layer: string): boolean => {
      for (const group of LAYER_GROUPS) {
        if (group.layers.includes(layer)) return shown[group.key] ?? true
      }
      if (/^In\d+\.Cu$/.test(layer)) return shown.In ?? true
      return true
    },
    [shown],
  )

  return { shown, setShown, visibleLayer }
}
export function BoardLayers({
  board,
  layers,
}: {
  board: KicadBoard
  layers: ReturnType<typeof useBoardLayers>
}) {
  const { shown, setShown } = layers
  const innerLayers = board.layers.filter((layer) => /^In\d+\.Cu$/.test(layer.name))
  return (
    <>
      {LAYER_GROUPS.filter((group) => group.key !== 'In' || innerLayers.length > 0).map((group) => (
        <label key={group.key} className="pcb-layer">
          <input
            type="checkbox"
            checked={shown[group.key] ?? true}
            onChange={(event) => setShown({ ...shown, [group.key]: event.target.checked })}
          />
          <i
            style={{
              background:
                group.key === 'pad'
                  ? PCB_COLORS.pad
                  : (PCB_COLORS[group.layers[0] ?? 'In1.Cu'] ?? '#7fc87f'),
            }}
          />
          {group.label}
        </label>
      ))}
    </>
  )
}
export function fitBoardView(
  model: { board: KicadBoard; items: BoardDrawnItem[] },
  size: { width: number; height: number },
) {
  const bounds = boardBounds(model.board) ??
    model.items[0]?.bounds ?? { minX: 80, minY: 60, maxX: 180, maxY: 140 }
  // Include footprints placed outside the outline by "update from schematic".
  const all = model?.items.length
    ? model.items.reduce(
        (acc, item) => ({
          minX: Math.min(acc.minX, item.bounds.minX),
          minY: Math.min(acc.minY, item.bounds.minY),
          maxX: Math.max(acc.maxX, item.bounds.maxX),
          maxY: Math.max(acc.maxY, item.bounds.maxY),
        }),
        bounds,
      )
    : bounds
  const pad = 5
  const width = all.maxX - all.minX + pad * 2
  const height = all.maxY - all.minY + pad * 2
  const scale = Math.max(0.5, Math.min(size.width / width, size.height / height))
  return {
    scale,
    x: all.minX - pad - (size.width / scale - width) / 2,
    y: all.minY - pad - (size.height / scale - height) / 2,
  }
}
