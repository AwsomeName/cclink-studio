import { randomUUID } from 'node:crypto'
import { ordinaryAgentChat } from '../../shared/agent-handoff'
import { toLocalRuntimeBinding } from '../../shared/ipc/agent-session-open'
import type { AgentBridge } from './agent-bridge'
import type { AgentRuntimeStateStore } from './agent-runtime-state-store'
import type { AgentSendMessageContext } from './message-context'
import type { LocalWorkspaceRef } from '../../shared/workspace-ref'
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
  bridge?: () => AgentBridge | null
  state?: () => AgentRuntimeStateStore | null
  issueAccess?: (
    id: string,
    ref: LocalWorkspaceRef,
  ) => Promise<AgentSendMessageContext['machineAccess']>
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

  async requestOpenSession(
    input: Omit<AgentOpenSessionRequest, 'requestId'>,
  ): Promise<AgentOpenSessionResult> {
    if (input.workspaceKind !== 'local' || !input.send || !input.prompt?.trim())
      return this.open(input)
    const result = await this.open(input)
    if (!result.ok) return result
    try {
      const source = this.options.state?.()?.getActiveRun(input.sourceConversationId)
      if (
        !source ||
        source.status !== 'running' ||
        source.workspaceKey !== input.workspaceKey ||
        !ordinaryAgentChat(input.sourceConversationId) ||
        result.sessionId !== 'agent-' + result.requestId
      )
        throw Error('无法核验发起方的项目或新会话身份')
      const bridge = this.options.bridge?.()
      if (!bridge) throw Error('本机 AI 尚未就绪')
      const runtimeBinding =
        toLocalRuntimeBinding(input.harness) ??
        bridge.getStatus(source.conversationId).runtimeBinding
      await this.startLocalRun(
        result.sessionId,
        source.workspaceKey,
        input.prompt.trim(),
        {
          runtimeBinding,
          sessionId: null,
        },
        input.title,
      )
      return { ...result, mode: 'started' }
    } catch (error) {
      return {
        ...result,
        ok: false,
        mode: 'draft',
        code: 'CREATE_FAILED',
        message: error instanceof Error ? error.message : '会话启动失败',
      }
    }
  }

  async startLocalRun(
    id: string,
    path: string,
    text: string,
    context: Pick<
      AgentSendMessageContext,
      'runtimeBinding' | 'sessionId' | 'runId' | 'configuration' | 'modelId' | 'skills'
    >,
    title = '新会话',
  ): Promise<string> {
    const workspaceRef = { kind: 'local', path } as const
    const machineAccess = await this.options.issueAccess?.(id, workspaceRef)
    const bridge = this.options.bridge?.()
    if (!bridge) throw Error('本机 AI 尚未就绪')
    // Some backends resolve sendMessage only at completion. Return on preparation so
    // the initiating tool can wait, interrupt, or continue independently.
    return new Promise<string>((resolve, reject) => {
      void bridge
        .startStudioRun({
          origin: 'session-delegation',
          conversationId: id,
          title,
          text,
          context: {
            ...context,
            workspaceRef,
            machineAccess,
            interactiveLocalMessage: true,
            onRunPrepared: async ({ runId }) => resolve(runId),
          },
        })
        .then(({ runId }) => resolve(runId), reject)
    })
  }

  private open(input: Omit<AgentOpenSessionRequest, 'requestId'>): Promise<AgentOpenSessionResult> {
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
