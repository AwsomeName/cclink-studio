import { useCallback, useEffect, useRef, useState } from 'react'
import type { CaptureSource } from '@shared/ipc/local-capture'

export function useCaptureSources() {
  const [status, setStatus] = useState<'loading' | 'permission' | 'ready' | 'failed'>('loading')
  const [sources, setSources] = useState<CaptureSource[]>([])
  const [canFocus, setCanFocus] = useState(false)
  const [query, setQuery] = useState('')
  const [rechecked, setRechecked] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(async (recheck = false) => {
    const id = ++revision.current
    const api = window.cclinkStudio.localCapture
    setRechecked(recheck)
    setStatus('loading')
    try {
      const access = await api.access()
      if (id !== revision.current) return
      if (access !== 'granted') {
        setStatus('permission')
        return
      }
      const result = await api.listSources()
      if (id !== revision.current) return
      if (!result.ok) {
        setStatus(result.access === 'granted' ? result.reason : 'permission')
        return
      }
      setSources(result.sources)
      setCanFocus(result.canFocus)
      setStatus('ready')
    } catch {
      if (id === revision.current) setStatus('failed')
    }
  }, [])
  useEffect(() => {
    void refresh()
    return () => {
      revision.current++
    }
  }, [refresh])
  useEffect(() => {
    if (status !== 'permission') return
    const check = () => void refresh(true)
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [status, refresh])
  const filter = query.toLowerCase().trim()
  const filtered = sources.filter((s) => (s.title + ' ' + s.appName).toLowerCase().includes(filter))
  return { status, sources, filtered, query, setQuery, refresh, rechecked, canFocus }
}
