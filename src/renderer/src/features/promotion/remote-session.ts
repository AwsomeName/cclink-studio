import { remoteStorageKey, remoteTitle } from './remote-binding'
import { useCclinkStore } from '../../stores/cclink-store'
import { useSettingsStore } from '../../stores/settings-store'
import { type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { selectRemote, dispatchRemote } from '../remote-session/remote-session-command'
export { revealRemote, observe, type Receipt } from '../remote-session/remote-session-command'
export function storageKey(ref: RemoteWorkspaceRef, scope: string) {
  return remoteStorageKey(ref, scope, useCclinkStore.getState().session.user?.id)
}
function target(ref: RemoteWorkspaceRef, folder: string) {
  const key = storageKey(ref, folder)
  return {
    id: localStorage.getItem(key),
    name: remoteTitle(ref, folder) ?? '宣发 · ' + folder.split('/').pop(),
    bindingKey: key,
    created: (id: string) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, id)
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
  return selectRemote(ref, target(ref, folder), current, 'bound')
}
export async function dispatch(
  ref: RemoteWorkspaceRef,
  folder: string,
  text: string,
  check: () => void,
  record: (id: string, turn?: string) => void,
  markSubmitted: () => void,
  canReveal?: () => boolean,
) {
  return dispatchRemote(
    ref,
    { ...target(ref, folder), canReveal },
    text,
    check,
    record,
    markSubmitted,
  )
}
