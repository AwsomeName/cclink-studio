import type { RemoteWorkspaceTransport } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'

type Writer = (key?: string) => Promise<void>
const writers = new Map<RemoteWorkspaceTransport, Writer>()
export function registerDraftWriter(transport: RemoteWorkspaceTransport, flush: Writer) {
  writers.set(transport, flush)
  return () => {
    if (writers.get(transport) === flush) writers.delete(transport)
  }
}
export function checkpointRemoteDrafts(transport: RemoteWorkspaceTransport) {
  return writers.get(transport)?.()
}

export const SAVE_PAUSE = '远程草稿保存失败，队列已暂停，请核对后手动继续'

// Only an explicit user action may proceed without a durable in-flight marker.
export function checkpointRemoteSend(
  transport: RemoteWorkspaceTransport,
  key: string,
  manual: boolean,
) {
  const writer = writers.get(transport)
  if (!writer) return
  return writer(key).catch(() => {
    if (!manual) throw Error(SAVE_PAUSE)
    useToastStore
      .getState()
      .show(
        '远程草稿保存失败，仍将发送。崩溃或重启后这条消息可能无法正确标记，请核对远端记录。',
        'warning',
        { durationMs: 8000 },
      )
  })
}

export async function flushRemoteConversationDrafts() {
  const results = await Promise.allSettled([...writers.values()].map((flush) => flush()))
  const failures = results.flatMap((r) =>
    r.status === 'rejected'
      ? [r.reason instanceof Error ? r.reason.message : '远程会话保存失败']
      : [],
  )
  if (failures.length) throw Error(failures.join('。'))
}
