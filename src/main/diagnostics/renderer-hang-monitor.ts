import type { BrowserWindow } from 'electron'
import { getRendererErrorStore } from './renderer-error-store'
import { getWorkspaceSwitchTrace } from './workspace-switch-trace-store'

const PROBE_INTERVAL_MS = 3_000
const PROBE_TIMEOUT_MS = 8_000
const CALL_STACK_TIMEOUT_MS = 5_000

/**
 * 主窗口界面卡死探测，结果写入可落盘的切换轨迹。
 *
 * 不能只靠 webContents 'unresponsive'：只要有调试器挂在页面上（Studio 自己的 Playwright
 * 通过 CDP 连接），Chromium 就不再报告无响应。这里由主进程定时向界面主线程投递一段空脚本，
 * 超过上限没有回应就判定卡死，并尽量采集当时的 JS 调用栈（需 Document-Policy
 * include-js-call-stacks-in-crash-reports）。
 */
export function installRendererHangMonitor(window: BrowserWindow): void {
  let hungSince = 0
  let probing = false
  const record = (stage: string, detail?: string, elapsedMs?: number): void => {
    getWorkspaceSwitchTrace()?.record('main', {
      switchId: null,
      stage,
      phase: 'event',
      ...(elapsedMs === undefined ? {} : { elapsedMs }),
      ...(detail === undefined ? {} : { detail }),
    })
  }
  const markHung = (reason: string): void => {
    if (hungSince) return
    hungSince = Date.now()
    console.warn(`[RendererHang] 主窗口界面无响应（${reason}）`)
    record('主窗口界面无响应', reason)
    void collectCallStack(window).then((stack) => {
      record(
        '无响应时的界面调用栈',
        stack ?? '未能采集（页面未启用调用栈采集，或当时没有运行中的脚本）',
      )
    })
  }
  const markRecovered = (reason: string): void => {
    if (!hungSince) return
    const elapsed = Date.now() - hungSince
    hungSince = 0
    console.warn(`[RendererHang] 主窗口界面恢复响应（${reason}），卡住 ${elapsed}ms`)
    record('主窗口界面恢复响应', reason, elapsed)
  }

  const probe = async (): Promise<void> => {
    if (probing || window.isDestroyed() || window.webContents.isLoading()) return
    probing = true
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      const answered = await Promise.race([
        window.webContents.mainFrame.executeJavaScript('0').then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS)
        }),
      ])
      if (answered) markRecovered('心跳恢复')
      else markHung(`心跳 ${PROBE_TIMEOUT_MS / 1000} 秒无回应`)
      // 未回应的探测仍排在界面主线程后面；等它真正返回再发下一次，避免堆积。
      if (!answered) {
        await window.webContents.mainFrame
          .executeJavaScript('0')
          .then(() => markRecovered('心跳恢复'))
          .catch(() => undefined)
      }
    } catch {
      // 页面导航或销毁时探测失败，不算卡死。
    } finally {
      if (timer) clearTimeout(timer)
      probing = false
    }
  }
  const interval = setInterval(() => void probe(), PROBE_INTERVAL_MS)
  interval.unref?.()

  window.webContents.on('unresponsive', () => markHung('系统报告无响应'))
  window.webContents.on('responsive', () => markRecovered('系统报告恢复'))
  window.webContents.on('render-process-gone', (_event, details) => {
    const message = `${details.reason} exitCode=${details.exitCode}`
    record('主窗口界面进程退出', message)
    if (details.reason !== 'clean-exit')
      getRendererErrorStore()?.record({ kind: 'process-gone', area: '整个窗口', message })
  })
  window.on('closed', () => clearInterval(interval))
}

async function collectCallStack(window: BrowserWindow): Promise<string | null> {
  if (window.isDestroyed()) return null
  const frame = window.webContents.mainFrame
  if (typeof frame?.collectJavaScriptCallStack !== 'function') return null
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const stack = await Promise.race([
      frame.collectJavaScriptCallStack(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), CALL_STACK_TIMEOUT_MS)
      }),
    ])
    return typeof stack === 'string' && stack.length > 0 ? stack : null
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}
