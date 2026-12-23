import type { BrowserTaskFailureReason } from './browser-task-types'

/** Opening a Tab requires the main workbench, even when the Tab itself stays in the background. */
export function browserWorkspaceError(reason: 'inactive' | 'switched' | 'unavailable'): Error {
  // Failed opens can precede BrowserTask creation. Keep the actual time in the main log.
  console.warn('[BrowserTask] 未能在会话项目中打开网页', { reason })
  if (reason === 'unavailable') return new Error('工作台浏览器尚未就绪，请稍后重试')
  const cause = reason === 'inactive' ? '会话所属项目不在前台' : '打开网页期间已切换项目'
  return new Error(`${cause}，已停止打开网页。请用户切回会话所属项目后重试，无需预先挂载网页。`)
}

export function classifyBrowserError(error: unknown): BrowserTaskFailureReason {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const normalized = message.toLowerCase()

  if (
    normalized.includes('browser_automation_unavailable') ||
    normalized.includes('playwright') ||
    normalized.includes('cdp') ||
    normalized.includes('browser has been closed') ||
    normalized.includes('connection closed')
  ) {
    return 'automation_unavailable'
  }

  if (
    normalized.includes('target closed') ||
    normalized.includes('page closed') ||
    normalized.includes('tab closed')
  ) {
    return 'tab_closed'
  }
  if (normalized.includes('timeout') || normalized.includes('timed out')) {
    return 'timeout'
  }
  if (normalized.includes('download')) {
    return 'download_failed'
  }
  if (
    normalized.includes('interrupted') ||
    normalized.includes('cancelled') ||
    normalized.includes('canceled')
  ) {
    return 'user_interrupted'
  }
  if (normalized.includes('selector') || normalized.includes('locator')) {
    return 'selector_missing'
  }

  return 'unknown'
}
