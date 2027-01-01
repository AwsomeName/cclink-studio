import { sameWorkspaceIdentity, workspaceRefKey, type ProjectRef } from '@shared/workspace-ref'
import { belongsToWorkspace, useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useBoundTab } from '../agent-conversations/bound-tab-context'
import { revealChatLayout, showBoundChat } from '../agent-conversations/project-conversations'
import { panelForStage, promotionPage, type PromotionStage } from './promotion-stages'

// Only explicit navigation reveals chat. A restored tab keeps its saved layout.
export function revealPromotionChat(tabId: string | null) {
  const tab = useTabStore.getState().getActiveTab()
  if (tab?.id !== tabId || tab.type !== 'promotion') return
  revealChatLayout()
  showBoundChat()
  const binding = useBoundTab.getState()
  if (binding?.tabId === tabId && binding.phase === 'left' && binding.current()) binding.retry()
}

export function openPromotionPage(workspaceRef: ProjectRef, stage: PromotionStage) {
  const page = promotionPage(stage)!
  useTabStore.getState().openTab({
    type: 'promotion',
    promotionStage: stage,
    workspaceRef,
    title: stage === 'assets' ? page.name : page.label,
    icon: '◉',
  })
  revealPromotionChat(useTabStore.getState().activeTabId)
}

export function activatePromotion(ref: ProjectRef, stage: PromotionStage) {
  const { activeWorkspaceRef, committing } = useWorkspaceStore.getState()
  if (committing || !sameWorkspaceIdentity(activeWorkspaceRef, ref)) return
  useUIStore.getState().showPanel(panelForStage(stage), 'user')
  // Explicit overview links still open the overview even when a manuscript is open.
  if (stage === 'drafts') {
    const store = useTabStore.getState()
    const manuscripts = store.tabs.filter(
      (tab) =>
        tab.type === 'promotion' &&
        tab.promotionStage === stage &&
        tab.writing &&
        belongsToWorkspace(tab, workspaceRefKey(ref), store.tabScope),
    )
    const target = manuscripts.find((tab) => tab.id === store.activeTabId) ?? manuscripts[0]
    if (target) {
      store.activateTab(target.id)
      return revealPromotionChat(target.id)
    }
  }
  openPromotionPage(ref, stage)
}
