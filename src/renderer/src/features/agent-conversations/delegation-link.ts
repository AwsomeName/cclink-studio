import { ordinaryAgentChat } from '@shared/agent-handoff'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useCodexHostSessionStore } from '../codexhost-workspace/codexhost-session-store'
import {
  remoteWorkspaceRef,
  workspaceRefKey,
  sameWorkspaceIdentity,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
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
  // A local message link carries the parent's local path. Only remote notifications
  // carry the destination workspace key.
  const key = workspaceKey?.startsWith('codexhost://') ? workspaceKey : null
  const opened = () =>
    useOpenProjectsStore
      .getState()
      .openRemoteWorkspaceRefs.filter((ref) => ref.transport === 'codexhost')
  const closed = '原项目已关闭或移除'
  const invalid = '远程会话已归档或删除'
  async function open(ref: RemoteWorkspaceRef) {
    const actual = await openWorkspaceRef(ref)
    if (!sameWorkspaceIdentity(actual, ref)) throw Error('远程项目已变化，请重新核对')
    openHomeSession(ref, id)
  }
  const original = key && opened().find((ref) => workspaceRefKey(ref) === key)
  if (original) {
    const { workspaces, views, activities } = useCodexHostSessionStore.getState()
    const listed = workspaces[key!]?.data?.sessions.find((row) => row.id === id)
    const row = listed ?? views[id]?.session
    if (row?.archivedAt || views[id]?.removed || activities[id]?.removed) throw Error(invalid)
    if (row && (row.machineId !== original.endpointId || row.workspacePath !== original.path))
      throw Error(closed)
    return open(original)
  }
  const target = captureActiveWorkspaceTarget()
  const result = await window.cclinkStudio.codexHostWorkspace
    .readSession({ sessionId: id, recent: true })
    .catch((error) => {
      if (key) throw Error(closed)
      throw error
    })
  if (!result.success) throw Error(key ? closed : result.error.message)
  const { session, removed } = result.value
  if (removed || session.archivedAt || session.id !== id) throw Error(invalid)
  if (!isWorkspaceTargetCurrent(target)) throw Error('工作空间已切换，请重试')
  const matches = (ref: RemoteWorkspaceRef) =>
    ref.endpointId === session.machineId && ref.path === session.workspacePath
  const fallback = remoteWorkspaceRef(
    {
      endpointId: session.machineId,
      workspaceId: session.workspacePath,
      path: session.workspacePath,
    },
    'codexhost',
  )
  if (key) {
    const recent = useOpenProjectsStore
      .getState()
      .recentWorkspaceRefs.find((ref) => workspaceRefKey(ref) === key)
    const ref = recent?.kind === 'remote' ? recent : fallback
    if (workspaceRefKey(ref) !== key || !matches(ref)) throw Error(closed)
    return open(ref)
  }
  return open(opened().find(matches) ?? fallback)
}
