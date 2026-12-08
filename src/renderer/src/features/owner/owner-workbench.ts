import { getWorkspaceStateOwnerKey } from '../../utils/workspace-state'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { homeMatches, homeOf } from './affair-home'
import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useAgentStore } from '../../stores/agent-store'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { ownerDeskConversation, parseOwnerConversation } from '@shared/owner/profile'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useAppPageStore } from '../../stores/app-page-store'
import { recheckHomes } from './home-locations'
import { useOwnerView } from './owner-view-store'
import type { Affair } from './affair'
import { focusConversationComposer } from '../markdown/markdown-navigation'
import { projectConversationGroups } from '../agent-conversations/local-session-sidebar'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'

export type OwnerHomeView = 'list' | 'new' | 'settings' | 'new-owner'

/** Short title for Tabs and labels: the first clause of a title copied from the goal. */
export function affairTitle(a: Pick<Affair, 'title' | 'goal'>): string {
  return a.title === a.goal.slice(0, 60) ? a.title.split(/[，。；！？]/u)[0] || a.title : a.title
}

export function showAllAffairs(): void {
  useOwnerView.getState().setAllAffairsGeneration(useWorkspaceStore.getState().generation)
  useAppPageStore.getState().showWorkbench()
  useUIStore.getState().showPanel('handoffs')
  recheckHomes()
}

export function openOwnerHome(view: OwnerHomeView): void {
  useTabStore.getState().openTab({
    type: 'owner',
    title:
      view === 'settings'
        ? 'Bot 设置'
        : view === 'new'
          ? '新建事务'
          : view === 'new-owner'
            ? '新建 Bot'
            : '我的事务',
    icon: '◈',
    ownerAffair: { home: view },
  })
}

/** Open the affair in the workbench without selecting a conversation. */
export function openOwnerAffair(affairId: string): void {
  const a = useOwners.getState().items.find((item) => item.id === affairId)
  useTabStore.getState().openTab({
    type: 'owner',
    title: a ? affairTitle(a) : '交办',
    icon: '◈',
    ownerAffair: { affairId },
  })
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
function revealCurrentChat(): void {
  const { tabs, activeTabId, setTabLayout } = useTabStore.getState()
  if (activeTabId && tabs.find((tab) => tab.id === activeTabId)?.workbenchLayout === 'focus')
    setTabLayout(activeTabId, 'standard')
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
  const at = excerpt ? undefined : (await api.ownerDirectories.locateHomes())[affair.id]
  return homeMatches(homeOf(affair), workspace, useFixedSpacesStore.getState().spaces, at)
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
  const ownerId = useOwners.getState().items.find((a) => a.id === affairId)?.ownerId
  if (!ownerId) return
  const id = await openOwnerDesk(ownerId)
  const agent = useAgentStore.getState()
  if (
    !id ||
    agent.activeConversationId !== id ||
    useOwners.getState().items.find((a) => a.id === affairId)?.ownerId !== ownerId
  )
    return
  if (prefix)
    agent.setInput([agent.conversations[id]?.input, prefix].filter(Boolean).join('\n'), id)
  mountAffairReferences([affairId], id)
}

export function mountAffairReferences(affairIds: string[], conversationId: string): void {
  const agent = useAgentStore.getState()
  if (agent.activeConversationId !== conversationId) return
  for (const affairId of affairIds) {
    agent.addMountedResource(
      {
        id: 'owner-affair:' + affairId,
        kind: 'owner-affair',
        label: '交办引用',
        ref: { type: 'owner-affair', affairId },
      },
      conversationId,
    )
  }
  revealCurrentChat()
  requestAnimationFrame(() => focusConversationComposer(conversationId))
}

/** Opens an Owner's board (ADR 0038): its affairs, what waits for you, and its description. */
export function openOwnerBoard(ownerId: string): void {
  const p = useOwnerProfiles.getState().items.find((x) => x.id === ownerId)
  useTabStore.getState().openTab({
    type: 'owner',
    title: p ? p.name : 'Bot',
    icon: '◉',
    ownerAffair: { ownerId },
  })
}

/** Starts the new-affair form with this Owner preselected. */
export function newAffairFor(ownerId: string | null): void {
  useOwnerProfiles.getState().setPreselect(ownerId)
  openOwnerHome('new')
}

let deskRequest = 0

/** The main process resolves the Bot's project, including fixed spaces and moved folders. */
export async function openOwnerDesk(ownerId: string): Promise<string | undefined> {
  const request = ++deskRequest
  try {
    const path = await window.cclinkStudio.ownerProfiles.deskPath(ownerId)
    if (request !== deskRequest) return
    const isActive = () => {
      const ref = useWorkspaceStore.getState().activeWorkspaceRef
      return ref.kind === 'local' && ref.path === path
    }
    if (!isActive()) {
      try {
        await openWorkspaceRef({ kind: 'local', path })
      } catch (e) {
        throw Error(
          'Bot 所在项目「' + path + '」打开失败：' + (e instanceof Error ? e.message : String(e)),
        )
      }
    }
    if (request !== deskRequest) return
    if (!isActive()) throw Error('请切换到 Bot 所在项目：' + path)
    const p = useOwnerProfiles.getState().items.find((x) => x.id === ownerId)
    const id = ownerDeskConversation(ownerId)
    await useAgentStore.getState().bindOwnerDesk(id, path, (p?.name ?? 'Bot') + ' · 主聊天')
    if (request !== deskRequest || !isActive()) return
    useAgentStore.getState().switchConversation(id)
    revealCurrentChat()
    return id
  } catch (e) {
    if (request === deskRequest)
      useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
  }
}
