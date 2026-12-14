import { create } from 'zustand'
import type { ConversationTabRef, Tab, TabType } from '../types'
import type { TerminalSessionSnapshot } from '@shared/ipc/terminal'
import { useBrowserStore } from './browser-store'
import { useEditorStore } from './editor-store'
import { useAppPageStore } from './app-page-store'
import { getModelFileIcon, getTabTypeForFile } from '../utils/model-files'
import {
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  isWorkspaceStateRestoring,
} from '../utils/workspace-state'
import { syncWorkbenchTabProjection } from '../utils/workbench-tab-model'
import { workspaceRefFromKey } from '../utils/conversation-workspace'
import { workspaceRefKey, type WorkspaceRef } from '@shared/workspace-ref'
import { isHtmlFilePath } from '../utils/html-files'
import { isValidBrowserTabMode } from '../features/browser/browser-tab-mode'
import { isTabIdentityColor, normalizeTabShortName } from '../features/tab-identity/tab-identity'

/** 自增 ID 计数器 */
let nextId = 1
const DEFAULT_TABS: Tab[] = []

/** 生成唯一 Tab ID */
function generateTabId(): string {
  return `tab-${nextId++}-${Date.now()}`
}

function getExtension(filePath?: string): string | undefined {
  if (!filePath) return undefined
  const fileName = filePath.split('/').pop() ?? ''
  const index = fileName.lastIndexOf('.')
  return index >= 0 ? fileName.slice(index).toLowerCase() : undefined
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

function normalizeDesktopIdentityTab(tab: Tab): Tab {
  if (tab.desktopIdentity === undefined) return tab
  const desktopIdentity =
    tab.type === 'remote-desktop' ? normalizeDesktopIdentity(tab.desktopIdentity) : undefined
  const { desktopIdentity: _discarded, ...rest } = tab
  return desktopIdentity ? { ...rest, desktopIdentity } : rest
}

function normalizeFileTab(tab: Tab): Tab {
  // 远程文件只能由远程查看器读取；按扩展名改成本地 file-preview 会走本地 fs:renderFile。
  // 旧版本已被改坏的 Tab 仍保留 remoteFile，这里一并改回 remote-file。
  if (tab.remoteFile) {
    return tab.type === 'remote-file'
      ? tab
      : { ...tab, type: 'remote-file', initialContent: undefined }
  }
  const extension = getExtension(tab.filePath)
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

function isProjectTab(tab: Tab): boolean {
  return (
    (tab.type !== 'settings' || tab.settingsSection === 'workspace') && tab.type !== 'agent-role'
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

function getRemoteConversationKey(
  tab: Pick<Tab, 'type' | 'workspaceRef' | 'remoteConversation'>,
): string | null {
  if (tab.type !== 'remote-conversation' || !tab.remoteConversation) return null
  const workspaceKey = workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null))
  return `${workspaceKey ?? 'global'}:${tab.remoteConversation.sessionId}`
}

function getDataSourceQueryKey(query: Tab['dataSourceQuery']): string | null {
  if (!query) return null
  return [
    query.sourceId,
    query.collection ?? '',
    query.savedQueryId ? `saved:${query.savedQueryId}` : 'ad-hoc',
  ].join(':')
}

function normalizePersistedTab(tab: Tab): Tab {
  return {
    ...tab,
    dirty: false,
    webResourceRef: tab.webResourceRef ? { accountId: tab.webResourceRef.accountId } : undefined,
  }
}

function isRestorableBrowserTab(tab: Tab): boolean {
  if (tab.type !== 'browser') return true
  if (tab.filePath || tab.workspaceRef?.kind === 'remote') return true
  return isValidBrowserTabMode(tab)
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

function normalizeTabsSnapshot(value: unknown): Pick<TabState, 'tabs' | 'activeTabId'> | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as { tabs?: Tab[]; activeTabId?: string | null }
  const restored = (parsed.tabs ?? [])
    .filter((tab): tab is Tab => Boolean(tab?.id && tab.type && tab.title && tab.icon))
    // 普通浏览使用默认 Session；Profile-only 或引用冲突的非法旧状态仍不得恢复。
    .filter(isRestorableBrowserTab)
    .filter(
      (tab) =>
        tab.type !== 'scheduled-task' ||
        (typeof tab.scheduledTask?.taskId === 'string' && Boolean(tab.scheduledTask.taskId)),
    )
    .filter(
      (tab) =>
        tab.type !== 'article-publishing' ||
        (typeof tab.articlePublishing?.affairId === 'string' &&
          Boolean(tab.articlePublishing.affairId)),
    )
    .map(normalizeFileTab)
    .map(normalizeDesktopIdentityTab)

  const home =
    restored.find((tab) => tab.type === 'workspace-home') ??
    restored.find((tab) => tab.type === 'settings' && tab.settingsSection === 'workspace')
  const isHome = (tab: Tab) =>
    tab.type === 'workspace-home' ||
    (tab.type === 'settings' && tab.settingsSection === 'workspace')
  const activeHome = restored.find((tab) => tab.id === parsed.activeTabId && isHome(tab))
  const tabs = restored.flatMap((tab): Tab[] =>
    !isHome(tab)
      ? [tab]
      : tab.id === home?.id
        ? [
            {
              ...tab,
              type: 'workspace-home',
              pinned: true,
              title: '项目首页',
              icon: '⌂',
              settingsSection: (activeHome ?? tab).settingsSection,
            },
          ]
        : [],
  )
  tabs.sort(compareTabGroups)
  if (tabs.length === 0 && Array.isArray(parsed.tabs)) return { tabs: [], activeTabId: null }
  if (tabs.length === 0) return null
  const activeTabId =
    activeHome && home
      ? home.id
      : parsed.activeTabId && tabs.some((tab) => tab.id === parsed.activeTabId)
        ? parsed.activeTabId
        : tabs[0].id
  return { tabs, activeTabId }
}

function saveStoredTabs(state: TabState): void {
  try {
    if (isWorkspaceStateRestoring()) return
    const allTabs = state.tabs
      .filter(
        (tab) => tab.type !== 'article-publishing' || Boolean(tab.articlePublishing?.affairId),
      )
      .filter(isRestorableBrowserTab)
      .map(normalizePersistedTab)
    const activeWorkspaceKey = getWorkspaceStateKey()
    const projectTabs = allTabs.filter(
      (tab) =>
        isProjectTab(tab) &&
        Boolean(tab.workspaceRef) &&
        workspaceRefKey(tab.workspaceRef!) === activeWorkspaceKey,
    )
    const projectActiveTabId =
      state.activeTabId && projectTabs.some((tab) => tab.id === state.activeTabId)
        ? state.activeTabId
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
  type: TabType
  title: string
  icon: string
  filePath?: string
  remoteFile?: Tab['remoteFile']
  /** 复制编辑器 Tab 时的种子内容（仅激活创建时消费一次） */
  initialContent?: string
  /** 新建/复制浏览器 Tab 时的初始 URL（仅激活创建时消费一次） */
  initialUrl?: string
  /** 浏览器持久化 Profile，用于隔离平台登录态。 */
  browserProfile?: string | null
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
  /** 内置 Agent 角色定义详情 */
  agentRole?: Tab['agentRole']
  /** 宣发视频工程详情 */
  mediaProject?: Tab['mediaProject']
  companyWorkspace?: Tab['companyWorkspace']
  companyAccounts?: Tab['companyAccounts']
  /** 新建短工作表单的初始资源 */
  workTaskDraft?: Tab['workTaskDraft']
  /** Owner 事务 Tab */
  ownerAffair?: Tab['ownerAffair']
  /** 强制新建，跳过所有去重 */
  forceNew?: boolean
  /** 显式指定 Tab 归属；缺省使用当前工作空间。 */
  workspaceRef?: Tab['workspaceRef']
}

interface TabState {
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
  /** 接纳主进程已经创建的 Browser runtime；ID 由 BrowserManager 唯一分配。 */
  adoptBrowserRuntimeTab: (options: {
    id: string
    title: string
    initialUrl: string
    browserProfile: string | null
    webResourceRef?: Tab['webResourceRef']
    webResourceDraftRef?: Tab['webResourceDraftRef']
    workspaceRef: NonNullable<Tab['workspaceRef']>
    activate: boolean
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
  setDesktopView: (id: string, view: NonNullable<Tab['desktopView']>) => void
  setDesktopDisplay: (id: string, display: NonNullable<Tab['desktopDisplay']>) => void
  /** 改远程桌面标签的简称 / 颜色；传 null 恢复自动。 */
  setDesktopIdentity: (id: string, identity: Tab['desktopIdentity'] | null) => void
  updateTabTitle: (id: string, title: string) => void
  /** 更新 Tab dirty 状态 */
  updateTabDirty: (id: string, dirty: boolean) => void
  setTabLayout: (id: string, layout: 'standard' | 'focus') => void
  /** 远程文件或目录重命名后同步相关 Tab。 */
  rebaseRemoteFilePaths: (
    serverId: string,
    workspaceId: string,
    oldPrefix: string,
    newPrefix: string,
  ) => void
  /** 远程文件或目录删除后关闭相关 Tab。 */
  closeRemoteFilePaths: (serverId: string, workspaceId: string, pathPrefix: string) => void
  /** 更新 Terminal Tab 的运行态 */
  updateTabTerminal: (id: string, terminal: NonNullable<Tab['terminal']>) => void
  /** 使用主进程 session 事实源校准 Terminal Tab 的可见投影。 */
  reconcileTerminalSession: (session: TerminalSessionSnapshot) => void
  /** 更新 Tab 关联的文件路径（Save-As 后回填） */
  updateTabFilePath: (id: string, filePath: string) => void
  /** 新任务首次保存后，将草稿 Tab 绑定到持久化任务。 */
  updateTabScheduledTask: (id: string, scheduledTask: NonNullable<Tab['scheduledTask']>) => void
  /** 新事务草稿和持久事务共用同一 Tab；创建成功后原地绑定事务。 */
  updateTabWebAffair: (id: string, webAffair: NonNullable<Tab['webAffair']>) => void
  /**
   * 新建事务 Tab 提交成功后原地转成这件事务的 Tab（位置不变）。该事务已有 Tab 时关闭表单并切过去。
   * 表单 Tab 已不在（提交期间被关闭）时返回 false，由调用方另开。
   */
  promoteOwnerDraftTab: (id: string, affairId: string, title: string) => boolean
  /** 保存新建事务表单的草稿；null 清除。 */
  setOwnerDraft: (id: string, draft: Tab['ownerDraft'] | null) => void
  /** 从“最近关闭”恢复：补回 openTab 不接收的展示字段（远程桌面目标、布局、Owner 草稿等）。 */
  restoreTabFields: (
    id: string,
    fields: Pick<
      Tab,
      | 'desktopTarget'
      | 'desktopIdentity'
      | 'desktopView'
      | 'desktopDisplay'
      | 'workbenchLayout'
      | 'editorPresentation'
      | 'ownerDraft'
    >,
  ) => void
  /** 新建文章发布页保存后原地绑定唯一持久事务。 */
  updateTabArticlePublishing: (
    id: string,
    articlePublishing: NonNullable<Tab['articlePublishing']>,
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

/** Identity of an Owner workbench Tab: an affair, a Bot board, or one of the home views. */
function ownerTabKey(ref: Tab['ownerAffair']): string {
  if (ref?.affairId) return 'affair:' + ref.affairId
  if (ref?.ownerId) return (ref.view === 'settings' ? 'settings:' : 'owner:') + ref.ownerId
  return 'home:' + (ref?.home ?? 'list')
}

export const useTabStore = create<TabState>((set, get) => ({
  // 项目 Tab 由 WorkspaceState 恢复；localStorage 只作为短期镜像写入，不再作为启动种子。
  tabs: DEFAULT_TABS,
  activeTabId: null,
  addressFocusRequestTabId: null,

  requestAddressFocus: (tabId) => set({ addressFocusRequestTabId: tabId }),
  clearAddressFocusRequest: (tabId) =>
    set((state) =>
      !tabId || state.addressFocusRequestTabId === tabId
        ? { addressFocusRequestTabId: null }
        : state,
    ),

  openTab: ({
    type,
    title,
    icon,
    filePath,
    remoteFile,
    initialContent,
    initialUrl,
    browserProfile,
    webResourceRef,
    webResourceDraftRef,
    restore,
    conversation,
    remoteConversation,
    settingsSection,
    hardwareGerber,
    terminal,
    terminalRecord,
    dataSourceQuery,
    scheduledTask,
    webResource,
    webAffair,
    articlePublishing,
    agentRole,
    mediaProject,
    companyWorkspace,
    companyAccounts,
    workTaskDraft,
    ownerAffair,
    forceNew,
    workspaceRef,
  }) => {
    // Studio 设置是顶栏独立页面，不再作为 Tab 打开；项目设置（workspace）仍是项目 Tab。
    if (type === 'settings' && settingsSection !== 'workspace') {
      useAppPageStore.getState().openSettings(settingsSection)
      return
    }
    // 与原先设置 Tab 的行为一致：从设置页里打开其它 Tab 时回到工作台显示它。
    if (!restore && useAppPageStore.getState().page === 'settings') {
      useAppPageStore.getState().showWorkbench()
    }
    const resolvedWorkspaceRef = workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey())
    if (
      type === 'browser' &&
      resolvedWorkspaceRef.kind === 'local' &&
      !filePath &&
      !isValidBrowserTabMode({ browserProfile, webResourceRef, webResourceDraftRef })
    ) {
      throw new Error('拒绝创建 Browser Profile 与账号归属不一致的本地 Tab')
    }
    set((state) => {
      // 角色配置是全局唯一视图。点击不同角色只切换该视图的查看目标，
      // 即使调用方传入 forceNew 也不能创建第二个角色配置 Tab。
      if (type === 'agent-role' && agentRole) {
        const existing =
          state.tabs.find((tab) => tab.id === state.activeTabId && tab.type === 'agent-role') ??
          state.tabs.find((tab) => tab.type === 'agent-role')
        if (existing) {
          if (
            existing.dirty &&
            (existing.agentRole?.roleId !== agentRole.roleId ||
              existing.agentRole.version !== agentRole.version)
          ) {
            return { activeTabId: existing.id }
          }
          const nextTabs = state.tabs
            .filter((tab) => tab.type !== 'agent-role' || tab.id === existing.id)
            .map((tab) =>
              tab.id === existing.id
                ? {
                    ...tab,
                    title,
                    icon,
                    agentRole,
                  }
                : tab,
            )
          return { tabs: nextTabs, activeTabId: existing.id }
        }
      }

      // forceNew 跳过允许多开的 Tab 去重
      if (!forceNew || type === 'workspace-home') {
        if (
          type === 'company-accounts' ||
          type === 'company-workspace' ||
          type === 'workspace-home'
        ) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === type &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(resolvedWorkspaceRef),
          )
          if (existing)
            return {
              tabs: state.tabs.map((tab) =>
                tab.id === existing.id
                  ? {
                      ...tab,
                      ...(type === 'workspace-home' ? { title, settingsSection } : {}),
                      companyWorkspace: companyWorkspace ?? tab.companyWorkspace,
                      companyAccounts: companyAccounts ?? tab.companyAccounts,
                    }
                  : tab,
              ),
              activeTabId: existing.id,
            }
        }
        // One Tab per Owner affair, one per Owner board, and one per Owner home view: 新建事务,
        // Boards, instance settings and home views each keep their own Tab.
        if (type === 'owner') {
          const key = ownerTabKey(ownerAffair)
          const existing = state.tabs.find(
            (tab) => tab.type === 'owner' && ownerTabKey(tab.ownerAffair) === key,
          )
          if (existing)
            return {
              tabs: state.tabs.map((tab) =>
                tab.id === existing.id ? { ...tab, title, ownerAffair } : tab,
              ),
              activeTabId: existing.id,
            }
        }
        if (type === 'browser' && webResourceRef) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === 'browser' &&
              tab.webResourceRef?.accountId === webResourceRef.accountId &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(null)),
          )
          if (existing) return { activeTabId: existing.id }
        }
        // 零件选择页（尚未指定零件目录）每个工作空间只保留一个。
        if (type === 'part' && !filePath) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === 'part' &&
              !tab.filePath &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey())),
          )
          if (existing) return { activeTabId: existing.id }
        }
        // HTML 可同时保留浏览器预览和源码文本；其他文件仍按 filePath 去重。
        if (filePath) {
          const existing = state.tabs.find((tab) => {
            if (type === 'remote-file' && remoteFile) {
              return (
                tab.type === 'remote-file' &&
                (tab.workspaceRef?.kind === 'remote' ? tab.workspaceRef.transport : 'cclink') ===
                  (resolvedWorkspaceRef.kind === 'remote'
                    ? resolvedWorkspaceRef.transport
                    : 'cclink') &&
                tab.remoteFile?.serverId === remoteFile.serverId &&
                tab.remoteFile.workspaceId === remoteFile.workspaceId &&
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
                ...(remoteFile?.line
                  ? {
                      tabs: state.tabs.map((tab) =>
                        tab.id === existing.id ? { ...tab, remoteFile } : tab,
                      ),
                    }
                  : {}),
              }
            const nextTabs = state.tabs.map((tab) =>
              tab.id === existing.id
                ? {
                    ...tab,
                    type,
                    title,
                    icon,
                    dirty: false,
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
          const existing = state.tabs.find(
            (t) =>
              t.type === 'settings' &&
              (settingsSection === 'workspace'
                ? t.settingsSection === 'workspace' &&
                  workspaceRefKey(t.workspaceRef ?? resolvedWorkspaceRef) ===
                    workspaceRefKey(resolvedWorkspaceRef)
                : t.settingsSection !== 'workspace'),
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
          const existing = state.tabs.find((tab) => getConversationKey(tab) === targetKey)
          if (existing) {
            return { activeTabId: existing.id }
          }
        } else if (type === 'remote-conversation' && remoteConversation) {
          const targetKey = getRemoteConversationKey({
            type,
            workspaceRef: workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey()),
            remoteConversation,
          })
          const existing = state.tabs.find((tab) => getRemoteConversationKey(tab) === targetKey)
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'hardware-gerber' && hardwareGerber) {
          const existing = state.tabs.find(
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
          const existing = state.tabs.find(
            (t) =>
              t.type === 'data-source-query' &&
              getDataSourceQueryKey(t.dataSourceQuery) === targetKey,
          )
          if (existing) {
            return { activeTabId: existing.id }
          }
        } else if (type === 'scheduled-task' && scheduledTask?.taskId) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === 'scheduled-task' &&
              tab.scheduledTask?.taskId === scheduledTask.taskId &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey())),
          )
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'web-resource' && webResource) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === 'web-resource' && tab.webResource?.accountId === webResource.accountId,
          )
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'web-affair' && webAffair) {
          const existing = state.tabs.find((tab) => {
            if (tab.type !== 'web-affair' || !tab.webAffair) return false
            if (webAffair.affairId) return tab.webAffair.affairId === webAffair.affairId
            return (
              tab.webAffair.affairId === null &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey()))
            )
          })
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'article-publishing' && articlePublishing) {
          const existing = state.tabs.find((tab) => {
            if (tab.type !== 'article-publishing' || !tab.articlePublishing) return false
            if (articlePublishing.affairId) {
              return tab.articlePublishing.affairId === articlePublishing.affairId
            }
            return (
              tab.articlePublishing.affairId === null &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey()))
            )
          })
          if (existing) return { activeTabId: existing.id }
        } else if (type === 'media-production' && mediaProject) {
          const existing = state.tabs.find(
            (tab) =>
              tab.type === 'media-production' &&
              tab.mediaProject?.projectId === mediaProject.projectId &&
              workspaceRefKey(tab.workspaceRef ?? workspaceRefFromKey(null)) ===
                workspaceRefKey(workspaceRef ?? workspaceRefFromKey(getWorkspaceStateKey())),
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
        ...((type === 'settings' && settingsSection !== 'workspace') || type === 'agent-role'
          ? {}
          : { workspaceRef: resolvedWorkspaceRef }),
        filePath,
        remoteFile,
        initialContent,
        initialUrl,
        browserProfile,
        webResourceRef,
        webResourceDraftRef,
        restore,
        conversation,
        remoteConversation,
        settingsSection,
        hardwareGerber,
        terminal,
        terminalRecord,
        dataSourceQuery,
        scheduledTask,
        webResource,
        webAffair,
        articlePublishing,
        agentRole,
        mediaProject,
        companyWorkspace,
        companyAccounts,
        ...(workTaskDraft ? { workTaskDraft } : {}),
        ...(ownerAffair ? { ownerAffair } : {}),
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
    })
  },

  adoptBrowserRuntimeTab: ({
    id,
    title,
    initialUrl,
    browserProfile,
    webResourceRef,
    webResourceDraftRef,
    workspaceRef,
    activate,
  }) => {
    let accepted = false
    set((state) => {
      const bindingIsValid = isValidBrowserTabMode({
        browserProfile,
        webResourceRef,
        webResourceDraftRef,
      })
      if (workspaceRef.kind === 'local' && !bindingIsValid) {
        return state
      }
      const existing = state.tabs.find((tab) => tab.id === id)
      if (existing) {
        accepted =
          existing.type === 'browser' &&
          workspaceRefKey(existing.workspaceRef ?? workspaceRefFromKey(null)) ===
            workspaceRefKey(workspaceRef) &&
          (existing.browserProfile ?? null) === browserProfile
        return accepted && activate ? { activeTabId: id } : state
      }

      accepted = true
      const tab: Tab = {
        id,
        type: 'browser',
        title,
        icon: '🌐',
        initialUrl,
        browserProfile,
        webResourceRef,
        webResourceDraftRef,
        workspaceRef,
      }
      return {
        tabs: isWorkspaceStateRestoring()
          ? [...state.tabs, tab]
          : insertNewOrdinaryTab(state.tabs, state.activeTabId, tab),
        activeTabId: activate ? id : state.activeTabId,
      }
    })
    return accepted
  },

  closeTab: (id) => {
    set((state) => {
      const closedIdx = state.tabs.findIndex((tab) => tab.id === id)
      if (closedIdx === -1 || state.tabs[closedIdx].type === 'workspace-home') return state
      const tabs = state.tabs.filter((t) => t.id !== id)
      // 关闭当前 Tab 后优先激活右邻，无右邻则激活左邻。
      const nextNeighbor = tabs[closedIdx] ?? tabs[closedIdx - 1]
      const activeTabId = state.activeTabId === id ? (nextNeighbor?.id ?? null) : state.activeTabId
      const addressFocusRequestTabId =
        state.addressFocusRequestTabId === id ? null : state.addressFocusRequestTabId
      return { tabs, activeTabId, addressFocusRequestTabId }
    })
  },

  setTabPinned: (id, pinned) =>
    set((state) => ({
      tabs: state.tabs
        .map((tab) => (tab.id === id && tab.type !== 'workspace-home' ? { ...tab, pinned } : tab))
        .sort(compareTabGroups),
    })),

  activateTab: (id) =>
    set((state) => ({
      activeTabId: id,
      addressFocusRequestTabId:
        state.addressFocusRequestTabId && state.addressFocusRequestTabId !== id
          ? null
          : state.addressFocusRequestTabId,
    })),

  reorderTabs: (fromId, toId) => {
    if (fromId === toId) return
    set((state) => {
      const fromIdx = state.tabs.findIndex((t) => t.id === fromId)
      const toIdx = state.tabs.findIndex((t) => t.id === toId)
      if (fromIdx === -1 || toIdx === -1) return state
      if (tabGroup(state.tabs[fromIdx]) !== tabGroup(state.tabs[toIdx])) return state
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
        tab.id === id && tab.type === 'editor' ? { ...tab, editorPresentation: mode } : tab,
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
          ? { ...tab, title, desktopTarget: target }
          : tab,
      ),
    })),
  updateTabTitle: (id, title) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, title } : t)),
    })),

  setTabLayout: (id, layout) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, workbenchLayout: layout } : tab)),
    })),
  updateTabDirty: (id, dirty) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)),
    })),

  rebaseRemoteFilePaths: (serverId, workspaceId, oldPrefix, newPrefix) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        const remoteFile = tab.remoteFile
        if (
          tab.type !== 'remote-file' ||
          !remoteFile ||
          remoteFile.serverId !== serverId ||
          remoteFile.workspaceId !== workspaceId ||
          (remoteFile.path !== oldPrefix &&
            !remoteFile.path.startsWith(`${oldPrefix}/`) &&
            !remoteFile.path.startsWith(`${oldPrefix}\\`))
        ) {
          return tab
        }
        const path = `${newPrefix}${remoteFile.path.slice(oldPrefix.length)}`
        return {
          ...tab,
          title: path.split(/[\\/]/u).filter(Boolean).pop() ?? path,
          remoteFile: { ...remoteFile, path },
        }
      }),
    })),

  closeRemoteFilePaths: (serverId, workspaceId, pathPrefix) =>
    set((state) => {
      const tabs = state.tabs.filter((tab) => {
        const remoteFile = tab.remoteFile
        return !(
          tab.type === 'remote-file' &&
          remoteFile?.serverId === serverId &&
          remoteFile.workspaceId === workspaceId &&
          (remoteFile.path === pathPrefix ||
            remoteFile.path.startsWith(`${pathPrefix}/`) ||
            remoteFile.path.startsWith(`${pathPrefix}\\`))
        )
      })
      return {
        tabs,
        activeTabId: tabs.some((tab) => tab.id === state.activeTabId)
          ? state.activeTabId
          : (tabs[tabs.length - 1]?.id ?? null),
      }
    }),

  updateTabTerminal: (id, terminal) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id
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
        if (tab.type !== 'terminal' || tab.terminal?.sessionId !== session.sessionId) return tab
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

  updateTabFilePath: (id, filePath) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, filePath } : t)),
    })),

  updateTabScheduledTask: (id, scheduledTask) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, scheduledTask } : tab)),
    })),

  updateTabWebAffair: (id, webAffair) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, webAffair } : tab)),
    })),

  promoteOwnerDraftTab: (id, affairId, title) => {
    const state = get()
    const draft = state.tabs.find((tab) => tab.id === id)
    if (draft?.type !== 'owner' || draft.ownerAffair?.home !== 'new') return false
    const existing = state.tabs.find(
      (tab) => tab.id !== id && tab.type === 'owner' && tab.ownerAffair?.affairId === affairId,
    )
    if (existing) {
      set({ tabs: state.tabs.filter((tab) => tab.id !== id), activeTabId: existing.id })
      return true
    }
    set({
      // Replaced whole: a leftover home: 'new' would bring the form back after a restart.
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id) return tab
        const { ownerDraft: _sent, ...rest } = tab
        return { ...rest, title, ownerAffair: { affairId }, dirty: false }
      }),
      activeTabId: id,
    })
    return true
  },

  restoreTabFields: (id, fields) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id) return tab
        const next: Tab = { ...tab }
        if (fields.desktopTarget) next.desktopTarget = fields.desktopTarget
        if (fields.desktopView) next.desktopView = fields.desktopView
        if (fields.desktopDisplay) next.desktopDisplay = fields.desktopDisplay
        if (fields.workbenchLayout) next.workbenchLayout = fields.workbenchLayout
        if (fields.editorPresentation) next.editorPresentation = fields.editorPresentation
        if (fields.ownerDraft) next.ownerDraft = fields.ownerDraft
        return normalizeDesktopIdentityTab(
          fields.desktopIdentity ? { ...next, desktopIdentity: fields.desktopIdentity } : next,
        )
      }),
    })),

  setOwnerDraft: (id, draft) =>
    set((state) => ({
      tabs: state.tabs.map((tab) => {
        if (tab.id !== id) return tab
        const { ownerDraft: _old, ...rest } = tab
        return draft ? { ...rest, ownerDraft: draft } : rest
      }),
    })),

  updateTabArticlePublishing: (id, articlePublishing) =>
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.id === id ? { ...tab, articlePublishing, dirty: false } : tab,
      ),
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
        const filePath = rebasePath(tab.filePath)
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
    if (!tab) return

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
    const next = normalizeTabsSnapshot(value)
    if (!next) return
    const legacy = next.tabs.filter(
      (tab) => tab.type === 'owner' && tab.ownerAffair?.home === 'settings',
    )
    if (legacy.length) {
      next.tabs = next.tabs.filter((tab) => !legacy.includes(tab))
      if (legacy.some((tab) => tab.id === next.activeTabId))
        next.activeTabId = next.tabs[0]?.id ?? null
      useAppPageStore.getState().openSettings('owner-defaults')
    }
    set((state) => {
      const globalTabs = state.tabs.filter((tab) => !isProjectTab(tab))
      const incomingIds = new Set(next.tabs.map((tab) => tab.id))
      const preserveTabIds = new Set(options?.preserveTabIds ?? [])
      const preservedDetachedTabs = state.tabs.filter(
        (tab) => isProjectTab(tab) && preserveTabIds.has(tab.id) && !incomingIds.has(tab.id),
      )
      const tabs = [...globalTabs, ...preservedDetachedTabs, ...next.tabs].sort(compareTabGroups)
      const ref = options?.workspaceRef
      if (ref && ref.kind !== 'global' && !tabs.some((tab) => tab.type === 'workspace-home')) {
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
        state.activeTabId && globalTabs.some((tab) => tab.id === state.activeTabId)
          ? state.activeTabId
          : (next.activeTabId ?? globalTabs[0]?.id ?? tabs[0]?.id ?? null)
      return { tabs, activeTabId }
    })
  },
}))

useTabStore.subscribe((state) => {
  saveStoredTabs(state)
})
