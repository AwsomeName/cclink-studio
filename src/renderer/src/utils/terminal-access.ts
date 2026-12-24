import { isTerminalFinalStatus, type TerminalTabRef } from '@shared/terminal'
import { useTerminalStore, type TerminalAccess } from '../stores/terminal-store'

/** CodexHost 的输入权由 Host 决定；其他 transport 没有这层投影，返回 undefined。 */
export function terminalAccess(
  terminal: TerminalTabRef | undefined,
  state: {
    accessBySessionId: Record<string, TerminalAccess | undefined>
  } = useTerminalStore.getState(),
): TerminalAccess | undefined {
  if (terminal?.runtime.transport !== 'codexhost') return undefined
  if (isTerminalFinalStatus(terminal.status)) return terminal.status
  return terminal.sessionId ? state.accessBySessionId[terminal.sessionId] : undefined
}

/** 只有收到 Host 的可写回执才放行；没有回执也视为不可写。 */
export function terminalInputBlockReason(terminal: TerminalTabRef | undefined): string | undefined {
  if (terminal?.runtime.transport !== 'codexhost') return undefined
  switch (terminalAccess(terminal)) {
    case 'writable':
      return undefined
    case 'readonly':
      return '终端由其他窗口控制，当前窗口只读'
    case 'reconnecting':
      return '与 CodexHost 的连接中断，正在重连'
    case 'exited':
    case 'error':
      return '远端终端已结束'
    default:
      return '正在连接远端终端'
  }
}
