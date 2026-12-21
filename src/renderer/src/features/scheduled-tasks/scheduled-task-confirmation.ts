import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'

/** A person needs well over half a second to read and answer a native confirm dialog. */
const UNSEEN_CONFIRM_THRESHOLD_MS = 500

/**
 * Runs a native confirm and records the outcome to the framework log, so a dialog that something
 * dismissed before it was ever shown (e.g. CDP automation) is visible in diagnostics instead of
 * looking like a button that does nothing. Logs the action and task id prefix only, never content.
 */
export function confirmScheduledTaskAction(
  action: string,
  taskId: string | undefined,
  message: string,
  confirm: (message: string) => boolean = (text) => window.confirm(text),
  now: () => number = () => performance.now(),
): boolean {
  const startedAt = now()
  const confirmed = confirm(message)
  const elapsedMs = Math.round(now() - startedAt)
  const suspectedUnseen = !confirmed && elapsedMs < UNSEEN_CONFIRM_THRESHOLD_MS
  recordRendererDiagnosticLog(suspectedUnseen ? 'warn' : 'info', [
    suspectedUnseen ? '[ScheduledTask] 确认框疑似未显示就被取消' : '[ScheduledTask] 确认框已作答',
    { action, taskId: taskId?.slice(0, 8) ?? null, confirmed, elapsedMs },
  ])
  return confirmed
}
