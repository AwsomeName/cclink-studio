import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useAgentStore } from '../../stores/agent-store'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { ownerDeskConversation } from '@shared/owner/profile'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../../components/common/Toast'
import { useAppPageStore } from '../../stores/app-page-store'
import { recheckHomes } from './home-locations'
import { OWNER_FOCUS_COMPOSER, useOwnerShared, useOwnerView } from './owner-view-store'
import type { Affair } from './affair'
import type { OwnerSessionMode } from './owner-agent'
import {
  claimPinnedNow,
  pinClaimOverRemote,
} from '../../components/agent-panel/agent-panel-surfaces'

// Owner lives in the Studio workbench (design: docs/design/owner-in-workbench-2026-12-01):
// the affair tree in Studio's sidebar, one workbench Tab per affair, and the affair's
// conversations in Studio's Agent panel. Owner's affairs are kept under My Space.

export type OwnerHomeView = 'list' | 'new' | 'settings' | 'new-owner'

/** Short title for Tabs and labels: the first clause of a title copied from the goal. */
export function affairTitle(a: Pick<Affair, 'title' | 'goal'>): string {
  return a.title === a.goal.slice(0, 60) ? a.title.split(/[，。；！？]/u)[0] || a.title : a.title
}

// owner-desk-<ownerId> is an Owner's 总台, not an affair conversation.
const OWNER_CONVERSATION = /^owner-(?!desk-)(.+)-(main|chat|[a-z])$/
/** The affair and session a conversation id belongs to, if it is an Owner conversation. */
export function parseOwnerConversation(
  id: string | null | undefined,
): { affairId: string; mode: OwnerSessionMode } | null {
  const match = id ? OWNER_CONVERSATION.exec(id) : null
  return match ? { affairId: match[1], mode: match[2] } : null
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

/** Opens an affair's Tab and shows its Owner conversation in the Agent panel. */
export function openOwnerAffair(affairId: string): void {
  const a = useOwners.getState().items.find((item) => item.id === affairId)
  useTabStore.getState().openTab({
    type: 'owner',
    title: a ? affairTitle(a) : '交办',
    icon: '◈',
    ownerAffair: { affairId },
  })
  showOwnerConversation(affairId, 'main')
}

/**
 * After 新建事务 is submitted, its Tab becomes the new affair's Tab in place, and the affair's Owner
 * conversation is shown — also when the Agent panel was hidden. If the form's Tab was closed while
 * saving, the affair opens in a Tab of its own.
 */
export function finishNewAffair(draftTabId: string, affairId: string): void {
  const a = useOwners.getState().items.find((item) => item.id === affairId)
  const title = a ? affairTitle(a) : '交办'
  if (!useTabStore.getState().promoteOwnerDraftTab(draftTabId, affairId, title)) {
    openOwnerAffair(affairId)
    return
  }
  showOwnerConversation(affairId, 'main')
}

/**
 * Puts one of the affair's conversations in the Agent panel. The Owner conversation is created by
 * Owner on first use with the Agent it selects, so until then the panel shows the affair's chat
 * without switching conversations.
 */
export function showOwnerConversation(
  affairId: string,
  mode: OwnerSessionMode,
  options: { reveal?: boolean } = {},
): void {
  // Already shown over a remote project's conversation: keep following when its id changes.
  const pinned = claimPinnedNow()
  const agent = useAgentStore.getState()
  const prefix = 'owner-' + affairId + '-'
  const id =
    mode === 'main' && !agent.conversations[prefix + 'main'] && agent.conversations[prefix + 'chat']
      ? prefix + 'chat'
      : prefix + mode
  if (agent.conversations[id]) {
    agent.switchConversation(id)
    useOwnerShared.getState().setFocus(null)
  } else if (mode === 'main') {
    useOwnerShared
      .getState()
      .setFocus({ affairId, whileConversation: useAgentStore.getState().activeConversationId })
  }
  if (options.reveal === false) {
    if (pinned) pinClaimOverRemote()
    return
  }
  revealOwnerChat()
}

/**
 * Shows the conversation just selected in the Agent panel: over a remote project's conversation
 * too, with the panel open, and with the Tab's layout no longer focus — otherwise TabBar collapses
 * the panel again when the user comes back to this Tab.
 */
function revealOwnerChat(): void {
  pinClaimOverRemote()
  const { tabs, activeTabId, setTabLayout } = useTabStore.getState()
  if (activeTabId && tabs.find((tab) => tab.id === activeTabId)?.workbenchLayout === 'focus')
    setTabLayout(activeTabId, 'standard')
  const ui = useUIStore.getState()
  ui.setAgentContentMode('chat')
  if (ui.agentPanelMode === 'hidden') ui.setAgentPanelMode('right', 'user')
}

/** Shows the affair's Owner conversation and focuses its input. */
export function focusOwnerComposer(affairId: string): void {
  showOwnerConversation(affairId, 'main')
  requestAnimationFrame(() =>
    window.dispatchEvent(new CustomEvent(OWNER_FOCUS_COMPOSER, { detail: affairId })),
  )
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
export async function openOwnerDesk(ownerId: string): Promise<void> {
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
    useOwnerShared.getState().setFocus(null)
    revealOwnerChat()
  } catch (e) {
    if (request === deskRequest)
      useToastStore.getState().show(e instanceof Error ? e.message : String(e), 'error')
  }
}
