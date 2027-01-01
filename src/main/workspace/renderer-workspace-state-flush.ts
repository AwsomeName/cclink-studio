import { randomUUID } from 'node:crypto'
import { dialog, type BrowserWindow, type Event } from 'electron'
import {
  parseWorkspaceStateFlushAcknowledgement,
  workspaceStateIpcEvents,
  type WorkspaceStateFlushAcknowledgement,
} from '../../shared/ipc/workspace-state'
import {
  registerTrustedIpcListener,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'

const RENDERER_FLUSH_TIMEOUT_MS = 5_000

export type RendererWorkspaceFlushOutcome =
  | 'cancelled'
  | 'flushed'
  | 'agent_conversations_too_large'
  | 'failed'
  | 'timeout'
  | 'unavailable'

/** 协调 renderer 队列与主进程退出生命周期，避免窗口销毁时丢掉最新快照。 */
export class RendererWorkspaceStateFlushCoordinator {
  private readonly pending = new Map<
    string,
    (outcome: RendererWorkspaceFlushOutcome | 'asking' | 'continue') => void
  >()
  private readonly installReadiness = new Map<
    string,
    (value: WorkspaceStateFlushAcknowledgement | null) => void
  >()
  private closeAllowed = false
  private updateQuit?: 'preparing' | 'approved' | 'committed'
  private closeFlushPromise: Promise<void> | null = null

  private preloadFailed = false
  /** From the last flush: an unsaved tab holds a My Space file (undefined when never told). */
  personalSpaceDirty: boolean | undefined
  /** What the last failed flush could not save, in user-facing words. */
  failureDetail: string | undefined

  constructor(
    private readonly mainWindow: BrowserWindow,
    trustedRendererGuard: TrustedRendererGuard,
    private readonly options: {
      canQuit?: () => Promise<boolean>
      cancelQuit?: () => void
      isDev?: boolean
      timeoutMs?: number
      hideOnClose?: boolean
    } = {},
  ) {
    registerTrustedIpcListener(
      workspaceStateIpcEvents.flushAcknowledged,
      trustedRendererGuard,
      (_event, value: WorkspaceStateFlushAcknowledgement) => {
        const acknowledgement = parseWorkspaceStateFlushAcknowledgement(value)
        if (!acknowledgement) return
        if (acknowledgement.personalSpaceDirty !== undefined)
          this.personalSpaceDirty = acknowledgement.personalSpaceDirty
        if (this.pending.has(acknowledgement.requestId))
          this.failureDetail = acknowledgement.failureDetail
        this.installReadiness.get(acknowledgement.requestId)?.(acknowledgement)
        this.pending.get(acknowledgement.requestId)?.(
          acknowledgement.closeDecision ??
            (acknowledgement.success
              ? 'flushed'
              : acknowledgement.failureCode === 'agent_conversations_too_large'
                ? 'agent_conversations_too_large'
                : 'failed'),
        )
      },
    )
    if (this.options.isDev) {
      this.mainWindow.webContents.on('preload-error', this.handlePreloadError)
      this.mainWindow.webContents.on('did-start-navigation', this.handleNavigation)
    }
    this.mainWindow.on('close', this.handleWindowClose)
  }

  requestFlush(quitting = false, timeoutMs?: number): Promise<RendererWorkspaceFlushOutcome> {
    this.failureDetail = undefined
    if (this.mainWindow.isDestroyed() || this.mainWindow.webContents.isDestroyed()) {
      return Promise.resolve('unavailable')
    }

    const requestId = (quitting ? 'quit:' : '') + randomUUID()
    return new Promise<RendererWorkspaceFlushOutcome>((resolve) => {
      let settled = false
      const finish = (outcome: RendererWorkspaceFlushOutcome): void => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        this.pending.delete(requestId)
        resolve(outcome)
      }
      const startTimer = () =>
        setTimeout(
          () => finish('timeout'),
          timeoutMs ?? this.options.timeoutMs ?? RENDERER_FLUSH_TIMEOUT_MS,
        )
      let timeout = startTimer()
      this.pending.set(requestId, (outcome) => {
        if (outcome === 'asking' || outcome === 'continue') {
          clearTimeout(timeout)
          if (outcome === 'continue') timeout = startTimer()
          else if (!this.mainWindow.isVisible()) this.mainWindow.show()
          return
        }
        finish(outcome)
      })
      this.mainWindow.webContents.send(workspaceStateIpcEvents.flushRequest, requestId)
    })
  }

  /** Reuse the trusted flush handshake, but inspect without saving until installation is confirmed. */
  requestInstallReadiness(): Promise<WorkspaceStateFlushAcknowledgement | null> {
    if (this.mainWindow.isDestroyed() || this.mainWindow.webContents.isDestroyed())
      return Promise.resolve(null)
    const requestId = `update-inspect:${randomUUID()}`
    return new Promise((resolve) => {
      const timeout = setTimeout(
        () => finish(null),
        this.options.timeoutMs ?? RENDERER_FLUSH_TIMEOUT_MS,
      )
      const finish = (value: WorkspaceStateFlushAcknowledgement | null): void => {
        clearTimeout(timeout)
        this.installReadiness.delete(requestId)
        resolve(value)
      }
      this.installReadiness.set(requestId, finish)
      this.mainWindow.webContents.send(workspaceStateIpcEvents.flushRequest, requestId)
    })
  }

  dispose(): void {
    if (
      this.options.isDev &&
      !this.mainWindow.isDestroyed() &&
      !this.mainWindow.webContents.isDestroyed()
    ) {
      this.mainWindow.webContents.removeListener('preload-error', this.handlePreloadError)
      this.mainWindow.webContents.removeListener('did-start-navigation', this.handleNavigation)
    }
    for (const finish of this.installReadiness.values()) finish(null)
    this.mainWindow.removeListener('close', this.handleWindowClose)
    for (const finish of this.pending.values()) finish('unavailable')
    this.pending.clear()
  }

  private readonly handlePreloadError = (): void => {
    this.preloadFailed = true
  }

  private readonly handleNavigation = (
    event: Electron.WebContentsDidStartNavigationEventParams,
  ): void => {
    if (event.isMainFrame && !event.isSameDocument) this.preloadFailed = false
  }

  private readonly handleWindowClose = (event: Event): void => {
    if (this.closeAllowed) return
    event.preventDefault()
    if (this.options.hideOnClose) {
      if (!this.closeFlushPromise) this.mainWindow.hide()
      return
    }
    this.requestCloseAfterFlush()
  }

  // Reserve the same close path while the installer can still roll back.
  async prepareUpdateQuit(): Promise<boolean> {
    if (this.closeFlushPromise || this.updateQuit || this.mainWindow.isDestroyed()) return false
    this.updateQuit = 'preparing'
    try {
      if (this.options.canQuit && !(await this.options.canQuit())) return false
      this.updateQuit = 'approved'
      return true
    } finally {
      if (this.updateQuit === 'preparing') this.cancelUpdateQuit()
    }
  }

  cancelUpdateQuit(): void {
    if (!this.updateQuit) return
    this.updateQuit = undefined
    this.options.cancelQuit?.()
  }

  commitUpdateQuit(): void {
    if (this.updateQuit !== 'approved') throw Error('尚未确认更新退出')
    this.updateQuit = 'committed'
  }

  requestCloseAfterFlush(): void {
    if (this.updateQuit && this.updateQuit !== 'committed') return
    if (this.closeFlushPromise || this.mainWindow.isDestroyed()) return
    this.closeFlushPromise = this.flushBeforeClose()
    void this.closeFlushPromise.finally(() => {
      this.closeFlushPromise = null
    })
  }

  private async flushBeforeClose(): Promise<void> {
    let closing = false
    try {
      for (;;) {
        const outcome = await this.requestFlush(true)
        if (outcome === 'cancelled') return
        if (this.mainWindow.isDestroyed()) return
        if (outcome === 'flushed') break
        if (this.options.hideOnClose && !this.mainWindow.isVisible()) this.mainWindow.show()
        if (this.options.isDev) {
          if (outcome === 'timeout' && this.preloadFailed) {
            console.warn('[WorkspaceStateService] 调试窗口 preload 加载失败，关闭未启动的工作台')
            break
          }
          console.warn(
            '[WorkspaceStateService] 调试窗口保存未完成，已保留窗口，可再次关闭重试',
            outcome,
          )
          return
        }
        const { response } = await dialog.showMessageBox(this.mainWindow, {
          type: 'warning',
          title: '工作现场尚未安全保存',
          message:
            outcome === 'agent_conversations_too_large'
              ? '有会话没存上，尚未关闭窗口。'
              : '草稿或工作现场保存失败，尚未关闭窗口。',
          detail:
            (this.failureDetail ? `${this.failureDetail}\n\n` : '') +
            (outcome === 'agent_conversations_too_large'
              ? '请先在会话面板点“重试保存”后再关闭。直接关闭会丢失这些会话的最新内容。'
              : outcome === 'timeout'
                ? '保存尚未在规定时间内完成。可以继续编辑或重试；直接关闭可能丢失最新修改。'
                : '请继续编辑并保存文件、另存为，或修复存储问题后重试。直接关闭可能丢失最新修改。'),
          buttons: ['继续编辑', '重试保存', '放弃未保存内容并关闭'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        })
        if (response === 0) return
        if (response === 2) break
      }
      if (
        this.updateQuit !== 'committed' &&
        this.options.canQuit &&
        !(await this.options.canQuit())
      )
        return
      if (!this.mainWindow.isDestroyed()) {
        this.closeAllowed = true
        try {
          this.mainWindow.close()
          closing = true
        } finally {
          this.closeAllowed = false
        }
      }
    } catch (error) {
      console.error('[WorkspaceStateService] 关闭前保存失败，窗口已保留:', error)
    } finally {
      if (!closing) {
        if (this.updateQuit) this.cancelUpdateQuit()
        else this.options.cancelQuit?.()
      }
    }
  }
}
