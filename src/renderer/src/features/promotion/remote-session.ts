import { useWritingContext } from './writing-context'
import { useWorkspacePersistenceStore } from '../../utils/workspace-state'
import { useSettingsStore } from '../../stores/settings-store'
import { useCclinkStore } from '../../stores/cclink-store'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { selectRemote, dispatchRemote } from '../remote-session/remote-session-command'
export { revealRemote, observe, type Receipt } from '../remote-session/remote-session-command'
export function storageKey(ref: RemoteWorkspaceRef, scope: string) {
  return (
    'promotion:' +
    JSON.stringify([
      useWorkspacePersistenceStore.getState().ownerKey,
      ref.transport === 'cclink' ? useCclinkStore.getState().session.user?.id : null,
      workspaceRefKey(ref),
      ref.path,
      scope,
    ])
  )
}

function target(ref: RemoteWorkspaceRef, folder: string) {
  const key = storageKey(ref, folder)
  return {
    id: localStorage.getItem(key),
    name: '宣发 · ' + folder.split('/').pop(),
    created: (id: string) => localStorage.setItem(key, id),
    selected(id: string) {
      const context = useWritingContext.getState()
      if (context?.binding === key && !context.conversationId)
        useWritingContext.setState({ conversationId: id })
    },
    async enableChat() {
      const api = window.cclinkStudio.codexHostWorkspace
      if (
        useSettingsStore.getState().settings.permissionMode !== 'full' &&
        !window.confirm('开启此主机的远程对话授权并发送本次宣发指令？')
      )
        throw Error('未开启远程对话')
      const enabled = await api.setChatEnabled({ machineId: ref.endpointId, enabled: true })

      if (!enabled.success) throw Error(enabled.error.message)
    },
  }
}
export function bindRemote(ref: RemoteWorkspaceRef, folder: string, current: () => boolean) {
  return selectRemote(ref, target(ref, folder), current)
}
export async function dispatch(
  ref: RemoteWorkspaceRef,
  folder: string,
  text: string,
  check: () => void,
  record: (id: string, turn?: string) => void,
  markSubmitted: () => void,
) {
  return dispatchRemote(ref, target(ref, folder), text, check, record, markSubmitted)
}
