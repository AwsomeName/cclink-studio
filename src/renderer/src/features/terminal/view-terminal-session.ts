import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { revealConversationTerminal } from './conversation-terminal-command'

/** Opens a terminal wherever it lives, switching project first when needed. */
export async function viewTerminalSession(sessionId: string): Promise<void> {
  const target = captureActiveWorkspaceTarget()
  const sessions = await window.cclinkStudio.terminal.listSessions()
  if (!isWorkspaceTargetCurrent(target)) return
  const session = sessions.find((candidate) => candidate.sessionId === sessionId)
  if (!session) throw new Error('这个终端已经结束')
  const ref = session.runtime.workspaceRef
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (!sameWorkspaceIdentity(active, ref)) {
    if (ref.kind === 'global') throw new Error('这个终端不属于任何项目，无法跳转，可以直接结束它')
    await openWorkspaceRef(ref)
  }
  if (sameWorkspaceIdentity(useWorkspaceStore.getState().activeWorkspaceRef, ref))
    revealConversationTerminal(session)
}
