import { driveView } from '@shared/cloud-storage'
import { companyProductId } from '@shared/backend-hosting'
import { forgetSource } from '../features/remote-desktop/local-capture/last-source'
import { migrateHostingTab, mergeHostingTabs } from '../features/hosting/hosting-tab-migration'
import {
  matchesPublishingTab,
  restorablePublishingTab,
} from '../features/article-publishing/article-publishing-tab'
import { hostIdFromScope, hostScope, linkedHostKeys, type SshHost } from '@shared/hosts'
import { ownsEditorDraft } from '../utils/owns-editor-draft'
import {
  discardTaskEdits,
  readTaskEdits,
} from '../features/scheduled-tasks/scheduled-task-draft-registry'
import { capabilityId as capabilityIdSchema } from '@shared/custom-capability/capability-schema'
import { isLongtermPath } from '@shared/history/longterm-task-file'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { manuscriptPath, type WritingTabRef } from '@shared/promotion-writing'
import { validPromotion } from '../features/promotion/promotion-stages'
import { fileExtension } from '@shared/file-types'
import { stripLiveTerminalRecord, tabMatchesWorkspace } from '@shared/tab-workspace'
import { useWorkspaceStore, workspaceSettingsTitle } from './workspace-store'
import { create } from 'zustand'
import type { ConversationTabRef, Tab, TabType } from '../types'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { saveStoredBrowserTabs, useBrowserStore } from './browser-store'
import { useAgentStore } from './agent-store'
import { useEditorStore } from './editor-store'
import { useAppPageStore, waitForSettingsNavigationIdle } from './app-page-store'
import { getModelFileIcon, getTabTypeForFile } from '../utils/model-files'
import {
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  isWorkspaceStateRestoring,
} from '../utils/workspace-state'
import { appendBackgroundFileTab, syncWorkbenchTabProjection } from '../utils/workbench-tab-model'
import { workspaceRefFromKey } from '../utils/conversation-workspace'
import { isRemotePathWithin, sameRemoteWorkspace } from '@shared/remote-file-path'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { isHtmlFilePath } from '../utils/html-files'
import { isValidBrowserTabMode } from '../features/browser/browser-tab-mode'
import { isTabIdentityColor, normalizeTabShortName } from '../features/tab-identity/tab-identity'
import { safeHttpsImageUrl } from '../features/agent-conversations/message-image-url'

export function remoteFileTabWithin(
  tab: Tab,
  ref: RemoteWorkspaceRef,
  prefix: string,
): tab is Tab & { remoteFile: NonNullable<Tab['remoteFile']> } {
  const file = tab.remoteFile
  if (tab.type !== 'remote-file' || !file) return false
  // Tabs from before CodexHost predate workspaceRef and belong to CCLink only.
  if (
    tab.workspaceRef
      ? tab.workspaceRef.kind !== 'remote' || !sameRemoteWorkspace(tab.workspaceRef, ref)
      : ref.transport !== 'cclink'
  )
    return false
  return (
    file.serverId === ref.endpointId &&
    file.workspaceId === ref.workspaceId &&
    file.workspacePath === ref.path &&
    isRemotePathWithin(file.path, prefix)
  )
}

/** 自增 ID 计数器 */
let nextId = 1
const DEFAULT_TABS: Tab[] = []

/** 生成唯一 Tab ID，包括需要延迟激活的网页。 */
export function generateTabId(): string {
  return `tab-${nextId++}-${Date.now()}`
}

/** 恢复时只保留合法的远程桌面简称和颜色，非法旧值直接丢弃。 */
export function normalizeDesktopIdentity(value: unknown): Tab['desktopIdentity'] | undefined {
  if (!value || typeof value !== 'object') return undefined
  const raw = value as { shortName?: unknown; color?: unknown }
  const shortName = typeof raw.shortName === 'string' ? normalizeTabShortName(raw.shortName) : ''
  const color = isTabIdentityColor(raw.color) ? raw.color : undefined
  if (!shortName && !color) return undefined
  return { ...(shortName ? { shortName } : {}), ...(color ? { color } : {}) }
}

export function normalizeDesktopCaptureTab(tab: Tab): Tab {
  if (tab.desktopMode === undefined && tab.desktopCapture === undefined) return tab
  const { desktopMode, desktopCapture: hint, ...rest } = tab
  if (tab.type !== 'remote-desktop') return rest
  const next: Tab = rest
  if (desktopMode === 'vnc' || desktopMode === 'local-capture') next.desktopMode = desktopMode
  if (
    hint &&
    (hint.kind === 'window' || hint.kind === 'display') &&
    typeof hint.appName === 'string' &&
    typeof hint.title === 'string' &&
    hint.title.trim()
  ) {
    next.desktopCapture = {
      kind: hint.kind,
      title: hint.title.trim().slice(0, 200),
      appName: hint.appName.trim().slice(0, 200),
    }
  }
  return next
}
function normalizeDesktopIdentityTab(tab: Tab): Tab {
  if (tab.desktopIdentity === undefined) return tab
  const desktopIdentity =
    tab.type === 'remote-desktop' ? normalizeDesktopIdentity(tab.desktopIdentity) : undefined
  const { desktopIdentity: _discarded, ...rest } = tab
  return desktopIdentity ? { ...rest, desktopIdentity } : rest
}

function legacyTaskTab<T extends OpenTabOptions | Tab>(tab: T): T {
  if (
    tab.type !== 'project-document' ||
    !tab.filePath ||
    tab.remoteFile ||
    !isLongtermPath(tab.filePath)
  )
    return tab
  return {
    ...tab,
    type: 'editor',
    title: tab.filePath.split(/[\\/]/).at(-1) || tab.title,
    icon: '📄',
    affairDraft: undefined,
    initialContent: undefined,
    dirty: false,
  }
}
function obsoleteTaskForm(tab: OpenTabOptions | Tab) {
  return tab.type === 'project-document' && !tab.filePath && tab.affairDraft?.kind !== 'affair'
}
function normalizeFileTab(tab: Tab): Tab {
  // 远程文件只能由远程查看器读取；按扩展名改成本地 file-preview 会走本地 fs:renderFile。
  // 旧版本已被改坏的 Tab 仍保留 remoteFile，这里一并改回 remote-file。
  if (tab.remoteFile) {
    return {
      ...tab,
      editorPresentation: isMarkdownDocumentPath(tab.remoteFile.path)
        ? undefined
        : tab.editorPresentation,
      type: 'remote-file',
      filePath: tab.remoteFile.path,
      initialContent: undefined,
      initialUrl: undefined,
      remoteTextPreview: undefined,
      remoteFile: { ...tab.remoteFile, line: undefined },
    }
  }
  if (tab.type === 'product-design') return tab
  tab = legacyTaskTab(tab)
  if (tab.localOpenError || tab.localPreviewReason) return tab
  if (tab.type === 'editor' && tab.filePath && isMarkdownDocumentPath(tab.filePath))
    return { ...tab, editorPresentation: undefined }
  const extension = fileExtension(tab.filePath ?? '')
  const type = getTabTypeForFile(extension)
  if (type !== 'model' && type !== 'file-preview') return tab
  return {
    ...tab,
    type,
    icon: type === 'model' ? getModelFileIcon(extension) : tab.icon,
    dirty: false,
    initialContent: undefined,
  }
}

export function currentTabWorkspace(): WorkspaceRef {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  const key = getWorkspaceStateKey()
  return key && workspaceRefKey(active) !== key ? workspaceRefFromKey(key) : active
}

/** Research pages and browser sessions belong to one source. Project tools belong
 * to the workspace and must remain reachable across source changes and restores. */
export function inTabScope(tab: Tab, scope?: string): boolean {
  return (
    tab.tabScope === scope ||
    // A host shows its own overview, terminals and desktops only; other hosts keep running unseen.
    (tab.tabScope === undefined &&
      scope !== undefined &&
      hostIdFromScope(scope) === undefined &&
      tab.type !== 'workspace-home' &&
      tab.type !== 'project-hub' &&
      tab.type !== 'browser')
  )
}

/** Leave the project-management scope to show a project Tab. The hosts page has no unscoped view,
 * so there the Tab's own host is selected instead. */
export function revealTabScope(tab?: Tab): void {
  const { tabScope, selectScope } = useTabStore.getState()
  if (hostIdFromScope(tabScope) === undefined) selectScope(undefined)
  else if (hostIdFromScope(tab?.tabScope) !== undefined) selectScope(tab?.tabScope)
}

export function belongsToWorkspace(tab: Tab, key: string | null, scope?: string): boolean {
  return (
    inTabScope(tab, scope) &&
    workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) === key &&
    tabMatchesWorkspace(tab, key)
  )
}

export function openAgentFileTab(
  draft: Omit<Tab, 'id'>,
  workspacePath: string,
  activate = true,
): void {
  const workspaceRef = { kind: 'local' as const, path: workspacePath }
  const tab = { ...draft, workspaceRef }
  if (!tab.filePath || !tabMatchesWorkspace(tab, workspacePath)) return
  if (workspaceRefKey(currentTabWorkspace()) === workspacePath) {
    if (activate && useAppPageStore.getState().page === 'workbench') {
      useTabStore.getState().openTab(tab)
    } else {
      useTabStore.setState((state) => {
        if (
          state.tabs.some(
            (t) =>
              belongsToWorkspace(t, workspacePath) &&
              t.filePath === tab.filePath &&
              (!isHtmlFilePath(tab.filePath) || t.type === tab.type),
          )
        )
          return state
        return { tabs: [...state.tabs, { ...tab, id: generateTabId() }] }
      })
    }
    return
  }
  void appendBackgroundFileTab({ ...tab, id: generateTabId() }, getWorkspaceStateOwnerKey()).catch(
    (error) => console.error('[Workbench] 后台文件标签保存失败', error),
  )
}

function getConversationRuntime(conversation?: ConversationTabRef): {
  location: 'local'
  transport: 'local'
  sessionId: string
} | null {
  if (!conversation) return null
  return {
    location: conversation.runtime.location,
    transport: conversation.runtime.transport,
    sessionId: conversation.sessionId,
  }
}

function getConversationKey(tab: Pick<Tab, 'type' | 'conversation'>): string | null {
  if (tab.type === 'conversation') {
    const runtime = getConversationRuntime(tab.conversation)
    return runtime ? `${runtime.location}:${runtime.transport}:${runtime.sessionId}` : null
  }
  return null
}

export function isConversationTab(tab: Tab, ref: WorkspaceRef, id: string | null): boolean {
  if (tab.workspaceRef ? !sameWorkspaceIdentity(tab.workspaceRef, ref) : ref.kind !== 'global')
    return false
  return ref.kind === 'remote'
    ? tab.type === 'remote-conversation' && tab.remoteConversation?.sessionId === id
    : tab.type === 'conversation' && tab.conversation?.sessionId === id
}

export function activeTabSessionId(
  state: Pick<TabState, 'tabs' | 'activeTabId'>,
  ref: WorkspaceRef,
): string | undefined {
  const tab = state.tabs.find((item) => item.id === state.activeTabId)
  const id =
    ref.kind === 'remote' ? tab?.remoteConversation?.sessionId : tab?.conversation?.sessionId
  return tab && id && isConversationTab(tab, ref, id) ? id : undefined
}

function getDataSourceQueryKey(query: Tab['dataSourceQuery']): string | null {
  if (!query) return null
  return [
    query.sourceId,
    query.collection ?? '',
    query.savedQueryId ? `saved:${query.savedQueryId}` : 'ad-hoc',
  ].join(':')
}

/** 文件夹标签标题：目录名，磁盘根显示为卷名占位。 */
export function folderTitle(path: string): string {
  const name = path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .at(-1)
  return name || '磁盘'
}

function normalizeMessageImage(image: Tab['messageImage']): Tab['messageImage'] | undefined {
  if (!image || typeof image !== 'object') return undefined
  const conversationId = typeof image.conversationId === 'string' ? image.conversationId.trim() : ''
  const imageKey = typeof image.imageKey === 'string' ? image.imageKey.trim() : ''
  const name = typeof image.name === 'string' ? image.name.trim() : ''
  if (!conversationId || !imageKey || !name) return undefined
  const assetId =
    typeof image.assetId === 'string' && image.assetId.trim() ? image.assetId.trim() : undefined
  const sourceUrl = safeHttpsImageUrl(image.sourceUrl) ?? undefined
  return {
    conversationId,
    imageKey,
    ...(assetId ? { assetId } : {}),
    ...(sourceUrl ? { sourceUrl } : {}),
    name,
  }
}

function isRestorableMessageImageTab(tab: Tab): boolean {
  if (tab.messageImage === undefined) return true
  const normalized = normalizeMessageImage(tab.messageImage)
  return Boolean(normalized && (normalized.assetId || normalized.sourceUrl))
}

export function normalizePersistedTab(tab: Tab): Tab {
  const {
    circuit: _circuit,
    circuitRoot: _circuitRoot,
    manuscriptGoal: _goal,
    manuscriptRequest: _request,
    browserSaveError: _error,
    fromGlobalSearch: _fromSearch,
    folderView: _folderView,
    messageImage: rawMessageImage,
    ...persisted
  } = stripLiveTerminalRecord(tab)
  const messageImage = normalizeMessageImage(rawMessageImage)
  return {
    ...persisted,
    ...(tab.scheduledTask?.prefill
      ? {
          scheduledTask: { taskId: tab.scheduledTask.taskId, draftKey: tab.scheduledTask.draftKey },
        }
      : {}),
    ...(tab.type === 'workspace-home' ? { settingsSection: undefined } : {}),
    dirty: false,
    webResourceRef: tab.webResourceRef ? { accountId: tab.webResourceRef.accountId } : undefined,
    ...(messageImage ? { messageImage } : {}),
  }
}

function isRestorableBrowserTab(tab: Tab): boolean {
  return tab.type !== 'browser' || isValidBrowserTabMode(tab)
}

function tabGroup(tab: Tab): number {
  if (tab.type === 'workspace-home') return 0
  return tab.pinned ? 1 : 2
}

function compareTabGroups(a: Tab, b: Tab): number {
  return tabGroup(a) - tabGroup(b)
}

/** 普通新建插在当前标签右侧；当前是首页或固定标签时插到普通标签最前。 */
function insertNewOrdinaryTab(tabs: Tab[], activeTabId: string | null, newTab: Tab): Tab[] {
  const firstOrdinaryIdx = tabs.findIndex((tab) => tabGroup(tab) >= 2)
  const minIdx = firstOrdinaryIdx === -1 ? tabs.length : firstOrdinaryIdx
  const activeIdx = activeTabId ? tabs.findIndex((tab) => tab.id === activeTabId) : -1
  const insertIdx = activeIdx === -1 ? tabs.length : Math.max(activeIdx + 1, minIdx)
  const next = [...tabs]
  next.splice(insertIdx, 0, newTab)
  return next
}

function writingKey(writing?: WritingTabRef) {
  return writing && manuscriptPath(writing)
}

function normalizeTabsSnapshot(
  value: unknown,
  workspaceRef?: WorkspaceRef,
): Pick<TabState, 'tabs' | 'activeTabId'> | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as { tabs?: Tab[]; activeTabId?: string | null }
  const restored = (parsed.tabs ?? [])
    .filter((tab): tab is Tab => Boolean(tab?.id && tab.type && tab.title && tab.icon))
    // 旧快照未绑定的页面在首次创建 View 前申请可保存环境；Profile-only 或引用冲突的非法旧状态仍不得恢复。
    .filter(isRestorableBrowserTab)
    .filter(
      (tab, index, all) =>
        tab.type !== 'custom-capability' ||
        ((workspaceRef ?? tab.workspaceRef) &&
          (workspaceRef ?? tab.workspaceRef)?.kind !== 'global' &&
          capabilityIdSchema.safeParse(tab.capabilityId).success &&
          all.findIndex((t) => t.type === tab.type && t.capabilityId === tab.capabilityId) ===
            index),
    )
    .map((tab) => {
      // Restore the former document tab identifier and only keep unsaved affair edits.
      if (String(tab.type) !== 'work-task') return tab
      const { workTaskDraft, ...rest } = tab as Tab & { workTaskDraft?: Tab['affairDraft'] }
      return {
        ...rest,
        type: 'project-document' as const,
        affairDraft: workTaskDraft?.kind === 'affair' ? workTaskDraft : undefined,
      }
    })
    .filter((tab) => !obsoleteTaskForm(tab))
    .filter((tab) => tab.tabScope === undefined && tab.type !== 'project-hub' && !tab.hubPath)
    // 已移除的工作台页面不再恢复为空白标签。
    .filter((tab) => !['wechat-inbox', 'agent-role', 'agent-profile'].includes(tab.type))
    .filter((tab) => {
      const target = workspaceRef ?? (tab.remoteFile ? tab.workspaceRef : undefined)
      return target ? tabMatchesWorkspace(tab, target) : !tab.remoteFile
    })
    .map((tab) => (workspaceRef && !tab.workspaceRef ? { ...tab, workspaceRef } : tab))
    .filter(
      (tab) =>
        tab.type !== 'promotion' ||
        (tab.workspaceRef &&
          tab.workspaceRef.kind !== 'global' &&
          validPromotion(tab.promotionStage, tab.writing)),
    )
    .filter(
      (tab) =>
        tab.type !== 'scheduled-task' ||
        Boolean(readTaskEdits(tab)) ||
        (typeof tab.scheduledTask?.taskId === 'string' && Boolean(tab.scheduledTask.taskId)),
    )
    .filter(restorablePublishingTab)
    .filter(isRestorableMessageImageTab)
    .map((tab) =>
      tab.messageImage ? { ...tab, messageImage: normalizeMessageImage(tab.messageImage) } : tab,
    )
    .map(stripLiveTerminalRecord)
    .map(normalizeFileTab)
    .map(normalizeDesktopIdentityTab)
    .map(normalizeDesktopCaptureTab)

  const homeKey = (tab: Tab) =>
    workspaceRefKey(tab.workspaceRef ?? workspaceRef ?? workspaceRefFromKey(null))
  const homes = new Map<string | null, Tab>()
  for (const tab of restored) {
    if (tab.type !== 'workspace-home') continue
    const key = homeKey(tab)
    if (!homes.has(key) || tab.id === parsed.activeTabId) homes.set(key, tab)
  }
  const writingPages = new Map<string, Tab>()
  const pageKey = (tab: Tab) => JSON.stringify([homeKey(tab), writingKey(tab.writing)])
  for (const tab of restored) {
    if (tab.type !== 'promotion' || tab.promotionStage !== 'drafts') continue
    const key = pageKey(tab)
    if (!writingPages.has(key) || tab.id === parsed.activeTabId) writingPages.set(key, tab)
  }
  const drives = new Map<string | null, Tab>()
  for (const tab of restored)
    if (
      tab.type === 'cloud-storage' &&
      tab.workspaceRef?.kind === 'local' &&
      (!drives.has(homeKey(tab)) || parsed.activeTabId === tab.id)
    )
      drives.set(homeKey(tab), tab)
  const normalized = restored
    .filter((tab) => tab.type !== 'cloud-storage' || drives.get(homeKey(tab)) === tab)
    .map((tab) =>
      tab.type === 'cloud-storage'
        ? {
            ...tab,
            title: '云盘 · Google Drive',
            icon: '☁',
            driveView: driveView.safeParse(tab.driveView).data,
          }
        : tab,
    )
    .filter(
      (tab) =>
        tab.type !== 'promotion' ||
        tab.promotionStage !== 'drafts' ||
        writingPages.get(pageKey(tab)) === tab,
    )
    .map((tab) =>
      tab.type === 'promotion' && tab.writing
        ? { ...tab, dirty: Boolean(tab.writing.outline || tab.writing.body) }
        : tab,
    )
    .filter((tab) => String(tab.type) !== 'owner')
    .filter((tab) => tab.type !== 'workspace-home' || homes.get(homeKey(tab)) === tab)
    .map((tab) =>
      tab.type === 'workspace-home'
        ? { ...normalizePersistedTab(tab), pinned: true, title: '项目首页', icon: '⌂' }
        : tab.type === 'settings' && tab.settingsSection === 'workspace' && tab.workspaceRef
          ? { ...tab, title: workspaceSettingsTitle(tab.workspaceRef) }
          : tab,
    )
  const tabs = mergeHostingTabs(
    normalized.map((tab) => ({ ...tab, ...migrateHostingTab(tab.type) })),
    parsed.activeTabId,
  )
  tabs.sort(compareTabGroups)
  if (tabs.length === 0 && Array.isArray(parsed.tabs)) return { tabs: [], activeTabId: null }
  if (tabs.length === 0) return null
  const activeTabId =
    parsed.activeTabId && tabs.some((tab) => tab.id === parsed.activeTabId)
      ? parsed.activeTabId
      : tabs[0].id
  return { tabs, activeTabId }
}

export function workspaceSelection(
  state: Pick<TabState, 'tabScope' | 'activeTabId' | 'selections'>,
) {
  return state.tabScope === undefined
    ? state.activeTabId
    : (state.selections.get(undefined) ?? null)
}

function saveStoredTabs(state: TabState): void {
  try {
    if (isWorkspaceStateRestoring()) return
    const activeWorkspaceKey = getWorkspaceStateKey()
    const projectTabs = state.tabs
      .filter(restorablePublishingTab)
      .filter(isRestorableMessageImageTab)
      .filter(isRestorableBrowserTab)
      .filter((tab) => Boolean(tab.workspaceRef) && belongsToWorkspace(tab, activeWorkspaceKey))
      .map(normalizePersistedTab)
    const selected = workspaceSelection(state)
    const projectActiveTabId =
      selected && projectTabs.some((tab) => tab.id === selected)
        ? selected
        : (projectTabs[0]?.id ?? null)

    syncWorkbenchTabProjection({
      workspaceKey: activeWorkspaceKey,
      ownerKey: getWorkspaceStateOwnerKey(),
      tabs: projectTabs,
      activeTabId: projectActiveTabId,
    })
  } catch {
    // WorkspaceState 镜像失败不应影响当前 Tab 状态。
  }
}

/** 打开 Tab 的选项 */
interface OpenTabOptions {
  /** 复用正常去重和插入逻辑，仅返回命中的 Tab，不切换选中项。 */
  background?: (id: string, created: boolean) => void
  desktopMode?: Tab['desktopMode']
  desktopTarget?: Tab['desktopTarget']
  hubPath?: string[]
  type: TabType
  title: string
  icon: string
  filePath?: string
  /** 会话已发送图片预览引用 */
  messageImage?: Tab['messageImage']
  /** ADR 0082: `filePath` is a local file outside the project. */
  localExternal?: true
  matchedLocalRoot?: string
  localPreviewReason?: string
  /** ADR 0082: 文件夹标签浏览的本机目录。 */
  folderBrowser?: Tab['folderBrowser']
  remoteFile?: Tab['remoteFile']
  /** 复制编辑器 Tab 时的种子内容（仅激活创建时消费一次） */
  initialContent?: string
  /** 新建/复制浏览器 Tab 时的初始 URL（仅激活创建时消费一次） */
  initialUrl?: string
  /** 浏览器持久化 Profile，用于隔离平台登录态。 */
  dashboard?: Tab['dashboard']
  browserProfile?: string | null
  browserSaveError?: string
  fromGlobalSearch?: boolean
  /** 项目网站账号资源引用。 */
  webResourceRef?: Tab['webResourceRef']
  /** 尚未保存的网站账号草稿引用。 */
  webResourceDraftRef?: Tab['webResourceDraftRef']
  /** 从快照重建时的视图模式/缩放（仅激活创建时消费一次） */
  restore?: {
    viewMode: 'desktop' | 'mobile'
    zoomMode: 'fit' | 'manual'
    manualZoom: number
    history?: string[]
    historyIndex?: number
  }
  /** 通用会话 Tab 引用 */
  conversation?: ConversationTabRef
  /** CCLink 远程会话 Tab 引用 */
  remoteConversation?: Tab['remoteConversation']
  /** 本项目内的独立前端标识 */
  hostingEntryId?: string
  frontendId?: string
  driveView?: Tab['driveView']
  hostingTarget?: Tab['hostingTarget']
  capabilityId?: string
  /** 设置页目标分组 */
  settingsSection?: string
  /** Gerber 生产包层预览 */
  hardwareGerber?: Tab['hardwareGerber']
  /** Terminal 工作现场 */
  terminal?: Tab['terminal']
  /** Terminal 只读历史记录 */
  terminalRecord?: Tab['terminalRecord']
  /** 数据源查询现场 */
  dataSourceQuery?: Tab['dataSourceQuery']
  /** 定时任务编辑现场 */
  scheduledTask?: Tab['scheduledTask']
  /** 网站与账号资源详情 */
  webResource?: Tab['webResource']
  /** 持久网页事务详情 */
  webAffair?: Tab['webAffair']
  /** 文章发布事务控制页 */
  articlePublishing?: Tab['articlePublishing']
  promotionStage?: Tab['promotionStage']
  writing?: WritingTabRef
  /** 宣发视频工程详情 */
  mediaProject?: Tab['mediaProject']
  companyWorkspace?: Tab['companyWorkspace']
  companyAccounts?: Tab['companyAccounts']
  /** 交办的未保存编辑 */
  affairDraft?: Tab['affairDraft']
  /** 强制新建，跳过所有去重 */
  forceNew?: boolean
  /** 显式指定 Tab 归属；缺省使用当前工作空间。 */
  workspaceRef?: Tab['workspaceRef']
}

interface TabState {
  tabScope?: string
  selections: Map<string | undefined, string | null>
  mergeHostScopes: (host: Pick<SshHost, 'id' | 'name' | 'links'>) => void
  /** `homeTitle` names the overview Tab of a host scope. */
  selectScope: (scope?: string, homeTitle?: string) => void
  /** 打开的 Tab 列表 */
  tabs: Tab[]
  /** 当前激活的 Tab ID */
  activeTabId: string | null
  /** 请求聚焦地址栏的浏览器 Tab ID（瞬态 UI 请求，不持久化） */
  addressFocusRequestTabId: string | null

  // --- Actions ---
  requestAddressFocus: (tabId: string) => void
  clearAddressFocusRequest: (tabId?: string) => void
  /** 打开新 Tab */
  openTab: (options: OpenTabOptions) => void
  /** 按已分配的 ID 接纳网页，允许先登记后台 Tab，再激活。 */
  adoptBrowserRuntimeTab: (options: {
    filePath?: string
    icon?: string
    id: string
    title: string
    initialUrl: string
    browserProfile: string | null
    browserSaveError?: string
    webResourceRef?: Tab['webResourceRef']
    webResourceDraftRef?: Tab['webResourceDraftRef']
    workspaceRef: NonNullable<Tab['workspaceRef']>
    activate: boolean
    tabScope?: string
  }) => boolean
  /** 关闭 Tab */
  closeTab: (id: string) => void
  setTabPinned: (id: string, pinned: boolean) => void
  /** 激活 Tab */
  activateTab: (id: string | null) => void
  /** 拖拽排序：把 fromId 移动到 toId 的位置 */
  reorderTabs: (fromId: string, toId: string) => void
  /** 把 Tab 放回指定位置（恢复已关闭 Tab 用），不跨越首页/固定/普通分组。 */
  placeTabAt: (id: string, index: number) => void
  /** 更新 Tab 标题 */
  setEditorPresentation: (id: string, mode: 'markdown' | 'source') => void
  setDesktopTarget: (id: string, title: string, target: NonNullable<Tab['desktopTarget']>) => void
  setDesktopMode: (id: string, mode: NonNullable<Tab['desktopMode']>) => void
  setDesktopCapture: (
    id: string,
    title: string,
    capture: NonNullable<Tab['desktopCapture']>,
  ) => void
  setDesktopView: (id: string, view: NonNullable<Tab['desktopView']>) => void
  /** ADR 0082: 文件夹标签进入另一个本机目录或切换隐藏文件；标题跟随目录名。 */
  setFolderBrowser: (
    id: string,
    folderBrowser: NonNullable<Tab['folderBrowser']>,
    direction?: 'back' | 'forward',
  ) => void
  setFolderView: (
    id: string,
    patch: Partial<Pick<NonNullable<Tab['folderView']>, 'filter' | 'icons'>>,
  ) => void
  setDesktopDisplay: (id: string, display: NonNullable<Tab['desktopDisplay']>) => void
  /** 改远程桌面标签的简称 / 颜色；传 null 恢复自动。 */
  setDesktopIdentity: (id: string, identity: Tab['desktopIdentity'] | null) => void
  bindRemoteDraft: (ref: RemoteWorkspaceRef, id: string, title?: string) => void
  rebindRemoteSession: (
    ref: RemoteWorkspaceRef,
    fromId: string | null,
    toId: string,
    tabId?: string,
    title?: string,
  ) => void
  setDriveView: (id: string, view: NonNullable<Tab['driveView']>) => void
  updateTabTitle: (id: string, title: string) => void
  /** 更新 Tab dirty 状态 */
  setRemoteTextPreview: (id: string, available: boolean) => void
  updateWriting: (id: string, update: (writing: WritingTabRef) => WritingTabRef) => void
  updateTabDirty: (id: string, dirty: boolean) => void
  setDashboard: (id: string, dashboard: Tab['dashboard'], initialUrl?: string) => void
  setHostingBrowser: (
    id: string,
    fields: Pick<Tab, 'hostingEntryId' | 'hostingEntryUrl' | 'hostingNarrow'>,
  ) => void
  setTabLayout: (id: string, layout: 'standard' | 'focus') => void
  /** 远程文件或目录重命名后同步相关 Tab。 */
  rebaseRemoteFilePaths: (ref: RemoteWorkspaceRef, oldPrefix: string, newPrefix: string) => void
  /** 远程文件或目录删除后关闭相关 Tab。 */
  closeRemoteFilePaths: (ref: RemoteWorkspaceRef, pathPrefix: string) => void
  /** 更新 Terminal Tab 的运行态 */
  updateTabTerminal: (id: string, terminal: NonNullable<Tab['terminal']>) => void
  /** 使用主进程 session 事实源校准 Terminal Tab 的可见投影。 */
  reconcileTerminalSession: (session: TerminalSessionSnapshot) => void
  /** 更新 Tab 关联的文件路径（Save-As 后回填） */
  updateTabFilePath: (
    id: string,
    filePath: string,
    ownership: Pick<Tab, 'localExternal' | 'matchedLocalRoot'>,
    view?: Pick<Tab, 'title' | 'icon' | 'type' | 'dirty'>,
  ) => void
  /** 新任务首次保存后，将草稿 Tab 绑定到持久化任务。 */
  updateTabScheduledTask: (id: string, scheduledTask: NonNullable<Tab['scheduledTask']>) => void
  /** 新事务草稿和持久事务共用同一 Tab；创建成功后原地绑定事务。 */
  updateTabWebAffair: (id: string, webAffair: NonNullable<Tab['webAffair']>) => void
  setAffairDraft: (id: string, draft: Tab['affairDraft']) => void
  /** 从“最近关闭”恢复：补回 openTab 不接收的展示字段（远程桌面目标、布局等）。 */
  restoreTabFields: (
    id: string,
    fields: Pick<
      Tab,
      | 'designView'
      | 'desktopMode'
      | 'desktopCapture'
      | 'desktopTarget'
      | 'desktopIdentity'
      | 'desktopView'
      | 'desktopDisplay'
      | 'workbenchLayout'
      | 'editorPresentation'
    >,
  ) => void
  /** 新建文章发布页保存后原地绑定唯一持久事务。 */
  updateTabArticlePublishing: (
    id: string,
    articlePublishing: NonNullable<Tab['articlePublishing']>,
  ) => void
  bindBrowserEnvironment: (
    id: string,
    fields: Pick<Tab, 'browserProfile' | 'webResourceDraftRef' | 'browserSaveError'>,
  ) => void
  /** 将网站账号草稿原地转为正式 Browser Tab。 */
  bindWebResourceDraft: (
    id: string,
    binding: {
      title: string
      initialUrl: string
      browserProfile: string
      webResourceRef: NonNullable<Tab['webResourceRef']>
    },
  ) => void
  /** 文件或目录移动后批量同步相关 Tab 路径。 */
  rebaseFilePaths: (oldPrefix: string, newPrefix: string) => void
  /** 复制 Tab（浏览器克隆 URL；编辑器克隆内容为未命名副本） */
  duplicateTab: (id: string) => void
  /** 获取当前活跃 Tab */
  getActiveTab: () => Tab | undefined
  /** 从主进程 WorkspaceState 恢复 Tab 列表；独立窗口持有的 Tab 可跨项目切换保留。 */
  hydrateFromWorkspaceState: (
    value: unknown,
    options?: { preserveTabIds?: string[]; workspaceRef?: WorkspaceRef },
  ) => void
}

export const useTabStore = create<TabState>((set, get) => ({
  // 项目 Tab 由 WorkspaceState 恢复；localStorage 只作为短期镜像写入，不再作为启动种子。
  tabs: DEFAULT_TABS,
  tabScope: undefined,
  selections: new Map(),
  mergeHostScopes: (host) =>
    set((state) => {
      const into = hostScope(host.id)
      const from = linkedHostKeys(host.links).map(hostScope)
      if (!from.length) return state
      const migrating = (scope?: string) => !!scope && from.includes(scope)
      if (
        !migrating(state.tabScope) &&
        !state.tabs.some((tab) => migrating(tab.tabScope)) &&
        !from.some((scope) => state.selections.has(scope))
      )
        return state
      const home =
        state.tabs.find((tab) => tab.tabScope === into && tab.type === 'workspace-home') ??
        state.tabs.find((tab) => migrating(tab.tabScope) && tab.type === 'workspace-home')
      const tabs = state.tabs.flatMap((tab) => {
        if (!migrating(tab.tabScope)) return [tab]
        if (tab.type === 'workspace-home' && tab !== home) return []
        return [
          {
            ...tab,
            tabScope: into,
            ...(tab.type === 'remote-desktop' && tab.desktopTarget?.hostKey
              ? {
                  desktopTarget: {
                    ...tab.desktopTarget,
                    hostKey: 'ssh:' + host.id,
                    hostName: host.name,
                  },
                }
              : {}),
          },
        ]
      })
      const resolve = (id?: string | null) =>
        tabs.find((tab) => tab.id === id)?.id ?? home?.id ?? null
      const selections = new Map(state.selections)
      const tabScope = migrating(state.tabScope) ? into : state.tabScope
      for (const scope of from) {
        if (tabScope !== into && !selections.has(into) && selections.has(scope))
          selections.set(into, resolve(selections.get(scope)))
        selections.delete(scope)
      }
      if (tabScope === into) selections.delete(into)
      return {
        tabs,
        tabScope,
        selections,
        activeTabId: migrating(state.tabScope) ? resolve(state.activeTabId) : state.activeTabId,
      }
    }),
  selectScope: (scope, homeTitle) => {
    const state = get()
    if (state.tabScope === scope) return
    const key = workspaceRefKey(currentTabWorkspace())
    const selections = new Map(state.selections).set(state.tabScope, state.activeTabId)
    const visible = state.tabs.filter((tab) => belongsToWorkspace(tab, key, scope))
    const selected = selections.get(scope)
    selections.delete(scope)
    const activeTabId = visible.find((tab) => tab.id === selected)?.id ?? visible[0]?.id ?? null
    set({ tabScope: scope, selections, activeTabId, addressFocusRequestTabId: null })
    if (scope !== undefined && !visible.some((tab) => tab.type === 'workspace-home')) {
      get().openTab(
        hostIdFromScope(scope) === undefined
          ? { type: 'workspace-home', title: '研发总览', icon: '⌂', hubPath: ['home'] }
          : { type: 'workspace-home', title: homeTitle ?? '主机概览', icon: '⌂' },
      )
      if (activeTabId) get().activateTab(activeTabId)
    }
  },
  activeTabId: null,
  addressFocusRequestTabId: null,

  requestAddressFocus: (tabId) => set({ addressFocusRequestTabId: tabId }),
  clearAddressFocusRequest: (tabId) =>
    set((state) =>
      !tabId || state.addressFocusRequestTabId === tabId
        ? { addressFocusRequestTabId: null }
        : state,
    ),

  openTab: (input) => {
    if (obsoleteTaskForm(input)) return
    input = legacyTaskTab(input)
    const {
      type,
      hubPath,
      title,
      icon,
      filePath,
      messageImage,
      localExternal,
      matchedLocalRoot,
      localPreviewReason,
      folderBrowser,
      remoteFile,
      initialContent,
      initialUrl,
      browserProfile,
      browserSaveError,
      fromGlobalSearch,
      webResourceRef,
      webResourceDraftRef,
      restore,
      conversation,
      remoteConversation,
      hostingEntryId,
      frontendId,
      hostingTarget,
      capabilityId,
      settingsSection,
      hardwareGerber,
      terminal,
      terminalRecord,
      dataSourceQuery,
      scheduledTask,
      webResource,
      webAffair,
      articlePublishing,
      promotionStage,
      writing,
      mediaProject,
      companyWorkspace,
      companyAccounts,
      affairDraft,
      forceNew,
      workspaceRef,
    } = input
    const active = currentTabWorkspace()
    const resolvedWorkspaceRef = workspaceRef ?? active
    if (type === 'cloud-storage' && resolvedWorkspaceRef.kind !== 'local') return
    if (
      type === 'promotion' &&
      (resolvedWorkspaceRef.kind === 'global' || !validPromotion(promotionStage, writing))
    )
      return
    const key = workspaceRefKey(active)
    if (
      !tabMatchesWorkspace(
        {
          type,
          workspaceRef: resolvedWorkspaceRef,
          filePath,
          localExternal,
          folderBrowser,
          hardwareGerber,
          remoteFile,
          terminal,
          terminalRecord,
          conversation,
        },
        active,
      )
    )
      return
    // Studio 设置是顶栏独立页面，不再作为 Tab 打开；项目设置（workspace）仍是项目 Tab。
    if (
      type === 'settings' &&
      settingsSection !== 'workspace' &&
      settingsSection !== 'personalization'
    ) {
      useAppPageStore.getState().openSettings(settingsSection)
      return
    }
    // 与原先设置 Tab 的行为一致：从设置页里打开其它 Tab 时回到工作台显示它。
    const scope = get().tabScope
    if ((type === 'project-hub' || hubPath) && scope === undefined) return
    if (!restore && !input.background) {
      const app = useAppPageStore.getState()
      if (scope !== undefined && hostIdFromScope(scope) === undefined) {
        if (app.page !== 'project-hub') app.openProjectHub()
      } else if (app.page !== 'workbench' || app.settingsIntent === 'settings') {
        const leavingSettings = app.page === 'settings' || app.settingsIntent === 'settings'
        app.showWorkbench()
        if (leavingSettings && useAppPageStore.getState().page === 'settings') {
          const settingsKey = key
          void waitForSettingsNavigationIdle().then(() => {
            if (useAppPageStore.getState().page !== 'workbench') return
            const rebound =
              input.workspaceRef && workspaceRefKey(input.workspaceRef) === settingsKey
                ? { ...input, workspaceRef: undefined }
                : input
            get().openTab(rebound)
          })
          return
        }
      }
    }
    if (
      type === 'browser' &&
      !isValidBrowserTabMode({ browserProfile, webResourceRef, webResourceDraftRef })
    ) {
      throw new Error('拒绝创建 Browser Profile 与账号归属不一致的本地 Tab')
    }
    const resolveTab = (state: TabState): Partial<TabState> => {
      // Detached windows may keep another project's descriptors alive.
      const tabScope = state.tabScope
      const scoped = state.tabs.filter((tab) => belongsToWorkspace(tab, key, tabScope))
      if (type === 'project-hub' && hubPath) {
        const existing = scoped.find((tab) => tab.hubPath?.at(-1) === hubPath.at(-1))
        if (existing)
          return {
            activeTabId: existing.id,
            tabs: state.tabs.map((tab) => (tab === existing ? { ...tab, hubPath, title } : tab)),
          }
      }
      // 同一本机目录只保留一个文件夹标签。
      if (type === 'folder-browser' && folderBrowser) {
        const existing = scoped.find(
          (tab) => tab.type === 'folder-browser' && tab.folderBrowser?.path === folderBrowser.path,
        )
        if (existing) return { activeTabId: existing.id }
      }
      // forceNew 跳过允许多开的 Tab 去重
      if (type === 'promotion') {
        const existing = scoped.find(
          (tab) =>
            tab.type === type &&
            tab.promotionStage === promotionStage &&
            writingKey(tab.writing) === writingKey(writing),
        )
        if (existing) return { activeTabId: existing.id }
      }
      if (type === 'custom-capability') {
        if (
          resolvedWorkspaceRef.kind === 'global' ||
          !capabilityIdSchema.safeParse(capabilityId).success
        )
          return state
        const existing = scoped.find((t) => t.type === type && t.capabilityId === capabilityId)
        if (existing) return { activeTabId: existing.id }
      }
      if (type === 'workspace-frontend') {
        if (!frontendId) return state
        const existing = scoped.find((t) => t.type === type && t.frontendId === frontendId)
        if (existing) return { activeTabId: existing.id }
      }
      if (
        !forceNew ||
        (type === 'article-publishing' && articlePublishing?.submission) ||
        type === 'workspace-home' ||
        type === 'app-development' ||
        type === 'frontend-hosting' ||
        type === 'cloud-storage' ||
        type === 'backend-hosting'
      ) {
        if (
          type === 'app-development' ||
          type === 'workspace-progress' ||
          type === 'cloud-storage' ||
          type === 'frontend-hosting' ||
          type === 'backend-hosting' ||
          type === 'company-accounts' ||
          type === 'company-workspace' ||
          type === 'workspace-home'
        ) {
          const existing = scoped.find(
            (tab) =>
              tab.type === type &&
              (type !== 'backend-hosting' ||
                companyProductId(tab.hostingTarget) === companyProductId(hostingTarget)),
          )
          if (existing)
            return {
              tabs: state.tabs.map((tab) =>
                tab.id === existing.id
                  ? {
                      ...tab,
                      ...(type === 'workspace-home' ? { title, settingsSection } : {}),
                      ...(hostingTarget ? { hostingTarget, title } : {}),
                      companyWorkspace: companyWorkspace ?? tab.companyWorkspace,
                      companyAccounts: companyAccounts ?? tab.companyAccounts,
                    }
                  : tab,
              ),
              activeTabId: existing.id,
            }
        }
        if (type === 'browser' && webResourceRef) {
          const existing = scoped.find(
            (tab) =>
              tab.type === 'browser' && tab.webResourceRef?.accountId === webResourceRef.accountId,
          )
          if (existing) return { activeTabId: existing.id }
        }
        // 零件选择页（尚未指定零件目录）每个工作空间只保留一个。
        if (type === 'part' && !filePath) {
          const existing = scoped.find((tab) => tab.type === 'part' && !tab.filePath)
          if (existing) return { activeTabId: existing.id }
        }
        // 会话已发送图片按会话与图片标识去重。
        if (type === 'file-preview' && messageImage) {
          const existing = scoped.find(
            (tab) =>
              tab.type === 'file-preview' && tab.messageImage?.imageKey === messageImage.imageKey,
          )
          if (existing) {
            return {
              activeTabId: existing.id,
              tabs:
                messageImage.dataUrl && !existing.messageImage?.dataUrl
                  ? state.tabs.map((tab) =>
                      tab.id === existing.id
                        ? { ...tab, messageImage: { ...existing.messageImage!, ...messageImage } }
                        : tab,
                    )
                  : state.tabs,
            }
          }
        }
        // HTML 可同时保留浏览器预览和源码文本；其他文件仍按 filePath 去重。
        if (filePath) {
          const existing = scoped.find((tab) => {
            if (type === 'remote-file' && remoteFile) {
              return (
                resolvedWorkspaceRef.kind === 'remote' &&
                remoteFileTabWithin(tab, resolvedWorkspaceRef, remoteFile.path) &&
                tab.remoteFile.viewOnly === remoteFile.viewOnly &&
                tab.remoteFile.path === remoteFile.path
              )
            }
            return (
              tab.type !== 'remote-file' &&
              tab.filePath === filePath &&
              (!isHtmlFilePath(filePath) || tab.type === type)
            )
          })
          if (existing) {
            if (type === 'remote-file')
              return {
                activeTabId: existing.id,
                tabs: state.tabs.map((tab) =>
                  tab.id === existing.id
                    ? { ...tab, remoteFile, editorPresentation: undefined }
                    : tab,
                ),
              }
            const nextTabs = state.tabs.map((tab) =>
              tab.id === existing.id
                ? {
                    ...tab,
                    type,
                    title,
                    icon,
                    // A fresh open uses the body. Activating an existing tab alone preserves its view.
                    editorPresentation:
                      type === 'editor' && isMarkdownDocumentPath(filePath)
                        ? undefined
                        : tab.editorPresentation,
                    dirty: type === tab.type ? tab.dirty : false,
                    initialUrl: type === 'browser' ? initialUrl : tab.initialUrl,
                    initialContent:
                      type === 'model' || type === 'file-preview' ? undefined : tab.initialContent,
                    hardwareGerber,
                  }
                : tab,
            )
            return { tabs: nextTabs, activeTabId: existing.id }
          }
        } else if (type === 'settings') {
          const existing = scoped.find(
            (t) => t.type === 'settings' && t.settingsSection === settingsSection,
          )
          if (existing) {
            const nextTabs = state.tabs.map((tab) =>
              tab.id === existing.id
                ? {
                    ...tab,
                    title,
                    icon,
                    settingsSection,
                  }
                : tab,
            )
            return { tabs: nextTabs, activeTabId: existing.id }
          }
        } else if (type === 'conversation' && conversation) {
          // 会话按来源和会话 ID 去重。
          const targetKey = getConversationKey({ type, conversation })
          const existing = scoped.find((tab) => getConversationKey(tab) === targetKey)
          if (existing) {
            return { activeTabId: existing.id }
          }
        } else if (type === 'remote-conversation' && remoteConversation) {
          const existing = scoped.find((tab) =>
            isConversationTab(tab, resolvedWorkspaceRef, remoteConversation.sessionId),
          )
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'hardware-gerber' && hardwareGerber) {
          const existing = scoped.find(
            (t) =>
              t.type === 'hardware-gerber' &&
              t.hardwareGerber?.workspacePath === hardwareGerber.workspacePath &&
              t.hardwareGerber?.packagePath === hardwareGerber.packagePath &&
              (t.hardwareGerber?.entry ?? '') === (hardwareGerber.entry ?? ''),
          )
          if (existing) {
            return { activeTabId: existing.id }
          }
        } else if (type === 'data-source-query' && dataSourceQuery) {
          const targetKey = getDataSourceQueryKey(dataSourceQuery)
          const existing = scoped.find(
            (t) =>
              t.type === 'data-source-query' &&
              getDataSourceQueryKey(t.dataSourceQuery) === targetKey,
          )
          if (existing) {
            return { activeTabId: existing.id }
          }
        } else if (type === 'scheduled-task' && scheduledTask?.taskId) {
          const existing = scoped.find(
            (tab) =>
              tab.type === 'scheduled-task' && tab.scheduledTask?.taskId === scheduledTask.taskId,
          )
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'web-resource' && webResource) {
          const existing = scoped.find(
            (tab) =>
              tab.type === 'web-resource' && tab.webResource?.accountId === webResource.accountId,
          )
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'web-affair' && webAffair) {
          const existing = scoped.find((tab) => {
            if (tab.type !== 'web-affair' || !tab.webAffair) return false
            if (webAffair.affairId) return tab.webAffair.affairId === webAffair.affairId
            return tab.webAffair.affairId === null
          })
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'article-publishing' && articlePublishing) {
          const existing = scoped.find((tab) => {
            if (tab.type !== 'article-publishing' || !tab.articlePublishing) return false
            return matchesPublishingTab(tab.articlePublishing, articlePublishing)
          })
          if (existing) {
            const bind =
              articlePublishing.affairId &&
              ((articlePublishing.submission &&
                (!existing.articlePublishing?.submission ||
                  existing.articlePublishing.affairId !== articlePublishing.affairId)) ||
                (articlePublishing.fromPromotion &&
                  !existing.articlePublishing?.fromPromotion &&
                  !existing.articlePublishing?.submission))
            return {
              activeTabId: existing.id,
              ...(bind && {
                tabs: state.tabs.map((tab) =>
                  tab.id === existing.id ? { ...tab, articlePublishing, title } : tab,
                ),
              }),
            }
          }
        } else if (type === 'media-production' && mediaProject) {
          const targetVersion = mediaProject.versionId ?? 'current'
          const existing = scoped.find(
            (tab) =>
              tab.type === 'media-production' &&
              tab.mediaProject?.projectId === mediaProject.projectId &&
              (tab.mediaProject?.versionId ?? 'current') === targetVersion,
          )
          if (existing) return { activeTabId: existing.id }
        }
        // browser / 未命名 editor 不去重 → 可开多个
      }

      const newTab: Tab = {
        id: generateTabId(),
        type,
        title,
        icon,
        workspaceRef: resolvedWorkspaceRef,
        ...(type === 'remote-desktop' && input.desktopMode
          ? { desktopMode: input.desktopMode }
          : {}),
        ...(type === 'remote-desktop' && input.desktopTarget
          ? { desktopTarget: input.desktopTarget }
          : {}),
        ...(tabScope !== undefined &&
        (type === 'browser' ||
          type === 'remote-desktop' ||
          type === 'conversation' ||
          hubPath ||
          hostIdFromScope(tabScope) !== undefined)
          ? { tabScope, hubPath }
          : {}),
        filePath,
        ...(messageImage ? { messageImage } : {}),
        ...(localExternal && filePath ? { localExternal, matchedLocalRoot } : {}),
        ...(localPreviewReason ? { localPreviewReason } : {}),
        ...(type === 'folder-browser' && folderBrowser ? { folderBrowser } : {}),
        remoteFile,
        initialContent,
        initialUrl,
        ...(type === 'browser' && input.dashboard ? { dashboard: input.dashboard } : {}),
        browserProfile,
        browserSaveError,
        ...(fromGlobalSearch ? { fromGlobalSearch: true } : {}),
        webResourceRef,
        webResourceDraftRef,
        restore,
        conversation,
        remoteConversation,
        hostingEntryId,
        hostingEntryUrl: hostingEntryId ? initialUrl : undefined,
        frontendId,
        hostingTarget,
        ...(type === 'cloud-storage'
          ? { driveView: driveView.safeParse(input.driveView).data }
          : {}),
        capabilityId,
        settingsSection,
        hardwareGerber,
        terminal,
        terminalRecord,
        dataSourceQuery,
        scheduledTask,
        webResource,
        webAffair,
        articlePublishing,
        ...(type === 'promotion'
          ? {
              promotionStage,
              ...(writing ? { writing, dirty: Boolean(writing.outline || writing.body) } : {}),
            }
          : {}),
        mediaProject,
        companyWorkspace,
        companyAccounts,
        ...(affairDraft ? { affairDraft } : {}),
      }
      return {
        tabs:
          type === 'workspace-home'
            ? [{ ...newTab, pinned: true }, ...state.tabs]
            : restore || isWorkspaceStateRestoring()
              ? [...state.tabs, newTab]
              : insertNewOrdinaryTab(state.tabs, state.activeTabId, newTab),
        activeTabId: newTab.id,
      }
    }
    set((state) => {
      const next = resolveTab(state)
      if (!input.background || next === state || !next.activeTabId) return next
      input.background(next.activeTabId, !state.tabs.some((t) => t.id === next.activeTabId))
      return { ...next, activeTabId: state.activeTabId }
    })
  },

  adoptBrowserRuntimeTab: ({
    filePath,
    icon,
    id,
    title,
    initialUrl,
    browserProfile,
    browserSaveError,
    webResourceRef,
    webResourceDraftRef,
    workspaceRef,
    activate,
    tabScope,
  }) => {
    if (workspaceRefKey(workspaceRef) !== workspaceRefKey(currentTabWorkspace())) return false
    let accepted = false
    set((state) => {
      const bindingIsValid = isValidBrowserTabMode({
        browserProfile,
        webResourceRef,
        webResourceDraftRef,
      })
      if (!bindingIsValid) {
        return state
      }
      const existing = state.tabs.find((tab) => tab.id === id)
      if (existing) {
        accepted =
          existing.type === 'browser' &&
          existing.tabScope === tabScope &&
          workspaceRefKey(existing.workspaceRef ?? workspaceRefFromKey(null)) ===
            workspaceRefKey(workspaceRef) &&
          (existing.browserProfile ?? null) === browserProfile
        return accepted && activate && tabScope === state.tabScope ? { activeTabId: id } : state
      }

      accepted = true
      const tab: Tab = {
        id,
        ...(tabScope !== undefined ? { tabScope } : {}),
        type: 'browser',
        title,
        icon: icon ?? '🌐',
        ...(filePath ? { filePath } : {}),
        initialUrl,
        browserProfile,
        browserSaveError,
        webResourceRef,
        webResourceDraftRef,
        workspaceRef,
      }
      return {
        tabs: isWorkspaceStateRestoring()
          ? [...state.tabs, tab]
          : insertNewOrdinaryTab(state.tabs, state.activeTabId, tab),
        activeTabId: activate && tabScope === state.tabScope ? id : state.activeTabId,
      }
    })
    return accepted
  },

  // Only a create receipt can promote a draft. Never reopen a closed tab or change selection.
  bindRemoteDraft: (ref, id, title) => get().rebindRemoteSession(ref, null, id, undefined, title),

  // Only the initiating tab follows a replacement. A workspace draft is shared with the sidebar.
  rebindRemoteSession: (ref, fromId, toId, tabId, title) => {
    if (!toId || fromId === toId || (fromId !== null && !tabId)) return
    const source = get().tabs.find(
      (tab) => (!tabId || tab.id === tabId) && isConversationTab(tab, ref, fromId),
    )
    if (!source) return
    const existing = get().tabs.find((tab) => isConversationTab(tab, ref, toId))
    if (existing) {
      const active = get().activeTabId === source.id
      get().closeTab(source.id)
      if (active) get().activateTab(existing.id)
      return
    }
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab === source
          ? { ...tab, title: title || tab.title, remoteConversation: { sessionId: toId } }
          : tab,
      ),
    }))
  },

  closeTab: (id) => {
    const closedIdx = get().tabs.findIndex((tab) => tab.id === id)
    const closed = get().tabs[closedIdx]
    if (!closed || closed.type === 'workspace-home') return
    set((state) => {
      const tabs = state.tabs.filter((t) => t.id !== id)
      // 关闭当前 Tab 后优先激活右邻，无右邻则激活左邻。
      const key = workspaceRefKey(currentTabWorkspace())
      const nextNeighbor =
        tabs.slice(closedIdx).find((t) => belongsToWorkspace(t, key, state.tabScope)) ??
        tabs
          .slice(0, closedIdx)
          .reverse()
          .find((t) => belongsToWorkspace(t, key, state.tabScope))
      const activeTabId = state.activeTabId === id ? (nextNeighbor?.id ?? null) : state.activeTabId
      const addressFocusRequestTabId =
        state.addressFocusRequestTabId === id ? null : state.addressFocusRequestTabId
      return { tabs, activeTabId, addressFocusRequestTabId }
    })
    if (closed.type === 'remote-desktop') forgetSource(id)
    if (closed.type === 'scheduled-task') discardTaskEdits(closed)
    if (closed.type === 'browser') {
      const key = closed.workspaceRef ? workspaceRefKey(closed.workspaceRef) : null
      useAgentStore.getState().pruneBrowserMounts(key, (tabId) => tabId === id)
    }
  },

  setTabPinned: (id, pinned) =>
    set((state) => ({
      tabs: state.tabs
        .map((tab) => (tab.id === id && tab.type !== 'workspace-home' ? { ...tab, pinned } : tab))
        .sort(compareTabGroups),
    })),

  activateTab: (id) =>
    set((state) => {
      const target = state.tabs.find((tab) => tab.id === id)
      if (
        !target ||
        !belongsToWorkspace(target, workspaceRefKey(currentTabWorkspace()), state.tabScope)
      )
        return state
      return {
        activeTabId: id,
        addressFocusRequestTabId:
          state.addressFocusRequestTabId && state.addressFocusRequestTabId !== id
            ? null
            : state.addressFocusRequestTabId,
      }
    }),

  reorderTabs: (fromId, toId) => {
    if (fromId === toId) return
    set((state) => {
      const fromIdx = state.tabs.findIndex((t) => t.id === fromId)
      const toIdx = state.tabs.findIndex((t) => t.id === toId)
      if (fromIdx === -1 || toIdx === -1) return state
      if (tabGroup(state.tabs[fromIdx]) !== tabGroup(state.tabs[toIdx])) return state
      const key = workspaceRefKey(currentTabWorkspace())
      if (
        !belongsToWorkspace(state.tabs[fromIdx], key, state.tabScope) ||
        !belongsToWorkspace(state.tabs[toIdx], key, state.tabScope)
      )
        return state
      const next = [...state.tabs]
      const [moved] = next.splice(fromIdx, 1)
      next.splice(toIdx, 0, moved)
      return { tabs: next }
    })
  },

  placeTabAt: (id, index) => {
    set((state) => {
      const fromIdx = state.tabs.findIndex((tab) => tab.id === id)
      if (fromIdx === -1) return state
      const rest = state.tabs.filter((tab) => tab.id !== id)
      const moved = state.tabs[fromIdx]
      const group = tabGroup(moved)
      let lower = 0
      while (lower < rest.length && tabGroup(rest[lower]) < group) lower++
      let upper = lower
      while (upper < rest.length && tabGroup(rest[upper]) === group) upper++
      const target = Math.min(Math.max(index, lower), upper)
      if (target === fromIdx) return state
      rest.splice(target, 0, moved)
      return { tabs: rest }
    })
  },

  setEditorPresentation: (id, mode) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id !== id
          ? tab
          : tab.type === 'remote-file' && tab.remoteFile
            ? {
                ...tab,
                remoteFile: { ...tab.remoteFile, line: undefined },
                editorPresentation: mode === 'source' ? 'source' : undefined,
              }
            : tab.type === 'editor'
              ? { ...tab, editorPresentation: mode }
              : tab,
      ),
    })),
  setFolderView: (id, patch) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'folder-browser'
          ? {
              ...tab,
              folderView: {
                back: [],
                forward: [],
                icons: false,
                filter: '',
                ...tab.folderView,
                ...patch,
              },
            }
          : tab,
      ),
    })),
  setFolderBrowser: (id, folderBrowser, direction) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id || tab.type !== 'folder-browser') return tab
        const path = tab.folderBrowser?.path
        if (!path || path === folderBrowser.path) return { ...tab, folderBrowser }
        const { back = [], forward = [], icons = false } = tab.folderView ?? {}
        const folderView = {
          back: direction === 'back' ? back.slice(0, -1) : [...back, path],
          forward:
            direction === 'back'
              ? [...forward, path]
              : direction === 'forward'
                ? forward.slice(0, -1)
                : [],
          icons,
          filter: '',
        }
        return { ...tab, folderBrowser, folderView, title: folderTitle(folderBrowser.path) }
      }),
    })),

  setDesktopMode: (id, mode) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'remote-desktop'
          ? {
              ...tab,
              desktopMode: mode,
              title: mode === 'vnc' ? '远程桌面' : tab.desktopCapture?.title || '桌面',
            }
          : tab,
      ),
    })),
  setDesktopCapture: (id, title, capture) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'remote-desktop'
          ? normalizeDesktopCaptureTab({
              ...tab,
              title,
              desktopMode: 'local-capture',
              desktopCapture: capture,
            })
          : tab,
      ),
    })),
  setDesktopView: (id, view) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'remote-desktop' ? { ...tab, desktopView: view } : tab,
      ),
    })),
  setDesktopDisplay: (id, display) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'remote-desktop' ? { ...tab, desktopDisplay: display } : tab,
      ),
    })),
  setDesktopIdentity: (id, identity) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id || tab.type !== 'remote-desktop') return tab
        const desktopIdentity = identity ? normalizeDesktopIdentity(identity) : undefined
        const { desktopIdentity: _previous, ...rest } = tab
        return desktopIdentity ? { ...rest, desktopIdentity } : rest
      }),
    })),
  setDesktopTarget: (id, title, target) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'remote-desktop'
          ? {
              ...tab,
              title,
              desktopTarget: tab.desktopTarget?.hostName
                ? { hostName: tab.desktopTarget.hostName, ...target }
                : target,
            }
          : tab,
      ),
    })),
  setDriveView: (id, view) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'cloud-storage'
          ? { ...tab, driveView: driveView.parse(view) }
          : tab,
      ),
    })),
  updateTabTitle: (id, title) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)),
    })),

  setDashboard: (id, dashboard, initialUrl) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.id === id && t.type === 'browser'
          ? { ...t, dashboard, initialUrl: initialUrl ?? t.initialUrl }
          : t,
      ),
    })),
  setHostingBrowser: (id, fields) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id === id && t.type === 'browser' ? { ...t, ...fields } : t)),
    })),
  setTabLayout: (id, layout) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, workbenchLayout: layout } : tab)),
    })),
  setRemoteTextPreview: (id, available) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.remoteFile
          ? { ...tab, remoteTextPreview: available || undefined }
          : tab,
      ),
    })),
  updateWriting: (id, update) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id || tab.type !== 'promotion' || !tab.writing) return tab
        const writing = update(tab.writing)
        return { ...tab, writing, dirty: Boolean(writing.outline || writing.body) }
      }),
    })),
  updateTabDirty: (id, dirty) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)),
    })),

  rebaseRemoteFilePaths: (ref, oldPrefix, newPrefix) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (!remoteFileTabWithin(tab, ref, oldPrefix)) return tab
        const remoteFile = tab.remoteFile
        const path = `${newPrefix}${remoteFile.path.slice(oldPrefix.length)}`
        return {
          ...tab,
          title: path.split(/[\\/]/u).filter(Boolean).pop() ?? path,
          filePath: path,
          remoteFile: { ...remoteFile, path },
        }
      }),
    })),

  closeRemoteFilePaths: (ref, pathPrefix) =>
    set((state) => {
      const tabs = state.tabs.filter((tab) => !remoteFileTabWithin(tab, ref, pathPrefix))
      return {
        tabs,
        activeTabId: tabs.some((tab) => tab.id === state.activeTabId)
          ? state.activeTabId
          : (tabs
              .slice()
              .reverse()
              .find((tab) =>
                belongsToWorkspace(tab, workspaceRefKey(currentTabWorkspace()), state.tabScope),
              )?.id ?? null),
      }
    }),

  updateTabTerminal: (id, terminal) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id &&
        (!tab.workspaceRef || tabMatchesWorkspace({ ...tab, terminal }, tab.workspaceRef))
          ? {
              ...tab,
              terminal,
              terminalRecord:
                tab.terminal?.sessionId !== terminal.sessionId ? undefined : tab.terminalRecord,
            }
          : tab,
      ),
    })),

  reconcileTerminalSession: (session) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (
          tab.type !== 'terminal' ||
          tab.terminal?.sessionId !== session.sessionId ||
          (tab.workspaceRef &&
            !tabMatchesWorkspace({ ...tab, terminalRecord: session }, tab.workspaceRef))
        )
          return tab
        return {
          ...tab,
          terminal: {
            ...tab.terminal,
            status: session.status,
            processId: session.processId,
          },
          terminalRecord: session,
        }
      }),
    })),

  updateTabFilePath: (id, filePath, ownership, view) =>
    set((state) => ({
      tabs: state.tabs.map((t) =>
        t.id === id &&
        tabMatchesWorkspace(
          { ...t, filePath, ...ownership },
          workspaceRefKey(t.workspaceRef ?? workspaceRefFromKey(null)),
        )
          ? { ...t, filePath, ...ownership, ...view }
          : t,
      ),
    })),

  updateTabScheduledTask: (id, scheduledTask) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, scheduledTask } : tab)),
    })),

  updateTabWebAffair: (id, webAffair) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, webAffair } : tab)),
    })),

  restoreTabFields: (id, fields) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id) return tab
        const next: Tab = { ...tab }
        if (
          tab.type === 'product-design' &&
          tab.workspaceRef?.kind === 'remote' &&
          fields.designView
        )
          next.designView = fields.designView
        if (fields.desktopMode) next.desktopMode = fields.desktopMode
        if (fields.desktopCapture) next.desktopCapture = fields.desktopCapture
        if (fields.desktopTarget) next.desktopTarget = fields.desktopTarget
        if (fields.desktopView) next.desktopView = fields.desktopView
        if (fields.desktopDisplay) next.desktopDisplay = fields.desktopDisplay
        if (fields.workbenchLayout) next.workbenchLayout = fields.workbenchLayout
        if (
          fields.editorPresentation &&
          !isMarkdownDocumentPath(tab.remoteFile?.path ?? tab.filePath ?? '')
        )
          next.editorPresentation = fields.editorPresentation
        return normalizeDesktopCaptureTab(
          normalizeDesktopIdentityTab(
            fields.desktopIdentity ? { ...next, desktopIdentity: fields.desktopIdentity } : next,
          ),
        )
      }),
    })),

  setAffairDraft: (id, affairDraft) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id && tab.type === 'project-document' ? { ...tab, affairDraft } : tab,
      ),
    })),

  updateTabArticlePublishing: (id, articlePublishing) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id ? { ...tab, articlePublishing, dirty: false } : tab,
      ),
    })),

  bindBrowserEnvironment: (id, fields) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...fields } : tab)),
    })),

  bindWebResourceDraft: (id, binding) =>
    set((state) => {
      const target = state.tabs.find((tab) => tab.id === id)
      const draftId = target?.webResourceDraftRef?.draftId
      return {
        tabs: state.tabs.map((tab) => {
          const sharesDraft =
            Boolean(draftId) &&
            tab.type === 'browser' &&
            tab.webResourceDraftRef?.draftId === draftId
          if (tab.id !== id && !sharesDraft) return tab
          return {
            ...tab,
            ...(tab.id === id
              ? { title: binding.title, initialUrl: binding.initialUrl }
              : undefined),
            browserProfile: binding.browserProfile,
            webResourceRef: binding.webResourceRef,
            webResourceDraftRef: undefined,
          }
        }),
      }
    }),

  rebaseFilePaths: (oldPrefix, newPrefix) => {
    if (oldPrefix === newPrefix) return
    const rebasePath = (path: string | undefined): string | undefined => {
      if (!path) return path
      if (path === oldPrefix) return newPrefix
      if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length)
      return path
    }
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.remoteFile) return tab
        const filePath = rebasePath(tab.filePath)
        if (
          tab.workspaceRef &&
          !tabMatchesWorkspace({ ...tab, filePath }, workspaceRefKey(tab.workspaceRef))
        )
          return tab
        const packagePath = rebasePath(tab.hardwareGerber?.packagePath)
        if (filePath === tab.filePath && packagePath === tab.hardwareGerber?.packagePath) return tab
        return {
          ...tab,
          filePath,
          hardwareGerber: tab.hardwareGerber
            ? { ...tab.hardwareGerber, packagePath: packagePath ?? tab.hardwareGerber.packagePath }
            : undefined,
        }
      }),
    }))
  },

  duplicateTab: (id) => {
    const tab = get().tabs.find((t) => t.id === id)
    if (!tab || !belongsToWorkspace(tab, workspaceRefKey(currentTabWorkspace()), get().tabScope))
      return

    if (tab.localExternal) return
    if (tab.type === 'browser') {
      // 浏览器：克隆当前 URL（从 browser-store 读取）
      const url = useBrowserStore.getState().tabs[id]?.url ?? 'https://www.baidu.com'
      get().openTab({
        type: 'browser',
        title: '浏览器',
        icon: '🌐',
        forceNew: true,
        initialUrl: url,
        browserProfile: tab.browserProfile ?? null,
        webResourceRef: tab.webResourceRef,
        webResourceDraftRef: tab.webResourceDraftRef,
        workspaceRef: tab.workspaceRef,
      })
    } else if (tab.type === 'editor') {
      // 编辑器：克隆当前内容为可编辑未命名副本
      const fileKey = tab.filePath ?? `virtual:${id}`
      const content = useEditorStore.getState().files[fileKey]?.currentContent ?? ''
      get().openTab({
        type: 'editor',
        title: `副本: ${tab.title}`,
        icon: '📄',
        forceNew: true,
        initialContent: content,
      })
    }
    // settings / preview / android / conversation / cclink / hardware-gerber / terminal：菜单层已禁用，此处不处理
  },

  getActiveTab: () => {
    const state = get()
    return state.tabs.find((t) => t.id === state.activeTabId)
  },

  hydrateFromWorkspaceState: (value, options) => {
    const active = currentTabWorkspace()
    const next = normalizeTabsSnapshot(
      value,
      options?.workspaceRef ?? (active.kind === 'global' ? undefined : active),
    )
    if (!next) return
    set((state) => {
      const incomingIds = new Set(next.tabs.map((tab) => tab.id))
      const preserveTabIds = new Set(options?.preserveTabIds ?? [])
      // Scoped Hub tabs live only for this window, outside ordinary project snapshots.
      for (const tab of state.tabs) if (tab.tabScope !== undefined) preserveTabIds.add(tab.id)
      const preservedTabs = state.tabs.filter(
        (tab) => preserveTabIds.has(tab.id) && !incomingIds.has(tab.id),
      )
      const selections = new Map(state.selections)
      selections.delete(undefined)
      if (state.tabScope !== undefined) selections.set(state.tabScope, state.activeTabId)
      const tabs = [...preservedTabs, ...next.tabs].sort(compareTabGroups)
      const ref = options?.workspaceRef
      if (ref && ref.kind !== 'global' && !next.tabs.some((tab) => tab.type === 'workspace-home')) {
        tabs.unshift({
          id: generateTabId(),
          type: 'workspace-home',
          title: '项目首页',
          icon: '⌂',
          pinned: true,
          workspaceRef: ref,
        })
      }
      const activeTabId =
        next.activeTabId ?? tabs.find((t) => !preserveTabIds.has(t.id))?.id ?? null
      return {
        tabs,
        activeTabId,
        tabScope: undefined,
        selections,
        addressFocusRequestTabId: null,
      }
    })
  },
}))

useTabStore.subscribe((state, previous) => {
  if (state.tabs !== previous.tabs && typeof window !== 'undefined') {
    for (const tab of previous.tabs) {
      if (
        !tab.localExternal ||
        !ownsEditorDraft(tab) ||
        !tab.filePath ||
        state.tabs.some(
          (next) =>
            next.id === tab.id &&
            next.filePath === tab.filePath &&
            next.localExternal &&
            ownsEditorDraft(next),
        )
      )
        continue
      void window.cclinkStudio?.fs?.releaseExternalWrite?.(tab.filePath).catch(console.error)
    }
  }
  saveStoredTabs(state)
})

// A browser can be registered before its Tab. Only exclude known transient pages.
useBrowserStore.subscribe((state) => {
  const transientIds = new Set(
    useTabStore
      .getState()
      .tabs.filter((tab) => tab.tabScope !== undefined)
      .map((tab) => tab.id),
  )
  saveStoredBrowserTabs(state, transientIds)
})
