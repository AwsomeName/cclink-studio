/**
 * P3 元件库: search the project's and KiCad's own symbol libraries, preview a symbol drawn by
 * Studio, and start placing it. Libraries are read by the main process; nothing is bundled.
 */
import { useState } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'
import { useLibrarySearch } from './use-library-search'
import { unescapeKicad } from '@shared/eda/kicad-schematic-render'
import { SymbolLibraryDetail } from './SymbolLibraryDetail'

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
  const {
    items: results,
    loading: searching,
    error: searchError,
  } = useLibrarySearch(schematicPath, query)
  const [selectionError, setError] = useState<string | null>(null)
  const error =
    selectionError ||
    searchError ||
    (!searching && query.trim() && !results.length
      ? '没有找到。试试英文名、型号或功能词（如 resistor、LDO）。'
      : '')
  const [selected, setSelected] = useState<{ entry: SymbolLibraryEntry; text: string } | null>(null)

  const choose = async (libId: string): Promise<void> => {
    try {
      setSelected(await eda.getLibrarySymbol(schematicPath, libId))
      setError(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }

  return (
    <div className="sch-library" data-testid="schematic-library">
      <div className="sch-library-head">
        <input
          autoFocus
          placeholder="搜索器件：名称、型号、关键词"
          value={query}
          onChange={(event) => {
            setError(null)
            setQuery(event.target.value)
          }}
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
      {selected && <SymbolLibraryDetail selected={selected} onPlace={onPlace} />}
    </div>
  )
}
