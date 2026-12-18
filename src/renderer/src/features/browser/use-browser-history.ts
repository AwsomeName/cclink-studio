import { useCallback, useEffect, useRef, useState } from 'react'
import type { BrowserHistoryEntry } from '@shared/ipc/browser'
import { clearBrowserHistory, observeBrowserHistoryChanged } from './browser-history-events'

export type ClearHistoryState = 'idle' | 'clearing' | 'cleared' | 'failed'

/** 只在视图可见时读取历史。清空或关闭视图后，旧的 IPC 结果不能重新填回列表。 */
export function useBrowserHistory(limit: number, active = true) {
  const [history, setHistory] = useState<BrowserHistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [clearState, setClearState] = useState<ClearHistoryState>('idle')
  const generation = useRef(0)

  const reload = useCallback(async () => {
    const request = ++generation.current
    setLoading(true)
    setError(null)
    try {
      const entries = await window.cclinkStudio.browser.listHistory(limit)
      if (request !== generation.current) return
      setHistory(entries)
      if (entries.length) setClearState((state) => (state === 'cleared' ? 'idle' : state))
    } catch {
      if (request === generation.current) setError('浏览历史加载失败')
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }, [limit])

  useEffect(() => {
    if (!active) {
      setHistory([])
      setClearState('idle')
      return
    }
    void reload()
    const stopHistory = observeBrowserHistoryChanged(() => {
      setHistory([])
      setClearState('cleared')
      void reload()
    })
    const stopNavigation = window.cclinkStudio.browser.onUrlChanged(() => void reload())
    return () => {
      ++generation.current
      stopHistory()
      stopNavigation()
    }
  }, [active, reload])

  const clear = async (): Promise<void> => {
    setClearState('clearing')
    try {
      await clearBrowserHistory()
    } catch {
      setClearState('failed')
    }
  }

  return { history, loading, error, reload, clear, clearState }
}
