import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useCodexHostSessionStore } from './codexhost-session-store'

type Sessions = Pick<
  ReturnType<typeof useCodexHostSessionStore.getState>,
  'links' | 'localOffline' | 'retries'
>
type Refs = ReturnType<typeof useOpenProjectsStore.getState>['openRemoteWorkspaceRefs']

/** Closed projects may leave a last link event in the renderer. Only open projects own watches. */
export function hostConnection(id: string, sessions: Sessions, refs: Refs) {
  const link = sessions.links[id]
  if (
    !link ||
    link === 'idle' ||
    !refs.some((ref) => ref.transport === 'codexhost' && ref.endpointId === id)
  )
    return undefined
  const retry = link === 'reconnecting' || link === 'offline'
  const schedule = retry ? sessions.retries[id] : undefined
  const limited = !!schedule?.limited
  const localOffline = !!sessions.localOffline[id]
  const blocked = link === 'incompatible' || link === 'identity-mismatch' || link === 'auth-failed'
  const label = {
    online: '在线',
    connecting: '连接中',
    checking: '检查连接中',
    incompatible: '版本不兼容',
    offline: '离线 · 仍在重试',
    reconnecting: '正在重连',
    'auth-failed': '授权被拒绝',
    'identity-mismatch': '主机身份不符',
  }[link]
  const recovery = localOffline
    ? '本机断网，联网后自动恢复'
    : blocked
      ? label + '，已停止重连，请核对主机身份与登录链接。'
      : schedule
        ? (limited ? '主机限流，' : '') + '下次检查 ' + new Date(schedule.at).toLocaleTimeString()
        : undefined
  return {
    link,
    retry,
    schedule,
    limited,
    localOffline,
    blocked,
    recovery,
    label: localOffline ? '本机断网' : limited ? '主机限流' : label,
    canRetry: retry && !localOffline && !limited,
  }
}

/** Checks a computer now instead of at the next scheduled retry; resolves to what went wrong. */
export async function checkHostNow(id: string): Promise<string | undefined> {
  const result = await window.cclinkStudio.computeSlots.refresh({ nodeId: 'codexhost:' + id })
  return result.success ? undefined : result.error.message
}

export function useHostConnections() {
  const links = useCodexHostSessionStore((s) => s.links)
  const retries = useCodexHostSessionStore((s) => s.retries)
  const localOffline = useCodexHostSessionStore((s) => s.localOffline)
  const openRemoteWorkspaceRefs = useOpenProjectsStore((s) => s.openRemoteWorkspaceRefs)
  return { links, retries, localOffline, openRemoteWorkspaceRefs }
}
