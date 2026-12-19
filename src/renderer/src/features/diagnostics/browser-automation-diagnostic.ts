import type { BrowserRuntimeDiagnosticSummary } from '@shared/ipc/browser'

/** Only bounded metadata from main. Never include raw connection errors or task IDs. */
export function browserAutomationLines(summary?: BrowserRuntimeDiagnosticSummary | null): string[] {
  const connection = summary?.automationConnection
  if (!connection?.mode) return []
  if (connection.mode === 'port') return ['- 自动化使用原端口连接']
  const view = connection.view
  const lines = [`- 自动化按需连接，当前接管 ${connection.pageCount} 页`]
  if (view) {
    lines.push(
      `- 本页授权 #${view.grant}（${view.source === 'task' ? '网页任务' : '事务租约'}） · ${view.state} · 代次 ${view.generation ?? '未绑定'} · 就绪 ${view.readyMs === null ? '未完成' : view.readyMs + ' ms'} · 重连 ${view.reconnects} 次`,
      `- 调试事件监听 ${view.debuggerListeners} 个 · 释放原因 ${view.releaseReason ?? '无'} · 异常 ${view.failure ?? '无'}`,
    )
  }
  if (summary?.page?.collectionScope === 'native-network')
    lines.push('- 原生诊断只收集控制台级别和网络异常，未采集消息原文、响应正文或页面内容')
  return lines
}
