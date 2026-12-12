/**
 * P3 元件库: search the project's and KiCad's own symbol libraries, preview a symbol drawn by
 * Studio, and start placing it. Libraries are read by the main process; nothing is bundled.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'
import { boundsUnion } from '@shared/eda/kicad-schematic-hit'
import { unescapeKicad } from '@shared/eda/kicad-schematic-render'
import { DrawnItemView } from './SchematicPrimitives'
import { partPreview } from './use-schematic-tools'

const QUICK = ['power:GND', 'power:+3V3', 'power:+5V', 'power:VCC', 'Device:R', 'Device:C']

export function SchematicLibraryDrawer({
  schematicPath,
  onPlace,
  onClose,
}: {
  schematicPath: string
  onPlace: (libId: string, text: string) => void
  onClose: () => void
}): React.ReactElement {
  const eda = window.cclinkStudio.eda
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<SymbolLibraryEntry[]>([])
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<{ entry: SymbolLibraryEntry; text: string } | null>(null)
  const request = useRef(0)

  useEffect(() => {
    const text = query.trim()
    if (!text) {
      setResults([])
      return
    }
    const id = ++request.current
    const timer = window.setTimeout(() => {
      setSearching(true)
      eda
        .searchSymbols(schematicPath, text)
        .then((found) => {
          if (id !== request.current) return
          setResults(found)
          setError(found.length ? null : '没有找到。试试英文名、型号或功能词（如 resistor、LDO）。')
        })
        .catch((reason: unknown) => {
          if (id === request.current)
            setError(reason instanceof Error ? reason.message : String(reason))
        })
        .finally(() => {
          if (id === request.current) setSearching(false)
        })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [eda, query, schematicPath])

  const choose = async (libId: string): Promise<void> => {
    try {
      setSelected(await eda.getLibrarySymbol(schematicPath, libId))
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  const preview = useMemo(
    () =>
      selected
        ? partPreview({ libId: selected.entry.libId, text: selected.text, angle: 0, mirror: null })
        : null,
    [selected],
  )
  const bounds = preview ? boundsUnion(preview.items) : null
  const pad = 2
  const viewBox = bounds
    ? `${bounds.minX - pad} ${bounds.minY - pad} ${bounds.maxX - bounds.minX + pad * 2} ${bounds.maxY - bounds.minY + pad * 2}`
    : '0 0 10 10'

  return (
    <div className="sch-library" data-testid="schematic-library">
      <div className="sch-library-head">
        <input
          autoFocus
          placeholder="搜索器件：名称、型号、关键词"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose()
            if (event.key === 'Enter' && results[0]) void choose(results[0].libId)
          }}
        />
        <button type="button" onClick={onClose} title="关闭（Esc）">
          ✕
        </button>
      </div>
      <div className="sch-library-quick">
        {QUICK.map((libId) => (
          <button type="button" key={libId} onClick={() => void choose(libId)}>
            {libId.split(':')[1]}
          </button>
        ))}
      </div>
      <div className="sch-library-meta">
        {searching
          ? '搜索中…'
          : results.length
            ? `${results.length} 个结果`
            : '本工程符号库与本机 KiCad 符号库'}
      </div>
      <div className="sch-library-list">
        {results.map((entry) => (
          <button
            type="button"
            key={entry.libId}
            className={`sch-library-item${selected?.entry.libId === entry.libId ? ' on' : ''}`}
            onClick={() => void choose(entry.libId)}
            onDoubleClick={() => {
              void eda.getLibrarySymbol(schematicPath, entry.libId).then((found) => {
                onPlace(found.entry.libId, found.text)
              })
            }}
          >
            <b>{unescapeKicad(entry.name)}</b>
            <span>
              {entry.library}
              {entry.source === 'project' ? '（本工程）' : ''}
              {entry.description ? ` · ${entry.description}` : ''}
            </span>
          </button>
        ))}
        {error && <div className="sch-empty">{error}</div>}
      </div>
      {selected && (
        <div className="sch-library-detail">
          <svg
            viewBox={viewBox}
            preserveAspectRatio="xMidYMid meet"
            className="sch-library-preview"
          >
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
          <button
            type="button"
            className="primary"
            onClick={() => onPlace(selected.entry.libId, selected.text)}
          >
            放置 {preview?.reference ?? ''}
          </button>
        </div>
      )}
    </div>
  )
}
