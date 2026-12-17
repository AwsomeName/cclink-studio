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
  /**
   * 用户亲自发起的打开（书签、历史、新标签页输入、网页“在新标签打开”）才复用同站登录现场；
   * Agent/主进程发起的无账号请求仍按架构约定新建普通草稿环境，不借用用户的登录现场。
   */
  reuseSiteLogin?: boolean
}

function getOpenedTabId(): string {
  const tabId = useTabStore.getState().activeTabId
  if (!tabId) throw new Error('浏览器 Tab 创建失败')
  return tabId
}

function openBrowserTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions,
  binding?: { browserProfile: string; draftId: string },
): OpenBrowserTabResult {
  if (workspaceRefKey(currentTabWorkspace()) !== workspaceRefKey(workspaceRef)) {
    if (binding && workspaceRef.kind === 'local') {
      // No native view was ever created for this new draft.
      void window.cclinkStudio.webResources
        .cancelDraft({
          workspaceRef,
          draftId: binding.draftId,
          tabId: 'unopened-' + binding.draftId,
        })
        .catch(() => undefined)
    }
    return { tabId: '', saveable: false, error: '来源项目已切换' }
  }
  useTabStore.getState().openTab({
    type: 'browser',
    title: options.title?.trim() || '浏览器',
    icon: '🌐',
    ...(binding
      ? {
          browserProfile: binding.browserProfile,
          webResourceDraftRef: { draftId: binding.draftId },
        }
      : { browserProfile: null }),
    workspaceRef,
    initialUrl: options.initialUrl ?? EMPTY_BROWSER_TAB_URL,
    forceNew: true,
  })
  return { tabId: getOpenedTabId(), saveable: Boolean(binding) }
}

/** 打开不带登录草稿的默认环境 Tab；供 Agent 使用，草稿 Profile 不能交给 Agent。 */
export function openOrdinaryBrowserTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions = {},
): OpenBrowserTabResult {
  return openBrowserTab(workspaceRef, options)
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
  if (!siteKey || workspaceRef.kind !== 'local' || !workspaceKey) return null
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

/**
 * 打开普通 Browser Tab。对本地工作空间，预先分配一个持久 Profile 草稿：用户可以先正常
 * 浏览和登录，再把当前 Tab 原地保存成账号；保存过程不会切换 Profile 或要求再次登录。
 */
export async function openDefaultBrowserTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions = {},
): Promise<OpenBrowserTabResult> {
  if (workspaceRefKey(currentTabWorkspace()) !== workspaceRefKey(workspaceRef))
    return { tabId: '', saveable: false, error: '来源项目已切换' }
  if (workspaceRef.kind === 'local') {
    // 同站已有登录现场时共用它，避免“新开一个 Tab 就掉登录”；共享方式与网页 popup 相同，
    // 关闭时只有最后一个 Tab 才清理草稿。
    const reusable = options.reuseSiteLogin
      ? findReusableDraftBinding(workspaceRef, options.initialUrl)
      : null
    if (reusable) return openBrowserTab(workspaceRef, options, reusable)
    try {
      const result = await window.cclinkStudio.webResources.beginDraft({ workspaceRef })
      if (result.success) {
        return openBrowserTab(workspaceRef, options, {
          browserProfile: result.data.browserProfileId,
          draftId: result.data.draftId,
        })
      }
      return {
        ...openBrowserTab(workspaceRef, options),
        error: result.error.message,
      }
    } catch (error) {
      return {
        ...openBrowserTab(workspaceRef, options),
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }

  return {
    ...openBrowserTab(workspaceRef, options),
    error: '请先打开一个本地项目',
  }
}

/** 从账号管理入口添加账号；与普通 Browser 使用同一种“先浏览登录、后原地保存”模型。 */
export async function openWebAccountDraftTab(
  workspaceRef: WorkspaceRef,
  options: OpenDefaultBrowserTabOptions = {},
): Promise<OpenWebAccountDraftTabResult> {
  if (workspaceRef.kind !== 'local') {
    return { tabId: '', success: false, error: '请先打开一个本地项目' }
  }

  try {
    const result = await window.cclinkStudio.webResources.beginDraft({ workspaceRef })
    if (!result.success) return { tabId: '', success: false, error: result.error.message }
    const opened = openBrowserTab(workspaceRef, options, {
      browserProfile: result.data.browserProfileId,
      draftId: result.data.draftId,
    })
    return { ...opened, success: !!opened.tabId }
  } catch (error) {
    return {
      tabId: '',
      success: false,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
