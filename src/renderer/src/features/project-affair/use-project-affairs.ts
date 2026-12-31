import { useEffect, useState, useCallback, useRef } from 'react'
import type { ProjectAffairItem } from '@shared/project-affair/project-affair'

export function useProjectAffairs(root: string | null, nativeOnly = false) {
  const [result, setResult] = useState<{
    root: string
    items: ProjectAffairItem[]
    error?: string
  }>()
  const request = useRef(0)
  const refresh = useCallback(async () => {
    if (!root) return
    const n = ++request.current
    try {
      const list = await window.cclinkStudio.projectAffair.listProjectAffairs(
        ...(nativeOnly ? ([root] as const) : ([] as const)),
      )
      if (n === request.current)
        setResult(
          list.success
            ? { root, items: list.data, error: list.warning }
            : { root, items: [], error: list.error },
        )
    } catch (e) {
      if (n === request.current) setResult({ root, items: [], error: String(e) })
    }
  }, [root, nativeOnly])
  useEffect(() => {
    if (!root) return
    void refresh()
    const off = window.cclinkStudio.projectAffair.onChanged((path) => {
      if (path === root) void refresh()
    })
    window.addEventListener('focus', refresh)
    return () => {
      request.current++
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [root, refresh])
  const active = result?.root === root ? result : undefined
  return { refresh, items: active?.items ?? [], listError: active?.error }
}
