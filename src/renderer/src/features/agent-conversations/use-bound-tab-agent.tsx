import {
  workspaceRestoreBlocked,
  getWorkspaceStateOwnerKey,
  useWorkspacePersistenceStore,
} from '../../utils/workspace-state'
import { boundConversationId } from '../../utils/conversation-workspace'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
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
import { isOrdinaryConversation, lastOrdinaryConversation } from './conversation-workspace-state'
import {
  belongsToProject,
  createProjectConversation,
  projectConversationGroups,
  rememberSelectedOrdinaryConversation,
  selectProjectConversation,
  selectedProjectConversation,
} from './project-conversations'

function kindOf(tab?: Tab) {
  if (
    tab?.type === 'promotion' &&
    tab.promotionStage === 'assets' &&
    tab.workspaceRef?.kind === 'local'
  )
    return '素材库'
  if (tab?.type === 'promotion' && tab.writing) return '稿件'
  if (
    tab?.type === 'media-production' &&
    tab.mediaProject &&
    tab.mediaProject.projectId !== 'new-video'
  )
    return '视频工程'
  return null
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
      if (binding?.phase === 'left') previous.current = null
      if (binding?.phase === 'ready' && binding.conversationId && binding.current())
        previous.current = { target: captureActiveWorkspaceTarget(), id: binding.conversationId }
    }
    remember()
    return useBoundTab.subscribe(remember)
  }, [])
  const kind = hosting ?? kindOf(tab)
  const tabId = tab?.id
  const type = tab?.type
  // A work form has no session. Saved work selects its own session asynchronously
  // in WorkTaskView when one exists. A publication can already identify it here.
  const ownsSession =
    tab?.type === 'article-publishing' &&
    !!tab.articlePublishing &&
    !!publishingTabConversation(tab.articlePublishing)
  useLayoutEffect(() => {
    if (committing || workspace.kind !== 'local') return
    const prior = previous.current
    if (!kind) previous.current = null
    const state = useAgentStore.getState()
    const selected = selectedProjectConversation(state, workspace, undefined)
    if (kind) {
      if (hosting || kind === '视频工程') {
        const ui = useUIStore.getState()
        if (ui.agentPanelMode === 'center') ui.setAgentPanelMode('right', 'user')
        ui.showAgentChat()
      }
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
  kind: 'frontend' | 'backend' | 'assets' | undefined,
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
  ref?: WorkspaceRef
  tabId: string
  id?: string
  title: string
  error?: string
  reload?: () => void
  pending?: boolean
  contextHeader?: Binding['contextHeader']
  assets?: Binding['assets']
  hosting?: Binding['hosting']
  video?: () => VideoContext | undefined
}
export function useBoundTabAgent({
  ref,
  tabId,
  id,
  title,
  error,
  reload,
  video,
  assets,
  hosting,
  contextHeader,
  pending,
}: Options) {
  const owner = useWorkspacePersistenceStore((s) => s.ownerKey)
  const active = useTabStore((s) => s.activeTabId === tabId)
  const committing = useWorkspaceStore((s) => s.committing)
  const generation = useWorkspaceStore((s) => s.generation)
  const archived = useAgentStore((s) => (id ? (s.conversations[id]?.archivedAt ?? null) : null))
  const [attempt, retry] = useState(0)
  const binding = useBoundTab()
  const interrupted = useRef(false)
  useLayoutEffect(() => {
    interrupted.current = false
  }, [tabId, active, generation, attempt])
  useLayoutEffect(() => {
    if (!active || committing || ref?.kind !== 'local') return
    const target = captureActiveWorkspaceTarget()
    if (!sameWorkspaceIdentity(target.ref, ref)) return
    let live = true

    const tab = useTabStore.getState().getActiveTab()
    const current = () => {
      const activeTab = useTabStore.getState().getActiveTab()
      return (
        live &&
        isWorkspaceTargetCurrent(target) &&
        activeTab?.id === tabId &&
        activeTab.mediaProject?.projectId === tab?.mediaProject?.projectId &&
        activeTab.mediaProject?.versionId === tab?.mediaProject?.versionId
      )
    }
    const leave = () => {
      if (!current() || interrupted.current) return
      interrupted.current = true
      useBoundTab.setState({
        phase: 'left',
        error: undefined,
        video: undefined,
        hosting: undefined,
        assets: undefined,
      })
    }
    const base = {
      tabId,
      conversationId: id,
      leave,
      workspacePath: ref.path,
      current,
      hosting,
      assets,
      contextHeader,
      retry: () => {
        if (current()) {
          if (error) reload?.()
          retry((n) => n + 1)
        }
      },
    }
    const fail = (message: string) => {
      if (current() && !interrupted.current)
        useBoundTab.setState({ ...base, phase: 'failed', error: message }, true)
    }
    const phase = interrupted.current ? 'left' : error ? 'failed' : 'checking'
    useBoundTab.setState({ ...base, phase, error: phase === 'failed' ? error : undefined }, true)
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
      if ((!chat || video || assets) && useAgentStore.getState().conversations[id]?.title !== title)
        agent.renameConversation(id, title)
      if (!current() || interrupted.current) return
      if (!selectProjectConversation(ref, undefined, id)) throw Error('未能恢复专属会话')
      useBoundTab.setState({ ...base, phase: 'ready', video, hosting }, true)
    }
    void bind().catch((e) => fail(e instanceof Error ? e.message : String(e)))
    return () => {
      live = false
      unsubscribe()
      if (useBoundTab.getState()?.current === current) useBoundTab.setState(null, true)
    }
  }, [
    active,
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
    assets,
    hosting,
    contextHeader,
    pending,
    attempt,
  ])
  return binding?.tabId === tabId ? binding : undefined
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
    if (bound?.phase === 'left') return null
    if (bound?.phase === 'failed')
      return () => (
        <div className="project-panel-empty" role="alert">
          {bound.error} <button onClick={bound.retry}>重试</button>
        </div>
      )
    const video = bound?.video?.()
    if (
      bound?.phase === 'checking' ||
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
  },
})
