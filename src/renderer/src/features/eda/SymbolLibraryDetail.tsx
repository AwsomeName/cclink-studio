import { useMemo } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'
import { boundsUnion } from '@shared/eda/kicad-schematic-hit'
import { DrawnItemView } from './SchematicPrimitives'
import { partPreview } from './use-schematic-tools'
import './symbol-library-detail.css'

export function SymbolLibraryDetail({
  selected,
  onPlace,
}: {
  selected: { entry: SymbolLibraryEntry; text: string }
  onPlace?: (libId: string, text: string) => void
}) {
  const preview = useMemo(
    () => partPreview({ libId: selected.entry.libId, text: selected.text, angle: 0, mirror: null }),
    [selected],
  )
  const bounds = preview ? boundsUnion(preview.items) : null
  const pad = 2
  const viewBox = bounds
    ? `${bounds.minX - pad} ${bounds.minY - pad} ${bounds.maxX - bounds.minX + pad * 2} ${bounds.maxY - bounds.minY + pad * 2}`
    : '0 0 10 10'

  return (
    <div className="sch-library-detail">
      <svg viewBox={viewBox} preserveAspectRatio="xMidYMid meet" className="sch-library-preview">
        {preview?.items.map((item) => (
          <DrawnItemView key={item.uuid} item={item} />
        ))}
      </svg>
      <div className="sch-library-desc">
        <b>{selected.entry.libId}</b>
        <span>{selected.entry.description || '（无描述）'}</span>
        <span className="muted">
          {selected.entry.source === 'project'
            ? '来自本工程符号库'
            : '来自本机 KiCad 符号库（只读，不打包进 Studio）'}
        </span>
      </div>
      {onPlace && (
        <button
          type="button"
          className="primary"
          onClick={() => onPlace(selected.entry.libId, selected.text)}
        >
          放置 {preview?.reference ?? ''}
        </button>
      )}
    </div>
  )
}
