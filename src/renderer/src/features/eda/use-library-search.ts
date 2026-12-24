import { useEffect, useState } from 'react'
import type { SymbolLibraryEntry } from '@shared/ipc/eda'

interface FoundSymbols {
  scope: string | null
  query: string
  attempt: number
  items: SymbolLibraryEntry[]
  error: string
}

/** The schematic drawer and global palette share timing, scope and stale-response handling. */
export function useLibrarySearch(scope: string | null, value: string) {
  const query = value.trim()
  const [attempt, setAttempt] = useState(0)
  const [found, setFound] = useState<FoundSymbols>()
  useEffect(() => {
    if (!query) {
      setFound(undefined)
      return
    }
    let active = true
    const timer = window.setTimeout(() => {
      const finish = (items: SymbolLibraryEntry[], error = '') => {
        if (active) setFound({ scope, query, attempt, items, error })
      }
      void window.cclinkStudio.eda.searchSymbols(scope, query).then(
        (items) => finish(items),
        (reason: unknown) => finish([], reason instanceof Error ? reason.message : String(reason)),
      )
    }, 200)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [scope, query, attempt])
  const current =
    found?.scope === scope && found.query === query && found.attempt === attempt ? found : undefined
  return {
    items: current?.items ?? [],
    loading: Boolean(query && !current),
    error: current?.error ?? '',
    retry: () => setAttempt((n) => n + 1),
  }
}
