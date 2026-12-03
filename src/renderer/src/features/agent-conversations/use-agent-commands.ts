import { useEffect, useState } from 'react'
import type { AgentCommandSummary } from '@shared/agent-command'
import type { AgentRuntimeBinding } from '@shared/agent-runtime'

const EMPTY: AgentCommandSummary[] = []
let claudeCommands: Promise<AgentCommandSummary[]> | null = null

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
    if (!enabled || runtimeKind !== 'claude-code') {
      setCommands(EMPTY)
      return
    }
    let cancelled = false
    claudeCommands ??= window.cclinkStudio.agent.listCommands(conversationId).then((result) => {
      // 空目录可能是运行时尚未就绪；不缓存，下次打开菜单再试。
      if (result.length === 0) claudeCommands = null
      return result
    })
    claudeCommands
      .then((result) => {
        if (!cancelled) setCommands(result)
      })
      .catch(() => {
        claudeCommands = null
        if (!cancelled) setCommands(EMPTY)
      })
    return () => {
      cancelled = true
    }
  }, [conversationId, enabled, runtimeKind])

  return commands
}
