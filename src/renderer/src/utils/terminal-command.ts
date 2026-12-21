import type { TerminalSubmitCommandInput, TerminalSubmitCommandResult } from '@shared/ipc/terminal'
import type { TerminalCommandActor, TerminalTabRef } from '@shared/terminal'
import { workspaceRefKey } from '../../../shared/workspace-ref'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from '../stores/workspace-store'
import { recordTerminalLifecycleEvent } from './terminal-lifecycle'

export interface TerminalCommandSubmitResult {
  result: TerminalSubmitCommandResult
  retriedAfterRegister: boolean
}

export async function submitTerminalCommand(
  terminal: TerminalTabRef | undefined,
  command: string,
  actor: TerminalCommandActor = 'user',
): Promise<TerminalCommandSubmitResult> {
  const normalizedCommand = command.trim()
  if (!terminal?.sessionId) {
    return rejected('Terminal session 尚未创建')
  }
  if (!normalizedCommand) {
    return rejected('Terminal 命令不能为空')
  }

  const input: TerminalSubmitCommandInput = {
    terminalSessionId: terminal.sessionId,
    command: normalizedCommand,
    actor,
    permissionPolicy: terminal.permissionPolicy,
    workspaceKey: workspaceRefKey(terminal.runtime.workspaceRef),
  }

  const target = captureActiveWorkspaceTarget()
  const first = await window.cclinkStudio.terminal.submitCommand(input)
  if (!isSessionMissing(first)) {
    return { result: first, retriedAfterRegister: false }
  }

  if (!isWorkspaceTargetCurrent(target)) return rejected('项目已切换，请重新确认命令')
  await recordTerminalLifecycleEvent(terminal, 'created', 'Terminal Tab 已重新登记')
  if (!isWorkspaceTargetCurrent(target)) return rejected('项目已切换，请重新确认命令')
  return {
    result: await window.cclinkStudio.terminal.submitCommand(input),
    retriedAfterRegister: true,
  }
}

function rejected(error: string): TerminalCommandSubmitResult {
  return {
    result: {
      success: false,
      status: 'rejected',
      error,
    },
    retriedAfterRegister: false,
  }
}

function isSessionMissing(result: TerminalSubmitCommandResult): boolean {
  return (
    !result.success &&
    result.status === 'rejected' &&
    result.error.includes('Terminal session 不存在')
  )
}
