import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { useBrowserStore } from '../../stores/browser-store'
import { currentTabWorkspace, generateTabId, useTabStore } from '../../stores/tab-store'
import { chooseSiteAccount } from '@shared/web-resources/choose-site-account'
import { useToastStore } from '../../components/common/Toast'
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
  dashboard?: import('@shared/company-workspace/company-dashboard').DashboardRef
  webAccountId?: string
  hostingEntryId?: string
  fromGlobalSearch?: boolean
  initialUrl?: string
  title?: string
  /** 来自 BrowserManager 的可见新页请求，不能由工具参数指定。 */
  newTabId?: string
  /** 恢复时由整批结果决定最终激活的网页。 */
  background?: boolean
  current?: () => boolean
  releaseUnopened?: (draftId: string) => void
  reuseSiteLogin?: boolean
  blankTabId?: string
  /** 仅在用户仍停留在发起连接的标签时打开应用。 */
  sourceTabId?: string | null
}

type DraftAllocation = { binding: { browserProfile: string; draftId: string } } | { error: string }

async function allocateDraft(
  workspaceRef: WorkspaceRef,
  isolated = false,
): Promise<DraftAllocation> {
  try {
    const result = await window.cclinkStudio.webResources.beginDraft({
      workspaceRef,
      ...(isolated ? { isolated: true } : {}),
    })
    if (!result.success) return { error: result.error.message || '账号服务暂不可用' }
    return {
      binding: { browserProfile: result.data.browserProfileId, draftId: result.data.draftId },
    }
  } catch (error) {
    return { error: (error instanceof Error ? error.message : String(error)) || '账号服务暂不可用' }
  }
}

async function siteLogin(
  workspaceRef: WorkspaceRef,
  origin: string,
  current: () => boolean,
  blankDraftId?: string,
) {
  const input = { workspaceRef, origin, blankDraftId }
  const first = await window.cclinkStudio.webResources.resolveSiteLogin(input)
  if (!first.success) {
    // Failure to allocate an ordinary session must not block local browsing.
    // Never substitute a different environment after an explicit account choice.
    if (
      [
        'PROJECT_REQUIRED',
        'SERVICE_UNAVAILABLE',
        'STORAGE_UNAVAILABLE',
        'RESOURCE_LIMIT_REACHED',
      ].includes(first.error.code)
    ) {
      return draftFields({ error: first.error.message })
    }
    throw new Error(first.error.message)
  }
  let binding = first.data
  if (binding.kind === 'choose') {
    if (!current()) return null
    const selectedAccountId = await chooseSiteAccount(origin, binding.accounts, (options) =>
      window.cclinkStudio.dialog.showMessageBox(options),
    )
    if (!selectedAccountId || !current()) return null
    const result = await window.cclinkStudio.webResources.resolveSiteLogin({
      ...input,
      selectedAccountId,
    })
    if (!result.success) throw new Error(result.error.message)
    binding = result.data
    if (binding.kind !== 'account' || binding.accountId !== selectedAccountId)
      throw new Error('账号选择已变化，请重新打开网站')
  }
  if (binding.kind === 'account')
    return {
      browserProfile: binding.browserProfileId,
      webResourceRef: { accountId: binding.accountId },
    }
  return draftFields({
    binding: { browserProfile: binding.browserProfileId, draftId: binding.draftId },
  })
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
  const scope = useTabStore.getState().tabScope
  const current = () =>
    (options.current?.() ?? true) &&
    workspaceRefKey(currentTabWorkspace()) === workspaceRefKey(workspaceRef) &&
    useTabStore.getState().tabScope === scope &&
    (options.sourceTabId === undefined ||
      useTabStore.getState().activeTabId === options.sourceTabId)
  const stale = { tabId: '', saveable: false, error: '来源项目已切换' }
  if (!current()) return stale
  const initialUrl = options.initialUrl ?? EMPTY_BROWSER_TAB_URL
  const blankId = options.blankTabId
  const blank = blankId ? useTabStore.getState().tabs.find((t) => t.id === blankId) : undefined
  const blankDraftId = blank?.webResourceDraftRef?.draftId
  if (blankId && !blankDraftId) return stale
  const ordinary = !requireSaveable && !options.newTabId && options.reuseSiteLogin !== false
  let fields: NonNullable<Awaited<ReturnType<typeof siteLogin>>>
  let ownedDraft: string | undefined
  if (options.webAccountId) {
    const result = await window.cclinkStudio.webResources.resolveLaunch({
      workspaceRef,
      accountId: options.webAccountId,
    })
    if (!result.success) throw Error(result.error.message)
    if (result.data.webResourceRef.accountId !== options.webAccountId)
      throw Error('关联账号已变化，请重新选择')
    fields = {
      browserProfile: result.data.browserProfileId,
      webResourceRef: result.data.webResourceRef,
    }
  } else if (ordinary && /^https?:\/\//i.test(initialUrl)) {
    try {
      const resolved = await siteLogin(
        workspaceRef,
        new URL(initialUrl).origin,
        current,
        blankDraftId,
      )
      if (!resolved) return { tabId: '', saveable: false }
      fields = resolved
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (current() && !options.background) useToastStore.getState().show(message, 'error')
      return { tabId: '', saveable: false, error: message }
    }
  } else {
    const allocation = await allocateDraft(workspaceRef, !ordinary)
    if ('error' in allocation && requireSaveable)
      return { tabId: '', saveable: false, error: allocation.error }
    if ('binding' in allocation) ownedDraft = allocation.binding.draftId
    fields = draftFields(allocation)
  }
  const tab = {
    dashboard: options.dashboard,
    hostingEntryId: options.hostingEntryId,
    title: options.title?.trim() || '浏览器',
    initialUrl,
    workspaceRef,
    ...fields,
  }
  const store = useTabStore.getState()
  const newTabId = options.newTabId ?? (options.background ? generateTabId() : undefined)
  if (
    !current() ||
    (blankId &&
      (store.activeTabId !== blankId ||
        store.tabs.find((t) => t.id === blankId)?.webResourceDraftRef?.draftId !== blankDraftId ||
        (useBrowserStore.getState().tabs[blankId]?.url || blank?.initialUrl) !==
          EMPTY_BROWSER_TAB_URL)) ||
    (newTabId && !store.adoptBrowserRuntimeTab({ ...tab, id: newTabId, activate: false }))
  ) {
    if (ownedDraft) discardUnopened(workspaceRef, ownedDraft)
    else if ('webResourceDraftRef' in fields && fields.webResourceDraftRef)
      options.releaseUnopened?.(fields.webResourceDraftRef.draftId)
    return stale
  }
  if (blankId && (fields.browserProfile === blank?.browserProfile || !fields.browserProfile)) {
    if (!fields.browserProfile)
      useToastStore.getState().show('未能共享登录，继续使用当前标签的登录环境', 'warning')
    return { tabId: blankId, saveable: true }
  }
  if (!newTabId)
    store.openTab({
      ...tab,
      type: 'browser',
      icon: '🌐',
      forceNew: true,
      ...(options.fromGlobalSearch ? { fromGlobalSearch: true } : {}),
    })
  const tabId = newTabId ?? useTabStore.getState().activeTabId
  if (!tabId) throw new Error('浏览器 Tab 创建失败')
  return 'browserSaveError' in fields && fields.browserSaveError
    ? { tabId, saveable: false, error: fields.browserSaveError }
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
