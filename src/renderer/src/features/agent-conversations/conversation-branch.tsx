import { useShallow } from 'zustand/react/shallow'
import { branchTitle } from '@shared/conversation-branch'
import { createContext, useContext, useCallback, useState } from 'react'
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
import './conversation-branch.css'

type Surface = 'center' | 'side'
const pending = new Set<string>()
const store = () => useAgentStore.getState()

type Points = NonNullable<AgentConversationState['branchPoints']>
const messageIds = new WeakMap<Points, Set<string>>()
function hasPoint(points: Points | undefined, id: string) {
  if (!points) return false
  let keys = messageIds.get(points)
  if (!keys) {
    keys = new Set(points.map((p) => p.messageId))
    messageIds.set(points, keys)
  }
  return keys.has(id)
}

export function canBranchHere(c: AgentConversationState | undefined, messageId: string) {
  return (
    !!c &&
    ordinaryAgentChat(c.id) &&
    !c.archivedAt &&
    c.runtime.location === 'local' &&
    c.runtime.workspaceRef?.kind === 'local' &&
    !c.handoff?.switching &&
    !c.remoteReview &&
    ['codex', 'claude-local', 'claude-code'].includes(c.runtimeBinding?.kind ?? '') &&
    !!c.sessionId &&
    !!c.sessionCompatibilityFingerprint &&
    hasPoint(c.branchPoints, messageId)
  )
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
        row.closest('.agent-panel')?.querySelector<HTMLTextAreaElement>('.agent-input')?.focus()
        return
      }
      row.scrollIntoView({ block: 'center' })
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

export async function createBranch(id: string, messageId: string, surface: Surface) {
  const c = store().conversations[id]
  const ref = c?.runtime.workspaceRef
  if (
    !canBranchHere(c, messageId) ||
    !c.sessionId ||
    !c.sessionCompatibilityFingerprint ||
    ref?.kind !== 'local' ||
    !sameWorkspaceIdentity(ref, useWorkspaceStore.getState().activeWorkspaceRef)
  )
    throw Error('该回复暂不支持精确分支')
  if (pending.has(id)) return
  if (
    conversationBusyStatus(c, store().pendingConfirmations) ||
    c.queuedMessages?.length ||
    c.queuedMessageDispatchId
  )
    throw Error('请等待任务、审批和待发送消息处理完毕')
  const index = c.messages.findIndex((m) => m.id === messageId)
  const point = c.branchPoints?.find((p) => p.messageId === messageId)
  const message = c.messages[index]
  if (
    !point ||
    message?.role !== 'assistant' ||
    message.isStreaming ||
    c.messages.some((m, i) => i !== index && m.id === messageId)
  )
    throw Error('已找不到唯一的原回复')
  const workspace = captureActiveWorkspaceTarget()
  const activeTab = useTabStore.getState().activeTabId
  let draft: string | undefined
  pending.add(id)
  try {
    const result = await window.cclinkStudio.agent.branchConversation(id, {
      workspaceRef: ref,
      runId: point.runId,
      sessionId: c.sessionId,
      fingerprint: c.sessionCompatibilityFingerprint,
    })
    if (!result.success) throw Error(result.error)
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
  } finally {
    pending.delete(id)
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
export interface ConversationBranches {
  canCreate: (id: string, messageId: string) => boolean
  create: (id: string, messageId: string, surface: Surface) => Promise<void>
  row: (id: string, messageId: string, surface: Surface) => BranchRow | undefined
}

export const BranchContext = createContext<ConversationBranches | undefined>(undefined)
const localBranches: ConversationBranches = {
  canCreate: (id, messageId) => canBranchHere(store().conversations[id], messageId),
  create: createBranch,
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

// Projected messages must never fall back to a local action, including when
// two clients happen to use the same conversation ID.
export function usePanelBranches() {
  const projection = useContext(BranchContext)
  return useCallback((detached?: boolean) => (detached ? projection : localBranches), [projection])
}

export function useBranchRow(
  enabled: boolean,
  detached: boolean,
  id: string,
  messageId: string,
  surface: Surface,
) {
  const resolve = usePanelBranches()
  const adapter = enabled ? resolve(detached) : undefined
  // Subscribe only to the relevant local collection. Projected facts arrive with the panel.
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
        canBranchHere(c, messageId),
        branch,
        parent,
        ...ids.map((key) => s.conversations[key]),
      ]
    }),
  )
  return {
    row: adapter?.row(id, messageId, surface),
    branchable: !!adapter?.canCreate(id, messageId),
  }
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
      <small>项目文件仍共享</small>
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
