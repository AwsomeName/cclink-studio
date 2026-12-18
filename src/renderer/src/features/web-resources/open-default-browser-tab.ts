import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { currentTabWorkspace, useTabStore } from '../../stores/tab-store'
import { browserSiteKey } from '../browser/browser-site-key'
import { getBrowserTabMode } from '../browser/browser-tab-mode'

export const EMPTY_BROWSER_TAB_URL = 'about:blank'

export interface OpenBrowserTabResult {
  tabId: string
  saveable: boolean
  error?: string
}

export interface OpenWebAccountDraftTabResult {
  tabId: string
  success: boolean
  error?: string
}

export interface OpenDefaultBrowserTabOptions {
  initialUrl?: string
  title?: string
  /** 来自 BrowserManager 的可见新页请求，不能由工具参数指定。 */
  newTabId?: string
  reuseSiteLogin?: boolean
}

export interface ReusableDraftBinding {
  browserProfile: string
  draftId: string
}

/**
 * 查找同一项目中、当前停在同一网站的未保存登录环境。只有恰好一个候选时才复用：
 * 用户在同站开了两个不同环境（通常是两个不同账号）时无法判断该用哪个，退回新建环境。
 * 已保存账号不参与自动复用，打开账号仍走“网站与账号”的显式选择。
 */
export function findReusableDraftBinding(
  workspaceRef: WorkspaceRef,
  targetUrl: string | null | undefined,
  excludeTabId?: string | null,
): ReusableDraftBinding | null {
  const siteKey = browserSiteKey(targetUrl)
  const workspaceKey = workspaceRefKey(workspaceRef)
  if (!siteKey) return null
  const browserTabs = useBrowserStore.getState().tabs
  const candidates = new Map<string, ReusableDraftBinding>()
  for (const tab of useTabStore.getState().tabs) {
    if (tab.type !== 'browser' || tab.id === excludeTabId) continue
    if (getBrowserTabMode(tab) !== 'account-draft') continue
    if (!tab.workspaceRef || workspaceRefKey(tab.workspaceRef) !== workspaceKey) continue
    const currentUrl = browserTabs[tab.id]?.url || tab.initialUrl
    if (browserSiteKey(currentUrl) !== siteKey) continue
    const draftId = tab.webResourceDraftRef!.draftId
    candidates.set(draftId, { browserProfile: tab.browserProfile!, draftId })
  }
  return candidates.size === 1 ? [...candidates.values()][0] : null
}

type DraftAllocation = { binding: ReusableDraftBinding } | { error: string }

async function allocateDraft(workspaceRef: WorkspaceRef): Promise<DraftAllocation> {
  try {
    const result = await window.cclinkStudio.webResources.beginDraft({ workspaceRef })
    if (!result.success) return { error: result.error.message || '账号服务暂不可用' }
    return {
      binding: { browserProfile: result.data.browserProfileId, draftId: result.data.draftId },
    }
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)) || '账号服务暂不可用' }
  }
}

function discardUnopened(workspaceRef: WorkspaceRef, draftId: string): void {
  void window.cclinkStudio.webResources
    .cancelDraft({
      workspaceRef,
      draftId,
      tabId: 'unopened-' + draftId,
    })
    .catch(() => undefined)
}

function draftFields(allocation: DraftAllocation) {
  if ('error' in allocation) return { browserProfile: null, browserSaveError: allocation.error }
  return {
    browserProfile: allocation.binding.browserProfile,
    webResourceDraftRef: { draftId: allocation.binding.draftId },
  }
}

/** 所有入口只在这里申请登录环境。账号管理要求成功，普通网页在服务故障时仍能浏览。 */
async function openBrowserTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions,
  requireSaveable: boolean,
): Promise<OpenBrowserTabResult> {
  const current = () => workspaceRefKey(currentTabWorkspace()) === workspaceRefKey(workspaceRef)
  const stale = { tabId: '', saveable: false, error: '来源项目已切换' }
  if (!current()) return stale
  const reusable =
    !requireSaveable && options.reuseSiteLogin
      ? findReusableDraftBinding(workspaceRef, options.initialUrl)
      : null
  const allocation = reusable ? { binding: reusable } : await allocateDraft(workspaceRef)
  if ('error' in allocation && requireSaveable)
    return { tabId: '', saveable: false, error: allocation.error }
  const tab = {
    title: options.title?.trim() || '浏览器',
    initialUrl: options.initialUrl ?? EMPTY_BROWSER_TAB_URL,
    workspaceRef,
    ...draftFields(allocation),
  }
  const store = useTabStore.getState()
  if (
    !current() ||
    (options.newTabId &&
      !store.adoptBrowserRuntimeTab({
        ...tab,
        id: options.newTabId,
        activate: false,
      }))
  ) {
    if (!reusable && 'binding' in allocation)
      discardUnopened(workspaceRef, allocation.binding.draftId)
    return stale
  }
  if (!options.newTabId) store.openTab({ ...tab, type: 'browser', icon: '🌐', forceNew: true })
  const tabId = options.newTabId ?? useTabStore.getState().activeTabId
  if (!tabId) throw new Error('浏览器 Tab 创建失败')
  return 'error' in allocation
    ? { tabId, saveable: false, error: allocation.error }
    : { tabId, saveable: true }
}

export function openDefaultBrowserTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions = {},
): Promise<OpenBrowserTabResult> {
  return openBrowserTab(workspaceRef, options, false)
}

export async function openWebAccountDraftTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions = {},
): Promise<OpenWebAccountDraftTabResult> {
  const result = await openBrowserTab(workspaceRef, options, true)
  return { ...result, success: result.saveable }
}

// 旧快照和本地 HTML 预览可能没有绑定。在首次创建 View 前补齐，绝不切换正在使用的 Session。
const pendingBindings = new Map<string, Promise<void>>()

export function ensureBrowserTabBinding(tabId: string, workspaceRef: WorkspaceRef): Promise<void> {
  const pending = pendingBindings.get(tabId)
  if (pending) return pending
  const request = allocateDraft(workspaceRef)
    .then((allocation) => {
      const store = useTabStore.getState()
      const tab = store.tabs.find((item) => item.id === tabId)
      if (
        !tab?.workspaceRef ||
        tab.type !== 'browser' ||
        getBrowserTabMode(tab) !== 'ordinary' ||
        workspaceRefKey(tab.workspaceRef) !== workspaceRefKey(workspaceRef)
      ) {
        if ('binding' in allocation) discardUnopened(workspaceRef, allocation.binding.draftId)
        return
      }
      store.bindBrowserEnvironment(tabId, draftFields(allocation))
    })
    .finally(() => pendingBindings.delete(tabId))
  pendingBindings.set(tabId, request)
  return request
}
