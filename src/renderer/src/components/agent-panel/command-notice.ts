import type { AgentMessage } from '../../types'
import type { AgentPanelNoticeModel } from './agent-panel-view'

// A retry is always an editable new request. Never replay an RPC or insert command output.
export function commandNotice(
  messages: AgentMessage[],
  draft: (text: string) => void,
): AgentPanelNoticeModel[] {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.role === 'user') break
    for (const block of [...message.content].reverse()) {
      if (block.type !== 'tool_result' || !block.content.startsWith('命令审批 · ')) continue
      const use = message.content.find((b) => b.type === 'tool_use' && b.id === block.tool_use_id)
      if (
        use?.type !== 'tool_use' ||
        !['workspace_command', 'workspace_process'].includes(use.name)
      )
        continue
      const detail = block.content.split('\n', 1)[0]
      const control = use.name === 'workspace_process'
      const cmd = String(use.input.command ?? '')
      // Review text can mention an earlier outcome. Only the final host decision counts.
      const status = detail
        .split(' · ')
        .reverse()
        .find((part) => /^[A-Z_]+(?: |$)/.test(part))
        ?.split(' ')[0]
      const timeout = status === 'USER_TIMEOUT'
      const blocked = status === 'ACCESS_DENIED' || status === 'NETWORK_RESTRICTED'
      const git = blocked && /^\s*git\s+(fetch|pull|ls-remote)\b/.test(cmd)
      const denied = status === 'USER_DECLINED'
      if (!timeout && !blocked && !denied && !block.is_error) return []
      return [
        {
          id: 'command-' + block.tool_use_id,
          tone: timeout ? 'warning' : 'error',
          title: timeout
            ? control
              ? '确认已超时，本次进程操作未执行'
              : '确认已超时，命令未执行'
            : denied
              ? control
                ? '你拒绝了本次进程操作'
                : '你拒绝了这条命令'
              : blocked
                ? '命令访问受限'
                : status === 'EXEC_FAILED'
                  ? '命令已获准，执行失败'
                  : '命令未完成',
          detail: detail.split('ms · ').at(-1),
          actions:
            timeout || blocked
              ? [
                  {
                    id: 'request-again',
                    label: timeout ? '重新申请' : git ? '改查本地分支…' : '改用受限操作…',
                    onInvoke: () =>
                      draft(
                        timeout
                          ? control
                            ? '请先核对刚才的进程状态，仍需操作时重新申请，不要重复启动原命令。'
                            : '请在当前工作空间重新申请刚才超时的命令，按当前权限重新审核。'
                          : git
                            ? '请只查询本地已保存的分支信息，不访问网络。注明数据可能已过期。'
                            : '请在现有工作空间权限内换一种做法，不申请脱离沙箱。',
                      ),
                  },
                ]
              : undefined,
        },
      ]
    }
  }
  return []
}
