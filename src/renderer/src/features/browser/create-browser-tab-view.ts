import { ensureBrowserTabBinding } from '../web-resources/open-default-browser-tab'
import { getBrowserTabMode } from './browser-tab-mode'
import type { Tab } from '../../types'
import { useBrowserStore } from '../../stores/browser-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'

interface ViewClaim {
  key: string
  restoreShell: boolean
}
const creating = new Map<string, { claim: ViewClaim; request: Promise<void> }>()

function binding(tab: Tab) {
  return JSON.stringify([
    tab.id,
    tab.browserProfile ?? null,
    tab.webResourceRef?.accountId,
    tab.webResourceDraftRef?.draftId,
    tab.localExternal && tab.filePath,
  ])
}

/** 工作台和恢复流程可能同时看到一个新标签。只合并同一代次与绑定的在途请求。 */
export async function createBrowserTabView(
  tab: Tab,
  generation: number,
  workspaceKey: string | null,
  restoreShell = false,
): Promise<void> {
  if (
    tab.workspaceRef &&
    !tab.localExternal &&
    getBrowserTabMode(tab) === 'ordinary' &&
    !tab.browserSaveError &&
    !useBrowserStore.getState().tabs[tab.id]?.ready
  ) {
    await ensureBrowserTabBinding(tab.id, tab.workspaceRef)
    const bound = useTabStore.getState().tabs.find((t) => t.id === tab.id)
    if (!bound || useWorkspaceStore.getState().generation !== generation)
      throw Error('网页已关闭或项目已切换')
    tab = bound
  }
  const key = JSON.stringify([generation, workspaceKey, binding(tab)])
  const pending = creating.get(tab.id)
  if (pending?.claim.key === key) {
    pending.claim.restoreShell ||= restoreShell
    return pending.request
  }
  // 同一 ID 的新代次或新绑定接管后，即便再次切走，旧回执也不能再清理该页。
  const claim = { key, restoreShell }
  const request = create(tab, generation, workspaceKey, claim).finally(() => {
    if (creating.get(tab.id)?.claim === claim) creating.delete(tab.id)
  })
  creating.set(tab.id, { claim, request })
  return request
}

async function create(
  tab: Tab,
  generation: number,
  workspaceKey: string | null,
  claim: ViewClaim,
): Promise<void> {
  const state = useBrowserStore.getState().ensureTab(tab.id, tab.initialUrl)
  // 从项目快照重新接管时 ready 会重置，主进程的视图却可能仍在。
  let existed = state.ready
  if (!existed && !claim.restoreShell) {
    existed = !!(await window.cclinkStudio.browser.getRuntimeIdentity(tab.id))
    if (
      creating.get(tab.id)?.claim !== claim ||
      useWorkspaceStore.getState().generation !== generation ||
      !useTabStore.getState().tabs.some((t) => t.id === tab.id && binding(t) === binding(tab))
    )
      throw Error('网页已关闭或绑定已切换')
  }
  const restore = tab.restore ?? {
    viewMode: state.viewMode,
    zoomMode: state.zoomMode,
    manualZoom: state.zoomFactor,
    history: state.history,
    historyIndex: state.historyIndex,
  }
  await window.cclinkStudio.browser.createView(tab.id, state.url, {
    generation,
    restore,
    ...(tab.localExternal ? { localHtmlPath: tab.filePath } : {}),
    profileId: tab.browserProfile ?? null,
    workspaceKey,
  })
  const identity = await window.cclinkStudio.browser.getRuntimeIdentity(tab.id)
  if (creating.get(tab.id)?.claim !== claim) throw Error('网页已由新请求接管')
  const current = useTabStore.getState().tabs.find((t) => t.id === tab.id)
  if (identity?.tabId !== tab.id || identity.workspaceKey !== workspaceKey)
    throw Error('未能创建原网页视图')
  const sameGeneration = useWorkspaceStore.getState().generation === generation
  if (!current) {
    // 切换项目会整体替换 Tab 投影。只有恢复新分配的空壳能在跨代时确认已放弃。
    if (!existed && (sameGeneration || claim.restoreShell))
      await window.cclinkStudio.browser.destroyView(tab.id)
    throw Error('网页已关闭或项目已切换')
  }
  if (!sameGeneration || binding(current) !== binding(tab)) throw Error('项目或登录环境已切换')
  useBrowserStore.getState().setReady(tab.id)
}
