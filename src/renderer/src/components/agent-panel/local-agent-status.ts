import type { AgentRunTerminalReason } from '../../features/agent-conversations/conversation-state'
import type { AgentBackendState } from '../../types'
import type { AgentPanelHeaderModel, AgentPanelStatusTone } from './agent-panel-view'

export function localAgentStatus(
  backendState: AgentBackendState,
  lastRunTerminalReason: AgentRunTerminalReason | null | undefined,
  compactionFailed: boolean,
): AgentPanelHeaderModel['status'] {
  const unavailable = lastRunTerminalReason === 'runtime-unavailable'
  const states: Record<AgentBackendState, [AgentPanelStatusTone, string]> = {
    disconnected: unavailable ? ['unavailable', '未连接'] : ['idle', '空闲'],
    connecting: ['connecting', '连接中...'],
    connected: ['ready', '已就绪'],
    streaming: ['working', '思考中...'],
    error: ['unavailable', compactionFailed ? '压缩失败' : '运行失败'],
  }
  const [tone, label] = states[backendState]
  return { tone, label, detail: `本地 Agent ${label}` }
}
