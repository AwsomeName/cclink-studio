import { ordinaryAgentChat } from '@shared/agent-handoff'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { openHomeSession } from '../workspace-open/remote-home'
import { visitConversation } from './visit-conversation'

/** Re-resolve the scoped id on click. No path or command comes from message text. */
export async function visitDelegation(id: string, workspaceKey: string | null) {
  if (ordinaryAgentChat(id)) return visitConversation(id, { workspaceKey })
  if (!/^ch1:[\w-]{43}$/.test(id)) throw Error('会话链接无效')
  const target = captureActiveWorkspaceTarget()
  const result = await window.cclinkStudio.codexHostWorkspace.readSession({
    sessionId: id,
    recent: true,
  })
  if (!result.success) throw Error(result.error.message)
  const { session, removed } = result.value
  if (removed || session.archivedAt || session.id !== id) throw Error('远程会话已归档或不可用')
  if (!isWorkspaceTargetCurrent(target)) throw Error('工作空间已切换，请重试')
  const ref = await openWorkspaceRef(
    remoteWorkspaceRef(
      {
        endpointId: session.machineId,
        workspaceId: session.workspacePath,
        path: session.workspacePath,
      },
      'codexhost',
    ),
  )
  if (
    ref.kind === 'remote' &&
    ref.transport === 'codexhost' &&
    ref.endpointId === session.machineId &&
    ref.path === session.workspacePath
  )
    openHomeSession(ref, id)
  else throw Error('远程项目已变化，请重新核对')
}
