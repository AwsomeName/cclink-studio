import { useCclinkStore } from '../../stores/cclink-store'
import { deviceAvailable, remoteHostPresence } from '../cclink-remote/remote-message-queue-state'
import {
  codexHostWorkspaceEntry,
  codexHostTabSession,
  useCodexHostSessionStore as host,
} from '../codexhost-workspace/codexhost-session-store'
import { remoteAgentComposerKey, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import { useCapabilities } from '../custom-capability/capability-projection'
import { promotionPage, type PromotionStage } from '../promotion/promotion-stages'
import { ordinaryRemoteFilter } from '../remote-session/project-session-bindings'
import { ProjectSessionPort, storageKey } from '../remote-session/project-session-port'
import {
  remoteSelection,
  selectRemote,
  RemoteSessionRebuildRequired,
} from '../remote-session/remote-session-command'
import {
  workspaceRestoreBlocked,
  getWorkspaceStateOwnerKey,
  useWorkspacePersistenceStore,
} from '../../utils/workspace-state'
import { boundConversationId } from '../../utils/conversation-workspace'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type WorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import { reloadSavedConversations, useAgentStore } from '../../stores/agent-store'
import { useBrowserTaskStore } from '../../stores/browser-task-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import type { Tab } from '../../types'
import { publishingTabConversation } from '../article-publishing/article-publishing-tab'
import { selectBrowserTabConversationTask } from './browser-task-binding'
import { useBoundTab, type Binding, type VideoContext } from './bound-tab-context'
import {
  isOrdinaryConversation,
  lastOrdinaryConversation,
  remoteReturnSelection,
  clearRemoteReturnSelection,
} from './conversation-workspace-state'
import {
  showBoundChat,
  belongsToProject,
  createProjectConversation,
  projectConversationGroups,
  rememberSelectedOrdinaryConversation,
  selectProjectConversation,
  selectedProjectConversation,
} from './project-conversations'

function kindOf(tab?: Tab) {
  if (
    tab?.type === 'file-preview' &&
    tab.workspaceRef?.kind === 'local' &&
    !tab.localExternal &&
    !tab.localPreviewReason &&
    !tab.localOpenError &&
    /\.kicad_(pcb|sch)$/i.test(tab.filePath ?? '')
  )
    return '电路设计'
  if (tab?.type === 'product-design') return '结构设计'
  if (tab?.type === 'production-board') return '硬件生产'
  if (tab?.type === 'editor' && tab.manuscriptId && tab.workspaceRef?.kind === 'local')
    return '写作'
  if (tab?.type === 'promotion')
    return tab.writing ? '稿件' : promotionPage(tab.promotionStage)?.name
  if (
    tab?.type === 'media-production' &&
    tab.mediaProject &&
    tab.mediaProject.projectId !== 'new-video'
  )
    return '视频工程'
  return null
}

function ordinaryRemote(ref: RemoteWorkspaceRef, selected: string | null) {
  if (!selected) return null
  const ordinary = ordinaryRemoteFilter(ref, useCclinkStore.getState().session.user?.id)
  if (ref.transport === 'codexhost') {
    const state = host.getState()
    if (ordinary(selected) && codexHostTabSession(state, ref, selected)) return selected
    return (
      codexHostWorkspaceEntry(state, ref)?.data?.sessions.find(
        (s) => !s.archivedAt && ordinary(s.id) && !state.views[s.id]?.removed,
      )?.id ?? null
    )
  }
  const rows = useCclinkStore
    .getState()
    .sessions.filter(
      (s) => s.status !== 'archived' && sessionMatchesRemoteWorkspace(s, ref) && ordinary(s.id),
    )
  return rows.find((s) => s.id === selected)?.id ?? rows[0]?.id ?? null
}

// Remember O across any number of bound tabs. Only the active workbench restores O.
export function useBoundTabNavigation(tab?: Tab, hosting?: string) {
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const committing = useWorkspaceStore((s) => s.committing)
  const generation = useWorkspaceStore((s) => s.generation)
  const previous = useRef<{
    target: ReturnType<typeof captureActiveWorkspaceTarget>
    id: string
  } | null>(null)
  useLayoutEffect(() => {
    const remember = () => {
      const binding = useBoundTab.getState()
      if (binding?.returning) return
      if (binding?.phase === 'left') previous.current = null
      if (binding?.remote && binding.current()) {
        const { ref } = binding.remote
        const slot = storageKey(ref, '')
        if (binding.phase === 'left') clearRemoteReturnSelection(slot)
        else remoteReturnSelection(slot, remoteSelection(ref))
      } else if (binding?.phase === 'ready' && binding.conversationId && binding.current())
        previous.current = { target: captureActiveWorkspaceTarget(), id: binding.conversationId }
    }
    remember()
    return useBoundTab.subscribe(remember)
  }, [])
  const kind = hosting ?? kindOf(tab)
  const tabId = workspace.kind === 'remote' ? undefined : tab?.id
  const type = workspace.kind === 'remote' ? undefined : tab?.type
  // A work form has no session. Saved work selects its own session asynchronously
  // in ProjectDocumentView when one exists. A publication can already identify it here.
  const ownsSession =
    tab?.type === 'article-publishing' &&
    !!tab.articlePublishing &&
    !!publishingTabConversation(tab.articlePublishing)
  useLayoutEffect(() => {
    if (committing || workspace.kind === 'global') return
    const prior = previous.current
    if (!kind) previous.current = null
    if (workspace.kind === 'remote') {
      if (kind) return
      const slot = storageKey(workspace, '')
      const selected = remoteReturnSelection(slot)
      if (selected === undefined) return
      const target = captureActiveWorkspaceTarget()
      const current = () =>
        isWorkspaceTargetCurrent(target) &&
        storageKey(workspace, '') === slot &&
        !kindOf(useTabStore.getState().getActiveTab()) &&
        useBoundTab.getState()?.current === current
      const cleanup = () => {
        if (useBoundTab.getState()?.current === current) useBoundTab.setState(null, true)
      }
      const finish = () => {
        clearRemoteReturnSelection(slot)
        cleanup()
      }
      const restore = async () => {
        try {
          const cc = useCclinkStore.getState()
          if (
            selected &&
            workspace.transport === 'cclink' &&
            (cc.sessionsStale ||
              !cc.activeSessionsRef ||
              !sameWorkspaceIdentity(cc.activeSessionsRef, workspace))
          )
            await cc.loadSessions(workspace, true)
          const { root, sessionRead } = useCapabilities.getState()
          if (selected && sessionRead && root && sameWorkspaceIdentity(workspace, root))
            await sessionRead
          if (!current()) return
          const id = ordinaryRemote(workspace, selected || null)
          if (
            id !== remoteSelection(workspace) ||
            (id === null && workspace.transport === 'cclink')
          )
            await selectRemote(workspace, { id, name: '' }, current, 'restore')
          if (current()) finish()
        } catch (e) {
          if (current()) useBoundTab.setState({ phase: 'failed', error: String(e) })
        }
      }
      useBoundTab.setState(
        {
          returning: true,
          tabId: tabId ?? '',
          workspacePath: workspace.path,
          remote: { ref: workspace, key: slot, title: '普通会话' },
          phase: 'checking',
          current,
          leave: finish,
          retry: () => {
            if (current()) void restore()
          },
        },
        true,
      )
      void restore()
      return cleanup
    }
    const state = useAgentStore.getState()
    const selected = selectedProjectConversation(state, workspace, undefined)
    if (kind) {
      if (
        hosting ||
        kind === '视频工程' ||
        kind === '结构设计' ||
        kind === '硬件生产' ||
        kind === '写作'
      )
        showBoundChat()
      return
    }
    if (
      !prior ||
      !isWorkspaceTargetCurrent(prior.target) ||
      selected?.id !== prior.id ||
      ownsSession
    )
      return
    if (
      type === 'browser' &&
      tabId &&
      selectBrowserTabConversationTask({
        tasks: Object.values(useBrowserTaskStore.getState().tasks),
        tabId,
        workspaceKey: workspaceRefKey(workspace),
      })
    )
      return
    const ordinary = lastOrdinaryConversation(workspace)
    const available = projectConversationGroups(
      state.conversationOrder,
      state.conversations,
      workspace,
    ).current.filter((c) => isOrdinaryConversation(workspaceRefKey(workspace), c.id))
    const next = available.find((c) => c.id === ordinary) ?? available[0]
    if (next) selectProjectConversation(workspace, undefined, next.id)
    else createProjectConversation(workspace)
  }, [workspace, generation, committing, tabId, type, kind, ownsSession, hosting])
}

export function useBoundProjectId(
  ref: WorkspaceRef,
  kind: 'frontend' | 'backend' | PromotionStage | undefined,
) {
  const [state, set] = useState<{ key: string; id?: string; error?: string }>()
  const [attempt, retry] = useState(0)
  const reload = useCallback(() => retry((n) => n + 1), [])
  const key = JSON.stringify([kind, workspaceRefKey(ref), attempt])
  useLayoutEffect(() => {
    if (!kind) return
    let live = true
    void boundConversationId(ref, kind, kind).then(
      (id) => {
        if (live) set({ key, id })
      },
      () => {
        if (live) set({ key, error: '专属会话标识生成失败' })
      },
    )
    return () => {
      live = false
    }
  }, [key, kind, ref])
  const match = state?.key === key ? state : undefined
  return {
    id: match?.id,
    error: match?.error,
    pending: !match,
    reload: match?.error ? reload : undefined,
  }
}
const restoring = new Map<string, Promise<void>>()
interface Options {
  manuscript?: string
  ref?: WorkspaceRef
  tabId: string
  folder?: string
  id?: string
  title: string
  error?: string
  reload?: () => void
  pending?: boolean
  contextHeader?: Binding['contextHeader']
  promotion?: Binding['promotion']
  hosting?: Binding['hosting']
  video?: () => VideoContext | undefined
}
export function useBoundTabAgent({
  ref,
  tabId,
  folder,
  id,
  title,
  error,
  reload,
  video,
  promotion,
  hosting,
  manuscript,
  contextHeader,
  pending,
}: Options) {
  const owner = useWorkspacePersistenceStore((s) => s.ownerKey)
  const active = useTabStore((s) => s.activeTabId === tabId)
  const committing = useWorkspaceStore((s) => s.committing)
  const generation = useWorkspaceStore((s) => s.generation)
  const remote = active && ref?.kind === 'remote' ? ref : undefined
  const scope = promotion?.stage ?? folder
  const key = remote && scope ? storageKey(remote, scope) : undefined
  const account = useCclinkStore((s) =>
    remote?.transport === 'cclink' ? s.session.user?.id : undefined,
  )
  const presence = useCclinkStore((s) =>
    remote?.transport === 'cclink'
      ? (remoteHostPresence(s, remote.endpointId) ?? 'online')
      : undefined,
  )
  const realtime = useCclinkStore((s) =>
    remote?.transport === 'cclink'
      ? s.session.loggedIn && s.session.user
        ? s.realtime.state
        : 'signed-out'
      : undefined,
  )
  const link = host((s) =>
    remote?.transport === 'codexhost'
      ? (s.links[remote.endpointId] ?? codexHostWorkspaceEntry(s, remote)?.data?.link)
      : undefined,
  )
  const archived = useAgentStore((s) => (id ? (s.conversations[id]?.archivedAt ?? null) : null))
  const [attempt, retry] = useState(0)
  const binding = useBoundTab()
  const interrupted = useRef(false)
  const archivedHere = useRef(false)
  useLayoutEffect(() => {
    interrupted.current = false
    archivedHere.current = false
  }, [tabId, active, generation, attempt, account, owner, key])
  useLayoutEffect(() => {
    if (!active || committing || !ref || ref.kind === 'global' || (remote && !scope)) return
    const target = captureActiveWorkspaceTarget()
    if (!sameWorkspaceIdentity(target.ref, ref)) return
    let live = true

    const tab = useTabStore.getState().getActiveTab()
    const current = () => {
      const activeTab = useTabStore.getState().getActiveTab()
      return (
        live &&
        isWorkspaceTargetCurrent(target) &&
        useTabStore.getState().activeTabId === tabId &&
        (!remote ||
          (!!scope &&
            storageKey(remote, scope) === key &&
            useBoundTab.getState()?.current === current)) &&
        activeTab?.mediaProject?.projectId === tab?.mediaProject?.projectId &&
        activeTab?.mediaProject?.versionId === tab?.mediaProject?.versionId
      )
    }
    const cleanup = () => {
      live = false
      if (useBoundTab.getState()?.current === current) useBoundTab.setState(null, true)
    }
    const leave = () => {
      if (!current() || interrupted.current) return
      interrupted.current = true
      useBoundTab.setState({
        phase: 'left',
        error: undefined,
        video: undefined,
        hosting: undefined,
        promotion: undefined,
      })
    }
    const base = {
      tabId,
      conversationId: remote ? undefined : id,
      remote: remote && key ? { ref: remote, key, title } : undefined,
      leave,
      workspacePath: ref.path,
      current,
      hosting,
      promotion,
      contextHeader,
      manuscript,
      retry: () => {
        if (current()) {
          if (error) reload?.()
          if (remote?.transport === 'codexhost' && link && link !== 'online')
            void window.cclinkStudio.computeSlots
              ?.refresh({ nodeId: 'codexhost:' + remote.endpointId })
              .catch(() => {})
          if (remote?.transport === 'cclink' && realtime !== 'signed-out') {
            if (realtime !== 'online') void useCclinkStore.getState().connectRealtime()
            else if (presence !== 'online') void useCclinkStore.getState().refreshServers()
          }
          retry((n) => n + 1)
        }
      },
    }
    const fail = (message: string) => {
      if (current() && !interrupted.current)
        useBoundTab.setState({ ...base, phase: 'failed', error: message }, true)
    }
    if (archivedHere.current) {
      useBoundTab.setState({ ...base, phase: 'failed', error: '专属会话已归档，请重试' }, true)
      return cleanup
    }
    const phase = interrupted.current ? 'left' : error ? 'failed' : 'checking'
    useBoundTab.setState({ ...base, phase, error: phase === 'failed' ? error : undefined }, true)
    if (remote && key && scope) {
      const online = () => {
        if (remote.transport === 'cclink') {
          const state = useCclinkStore.getState()
          return !!state.session.user && state.session.loggedIn && deviceAvailable(state, remote)
        }
        const state = host.getState()
        return (
          (state.links[remote.endpointId] ?? codexHostWorkspaceEntry(state, remote)?.data?.link) ===
          'online'
        )
      }
      let disconnected = false
      const valid = () => !disconnected && current() && !interrupted.current && online()
      const bind = async () => {
        if (phase !== 'checking' || pending) return
        if (remote.transport === 'codexhost') {
          if (!link) await host.getState().loadWorkspace(remote, true)
          if (!current() || interrupted.current) return
          const state = host.getState()
          const entry = codexHostWorkspaceEntry(state, remote)
          if (!online()) {
            if (['connecting', 'checking', 'reconnecting'].includes(link ?? '')) return
            throw Error(entry?.error || 'CodexHost 未在线，请检查主机连接')
          }
        } else {
          if (realtime === 'connecting') return
          if (realtime !== 'online' || (presence && presence !== 'online'))
            throw Error(
              realtime === 'signed-out' ? '请先登录 CCLink' : 'CCLink 远程设备未在线，请检查连接',
            )
        }
        if (!valid()) return
        const mapped = localStorage.getItem(key)
        try {
          const result = await ProjectSessionPort.bind(remote, scope, valid)
          if (result === undefined || !valid()) return
          if (
            (localStorage.getItem(key) ?? '') !== result ||
            (remoteSelection(remote) ?? '') !== result
          )
            throw Error('专属会话已变更，请重试')
          useBoundTab.setState({ ...base, conversationId: result, phase: 'ready' }, true)
          // A completion can arrive in the read that verified this binding.
          if (result && valid()) {
            if (remote.transport === 'codexhost') void host.getState().advance(result)
            else
              void useCclinkStore
                .getState()
                .dispatchRemoteMessage(remoteAgentComposerKey(remote, result))
          }
        } catch (e) {
          if (!valid()) return
          const deleted = mapped && localStorage.getItem(key) === 'deleted:' + mapped
          if (!(e instanceof RemoteSessionRebuildRequired) && !deleted) throw e
          useBoundTab.setState(
            {
              ...base,
              phase: 'failed',
              error: e instanceof RemoteSessionRebuildRequired ? e.message : '原专属会话已删除',
              rebuild: () => {
                const stored = localStorage.getItem(key)
                if (!valid() || (stored !== mapped && stored !== 'deleted:' + mapped)) return
                localStorage.removeItem(key)
                base.retry()
              },
            },
            true,
          )
        }
      }
      // A disconnect followed by a reconnect can be batched into one React render.
      const store = remote.transport === 'codexhost' ? host : useCclinkStore
      const unsubscribe = store.subscribe(() => {
        if (!current() || interrupted.current || disconnected) return
        if (!archivedHere.current && (link === 'online' || realtime === 'online') && !online()) {
          disconnected = true
          useBoundTab.setState({ phase: 'checking' })
          retry((n) => n + 1)
          return
        }
        const bound = useBoundTab.getState()
        // A sessions push may precede the deletion receipt. Only the receipt or
        // a confirmed missing thread can change a retry into an offer to rebuild.
        if (
          bound?.phase === 'failed' &&
          !bound.rebuild &&
          localStorage.getItem(key)?.startsWith('deleted:')
        ) {
          retry((n) => n + 1)
          return
        }
        if (bound?.phase !== 'ready' || !bound.conversationId) return
        const id = bound.conversationId
        const missing =
          remote.transport === 'codexhost'
            ? !codexHostTabSession(host.getState(), remote, id) ||
              host.getState().views[id]?.session.archivedAt
            : !useCclinkStore
                .getState()
                .sessions.some(
                  (s) =>
                    s.id === id &&
                    s.status !== 'archived' &&
                    sessionMatchesRemoteWorkspace(s, remote),
                )
        if (missing) {
          if (localStorage.getItem(key) === 'deleted:' + id) {
            useBoundTab.setState({ phase: 'checking' })
            retry((n) => n + 1)
          } else {
            archivedHere.current =
              remote.transport === 'codexhost'
                ? !!(
                    host.getState().views[id]?.session.archivedAt ||
                    codexHostWorkspaceEntry(host.getState(), remote)?.data?.sessions.find(
                      (s) => s.id === id,
                    )?.archivedAt
                  )
                : useCclinkStore
                    .getState()
                    .sessions.some((s) => s.id === id && s.status === 'archived')
            fail('专属会话已归档或暂不可用，请重试')
          }
        }
      })
      void bind().catch((e) => {
        if (!disconnected) fail(e instanceof Error ? e.message : String(e))
      })
      return () => {
        unsubscribe()
        cleanup()
      }
    }
    if (ref.kind !== 'local') return cleanup
    const unsubscribe = useAgentStore.subscribe((state, old) => {
      if (
        state.activeConversationId !== old.activeConversationId &&
        state.activeConversationId !== id
      )
        leave()
    })
    const bind = async () => {
      if (!id || pending || phase !== 'checking') return
      if (workspaceRestoreBlocked(workspaceRefKey(ref), getWorkspaceStateOwnerKey()))
        throw Error('原工作台会话未恢复，请重新打开项目')
      if (attempt && useAgentStore.getState().unavailableConversationIds?.has(id)) {
        const valid = () => current() && !interrupted.current
        await reloadSavedConversations(ref.path, [id], undefined, valid)
        if (!valid()) return
      }
      const agent = useAgentStore.getState()
      const chat = agent.conversations[id]
      rememberSelectedOrdinaryConversation(ref)
      if (agent.unavailableConversationIds?.has(id))
        throw Error('专属会话历史未完整恢复，请检查会话文件')
      if (
        chat &&
        (!belongsToProject(chat, ref, undefined) ||
          chat.id !== id ||
          chat.managedBy === 'bot' ||
          !Array.isArray(chat.messages))
      )
        throw Error('专属会话损坏或属于其他工作空间')
      if (!chat)
        createProjectConversation(ref, undefined, undefined, undefined, { id, activate: false })
      else if (chat.archivedAt) {
        const key = JSON.stringify([owner, generation, id])
        let pending = restoring.get(key)
        if (!pending) {
          pending = agent
            .restoreArchivedConversation(id, {
              archivedAt: chat.archivedAt,
              updatedAt: chat.updatedAt,
              activate: false,
            })
            .finally(() => restoring.delete(key))
          restoring.set(key, pending)
        }
        await pending
      }
      if (!current() || interrupted.current) return
      if (
        (!chat || video || promotion || manuscript) &&
        useAgentStore.getState().conversations[id]?.title !== title
      )
        agent.renameConversation(id, title)
      if (!current() || interrupted.current) return
      if (!selectProjectConversation(ref, undefined, id)) throw Error('未能恢复专属会话')
      useBoundTab.setState({ ...base, phase: 'ready', video, hosting }, true)
    }
    void bind().catch((e) => fail(e instanceof Error ? e.message : String(e)))
    return () => {
      unsubscribe()
      cleanup()
    }
  }, [
    active,
    remote,
    scope,
    key,
    account,
    link,
    realtime,
    presence,
    committing,
    generation,
    owner,
    ref,
    tabId,
    id,
    title,
    archived,
    error,
    reload,
    video,
    promotion,
    hosting,
    contextHeader,
    manuscript,
    pending,
    attempt,
  ])
  return binding?.tabId === tabId ? binding : undefined
}

export function RemoteBoundPanel({
  children,
  sessionId,
}: {
  children: React.ReactElement
  sessionId: string | null
}) {
  const binding = useBoundTab()
  const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
  if (binding?.returning && binding.current())
    return claimBoundPanel('普通会话', binding, sessionId ?? '')?.(children) ?? children
  const kind = kindOf(tab)
  if (!kind || tab?.type !== 'promotion') return children
  const bound =
    binding?.remote && binding.tabId === tab?.id && binding.current() ? binding : undefined
  return claimBoundPanel(kind, bound, sessionId ?? '')?.(children) ?? children
}

function claimBoundPanel(
  kind: string,
  bound: Binding | null | undefined,
  selected: string | null,
): ((standard: React.ReactElement) => React.ReactElement) | null {
  if (bound?.phase === 'left') return null
  if (bound?.phase === 'failed')
    return () => (
      <div className="project-panel-empty" role="alert">
        {bound.error} <button onClick={bound.retry}>重试</button>
        {bound.rebuild && <button onClick={bound.rebuild}>重新建立专属会话</button>}
      </div>
    )
  const video = bound?.video?.()
  if (
    !bound ||
    bound.phase === 'checking' ||
    bound?.conversationId !== selected ||
    (kind === '视频工程' && !video)
  )
    return () => <p className="project-panel-empty">正在核对{kind}专属会话…</p>
  const Header = bound?.contextHeader
  if (Header)
    return (standard) => (
      <div className="bound-video-agent">
        <Header />
        {standard}
      </div>
    )
  if (bound.manuscript)
    return (standard) => (
      <div className="bound-video-agent">
        <div className="bound-video-title" title={bound.manuscript}>
          {kind}专属会话 · {bound.manuscript?.split('/').pop()}
        </div>
        {standard}
      </div>
    )
  if (!video) return null
  return (standard) => (
    <div className="bound-video-agent">
      <div className="bound-video-title">
        视频工程专属会话 · {video.title}
        <span>
          {video.versionLabel} · {video.aspectRatio}
        </span>
      </div>
      {standard}
    </div>
  )
}

registerAgentPanelSurface({
  id: 'bound-tab',
  useClaim() {
    const tab = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId))
    const center = useUIStore((s) => s.agentPanelMode === 'center')
    const binding = useBoundTab()
    const selected = useAgentStore((s) => s.activeConversationId)
    const kind = binding?.tabId === tab?.id && binding?.hosting ? '托管' : kindOf(tab)
    if (center || !kind || !tab) return null
    const bound = binding?.tabId === tab.id && binding.current() ? binding : null
    return claimBoundPanel(kind, bound, selected)
  },
})
