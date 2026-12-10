import { useEffect, useState } from 'react'
import type { AgentCommandSummary } from '@shared/agent-command'
import type { AgentRuntimeBinding } from '@shared/agent-runtime'

const EMPTY: AgentCommandSummary[] = []
/**
 * 当前会话后端的原生 “/” 命令（ADR 0032）。命令目录由主进程会话 backend 持有；
 * 这里只缓存只读查询结果。读取失败降级为空列表，“/” 菜单仍显示 Studio 命令和 Skill。
 */
export function useAgentNativeCommands(
  conversationId: string,
  runtimeKind: AgentRuntimeBinding['kind'],
  enabled: boolean,
): AgentCommandSummary[] {
  const [commands, setCommands] = useState<AgentCommandSummary[]>(EMPTY)

  useEffect(() => {
    if (!enabled || (runtimeKind !== 'claude-code' && runtimeKind !== 'claude-local')) {
      setCommands(EMPTY)
      return
    }
    let cancelled = false
    window.cclinkStudio.agent
      .listCommands(conversationId)
      .then((result) => {
        if (!cancelled) setCommands(result)
      })
      .catch(() => {
        if (!cancelled) setCommands(EMPTY)
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, enabled, runtimeKind])

  return commands
}
