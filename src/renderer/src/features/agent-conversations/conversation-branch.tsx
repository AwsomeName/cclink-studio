import { composerHandleOf } from '../agent-composer/composer-handle'
import { useShallow } from 'zustand/react/shallow'
import { branchTitle } from '@shared/conversation-branch'
import { createContext, useContext, useCallback, useState, useLayoutEffect, useId } from 'react'
import { useTabStore } from '../../stores/tab-store'
import { readHistoryImages } from './handoff-images'
import { ordinaryAgentChat } from '@shared/agent-handoff'
import { sameWorkspaceIdentity } from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useAgentStore, persistConversationWorkspaceByKey } from '../../stores/agent-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { conversationBusyStatus, type AgentConversationState } from './conversation-state'
import { selectProjectConversation, belongsToProject } from './project-conversations'
import { openConversationInWorkbench } from './conversation-workbench'
import { jumpInConversation } from './use-conversation-scroll'
import { revealTimelineMessage } from './use-progressive-timeline'
import {
  branchActions,
  CheckBranchList,
  NonRetryableBranchError,
  useBranchFeedback,
  type BranchBlock,
  type Surface,
} from './branch-actions'
import { createStore, useStore } from 'zustand'
import './conversation-branch.css'

const store = () => useAgentStore.getState()

// The timeline and branch points are immutable store snapshots. Index each
// once so a composer edit never scans the transcript once per historical row.
type Points = NonNullable<AgentConversationState['branchPoints']>
const pointIndex = new WeakMap<Points, Map<string, Points[number]>>()
const replyIndex = new WeakMap<AgentConversationState['messages'], Map<string, number>>()
function localPoint(c: AgentConversationState, id: string) {
  const { messages, branchPoints } = c
  if (!branchPoints || id === 'welcome') return
  let points = pointIndex.get(branchPoints)
  if (!points) {
    points = new Map(branchPoints.map((p) => [p.messageId, p]))
    pointIndex.set(branchPoints, points)
  }
  const point = points.get(id)
  if (!point?.runId) return
  let replies = replyIndex.get(messages)
  if (!replies) {
    replies = new Map()
    for (const [index, message] of messages.entries())
      replies.set(
        message.id,
        replies.has(message.id) || message.role !== 'assistant' || message.isStreaming ? -1 : index,
      )
    replyIndex.set(messages, replies)
  }
  const index = replies.get(id)
  if (index !== undefined && index >= 0) return { index, point }
}

function localBlock(id: string, messageId: string): BranchBlock | undefined {
  const { conversations, pendingConfirmations } = store()
  const c = conversations[id]
  if (!c || c.runtime.location !== 'local' || c.runtime.workspaceRef?.kind !== 'local')
    return 'unavailable'
  if (c.archivedAt) return 'archived'
  if (!ordinaryAgentChat(id) || c.remoteReview || c.supervisorRef) return 'protected'
  const busy = conversationBusyStatus(c, pendingConfirmations)
  if (busy === '待确认') return 'waiting'
  if (c.handoff?.switching || c.handoff?.pending) return 'handoff'
  if (busy) return 'running'
  if (c.queuedMessages?.length || c.queuedMessageDispatchId) return 'queued'
  if (c.runtimeBinding?.kind === 'acp') return 'unsupported'
  if (!['codex', 'claude-local', 'claude-code'].includes(c.runtimeBinding?.kind ?? ''))
    return 'unavailable'
  if (!c.sessionId || !c.sessionCompatibilityFingerprint || !localPoint(c, messageId))
    return 'missing'
}

function navigate(id: string, surface: Surface, messageId?: string) {
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  const target = store().conversations[id]
  if (
    !target ||
    !belongsToProject(target, ref) ||
    !ordinaryAgentChat(id) ||
    target.archivedAt ||
    !(surface === 'center'
      ? openConversationInWorkbench(id)
      : selectProjectConversation(ref, target.hubSource ?? undefined, id))
  ) {
    useToastStore.getState().show('会话已归档或不在当前项目中', 'warning')
    return
  }
  revealBranchMessage(id, surface, messageId)
}

export function revealBranchMessage(id: string, surface: Surface, messageId?: string) {
  // The timeline restores its saved scroll position on mount. Reveal the
  // requested reply after that layout, in the originating surface only.
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (messageId) revealTimelineMessage(surface, id, messageId)
      const row = Array.from(
        document.querySelectorAll<HTMLElement>('.agent-panel-' + surface + ' [data-branch-chat]'),
      ).find(
        (el) =>
          el.dataset.branchChat === id &&
          (!messageId || el.dataset.branchMessage === messageId) &&
          el.getClientRects().length,
      )
      if (!row) return
      if (!messageId) {
        composerHandleOf(
          row.closest('.agent-panel')?.querySelector('.agent-input') ?? null,
        )?.focus()
        return
      }
      jumpInConversation(row, () => row.scrollIntoView({ block: 'center' }))
      row.focus({ preventScroll: true })
      row.animate?.(
        [
          { backgroundColor: 'color-mix(in srgb, var(--text-accent) 24%, transparent)' },
          { backgroundColor: 'transparent' },
        ],
        2200,
      )
    }),
  )
}

async function executeLocalBranch(id: string, messageId: string, surface: Surface) {
  const c = store().conversations[id]
  const ref = c?.runtime.workspaceRef
  if (
    !c ||
    !c.sessionId ||
    !c.sessionCompatibilityFingerprint ||
    ref?.kind !== 'local' ||
    !sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef)
  )
    throw Error('该回复暂不支持精确分支')
  const target = localPoint(c, messageId)
  if (!target) throw Error('已找不到唯一的原回复')
  const { index, point } = target
  const workspace = captureActiveWorkspaceTarget()
  const activeTab = useTabStore.getState().activeTabId
  let draft: string | undefined
  try {
    const result = await window.cclinkStudio.agent
      .branchConversation(id, {
        workspaceRef: ref,
        runId: point.runId,
        sessionId: c.sessionId,
        fingerprint: c.sessionCompatibilityFingerprint,
      })
      .catch(() => {
        throw new CheckBranchList('未收到本地分支结果。', 'verifyLocal')
      })
    if (!result.success) {
      if (result.retryable === false) throw new NonRetryableBranchError(result.error)
      throw Error(result.error)
    }
    draft = result.conversationId
    const messages = structuredClone(c.messages.slice(0, index + 1))
    // Historical images are scoped to the owning conversation. Reuse only
    // verified Studio assets and never attach them as a new outgoing draft.
    const copied = new Set<string>()
    let missingImage = false
    for (const m of messages)
      for (const image of m.resources ?? []) {
        const asset = image.ref.imageAssetId
        if (image.kind !== 'image' || !asset || copied.has(asset)) continue
        if (!isWorkspaceTargetCurrent(workspace)) throw Error('项目已切换')
        try {
          const saved = await window.cclinkStudio.agent.saveMessageImages(
            result.conversationId,
            await readHistoryImages(id, [image]),
          )
          if (!saved.success || saved.assets[0]?.assetId !== asset) throw Error()
          copied.add(asset)
        } catch {
          missingImage = true
        }
      }
    const live = store().conversations[id]
    if (
      !isWorkspaceTargetCurrent(workspace) ||
      !live ||
      live.sessionId !== c.sessionId ||
      live.messages[index]?.id !== messageId ||
      live.archivedAt ||
      store().conversations[result.conversationId] ||
      result.sessionId === c.sessionId
    )
      throw Error('原会话已变化，请重新选择回复')
    const count = Object.values(store().conversations).filter(
      (child) => child.branch?.sourceId === id && child.branch.messageId === messageId,
    ).length
    const title = branchTitle(c.title, count + 1)
    const child = store().createConversation({
      id: result.conversationId,
      activate: false,
      runtime: { ...c.runtime },
      hubSource: c.hubSource ?? undefined,
      runtimeBinding: c.runtimeBinding,
      ...(c.modelOverride !== undefined ? { modelOverride: c.modelOverride } : {}),
      mountedSkills: structuredClone(c.mountedSkills),
      branchSeed: {
        title,
        messages,
        scope: structuredClone(c.scope),
        configuration: structuredClone(c.configuration),
        sessionId: result.sessionId,
        sessionCompatibilityFingerprint: c.sessionCompatibilityFingerprint,
        branch: { sourceId: id, messageId, initialTitle: title },
        branchPoints: c.branchPoints?.slice(0, c.branchPoints.indexOf(point) + 1),
      },
    })
    await persistConversationWorkspaceByKey(ref.path)
    draft = undefined
    if (
      surface === 'center'
        ? useTabStore.getState().activeTabId === activeTab
        : store().activeConversationId === id
    )
      navigate(child, surface)
    if (missingImage) useToastStore.getState().show('分支已创建，部分历史图片无法预览', 'warning')
  } catch (error) {
    if (draft) {
      const live = store().conversations[draft]
      if (
        !live ||
        (live.branch?.sourceId === id &&
          !conversationBusyStatus(live, store().pendingConfirmations))
      ) {
        if (live) store().closeConversation(draft)
        await window.cclinkStudio.agent.closeConversation(draft)
      }
    }
    throw error
  }
}

export function BranchIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <circle cx="4" cy="3" r="1.7" />
      <circle cx="12" cy="4" r="1.7" />
      <circle cx="4" cy="13" r="1.7" />
      <path d="M4 5v6m8-5c0 4-8 1-8 5" />
    </svg>
  )
}

export interface BranchTarget {
  id: string
  title: string
  draft?: boolean
}
export interface BranchRow {
  origin?: { title?: string; open: () => void }
  boundary?: boolean
  children?: BranchTarget[]
  open: (id: string) => void
}
export interface ConversationBranches extends ReturnType<typeof branchActions> {
  row: (id: string, messageId: string, surface: Surface) => BranchRow | undefined
}

function projectionStore(adapter?: ConversationBranches) {
  return createStore(() => ({ adapter }))
}
const BranchContext = createContext(projectionStore())
export function BranchProvider({
  adapter,
  children,
}: {
  adapter?: ConversationBranches
  children: React.ReactNode
}) {
  const [projection] = useState(() => projectionStore(adapter))
  useLayoutEffect(() => {
    projection.setState({ adapter })
  }, [projection, adapter])
  return <BranchContext.Provider value={projection}>{children}</BranchContext.Provider>
}

export const remoteBranches: ConversationBranches = {
  ...branchActions(
    (id) => 'cclink:' + id,
    () => 'remote',
    async () => {
      throw Error('暂不支持分支')
    },
  ),
  row: () => undefined,
}

export const localBranches: ConversationBranches = {
  ...branchActions(
    (id) => JSON.stringify(['local', store().conversations[id]?.runtime.workspaceRef, id]),
    localBlock,
    executeLocalBranch,
  ),
  row(id, messageId, surface) {
    const chats = store().conversations
    const c = chats[id]
    if (!c) return
    const branch = c.branch
    const parent = branch && chats[branch.sourceId]
    const ref = c.runtime.workspaceRef
    const source =
      branch &&
      c.messages.find((m) => m.id !== 'welcome')?.id === messageId &&
      ref &&
      parent &&
      !parent.archivedAt &&
      belongsToProject(parent, ref, c.hubSource) &&
      ordinaryAgentChat(parent.id) &&
      parent.messages.some((m) => m.id === branch.messageId)
        ? parent.title
        : undefined
    const ids = childIndex(chats).get(id)?.get(messageId) ?? empty
    return {
      origin:
        branch && c.messages.find((m) => m.id !== 'welcome')?.id === messageId
          ? { title: source, open: () => navigate(branch.sourceId, surface, branch.messageId) }
          : undefined,
      boundary: branch?.messageId === messageId,
      children: ids.map((key) => ({
        id: key,
        title: chats[key]!.title,
        draft: !!chats[key]!.input.trim(),
      })),
      open: (key) => navigate(key, surface),
    }
  },
}

export const createBranch = localBranches.create

// Projected messages must never fall back to a local action, even on ID collisions.
export function usePanelBranches() {
  const projection = useContext(BranchContext)
  return useCallback(
    (detached?: boolean) => (detached ? projection.getState().adapter : localBranches),
    [projection],
  )
}

export function useBranchRow(
  enabled: boolean,
  detached: boolean,
  id: string,
  messageId: string,
  surface: Surface,
) {
  const projection = useContext(BranchContext)
  const resolve = usePanelBranches()
  // Ignore new adapter/closure identities on each streamed token. Only subscribe
  // to the facts that change this row. Actions resolve the latest adapter below.
  useStore(
    projection,
    useShallow(({ adapter }) => {
      if (!enabled || !detached || !adapter) return
      const row = adapter.row(id, messageId, surface)
      const result = adapter.availability(id, messageId)
      return [
        adapter.scope(id),
        result.ok || result.code,
        !!row,
        !!row?.origin,
        row?.origin?.title,
        row?.boundary,
        ...(row?.children?.flatMap((child) => [child.id, child.title, child.draft]) ?? []),
      ]
    }),
  )
  const adapter = enabled ? resolve(detached) : undefined
  useAgentStore(
    useShallow((s) => {
      if (adapter !== localBranches) return
      const c = s.conversations[id]
      const branch = c?.branch
      const parent =
        branch && c.messages.find((m) => m.id !== 'welcome')?.id === messageId
          ? s.conversations[branch.sourceId]
          : undefined
      const ids = childIndex(s.conversations).get(id)?.get(messageId) ?? empty
      return [
        localBlock(id, messageId),
        branch,
        parent?.title,
        parent?.archivedAt,
        parent?.messages,
        parent?.hubSource,
        parent?.runtime.workspaceRef,
        ...ids.flatMap((key) => [
          key,
          s.conversations[key]?.title,
          !!s.conversations[key]?.input.trim(),
        ]),
      ]
    }),
  )
  const scope = adapter?.scope(id)
  const feedback = useBranchFeedback((state) => (scope ? state.get(scope) : undefined))
  const availability = adapter?.availability(id, messageId)
  const row = adapter?.row(id, messageId, surface)
  const live = () => resolve(detached)
  const liveRow = () => live()?.row(id, messageId, surface)
  return {
    row:
      row && detached
        ? {
            ...row,
            origin: row.origin && { ...row.origin, open: () => liveRow()?.origin?.open() },
            open: (key: string) => liveRow()?.open(key),
          }
        : row,
    branch:
      availability && adapter
        ? {
            availability,
            feedback: feedback?.messageId === messageId ? feedback : undefined,
            create: () =>
              void live()
                ?.create(id, messageId, surface)
                .catch(() => {
                  /* reported inline */
                }),
            dismiss: () => adapter.dismiss(id, feedback),
            refresh: adapter.refresh
              ? async () => {
                  await live()?.refresh?.()
                }
              : undefined,
          }
        : undefined,
  }
}

type BranchControl = NonNullable<ReturnType<typeof useBranchRow>['branch']>
export function BranchButton({ branch }: { branch: BranchControl }) {
  const { availability, feedback } = branch
  const description = useId()
  return (
    <>
      <button
        type="button"
        className="message-branch"
        aria-label="从这里新建分支"
        aria-describedby={description}
        aria-disabled={!availability.ok}
        aria-busy={feedback?.pending}
        onClick={availability.ok ? branch.create : undefined}
      >
        {feedback?.pending ? <span className="branch-spinner" /> : <BranchIcon />}
      </button>
      <span role="tooltip" id={description} className="branch-tip">
        {availability.ok ? (
          <>
            从这里新建分支<small>原会话不受影响，项目文件仍共享</small>
          </>
        ) : (
          availability.reason
        )}
      </span>
    </>
  )
}

export function BranchFeedback({ branch }: { branch: BranchControl }) {
  const { feedback, availability, refresh, dismiss } = branch
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')
  if (!feedback) return null
  if (feedback.pending)
    return (
      <span className="branch-progress" role="status">
        正在创建分支… 原会话不受影响
      </span>
    )
  return (
    <div role="alert" className="branch-failure">
      <span>{feedback.error}</span>
      {refreshError && <span>{refreshError}</span>}
      {feedback.retryable && availability.ok && (
        <button type="button" onClick={branch.create}>
          重试
        </button>
      )}
      {refresh && (
        <button
          type="button"
          disabled={refreshing}
          onClick={async () => {
            setRefreshing(true)
            try {
              await refresh()
              dismiss()
            } catch (error) {
              setRefreshError(error instanceof Error ? error.message : '刷新失败，请检查连接')
            } finally {
              setRefreshing(false)
            }
          }}
        >
          刷新会话
        </button>
      )}
      <button type="button" onClick={dismiss}>
        关闭
      </button>
    </div>
  )
}

export function BranchOrigin({ origin }: { origin: NonNullable<BranchRow['origin']> }) {
  const source = origin.title
  return (
    <div className="branch-origin">
      <button
        type="button"
        disabled={!source}
        title={source ? '返回原回复' : '原会话已归档或原回复已移除'}
        onClick={origin.open}
      >
        <BranchIcon />
        <span>{source ? '分支自 · ' + source : '原回复不可用'}</span> ↩
      </button>
      <small>原会话不受影响 · 项目文件仍共享</small>
    </div>
  )
}

const empty: string[] = []
type Chats = Record<string, AgentConversationState>
type Index = Map<string, Map<string, string[]>>
const indexes = new WeakMap<Chats, Index>()
// Derive navigation once per immutable collection, not once per visible message.
function childIndex(chats: Chats) {
  const previous = indexes.get(chats)
  if (previous) return previous
  const index: Index = new Map()
  for (const child of Object.values(chats)) {
    if (!child.branch || child.archivedAt || !ordinaryAgentChat(child.id)) continue
    const { sourceId, messageId } = child.branch
    const ref = chats[sourceId]?.runtime.workspaceRef
    if (!ref || ref.kind !== 'local' || !belongsToProject(child, ref, chats[sourceId].hubSource))
      continue
    let messages = index.get(sourceId)
    if (!messages) {
      messages = new Map()
      index.set(sourceId, messages)
    }
    const ids = messages.get(messageId) ?? []
    ids.push(child.id)
    messages.set(messageId, ids)
  }
  indexes.set(chats, index)
  return index
}

export function BranchLinks({ row }: { row: BranchRow }) {
  const [open, setOpen] = useState(false)
  const { boundary, children: ids = [] } = row
  if (!boundary && !ids.length) return null
  return (
    <div className="branch-links">
      {!!ids.length && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            <BranchIcon />
            {ids.length} 个分支 {open ? '⌃' : '⌄'}
          </button>
          {open && (
            <div className="branch-list">
              {ids.map((child) => (
                <button key={child.id} type="button" onClick={() => row.open(child.id)}>
                  <BranchIcon />
                  <span>{child.title.replace(/^⑂ /, '')}</span>
                  {child.draft && <small>草稿</small>} →
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {boundary && (
        <div className="branch-boundary">
          <BranchIcon />
          从这里开始新分支
        </div>
      )}
    </div>
  )
}
