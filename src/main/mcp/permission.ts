/**
 * PermissionManager — 工具权限管理器
 *
 * 管理权限模式（ADR 0020、0061、0062），
 * 在 MCP tool call 执行前检查是否需要用户确认。
 * 策略判定入口是 AgentToolAuthorizationBroker；本类负责模式运行时状态、
 * 用户确认交互与会话内 Always 记忆。
 *
 * 确认流程：
 * 1. McpToolHost.handleToolCall() 检查 needsConfirmation()
 * 2. 需要确认 → requestConfirmation() → IPC 发送到渲染进程，并发出系统通知/提示音
 * 3. 渲染进程展示确认卡片，用户点击允许/拒绝
 * 4. IPC 回传 resolveConfirmation() → Promise resolve
 * 5. 普通确认 60 秒超时，本机交互命令随原调用等待或撤销。
 */

import { randomUUID } from 'node:crypto'
import { Notification, shell, type BrowserWindow } from 'electron'
import type { PermissionMode, ToolAnnotations } from './types'
import {
  agentIpcEvents,
  type AgentConfirmationsInvalidatedEvent,
  type ToolConfirmationRequest,
} from '../../shared/ipc/agent'
import { summarizeToolConfirmation } from './tool-confirmation-summary'

export type { ToolConfirmationRequest } from '../../shared/ipc/agent'

type RunModeReader = (
  conversationId: string,
  runId?: string,
) => { runId: string; permissionMode?: PermissionMode } | null

interface PermissionConfirmationInput {
  permissionMode?: PermissionMode
  abortSignal?: AbortSignal
  summary?: ToolConfirmationRequest['summary']
  conversationId?: string
  runId?: string
  toolName: string
  params: Record<string, unknown>
  workspaceRoot?: string
  machineAccess?: boolean
  riskLevel: 'read' | 'write' | 'destructive'
  reason?: string
  allowAlways?: boolean
  guard?: string
}

/** 等待中的确认 */
type Decision = 'approved' | 'denied' | 'timeout' | 'cancelled' | 'mode-changed' | 'window-closed'
export interface PendingPermission {
  id: string
  conversationId: string
  runId: string
  question: boolean
  since: number
}
type CloseOutcome = Exclude<Decision, 'mode-changed'>
export type PermissionEvent =
  | { type: 'opened'; request: PendingPermission }
  | { type: 'closed'; request: PendingPermission; outcome: CloseOutcome }
interface PendingConfirmation {
  info: PendingPermission
  expiresAt?: number
  /** Promise resolve 回调 */
  resolve: (decision: CloseOutcome) => void
  /** 超时定时器 */
  timeout?: ReturnType<typeof setTimeout>
  /** 关联的确认请求 */
  request: ToolConfirmationRequest
}

/** 超时时间（毫秒） */
const CONFIRMATION_TIMEOUT = 60_000

export class PermissionManager {
  private mode: PermissionMode = 'auto'
  private runMode?: RunModeReader

  /** Owner and legacy callbacks can carry run IDs without copying the permission snapshot. */
  bindRunMode(read: RunModeReader) {
    this.runMode = read
    return () => {
      if (this.runMode === read) this.runMode = undefined
    }
  }

  private mainWindow: BrowserWindow | null = null
  private pending: Map<string, PendingConfirmation> = new Map()
  private readonly listeners = new Set<(event: PermissionEvent) => void>()
  private readonly events: {
    event: PermissionEvent
    listeners: ((event: PermissionEvent) => void)[]
  }[] = []

  pendingFor(conversationId: string, runId: string): PendingPermission[] {
    return [...this.pending.values()]
      .filter(({ info }) => info.conversationId === conversationId && info.runId === runId)
      .map(({ info }) => ({ ...info }))
  }
  subscribePending(listener: (event: PermissionEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }
  private emitPending(event: PermissionEvent) {
    // An opened listener may synchronously abort the request. Finish notifying
    // the other observers before delivering its closed event.
    this.events.push({ event, listeners: [...this.listeners] })
    if (this.events.length > 1) return
    while (this.events.length) {
      const { event: next, listeners } = this.events[0]
      for (const listener of listeners) {
        try {
          listener({ ...next, request: { ...next.request } })
        } catch {
          // Observers never own the decision or the lifetime of the request.
        }
      }
      this.events.shift()
    }
  }
  private close(id: string, outcome: CloseOutcome) {
    const pending = this.pending.get(id)
    if (!pending) return false
    this.pending.delete(id)
    clearTimeout(pending.timeout)
    pending.resolve(outcome)
    this.emitPending({ type: 'closed', request: pending.info, outcome })
    return true
  }
  /** 用户选择了"始终允许"的工具集合 */
  private alwaysAllowed: Set<string> = new Set()

  constructor(
    mainWindow: BrowserWindow,
    readonly reviews?: import('../agent-core/tools/ai-review').AiReviews,
    private readonly notifications?: import('../scheduled-task/studio-notifications').StudioNotifications,
    private readonly onWaiting?: (id: string, runId: string, question: boolean) => void,
  ) {
    this.mainWindow = mainWindow
  }

  /** ADR 0080. Changing the preference never cancels work owned by an existing turn. */
  setMode(mode: PermissionMode): void {
    this.mode = mode
  }

  /** 获取当前权限模式 */
  getMode(): PermissionMode {
    return this.mode
  }

  /**
   * 检查工具是否需要用户确认
   *
   * @param toolName - 工具名
   * @param annotations - 工具注解（readOnlyHint / destructiveHint）
   * @returns true = 需要确认
   */
  needsConfirmation(
    toolName: string,
    _annotations: ToolAnnotations | undefined,
    options?: { useRememberedDecision?: boolean; permissionMode?: PermissionMode },
  ): boolean {
    // 已被"始终允许"的工具不需要确认
    if (options?.useRememberedDecision !== false && this.alwaysAllowed.has(toolName)) {
      return false
    }

    switch (options?.permissionMode ?? this.mode) {
      case 'full':
      case 'auto':
        // 全部放行
        return false

      case 'strict':
        // 全部需确认
        return true

      default:
        return true
    }
  }

  /**
   * 请求用户确认
   *
   * 通过 IPC 发送确认请求到渲染进程，返回 Promise 等待用户操作。
   * 超时 60 秒自动拒绝。
   */
  requestConfirmation(req: PermissionConfirmationInput): Promise<boolean> {
    return this.requestDecision(req).then((outcome) => outcome === 'approved')
  }

  /**
   * Same confirmation, but tells a timeout apart from an explicit refusal, so a caller such as
   * Owner can skip the step and keep going instead of treating it as a user denial.
   */
  requestDecision(req: PermissionConfirmationInput): Promise<'approved' | 'denied' | 'timeout'> {
    return this.enqueueConfirmation(req).then((value) =>
      value === 'approved' || value === 'timeout' ? value : 'denied',
    )
  }

  // Only the broker's interactive command path waits for the user's decision.
  requestCommandDecision(
    req: PermissionConfirmationInput,
    signal?: AbortSignal,
  ): Promise<Decision> {
    return this.enqueueConfirmation({ ...req, allowAlways: false }, { signal })
  }

  private enqueueConfirmation(
    req: PermissionConfirmationInput,
    command?: { signal?: AbortSignal },
  ): Promise<Decision> {
    const signal = command?.signal ?? req.abortSignal
    if (signal?.aborted) return Promise.resolve('cancelled')
    // Broker decisions precede IPC. An unexpected full-mode fallback must neither open
    // a card/notification nor mint an authorization that the broker did not issue.
    const captured = req.conversationId ? this.runMode?.(req.conversationId, req.runId) : undefined
    if (captured && !req.runId) req = { ...req, runId: captured.runId }

    if (
      (captured?.permissionMode ?? req.permissionMode ?? this.mode) === 'full' &&
      req.toolName !== 'AskUserQuestion'
    )
      return Promise.resolve('denied')
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return Promise.resolve('window-closed')
    const window = this.mainWindow
    return new Promise((settle) => {
      const id = randomUUID()
      const request: ToolConfirmationRequest = {
        id,
        ...(req.conversationId ? { conversationId: req.conversationId } : {}),
        ...(req.runId ? { runId: req.runId } : {}),
        toolName: req.toolName,
        riskLevel: req.riskLevel,
        summary:
          req.summary ??
          summarizeToolConfirmation(
            req.toolName,
            req.params,
            req.workspaceRoot,
            undefined,
            req.machineAccess,
          ),
        ...(req.allowAlways === false ? { allowAlways: false } : {}),
        // guard 是主进程生成的静态守卫说明；按 IPC 契约截断到有界长度。
        ...(req.guard ? { guard: req.guard.slice(0, 128) } : {}),
      }

      const cancel = () => this.withdrawConfirmation(id, 'cancelled')
      const info: PendingPermission = {
        id,
        conversationId: req.conversationId ?? '',
        runId: req.runId ?? '',
        question: req.toolName === 'AskUserQuestion',
        since: Date.now(),
      }
      const pending: PendingConfirmation = {
        info,
        request,
        resolve: (decision) => {
          signal?.removeEventListener('abort', cancel)
          settle(decision)
        },
      }
      signal?.addEventListener('abort', cancel, { once: true })
      if (!command) {
        pending.expiresAt = Date.now() + CONFIRMATION_TIMEOUT
        pending.timeout = setTimeout(
          () => this.withdrawConfirmation(id, 'timeout'),
          CONFIRMATION_TIMEOUT,
        )
      }
      this.pending.set(id, pending)
      this.emitPending({ type: 'opened', request: info })
      if (!this.pending.has(id)) return
      try {
        window.webContents.send(agentIpcEvents.requestConfirmation, request)
      } catch {
        this.close(id, 'window-closed')
        return
      }
      if (!this.pending.has(id)) return
      try {
        if (req.conversationId && req.runId)
          this.onWaiting?.(req.conversationId, req.runId, info.question)
      } catch {
        // A waiting observer cannot veto a confirmation.
      }
      try {
        if (this.pending.has(id) && !info.question) this.notifyConfirmationRequested(req, !!command)
      } catch {
        // The confirmation card is already live even if system notifications fail.
      }
    })
  }

  private withdrawConfirmation(id: string, outcome: 'timeout' | 'cancelled') {
    if (!this.close(id, outcome)) return
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      const event: AgentConfirmationsInvalidatedEvent = {
        ids: [id],
        reason: outcome === 'timeout' ? '60 秒无回应，已按拒绝处理' : '本次请求已结束，审批已撤销',
      }
      try {
        this.mainWindow.webContents.send(agentIpcEvents.confirmationsInvalidated, event)
      } catch {
        // The renderer may disappear while withdrawing multiple requests.
      }
    }
  }

  /**
   * 确认卡在后台窗口容易被忽略，发系统级提醒兜底。
   * 通知点击后聚焦主窗口；系统不支持通知时退回提示音。
   */
  private notifyConfirmationRequested(req: PermissionConfirmationInput, command: boolean): void {
    if (this.notifications)
      return this.notifications.approval(req.conversationId, command, req.runId)
    if (Notification.isSupported()) {
      const notification = new Notification({
        title: 'CCLink Studio 工具审批',
        body: command
          ? '有一项操作等待你放行或拒绝'
          : `${req.toolName}（${req.riskLevel}）等待确认，超时将自动拒绝`,
      })
      notification.on('click', () => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.show()
          this.mainWindow.focus()
        }
      })
      notification.show()
      return
    }
    shell.beep()
  }

  cancelForRun(conversationId: string, runId: string): void {
    this.reviews?.cancel(conversationId, runId)
    for (const [id, pending] of this.pending) {
      if (pending.request.conversationId !== conversationId || pending.request.runId !== runId) {
        continue
      }
      this.withdrawConfirmation(id, 'cancelled')
    }
  }

  /**
   * 用户确认/拒绝（由渲染进程 IPC 调用）
   *
   * @param id - 确认请求 ID
   * @param approved - true = 允许，false = 拒绝
   * @param alwaysAllow - true = 始终允许此类工具
   */
  resolveConfirmation(id: string, approved: boolean, alwaysAllow?: boolean): void {
    const pending = this.pending.get(id)
    if (!pending) {
      console.warn(`[PermissionManager] 未找到确认请求: ${id}`)
      return
    }

    // After sleep the renderer's IPC may arrive before the overdue timer runs.
    if (pending.expiresAt !== undefined && Date.now() >= pending.expiresAt)
      return this.withdrawConfirmation(id, 'timeout')

    // "始终允许"
    if (approved && alwaysAllow && pending.request.allowAlways !== false) {
      this.alwaysAllowed.add(pending.request.toolName)
      console.log(`[PermissionManager] 始终允许: ${pending.request.toolName}`)
    }

    console.log(
      `[PermissionManager] 确认结果: ${pending.request.toolName} → ${approved ? '允许' : '拒绝'}`,
    )
    this.close(id, approved ? 'approved' : 'denied')
  }

  /**
   * 根据工具注解判断风险等级
   */
  static getRiskLevel(annotations: ToolAnnotations | undefined): 'read' | 'write' | 'destructive' {
    if (!annotations) return 'write'
    if (annotations.destructiveHint) return 'destructive'
    if (annotations.readOnlyHint) return 'read'
    return 'write'
  }

  /** 销毁资源 */
  destroy(): void {
    this.mainWindow = null
    for (const id of this.pending.keys()) this.close(id, 'window-closed')
    this.listeners.clear()
    this.reviews?.cancel()
  }
}
