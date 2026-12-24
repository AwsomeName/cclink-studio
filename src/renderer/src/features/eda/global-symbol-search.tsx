import { lazy, Suspense, useEffect, useState } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useLibrarySearch } from './use-library-search'

const Preview = lazy(async () => ({
  default: (await import('./SymbolLibraryDetail')).SymbolLibraryDetail,
}))

function useLibraryScope() {
  const local = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'local')
  const schematic = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.filePath)
  return { local, path: local && schematic && /\.kicad_sch$/i.test(schematic) ? schematic : null }
}

export function useSymbolSearch(enabled: boolean, query: string) {
  const { local, path } = useLibraryScope()
  const result = useLibrarySearch(path, enabled && local ? query : '')
  if (enabled && !local) return { ...result, error: '请先打开本地项目以查询 KiCad 符号库' }
  return result
}

export function SymbolSearchPreview({
  entry,
  onBack,
}: {
  entry: SymbolLibraryEntry
  onBack: () => void
}) {
  const { local, path } = useLibraryScope()
  const [loaded, setLoaded] = useState<{ entry: SymbolLibraryEntry; text: string }>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!local) return
    let active = true
    setError('')
    setLoaded(undefined)
    void window.cclinkStudio.eda.getLibrarySymbol(path, entry.libId).then(
      (value) => {
        if (active) setLoaded(value)
      },
      (e: unknown) => {
        if (active) setError(e instanceof Error ? e.message : String(e))
      },
    )
    return () => {
      active = false
    }
  }, [entry.libId, local, path])
  return (
    <section>
      <button type="button" className="gs-back" onClick={onBack}>
        ← 返回搜索
      </button>
      {!local
        ? '请先打开本地项目'
        : error ||
          (loaded ? (
            <Suspense fallback="载入符号…">
              <Preview selected={loaded} />
            </Suspense>
          ) : (
            '载入符号…'
          ))}
    </section>
  )
}
