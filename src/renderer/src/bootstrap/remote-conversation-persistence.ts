import { sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { useToastStore } from '../components/common/Toast'
import {
  cloudComposerTarget,
  partitionComposers,
  type RemoteDraftScope,
  type RemoteConversationSnapshot,
} from '@shared/ipc/remote-conversation-drafts'
import { useCodexHostSessionStore as host } from '../features/codexhost-workspace/codexhost-session-store'
import { useCclinkStore as cloud } from '../stores/cclink-store'
import {
  type SkipComposer,
  cloudSnapshot,
  hostSnapshot,
  restoreCloud,
  restoreHost,
} from '../features/agent-conversations/remote-conversation-snapshot'
import { registerDraftWriter } from '../features/agent-conversations/remote-draft-flush'

// Fixed window rather than a trailing debounce: continuous typing cannot postpone a write.
export const REMOTE_DRAFT_WINDOW = 400
function composerLabel(transport: RemoteDraftScope['transport'], key: string) {
  if (transport === 'codexhost') {
    const title = host.getState().views[key]?.session.title
    if (key.startsWith('new:')) {
      try {
        return '新会话 ' + decodeURIComponent(key.split('/').at(-1) ?? '').slice(-32)
      } catch {
        return '新会话'
      }
    }
    return (title?.slice(0, 20) ?? '会话') + ' ' + key.slice(0, 14)
  }
  try {
    const { ref, sessionId } = cloudComposerTarget(key)
    const name = cloud
      .getState()
      .sessions.find((s) => s.id === sessionId && sessionMatchesRemoteWorkspace(s, ref))?.name
    return (
      (ref.path.split('/').at(-1) ?? '').slice(-16) +
      ' ' +
      (name?.slice(0, 20) ?? sessionId?.slice(0, 12) ?? '新会话')
    )
  } catch {
    return '来源无效的会话'
  }
}

function bind(
  scope: RemoteDraftScope,
  snapshot: (skip: SkipComposer) => RemoteConversationSnapshot,
  restore: (data: RemoteConversationSnapshot) => void,
) {
  const api = window.cclinkStudio.remote
  const channel = scope.transport === 'codexhost' ? 'CodexHost' : 'CCLink'
  let skipped = new Map<string, string>()
  let failure = ''
  let disposed = false
  let restoring = false
  let loaded = false
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: Promise<void> | undefined
  const load = async () => {
    const data = await api.conversationDrafts(scope)
    if (disposed) return
    if (!data) throw Error('远程会话草稿读取失败')
    restoring = true
    try {
      restore(data)
      if (data.skippedEntries)
        useToastStore
          .getState()
          .show(channel + ' 会话存档有无效数据，已保留原件并恢复可用内容。', 'warning', {
            durationMs: 8000,
          })
      loaded = true
    } finally {
      restoring = false
    }
  }
  let reading: Promise<void> | undefined
  function read() {
    return (reading ??= load().finally(() => {
      reading = undefined
    }))
  }
  const warn = () => console.warn('[RemoteDraftPersistence] 远程会话草稿读写失败，将在保存时重试')
  void read().catch(warn)
  async function drain() {
    if (!loaded && (dirty || reading)) await read()
    while (!disposed && dirty) {
      dirty = false
      try {
        const issues = new Map<string, string>()
        const { entries } = snapshot((key, reason) => issues.set(key, reason))
        const valid = partitionComposers(scope.transport, entries, (i, reason) =>
          issues.set(entries[i].key, reason),
        )
        await api.conversationDrafts({ ...scope, snapshot: valid })
        if (disposed) return
        skipped = issues
        const details = [...issues]
          .slice(0, 3)
          .map(([key, reason]) => composerLabel(scope.transport, key) + '（' + reason + '）')
        const message = issues.size
          ? channel + ' 有 ' + issues.size + ' 个输入区未保存，' + details.join('、')
          : ''
        if (message && message !== failure) {
          console.warn('[RemoteDraftPersistence] 跳过未保存的输入区', scope.transport, issues.size)
          useToastStore.getState().show(message, 'warning', { durationMs: 8000 })
        }
        failure = message
      } catch (error) {
        dirty = true
        throw error
      }
    }
  }
  function flush() {
    clearTimeout(timer)
    timer = undefined
    return (writing ??= drain().finally(() => {
      writing = undefined
    }))
  }
  function changed(urgent: boolean) {
    if (disposed || restoring) return
    dirty = true
    if (urgent) clearTimeout(timer)
    if (urgent || !timer)
      timer = setTimeout(() => void flush().catch(warn), urgent ? 0 : REMOTE_DRAFT_WINDOW)
  }
  const unregister = registerDraftWriter(scope.transport, async (key) => {
    await flush()
    if (failure && (key === undefined || skipped.has(key))) throw Error(failure)
  })
  return {
    changed,
    dispose() {
      disposed = true
      clearTimeout(timer)
      unregister()
    },
  }
}

type CloudState = ReturnType<typeof cloud.getState>

// Streaming and upload progress also project fresh queue objects. They do not change the archive.
function queueChanged(s: CloudState, p: CloudState) {
  const next = s.remoteMessageQueues
  const previous = p.remoteMessageQueues
  if (next === previous) return false
  if (Object.keys(next).length !== Object.keys(previous).length) return true
  return Object.entries(next).some(([key, q]) => {
    const old = previous[key]
    return (
      !old ||
      old.items !== q.items ||
      old.dispatchId !== q.dispatchId ||
      old.directSubmission !== q.directSubmission ||
      old.projectedDispatch !== q.projectedDispatch
    )
  })
}

export function installRemoteConversationPersistence() {
  if (!window.cclinkStudio.remote?.conversationDrafts) return
  const local = bind(
    { transport: 'codexhost' },
    (skip) => hostSnapshot(host.getState(), skip),
    restoreHost,
  )
  const unsubscribeHost = host.subscribe((s, p) => {
    const urgent =
      s.outboxes !== p.outboxes ||
      s.held !== p.held ||
      (s.localSends !== p.localSends &&
        (Object.values(s.localSends).some((rows) => rows.some((row) => row.original)) ||
          Object.values(p.localSends).some((rows) => rows.some((row) => row.original)))) ||
      s.steering !== p.steering
    if (urgent || s.drafts !== p.drafts || s.terminalMounts !== p.terminalMounts)
      local.changed(urgent)
  })
  const accountOf = (s: CloudState) => (s.session.loggedIn ? s.session.user?.id : undefined)
  function connect(account?: string) {
    if (account)
      return bind(
        { transport: 'cclink', account },
        (skip) => cloudSnapshot(cloud.getState(), skip),
        restoreCloud,
      )
  }
  let remote = connect(accountOf(cloud.getState()))
  const unsubscribeCloud = cloud.subscribe((s, p) => {
    if (accountOf(s) !== accountOf(p)) {
      remote?.dispose()
      remote = connect(accountOf(s))
      return
    }
    const urgent = queueChanged(s, p) || s.remoteQuestionControls !== p.remoteQuestionControls
    if (
      urgent ||
      s.remoteAgentDrafts !== p.remoteAgentDrafts ||
      s.remoteAgentImages !== p.remoteAgentImages ||
      s.remoteTerminalMounts !== p.remoteTerminalMounts ||
      s.remoteMissingAttachments !== p.remoteMissingAttachments
    )
      remote?.changed(urgent)
  })
  return () => {
    unsubscribeHost()
    unsubscribeCloud()
    local.dispose()
    remote?.dispose()
  }
}
