import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { agentIpcEvents } from '../../shared/ipc/agent'
import type {
  AgentOpenSessionRequest,
  AgentOpenSessionResult,
} from '../../shared/ipc/agent-session-open'

const DEFAULT_TIMEOUT_MS = 15_000

interface PendingOpenSession {
  resolve: (result: AgentOpenSessionResult) => void
  timeout: ReturnType<typeof setTimeout>
}

export interface SessionOpenCoordinatorOptions {
  getWindow: () => BrowserWindow | null
  timeoutMs?: number
}

/**
 * Single main-process coordinator that routes "open a new Studio session"
 * requests (from both local MCP tools and CodexHost remote turn actions)
 * to the renderer's unified session opener and awaits acknowledgement.
 */
export class SessionOpenCoordinator {
  private readonly pending = new Map<string, PendingOpenSession>()
  private readonly timeoutMs: number

  constructor(private readonly options: SessionOpenCoordinatorOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  requestOpenSession(
    input: Omit<AgentOpenSessionRequest, 'requestId'>,
  ): Promise<AgentOpenSessionResult> {
    const requestId = randomUUID()
    const window = this.options.getWindow()
    if (!window || window.isDestroyed()) {
      return Promise.resolve({
        requestId,
        ok: false,
        code: 'WINDOW_UNAVAILABLE',
        message: 'Studio 窗口当前不可用，无法新建会话。',
      })
    }

    const request: AgentOpenSessionRequest = {
      ...input,
      requestId,
    }

    return new Promise<AgentOpenSessionResult>((resolve) => {
      const timeout = setTimeout(() => {
        if (!this.pending.delete(requestId)) return
        resolve({
          requestId,
          ok: false,
          code: 'TIMEOUT',
          message: '等待 Studio 新建会话响应超时。',
        })
      }, this.timeoutMs)
      timeout.unref?.()
      this.pending.set(requestId, { resolve, timeout })

      try {
        window.webContents.send(agentIpcEvents.openSessionRequest, request)
      } catch (error) {
        const entry = this.pending.get(requestId)
        if (entry) {
          clearTimeout(entry.timeout)
          this.pending.delete(requestId)
        }
        resolve({
          requestId,
          ok: false,
          code: 'WINDOW_UNAVAILABLE',
          message: error instanceof Error ? error.message : '发送新建会话请求失败。',
        })
      }
    })
  }

  resolveOpenSession(result: AgentOpenSessionResult): void {
    const entry = this.pending.get(result.requestId)
    if (!entry) return
    clearTimeout(entry.timeout)
    this.pending.delete(result.requestId)
    entry.resolve(result)
  }

  dispose(): void {
    for (const [requestId, entry] of this.pending) {
      clearTimeout(entry.timeout)
      entry.resolve({
        requestId,
        ok: false,
        code: 'WINDOW_UNAVAILABLE',
        message: 'Studio 窗口已关闭，新建会话请求已取消。',
      })
    }
    this.pending.clear()
  }
}
