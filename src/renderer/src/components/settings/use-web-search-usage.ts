import { useCallback, useEffect, useRef, useState } from 'react'
import { useSettingsStore } from '../../stores/settings-store'
import type { WebSearchMonthUsage, WebSearchStatus } from '@shared/web-search/web-search-types'

export const countingNote =
  'DeepSeek 只计成功调用，其他服务按发出的请求计次，含失败和空结果。验证也计次。'

export function adjacentMonth(month: string, delta: number) {
  const [year, index] = month.split('-').map(Number)
  const date = new Date(year, index - 1 + delta, 1)
  return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0')
}

export function summarizeUsage(usage: WebSearchMonthUsage, status: WebSearchStatus) {
  const { search, fetch, failed, byProvider, month } = usage
  const total = search + fetch
  const limit = month === status.usage.month ? status.monthlyLimit : null
  // Older months predate the provider breakdown and only contain DeepSeek.
  const providers: NonNullable<WebSearchMonthUsage['byProvider']> =
    byProvider ?? (total || failed ? { deepseek: { search, fetch, failed } } : {})
  return {
    usage,
    providers,
    total,
    limit,
    remaining: limit ? Math.max(limit - total, 0) : null,
    percent: limit ? Math.min(100, (total / limit) * 100) : null,
  }
}

// getStatus returns a single snapshot of the effective cap, connections and local month.
export function useWebSearchStatus(live = true) {
  const [status, setStatus] = useState<WebSearchStatus | null>(null)
  const [failed, setFailed] = useState(false)
  const request = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++request.current
    try {
      const result = await window.cclinkStudio.webSearch.getStatus()
      if (id !== request.current) return
      if (result.success) setStatus(result.data)
      setFailed(!result.success)
    } catch {
      if (id === request.current) setFailed(true)
    }
  }, [])
  // Refresh in place on declarative sync, including our own save. Remounting loses drafts and feedback.
  const revision = useSettingsStore((s) => s.fileSyncCounters['web-search.json'] ?? 0)
  const cooling = status?.providers?.some((row) => row.cooldown) ?? false
  useEffect(() => {
    void refresh()
    // Local IPC only. Keep the active month current across other callers and midnight.
    const update = () => {
      if (!document.hidden) void refresh()
    }
    if (live) window.addEventListener('focus', update)
    const timer = live ? window.setInterval(update, cooling ? 1000 : 30000) : undefined
    return () => {
      request.current++
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
    }
  }, [refresh, live, cooling, revision])
  return { status, failed, refresh }
}

export function useWebSearchUsage(status: WebSearchStatus | null, month: string | undefined) {
  const [history, setHistory] = useState<WebSearchMonthUsage | 'error'>()
  const [attempt, retry] = useState(0)
  const historical = status && month !== status.usage.month ? month : undefined
  useEffect(() => {
    let active = true
    setHistory(undefined)
    if (historical) {
      void window.cclinkStudio.webSearch.getUsage(historical).then(
        (result) => {
          if (active)
            setHistory(result.success && result.data.month === historical ? result.data : 'error')
        },
        () => {
          if (active) setHistory('error')
        },
      )
    }
    return () => {
      active = false
    }
  }, [historical, attempt])
  const usage = !historical
    ? status?.usage
    : history !== 'error' && history?.month === historical
      ? history
      : undefined
  return {
    data: status && usage ? summarizeUsage(usage, status) : null,
    failed: !!historical && history === 'error',
    retry: () => retry((n) => n + 1),
  }
}
