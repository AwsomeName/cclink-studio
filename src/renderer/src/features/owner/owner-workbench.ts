import { newProjectAffair } from '../work-task/work-task-actions'
import { useAppPageStore } from '../../stores/app-page-store'
import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useAgentStore } from '../../stores/agent-store'
import { affairReference, selectDeskDraft } from './use-desk-draft'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { ownerDeskConversation, parseOwnerConversation } from '@shared/owner/profile'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import type { Affair } from './affair'
import { focusConversationComposer } from '../markdown/markdown-navigation'
import { editPastedTextBody } from '../agent-conversations/pasted-text'
import { projectConversationGroups } from '../agent-conversations/local-session-sidebar'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { rememberWorkspaceActiveConversation } from '../agent-conversations/conversation-workspace-state'
import {
  revealChatLayout,
  selectedProjectConversation,
} from '../agent-conversations/project-conversations'

export type OwnerHomeView = 'list' | 'new' | 'settings' | 'new-owner'

/** Short title for Tabs and labels: the first clause of a title copied from the goal. */
export function affairTitle(a: Pick<Affair, 'title' | 'goal'>): string {
  return a.title === a.goal.slice(0, 60) ? a.title.split(/[，。；！？]/u)[0] || a.title : a.title
}

export function openOwnerHome(view: OwnerHomeView, newLevel?: BotPage['newLevel']): void {
  if (view === 'settings') {
    useAppPageStore.getState().openSettings('owner-defaults')
    return
  }
  useTabStore.getState().openTab({
    type: 'owner',
    title: view === 'new' ? '新建事务' : view === 'new-owner' ? '新建 Bot' : '我的事务',
    icon: '◈',
    ownerAffair: view === 'new-owner' ? { home: view, newLevel } : { home: view },
  })
}

/** The active affair tab coordinates the three panes, including tab-bar navigation. */
export function openOwnerAffair(affairId: string): void {
  const a = useOwners.getState().items.find((item) => item.id === affairId)
  const { tabs, activeTabId } = useTabStore.getState()
  const reselect = tabs.find((tab) => tab.id === activeTabId)?.ownerAffair?.affairId === affairId
  useTabStore.getState().openTab({
    type: 'owner',
    title: a ? affairTitle(a) : '交办',
    icon: '◈',
    ownerAffair: { affairId },
  })
  if (reselect && a?.ownerId) void followAffairDesk(affairId, a.ownerId)
}

export function fillAffairTabTitles(items: Pick<Affair, 'id' | 'title' | 'goal'>[]): void {
  const { tabs, updateTabTitle } = useTabStore.getState()
  for (const tab of tabs) {
    const affairId = tab.ownerAffair?.affairId
    if (!affairId || tab.title !== '交办') continue
    const affair = items.find((a) => a.id === affairId)
    const title = affair && affairTitle(affair)
    if (title && title !== tab.title) updateTabTitle(tab.id, title)
  }
}

/** Promote the draft in place, or open the saved affair if its draft was closed. */
export function finishNewAffair(draftTabId: string, affairId: string): void {
  const a = useOwners.getState().items.find((item) => item.id === affairId)
  const title = a ? affairTitle(a) : '交办'
  if (!useTabStore.getState().promoteOwnerDraftTab(draftTabId, affairId, title)) {
    openOwnerAffair(affairId)
  }
}

/** Reveal the active conversation even when the current tab used the focus layout. */
export function revealCurrentChat(): void {
  revealChatLayout()
  const ui = useUIStore.getState()
  ui.setAgentContentMode('chat')
  if (ui.agentPanelMode === 'hidden') ui.setAgentPanelMode('right', 'user')
}

export function restoreAffairSelection(savedId: unknown, workspace: WorkspaceRef): void {
  const agent = useAgentStore.getState()
  const selected = parseOwnerConversation(agent.activeConversationId)
  const parsed = parseOwnerConversation(typeof savedId === 'string' ? savedId : null) ?? selected
  if (!parsed) return
  if (selected) {
    const next = projectConversationGroups(agent.conversationOrder, agent.conversations, workspace)
      .current[0]
    if (next) agent.switchConversation(next.id)
    else agent.createConversation({ runtime: createConversationRuntimeForWorkspace(workspace) })
  }
  openOwnerAffair(parsed.affairId)
  useToastStore.getState().show('交办对话已移到中间的交办页', 'info')
}

async function selectedGlobalAffair(workspace: WorkspaceRef, ownerKey: string | null) {
  const api = window.cclinkStudio
  const global = await api.workspaceState.get(null, ownerKey)
  const selection = (
    global.sections.agentConversations as { activeConversationId?: unknown } | undefined
  )?.activeConversationId
  if (typeof selection !== 'string') return null
  const parsed = parseOwnerConversation(selection)
  if (!parsed) return null
  // Earlier excerpt affairs live only in the local Owner store; journal-backed affairs belong to main.
  const excerpt = useOwners.getState().items.find((a) => !a.directory && a.id === parsed.affairId)
  const affair = excerpt ?? (await api.ownerDirectories.get(parsed.affairId))
  return homeMatches(homeOf(affair), workspace, useFixedSpacesStore.getState().spaces)
    ? selection
    : null
}

/** Older versions persisted the selected affair with its global runtime even in a local project. */
export async function restoreStartupAffairSelection(savedId: unknown, workspace: WorkspaceRef) {
  const ownerKey = getWorkspaceStateOwnerKey()
  let legacy: string | null = null
  try {
    if (workspace.kind === 'local') legacy = await selectedGlobalAffair(workspace, ownerKey)
  } finally {
    restoreAffairSelection(legacy ?? savedId, workspace)
  }
  if (!legacy) return
  const cleared = await window.cclinkStudio.workspaceState.setSection(
    null,
    'agentConversations',
    null,
    ownerKey,
    { clearActiveConversationId: legacy },
  )
  if (!cleared.success) throw Error(cleared.error ?? '旧交办选择未清除')
}

/** Attach by id only. A failed or superseded desk open must never attach to another chat. */
export async function discussAffair(affairId: string, prefix = ''): Promise<void> {
  const affair = () => useOwners.getState().items.find((a) => a.id === affairId)
  const ownerId = affair()?.ownerId
  if (!ownerId) return
  const viewed = () => {
    const { tabs, activeTabId } = useTabStore.getState()
    return tabs.find((t) => t.id === activeTabId)?.ownerAffair?.affairId
  }
  const from = viewed()
  const target = captureActiveWorkspaceTarget()
  const previous = useAgentStore.getState().activeConversationId
  const current = () =>
    isWorkspaceTargetCurrent(target) && viewed() === from && affair()?.ownerId === ownerId
  const id = await (from
    ? selectDesk(
        ownerId,
        () => current() && useAgentStore.getState().activeConversationId === previous,
      )
    : openOwnerDesk(ownerId))
  if (!id || useAgentStore.getState().activeConversationId !== id || affair()?.ownerId !== ownerId)
    return
  if (from) {
    if (!current() || target.ref.kind !== 'local') return
    // "全部待决" can address another affair in the same chat. Change the draft
    // before attaching the reference or appending a follow-up to the composer.
    const a = affair()
    if (
      !a ||
      a.closedAt ||
      a.directory?.error ||
      !homeMatches(homeOf(a), target.ref, useFixedSpacesStore.getState().spaces)
    )
      return
    if (from !== affairId) openOwnerAffair(affairId)
    await selectDeskDraft(id, target.ref.path, a.directory ? affairId : undefined)
    if (!isWorkspaceTargetCurrent(target) || viewed() !== affairId) return
  }
  const agent = useAgentStore.getState()
  if (agent.activeConversationId !== id || affair()?.ownerId !== ownerId) return
  if (prefix)
    agent.setInput(
      editPastedTextBody(agent.conversations[id]?.input ?? '', (body) =>
        [body, prefix].filter(Boolean).join('\n'),
      ),
      id,
    )
  mountAffairReferences([affairId], id)
}

export function mountAffairReferences(affairIds: string[], conversationId: string): void {
  const agent = useAgentStore.getState()
  if (agent.activeConversationId !== conversationId) return
  for (const affairId of affairIds) {
    agent.addMountedResource(affairReference(affairId), conversationId)
  }
  revealCurrentChat()
  requestAnimationFrame(() => focusConversationComposer(conversationId))
}

type BotPage = NonNullable<import('../../types').Tab['ownerAffair']>
export type BotSettingsGroup = NonNullable<BotPage['settingsGroup']>

export function openOwnerBoard(
  ownerId: string,
  view?: BotPage['view'],
  settingsGroup?: BotSettingsGroup,
): void {
  const p = useOwnerProfiles.getState().items.find((x) => x.id === ownerId)
  useTabStore.getState().openTab({
    type: 'owner',
    title: p?.name ?? 'Bot',
    icon: '◉',
    ownerAffair: { ownerId, view, settingsGroup },
  })
}

export function openOwnerSettings(ownerId: string, group: BotSettingsGroup = 'identity'): void {
  openOwnerBoard(ownerId, 'settings', group)
}

/** Starts the new-affair form with this Owner preselected. */
export function newAffairFor(ownerId: string | null): void {
  if (!ownerId && useWorkspaceStore.getState().activeWorkspaceRef.kind === 'local')
    return newProjectAffair()
  useOwnerProfiles.getState().setPreselect(ownerId)
  openOwnerHome('new')
}

let deskRequest: symbol | null = null

export function cancelPendingDeskSelection(): boolean {
  const pending = deskRequest !== null
  deskRequest = null
  return pending
}

// Two tabs can request the same cold desk before its first runtime lookup returns.
const bindings = new Map<string, Promise<void>>()

function bindDesk(id: string, path: string, title: string) {
  const key = JSON.stringify([id, path])
  const pending = bindings.get(key)
  if (pending) return pending
  const binding = useAgentStore
    .getState()
    .bindOwnerDesk(id, path, title)
    .finally(() => bindings.delete(key))
  bindings.set(key, binding)
  return binding
}

/** The main process resolves the Bot's project, including fixed spaces and moved folders. */
export function openOwnerDesk(ownerId: string): Promise<string | undefined> {
  return selectDesk(ownerId)
}

/** A passive tab selection may only reveal the desk in this exact project. */
export async function followAffairDesk(affairId: string, ownerId: string) {
  const target = captureActiveWorkspaceTarget()
  if (target.ref.kind !== 'local') return
  const previous = useAgentStore.getState().activeConversationId
  const { agentPanelMode, agentContentMode } = useUIStore.getState()
  const current = () => {
    const { tabs, activeTabId } = useTabStore.getState()
    const a = useOwners.getState().items.find((item) => item.id === affairId)
    return (
      isWorkspaceTargetCurrent(target) &&
      tabs.find((tab) => tab.id === activeTabId)?.ownerAffair?.affairId === affairId &&
      a?.ownerId === ownerId &&
      !a.closedAt &&
      !a.directory?.error &&
      homeMatches(homeOf(a), target.ref, useFixedSpacesStore.getState().spaces) &&
      useOwnerProfiles.getState().items.some((p) => p.id === ownerId && p.status === 'active') &&
      useAgentStore.getState().activeConversationId === previous &&
      useUIStore.getState().agentPanelMode === agentPanelMode &&
      useUIStore.getState().agentContentMode === agentContentMode
    )
  }
  if (current()) return selectDesk(ownerId, current)
}

async function selectDesk(ownerId: string, current?: () => boolean): Promise<string | undefined> {
  const request = Symbol()
  deskRequest = request
  const stale = () => request !== deskRequest || (current && !current())
  try {
    const path = await window.cclinkStudio.ownerProfiles.deskPath(ownerId)
    if (stale()) return
    const isActive = () => {
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      return ref.kind === 'local' && ref.path === path
    }
    if (current && !isActive()) throw Error('交办与 Bot 所在项目不一致，请核对负责人。')
    if (!isActive()) {
      try {
        await openWorkspaceRef({ kind: 'local', path })
      } catch (e) {
        throw Error(
          'Bot 所在项目「' + path + '」打开失败：' + (e instanceof Error ? e.message : String(e)),
        )
      }
    }
    if (stale()) return
    if (!isActive()) throw Error('请切换到 Bot 所在项目：' + path)
    const p = useOwnerProfiles.getState().items.find((x) => x.id === ownerId)
    const id = ownerDeskConversation(ownerId)
    await bindDesk(id, path, (p?.name ?? 'Bot') + ' · 主聊天')
    if (stale() || !isActive()) return
    // 进入 Bot 前立即记住本项目的选择，不能依赖延迟写入的会话快照。
    const agent = useAgentStore.getState()
    const previous = selectedProjectConversation(agent, { kind: 'local', path })
    if (previous) rememberWorkspaceActiveConversation(path, previous.id)
    agent.switchConversation(id)
    if (current && useUIStore.getState().agentPanelMode === 'center')
      useUIStore.getState().setAgentPanelMode('right', 'user')
    revealCurrentChat()
    return id
  } catch (e) {
    if (!stale()) useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
  } finally {
    if (deskRequest === request) deskRequest = null
  }
}
