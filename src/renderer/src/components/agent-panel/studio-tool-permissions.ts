import { useAgentStore } from '../../stores/agent-store'
import type { ToolConfirmationRequest } from '../../types'
import type { AgentPanelPermissionModel } from './agent-panel-view'

async function decide(id: string, approved: boolean, always = false) {
  await window.cclinkStudio.agent.resolveToolConfirmation(id, approved, always)
  useAgentStore.getState().removePendingConfirmation(id)
}

export function studioToolPermissions(
  pendingConfirmations: ToolConfirmationRequest[],
): AgentPanelPermissionModel[] {
  const riskLabel: Record<string, string> = {
    read: '只读',
    write: '写入',
    destructive: '破坏性',
  }

  return pendingConfirmations.map((request) => ({
    id: request.id,
    title:
      request.toolName === 'workspace_command'
        ? '等待你审批 · 命令尚未执行'
        : request.toolName === 'workspace_process'
          ? '等待你审批 · 本次进程操作尚未执行'
          : request.toolName === 'terminal_read_output'
            ? '允许将挂载终端的近期输出发给当前模型？'
            : 'Agent 请求执行操作',
    rows: [
      { label: '操作', value: request.toolName },
      ...request.summary,
      { label: '风险', value: riskLabel[request.riskLevel] },
      ...(request.guard ? [{ label: '原因', value: request.guard }] : []),
    ],
    actions: [
      {
        id: 'approve',
        label:
          request.toolName === 'workspace_command' || request.toolName === 'workspace_process'
            ? '放行'
            : '允许',
        tone: 'approve' as const,
        onInvoke: () => void decide(request.id, true, false),
      },
      ...(request.allowAlways !== false
        ? [
            {
              id: 'always',
              label: '始终允许',
              tone: 'always' as const,
              onInvoke: () => void decide(request.id, true, true),
            },
          ]
        : []),
      {
        id: 'reject',
        label: '拒绝',
        tone: 'reject' as const,
        onInvoke: () => void decide(request.id, false),
      },
    ],
  }))
}
