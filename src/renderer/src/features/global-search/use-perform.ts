import { useEffect, useRef, useState } from 'react'
import { useToastStore } from '../../components/common/Toast'
import { closeSearch, searchSession } from './search-store'

/** 执行一项操作。打开结果可能切换项目并重建浮层，完成时只关闭发起操作的那一次浮层。 */
export function usePerform() {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function perform(action: () => void | Promise<void>, leave = true) {
    if (busy) return
    const session = searchSession()
    setBusy(true)
    setError('')
    try {
      await action()
      if (leave) closeSearch(session)
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (mounted.current) setError(message)
      else {
        // 原浮层已不在，错误改由全局提示显示，也不留下目标项目的空白浮层。
        closeSearch(session)
        useToastStore.getState().show(message, 'error')
      }
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, setError, perform }
}
