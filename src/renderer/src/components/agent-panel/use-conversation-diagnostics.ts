import { useLayoutEffect, useRef, useState } from 'react'
import { collectUnifiedDiagnosticReport } from '../../features/diagnostics/unified-diagnostic-report'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useToastStore } from '../common/Toast'
import type { AgentPanelHeaderModel } from './agent-panel-view'

type Report = Parameters<typeof collectUnifiedDiagnosticReport>[0]

/** The header, error notice and slash command all request the same clipboard action. */
export function useConversationDiagnostics(
  sessionKey: string,
  collect: (() => Report | Promise<Report>) | undefined,
): AgentPanelHeaderModel['diagnostics'] {
  const [copying, setCopying] = useState(false)
  const pending = useRef<symbol | null>(null)
  useLayoutEffect(() => {
    setCopying(false)
    return () => {
      pending.current = null
    }
  }, [sessionKey])

  const onInvoke = async () => {
    if (!collect || pending.current) return
    const request = Symbol()
    pending.current = request
    setCopying(true)
    try {
      const facts = await collect()
      if (pending.current !== request) return
      const report = await collectUnifiedDiagnosticReport(facts)
      if (pending.current !== request) return
      await copyTextToClipboard(report)
      if (pending.current === request)
        useToastStore.getState().show('完整诊断日志已复制', 'success')
    } catch (failure) {
      if (pending.current === request) {
        const message = failure instanceof Error ? failure.message : String(failure)
        useToastStore.getState().show('复制诊断日志失败：' + message, 'error')
      }
    } finally {
      if (pending.current === request) {
        pending.current = null
        setCopying(false)
      }
    }
  }
  return {
    label: '复制完整诊断日志',
    state: collect && !copying ? 'enabled' : 'disabled',
    reason: !collect ? '当前没有会话' : copying ? '正在复制诊断日志' : undefined,
    onInvoke,
  }
}
