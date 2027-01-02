import { DOWNLOAD_DIRECTORY_ISSUE_CODES, type DownloadDirectoryIssue } from './settings'
import { defineIpcCall } from './contract'
import { isBoundedIpcEventPayload, isBoundedIpcEventString } from './event-payload'
import type { KeyChord } from '../keybindings'
import type { BrowserHttpAuthDiagnosticSummary } from './browser-http-auth'

export type BrowserViewModeType = 'desktop' | 'mobile'
export type BrowserZoomModeType = 'fit' | 'manual'

export interface BrowserViewState {
  viewMode: BrowserViewModeType
  zoomMode: BrowserZoomModeType
  zoomFactor: number
  /** 页面是否正在加载（瞬态，不持久化）。 */
  canGoBack?: boolean
  canGoForward?: boolean
  loading?: boolean
  /** 网页内鼠标按下计数；只增不减，用于收起临时展开的地址栏。 */
  pagePointerSequence?: number
}

// Only commands with a well-defined main-window browser target cross this boundary.
export const browserPageCommands = [
  'browser.navigate',
  'browser.reload',
  'browser.back',
  'browser.forward',
  'browser.zoomIn',
  'browser.zoomOut',
  'browser.zoomReset',
  'workbench.findNext',
  'workbench.findPrevious',
  'workbench.closeTab',
  'workbench.reopenClosedTab',
  'workspace.nextProject',
  'workspace.prevProject',
  'tab.nextTab',
  'tab.prevTab',
  'agent.captureActiveTab',
  'voiceBar.toggle',
  'voiceBar.talk',
] as const
export type BrowserPageCommand = (typeof browserPageCommands)[number]
export function isBrowserPageCommand(value: unknown): value is BrowserPageCommand {
  return browserPageCommands.some((id) => id === value)
}
export interface BrowserFindShortcutSyncInput {
  configVersion: number
  pageBindings?: { commandId: BrowserPageCommand; bindings: KeyChord[] }[]
  bindings: KeyChord[]
  /** 主窗口网页内的“新建”快捷键；独立窗口不转发。 */
  newTabBindings?: KeyChord[]
}

export interface BrowserFindShortcutSyncResult {
  appliedConfigVersion: number
}

export interface BrowserRuntimeIdentity {
  tabId: string
  workspaceKey: string | null
  runtimeGeneration: number
}

export interface BrowserFindShortcutTriggeredPayload extends BrowserRuntimeIdentity {
  commandId: 'workbench.find' | 'workbench.newTab' | BrowserPageCommand
  configVersion: number
  triggerSequence: number
}

export interface BrowserShortcutHelpInputPayload extends BrowserRuntimeIdentity {
  phase: 'start' | 'cancel' | 'release'
}

export interface BrowserFindRequest extends BrowserRuntimeIdentity {
  requestToken: string
  query: string
  forward: boolean
  findNext: boolean
}

export interface BrowserFindRequestResult {
  accepted: boolean
  runtimeGeneration: number
}

export interface BrowserStopFindRequest extends BrowserRuntimeIdentity {
  action: 'clearSelection' | 'keepSelection' | 'activateSelection'
}

export interface BrowserFindResultPayload extends BrowserRuntimeIdentity {
  requestToken: string
  matches: number
  activeMatchOrdinal: number
  finalUpdate: boolean
}

export interface BrowserCreateViewRestoreOptions {
  viewMode: BrowserViewModeType
  zoomMode: BrowserZoomModeType
  manualZoom: number
  history?: string[]
  historyIndex?: number
}

export interface BrowserCreateViewOptions {
  localHtmlPath?: string
  generation?: number
  restore?: BrowserCreateViewRestoreOptions
  profileId?: string | null
  workspaceKey?: string | null
}

export interface BrowserViewBinding {
  tabId: string
  profileId: string | null
  /** 已登记网站账号；普通页和未保存账号草稿为空。 */
  accountId?: string | null
}

export interface BrowserReconcileViewsOptions {
  generation?: number
  workspaceKey: string | null
  views: BrowserViewBinding[]
  activeTabId: string | null
}

/** 浏览器实例快照（关闭时落盘，重启「恢复上次会话」重建用）。 */
export interface BrowserInstanceSnapshot {
  id: string
  url: string
  title: string | null
  viewMode: BrowserViewModeType
  zoomMode: BrowserZoomModeType
  manualZoom: number
  history?: string[]
  historyIndex?: number
  closedAt: number
}

export interface BrowserHistoryEntry {
  id: string
  url: string
  title: string | null
  visitedAt: number
}

export type BrowserTaskStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'

export type BrowserTaskFailureReason =
  | 'timeout'
  | 'navigation_blocked'
  | 'selector_missing'
  | 'element_obscured'
  | 'auth_required'
  | 'captcha_or_bot_check'
  | 'download_failed'
  | 'automation_unavailable'
  | 'user_interrupted'
  | 'tab_closed'
  | 'unknown'

export interface BrowserTaskRun {
  id: string
  tabId: string
  goal: string
  /** Correlation metadata captured by an Agent-owned browser run. Legacy/manual tasks may omit it. */
  correlation?: {
    workspaceKey: string | null
    conversationId: string
    agentRunId: string | null
    agentSessionRef: string | null
    profileId: string | null
    /** 登记账号任务专用。模型只能看到 accountId，不能看到 profileId。 */
    accountId?: string
    allowedOrigins?: string[]
    /** 仅本地交互任务可沿用登记站点的登录。人工确认的其他来源仍只允许精确匹配。 */
    allowedSiteKey?: string
    affairId?: string
    affairNodeId?: string
    affairAttemptId?: string
    affairExecutionGeneration?: number
    affairLaunchOperationId?: string
    browserViewRuntimeGeneration?: number
    webContentsId?: number
    playwrightConnectionGeneration?: number
    playwrightPageBindingGeneration?: number
  }
  status: BrowserTaskStatus
  /** 人工接管交还后，Agent 必须先读取当前页面才能继续写操作。 */
  reobservationRequired?: boolean
  /** 自动化断线发生在动作派发后，动作是否生效未知；只能通过重新观察解除。 */
  actionResultUnknown?: boolean
  takeoverReason?: string
  startedAt: number
  endedAt?: number
  failureReason?: BrowserTaskFailureReason
  errorMessage?: string
  downloadIds: string[]
}

export type BrowserActionLogStatus = 'started' | 'succeeded' | 'failed' | 'skipped'

export interface BrowserActionLog {
  id: string
  taskRunId: string
  tabId: string
  action: string
  paramsSummary: string
  status: BrowserActionLogStatus
  startedAt: number
  endedAt?: number
  errorMessage?: string
  failureReason?: BrowserTaskFailureReason
}

export interface BrowserAccountWait {
  workspaceKey: string
  conversationId: string
  agentRunId: string
  waiting: boolean
}

export interface BrowserTaskChangedPayload {
  task: BrowserTaskRun
}

export interface BrowserActionLogChangedPayload {
  log: BrowserActionLog
}

export type BrowserPageAction = 'copy-url' | 'open-external' | 'print' | 'stop'
export type ScreenshotScope = 'visible' | 'full'
export type ScreenshotOutput = 'copy' | 'save' | 'discard'
export interface ScreenshotPreview {
  token: string
  preview: string
  width: number
  height: number
}

export interface SaveImageRequest {
  sourceUrl: string
  suggestedTitle?: string
  workspaceKey: string | null
  destination: 'downloads' | 'save-as'
  sourceTabId?: string
}

export type ImageSaveErrorCode =
  | 'referer_or_auth_blocked'
  | 'not_image'
  | 'too_large'
  | 'cancelled'
  | 'timeout'
  | 'network'
  | 'filesystem'
  | 'invalid_source'
export type ImageSaveResult =
  | { success: true; download: BrowserDownloadRecord }
  | { success: false; errorCode: ImageSaveErrorCode; errorMessage: string }

export interface BrowserDownloadRecord {
  imageDestination?: SaveImageRequest['destination']
  directoryLabel?: string
  fallbackReason?: DownloadDirectoryIssue
  imageDirectoryLabel?: string
  imageErrorCode?: ImageSaveErrorCode
  id: string
  trigger: 'user' | 'agent'
  retention: 'temporary' | 'kept' | 'discarded'
  taskRunId?: string
  tabId: string
  workspaceKey: string | null
  sourceUrl: string
  suggestedFilename: string
  tempPath?: string
  savedPath?: string
  fileMissing?: boolean
  status: 'pending' | 'downloading' | 'completed' | 'failed' | 'cancelled'
  createdAt: number
  completedAt?: number
  errorMessage?: string
  /** Electron DownloadItem 上报的已接收字节；仅下载进行中有意义。 */
  receivedBytes?: number
  /** 服务器声明的总字节；未知时为 0 或缺省。 */
  totalBytes?: number
  /** 仅当主进程仍持有可取消的 DownloadItem 时为 true。 */
  cancellable?: boolean
}

export interface BrowserDownloadChangedPayload {
  download: BrowserDownloadRecord
}

export interface BrowserConsoleDiagnosticEntry {
  type: 'log' | 'warn' | 'error' | 'info'
  text: string
  timestamp: number
}

export interface BrowserNetworkDiagnosticEntry {
  method: string
  url: string
  status?: number
  resourceType?: string
  timestamp: number
  failed?: boolean
  errorText?: string
}

export interface BrowserPageDiagnosticSummary {
  /** Native console severity and navigation/resource failures. No DOM or response bodies. */
  collectionScope?: 'native-network'
  tabId: string
  url: string
  title: string
  consoleErrors: BrowserConsoleDiagnosticEntry[]
  networkIssues: BrowserNetworkDiagnosticEntry[]
  suspectedChallenges: string[]
  pageTextSample?: string
}

export type BrowserBindingStatus =
  | 'on_demand_idle'
  | 'matched'
  | 'url_mismatch'
  | 'tab_mismatch'
  | 'unclaimed'
  | 'view_missing'

export interface BrowserCookieDiagnosticEntry {
  name: string
  domain: string
  path: string
  secure: boolean
  httpOnly: boolean
  session: boolean
  expiresAt?: number
  likelyAuth: boolean
}

export interface BrowserCookieChangeDiagnosticEntry extends BrowserCookieDiagnosticEntry {
  timestamp: number
  removed: boolean
  cause:
    | 'explicit'
    | 'overwrite'
    | 'expired'
    | 'evicted'
    | 'expired-overwrite'
    | 'inserted'
    | 'inserted-no-change-overwrite'
    | 'inserted-no-value-change-overwrite'
}

export interface BrowserSessionDiagnosticSummary {
  partition: string
  persistent: boolean
  cookieStoreFlushed: boolean
  cookieCount: number
  persistentCookieCount: number
  expiredCookieCount: number
  likelyAuthCookies: BrowserCookieDiagnosticEntry[]
  cookieNames: string[]
  recentCookieChanges: BrowserCookieChangeDiagnosticEntry[]
  errorMessage?: string
}

export interface BrowserSessionDiagnosticRequest {
  url: string
  profileId?: string | null
}

export interface BrowserFitWidthDiagnosticSample {
  offsetMs: number
  viewportWidth: number
  rootWidth: number
  bodyWidth: number
}

export interface BrowserFitWidthDiagnosticSummary {
  trigger:
    | 'activation'
    | 'bounds'
    | 'did-finish-load'
    | 'did-navigate-in-page'
    | 'manual-fit'
    | 'stabilization-retry'
  status: 'accepted' | 'cached' | 'rejected' | 'manual'
  timestamp: number
  documentGeneration: number
  paneWidth: number
  viewBounds: BrowserBounds
  contentWidth: number | null
  rawFactor: number | null
  appliedFactor: number
  actualZoomFactor: number
  visualScaleBeforeReset?: number | null
  actualVisualScale?: number | null
  rejectionReason?:
    | 'insufficient-samples'
    | 'viewport-mismatch'
    | 'unstable-content-width'
    | 'auto-fit-too-small'
    | 'visual-scale-reset-failed'
    | 'measurement-failed'
  samples: BrowserFitWidthDiagnosticSample[]
}

/** Ephemeral grant ordinal only. Never expose the task ID or a raw transport error. */
export interface BrowserViewConnectionDiagnostic {
  grant: number
  source: 'task' | 'recovery'
  state: 'attaching' | 'attached' | 'released' | 'failed'
  generation: number | null
  readyMs: number | null
  reconnects: number
  releaseReason?: 'revoked' | 'closed' | 'disconnected' | 'shutdown' | 'failed'
  failure?:
    | 'conflict'
    | 'stale'
    | 'timeout'
    | 'incompatible'
    | 'disconnected'
    | 'attach'
    | 'release'
  debuggerListeners: number
}

export interface BrowserRuntimeDiagnosticSummary {
  requestedTabId: string
  visibleTabId: string | null
  visibleUrl: string | null
  visibleTitle: string | null
  webContentsId?: number | null
  ownerWindowId?: string | null
  profileId: string | null
  viewState: BrowserViewState | null
  popup: {
    adoptionState: 'pending' | 'adopting' | 'adopted'
    disposition: BrowserPopupDisposition
  } | null
  playwrightTabId: string | null
  playwrightUrl: string | null
  playwrightTitle: string | null
  automationConnection?: {
    mode?: 'port' | 'on-demand'
    view?: BrowserViewConnectionDiagnostic
    boundConnectionGeneration?: number | null
    isConnected: boolean
    connectionGeneration: number
    contextCount: number
    pageCount: number
    reconnectInFlight: boolean
    lastDisconnectedAt: number | null
    lastReconnectAt: number | null
    lastReconnectTrigger: string | null
    lastReconnectError: string | null
    forcedByEmptyContexts: boolean
    boundGeneration: number | null
    boundWebContentsId: number | null
  }
  bindingStatus: BrowserBindingStatus
  layout: {
    rendererBounds: BrowserBounds
    nativeBounds: BrowserBounds
    protectedTop: number
    nativeProtectedTop: number
    overlapsProtectedTop: boolean
  } | null
  engineVersions?: {
    electron: string
    chromium: string
    node: string
  }
  recentUrls: string[]
  lastClaim: {
    status: 'succeeded' | 'failed'
    timestamp: number
    expectedUrl: string
    errorMessage?: string
  } | null
  fitWidth: BrowserFitWidthDiagnosticSummary | null
  httpAuth?: BrowserHttpAuthDiagnosticSummary | null
  session: BrowserSessionDiagnosticSummary | null
  page: BrowserPageDiagnosticSummary | null
}

export interface BrowserUrlChangedPayload {
  projectOwner?: string
  workspaceKey?: string | null
  tabId: string
  url: string
  history?: string[]
  historyIndex?: number
}

export interface BrowserPageMetaChangedPayload {
  projectOwner?: string
  workspaceKey?: string | null
  tabId: string
  title?: string
  faviconUrl?: string | null
}

export type BrowserViewStateChangedPayload = BrowserViewState & { tabId: string }

/** 正在发声或已被静音的网页标签。main 是唯一状态所有者，不持久化。 */
export interface BrowserAudioTab {
  tabId: string
  workspaceKey: string | null
  projectOwner?: string
  title: string
  url: string
  faviconUrl: string | null
  /** 网页仍在播放；静音不影响该值。 */
  playing: boolean
  muted: boolean
  /** 标签位于独立窗口。 */
  detached: boolean
}

export interface BrowserOpenTabRequest {
  projectOwner?: string
  initialUrl?: string
  /** 发起浏览器任务的项目；renderer 只能在同一项目内响应。 */
  workspaceKey: string | null
  /** 主进程校验的来源页或项目同站登录环境。 */
  profileId?: string | null
  /** 无来源页的后台任务使用主进程解析的同站草稿。 */
  draftId?: string
  /** main 进程签发的登记账号归属；renderer 仅物化账号 Tab。 */
  accountId?: string
  /** 优先复用的来源 Browser Tab；renderer 用它恢复原现场或继承账号/草稿归属。 */
  sourceTabId?: string
  /** 原生网页菜单显式要求新建 Tab 时不得复用当前页面。 */
  forceNew?: boolean
  /** 主进程为一次新建请求预留的 Tab ID，异步创建完成后精确关联原请求。 */
  newTabId?: string
}

export type BrowserPopupDisposition =
  | 'default'
  | 'foreground-tab'
  | 'background-tab'
  | 'new-window'
  | 'other'

/** BrowserManager 已创建、等待 renderer 接纳为可见工作台 Tab 的 popup。 */
export interface BrowserPopupCreatedPayload {
  projectOwner?: string
  tabId: string
  /** 创建此 popup 的工作台 Browser Tab；renderer 用它继承账号/草稿投影。 */
  sourceTabId: string
  url: string
  workspaceKey: string | null
  profileId: string | null
  disposition: BrowserPopupDisposition
  activate: boolean
}

export const browserRuntimeCloseReasons = [
  'close-requested',
  'unexpected-destroy',
  'adoption-failed',
] as const

/** 只有已接纳的网页未经关闭请求直接销毁，才需要工作台补记恢复记录。 */
export interface BrowserRuntimeTabClosedPayload {
  projectOwner?: string
  tabId: string
  workspaceKey: string | null
  reason: (typeof browserRuntimeCloseReasons)[number]
}

const popupDispositions = new Set<BrowserPopupDisposition>([
  'default',
  'foreground-tab',
  'background-tab',
  'new-window',
  'other',
])

const isBoundedBrowserEventString = isBoundedIpcEventString

function parseBrowserEventRecord<T>(value: unknown): T | null {
  return isBoundedIpcEventPayload(value) && Boolean(value) && typeof value === 'object'
    ? (value as T)
    : null
}

function hasBrowserRuntimeIdentity(value: Record<string, unknown>): boolean {
  return (
    isBoundedBrowserEventString(value['tabId'], 512) &&
    (value['workspaceKey'] === null ||
      isBoundedBrowserEventString(value['workspaceKey'], 32_768)) &&
    typeof value['runtimeGeneration'] === 'number' &&
    Number.isFinite(value['runtimeGeneration'])
  )
}

function isOptionalBrowserString(value: unknown, max: number): boolean {
  return value === undefined || isBoundedBrowserEventString(value, max, { allowEmpty: true })
}

function isNullableBrowserString(value: unknown, max: number): boolean {
  return value === null || isBoundedBrowserEventString(value, max)
}

export function parseBrowserFindShortcutTriggeredPayload(
  value: unknown,
): BrowserFindShortcutTriggeredPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    hasBrowserRuntimeIdentity(payload) &&
    (payload['commandId'] === 'workbench.find' ||
      payload['commandId'] === 'workbench.newTab' ||
      isBrowserPageCommand(payload['commandId'])) &&
    typeof payload['configVersion'] === 'number' &&
    Number.isFinite(payload['configVersion']) &&
    typeof payload['triggerSequence'] === 'number' &&
    Number.isFinite(payload['triggerSequence'])
    ? (value as BrowserFindShortcutTriggeredPayload)
    : null
}

export function parseBrowserShortcutHelpInputPayload(
  value: unknown,
): BrowserShortcutHelpInputPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    hasBrowserRuntimeIdentity(payload) &&
    (payload['phase'] === 'start' ||
      payload['phase'] === 'cancel' ||
      payload['phase'] === 'release')
    ? (value as BrowserShortcutHelpInputPayload)
    : null
}

export function parseBrowserFindResultPayload(value: unknown): BrowserFindResultPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    hasBrowserRuntimeIdentity(payload) &&
    isBoundedBrowserEventString(payload['requestToken'], 512) &&
    ['matches', 'activeMatchOrdinal'].every(
      (key) => typeof payload[key] === 'number' && Number.isFinite(payload[key]),
    ) &&
    typeof payload['finalUpdate'] === 'boolean'
    ? (value as BrowserFindResultPayload)
    : null
}

export function parseBrowserUrlChangedPayload(value: unknown): BrowserUrlChangedPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  const history = payload?.['history']
  return payload &&
    isOptionalBrowserString(payload['projectOwner'], 512) &&
    (payload['workspaceKey'] === undefined ||
      isNullableBrowserString(payload['workspaceKey'], 32_768)) &&
    isBoundedBrowserEventString(payload['tabId'], 512) &&
    isBoundedBrowserEventString(payload['url'], 32_768, { allowEmpty: true }) &&
    (history === undefined ||
      (Array.isArray(history) &&
        history.every((entry) =>
          isBoundedBrowserEventString(entry, 32_768, { allowEmpty: true }),
        ))) &&
    (payload['historyIndex'] === undefined ||
      (typeof payload['historyIndex'] === 'number' && Number.isFinite(payload['historyIndex'])))
    ? (value as BrowserUrlChangedPayload)
    : null
}

export function parseBrowserPageMetaChangedPayload(
  value: unknown,
): BrowserPageMetaChangedPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    isOptionalBrowserString(payload['projectOwner'], 512) &&
    (payload['workspaceKey'] === undefined ||
      isNullableBrowserString(payload['workspaceKey'], 32_768)) &&
    isBoundedBrowserEventString(payload['tabId'], 512) &&
    isOptionalBrowserString(payload['title'], 8_192) &&
    (payload['faviconUrl'] === null || isOptionalBrowserString(payload['faviconUrl'], 32_768))
    ? (value as BrowserPageMetaChangedPayload)
    : null
}

export function parseBrowserAudioTabs(value: unknown): BrowserAudioTab[] | null {
  const tabs = parseBrowserEventRecord<{ tabs?: unknown }>(value)?.tabs
  return Array.isArray(tabs) &&
    tabs.every(
      (tab: Record<string, unknown> | null) =>
        tab &&
        isBoundedBrowserEventString(tab['tabId'], 512) &&
        isNullableBrowserString(tab['workspaceKey'], 32_768) &&
        isOptionalBrowserString(tab['projectOwner'], 512) &&
        isBoundedBrowserEventString(tab['title'], 8_192, { allowEmpty: true }) &&
        isBoundedBrowserEventString(tab['url'], 32_768, { allowEmpty: true }) &&
        isNullableBrowserString(tab['faviconUrl'], 32_768) &&
        ['playing', 'muted', 'detached'].every((key) => typeof tab[key] === 'boolean'),
    )
    ? (tabs as BrowserAudioTab[])
    : null
}

export function parseBrowserOpenTabRequest(value: unknown): BrowserOpenTabRequest | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    isOptionalBrowserString(payload['projectOwner'], 512) &&
    isOptionalBrowserString(payload['initialUrl'], 32_768) &&
    isNullableBrowserString(payload['workspaceKey'], 32_768) &&
    (payload['profileId'] === undefined || isNullableBrowserString(payload['profileId'], 128)) &&
    isOptionalBrowserString(payload['accountId'], 128) &&
    (payload['draftId'] === undefined ||
      (isBoundedBrowserEventString(payload['draftId'], 128) &&
        isBoundedBrowserEventString(payload['profileId'], 128) &&
        payload['newTabId'] !== undefined &&
        payload['accountId'] === undefined &&
        payload['sourceTabId'] === undefined)) &&
    isOptionalBrowserString(payload['sourceTabId'], 512) &&
    (payload['forceNew'] === undefined || typeof payload['forceNew'] === 'boolean') &&
    (payload['newTabId'] === undefined ||
      (payload['forceNew'] === true &&
        typeof payload['newTabId'] === 'string' &&
        /^browser-request-[a-f0-9-]{36}$/.test(payload['newTabId'])))
    ? (value as BrowserOpenTabRequest)
    : null
}

/** preload 可安全使用的轻量事件解析器；避免把 Zod 运行时打入隔离桥。 */
export function parseBrowserPopupCreatedPayload(value: unknown): BrowserPopupCreatedPayload | null {
  if (!parseBrowserEventRecord(value)) return null
  const payload = value as Partial<BrowserPopupCreatedPayload>
  if (
    !isOptionalBrowserString(payload.projectOwner, 512) ||
    !isBoundedBrowserEventString(payload.tabId, 512) ||
    !isBoundedBrowserEventString(payload.sourceTabId, 512) ||
    !isBoundedBrowserEventString(payload.url, 32_768) ||
    (payload.workspaceKey !== null && !isBoundedBrowserEventString(payload.workspaceKey, 32_768)) ||
    (payload.profileId !== null && !isBoundedBrowserEventString(payload.profileId, 128)) ||
    !popupDispositions.has(payload.disposition as BrowserPopupDisposition) ||
    typeof payload.activate !== 'boolean'
  ) {
    return null
  }
  return payload as BrowserPopupCreatedPayload
}

export function parseBrowserRuntimeTabClosedPayload(
  value: unknown,
): BrowserRuntimeTabClosedPayload | null {
  if (!parseBrowserEventRecord(value)) return null
  const payload = value as Partial<BrowserRuntimeTabClosedPayload>
  if (
    !isOptionalBrowserString(payload.projectOwner, 512) ||
    !isBoundedBrowserEventString(payload.tabId, 512) ||
    !browserRuntimeCloseReasons.some((reason) => reason === payload.reason) ||
    (payload.workspaceKey !== null && !isBoundedBrowserEventString(payload.workspaceKey, 32_768))
  ) {
    return null
  }
  return payload as BrowserRuntimeTabClosedPayload
}

export function parseBrowserNativeContextMenuOpenedPayload(
  value: unknown,
): BrowserNativeContextMenuOpenedPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    isNullableBrowserString(payload['workspaceKey'], 32_768) &&
    isBoundedBrowserEventString(payload['tabId'], 512) &&
    isNullableBrowserString(payload['profileId'], 128)
    ? (value as BrowserNativeContextMenuOpenedPayload)
    : null
}

export function parseBrowserContextAgentRequest(value: unknown): BrowserContextAgentRequest | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    isNullableBrowserString(payload['workspaceKey'], 32_768) &&
    isBoundedBrowserEventString(payload['tabId'], 512) &&
    isNullableBrowserString(payload['profileId'], 128) &&
    ['selection', 'link', 'image', 'page'].includes(String(payload['source'])) &&
    isBoundedBrowserEventString(payload['pageUrl'], 32_768, { allowEmpty: true }) &&
    isOptionalBrowserString(payload['text'], 100_000) &&
    isOptionalBrowserString(payload['url'], 32_768)
    ? (value as BrowserContextAgentRequest)
    : null
}

const browserTaskStatuses = new Set(['running', 'paused', 'completed', 'failed', 'cancelled'])
const browserActionLogStatuses = new Set(['started', 'succeeded', 'failed', 'skipped'])
const browserDownloadStatuses = new Set([
  'pending',
  'downloading',
  'completed',
  'failed',
  'cancelled',
])

export function parseBrowserAccountWait(value: unknown): BrowserAccountWait | null {
  const data = parseBrowserEventRecord<Record<string, unknown>>(value)
  return data &&
    isBoundedBrowserEventString(data['workspaceKey'], 4096) &&
    isBoundedBrowserEventString(data['conversationId'], 512) &&
    isBoundedBrowserEventString(data['agentRunId'], 512) &&
    typeof data['waiting'] === 'boolean'
    ? (value as BrowserAccountWait)
    : null
}

export function parseBrowserTaskChangedPayload(value: unknown): BrowserTaskChangedPayload | null {
  const payload = parseBrowserEventRecord<{ task?: Record<string, unknown> }>(value)
  const task = payload?.task
  return task &&
    isBoundedBrowserEventString(task['id'], 512) &&
    isBoundedBrowserEventString(task['tabId'], 512) &&
    isBoundedBrowserEventString(task['goal'], 100_000) &&
    browserTaskStatuses.has(String(task['status'])) &&
    typeof task['startedAt'] === 'number' &&
    Number.isFinite(task['startedAt']) &&
    Array.isArray(task['downloadIds']) &&
    task['downloadIds'].every((entry) => isBoundedBrowserEventString(entry, 512))
    ? (value as BrowserTaskChangedPayload)
    : null
}

export function parseBrowserActionLogChangedPayload(
  value: unknown,
): BrowserActionLogChangedPayload | null {
  const payload = parseBrowserEventRecord<{ log?: Record<string, unknown> }>(value)
  const log = payload?.log
  return log &&
    ['id', 'taskRunId', 'tabId'].every((key) => isBoundedBrowserEventString(log[key], 512)) &&
    isBoundedBrowserEventString(log['action'], 8_192) &&
    isBoundedBrowserEventString(log['paramsSummary'], 100_000, { allowEmpty: true }) &&
    browserActionLogStatuses.has(String(log['status'])) &&
    typeof log['startedAt'] === 'number' &&
    Number.isFinite(log['startedAt'])
    ? (value as BrowserActionLogChangedPayload)
    : null
}

export function parseBrowserDownloadChangedPayload(
  value: unknown,
): BrowserDownloadChangedPayload | null {
  const payload = parseBrowserEventRecord<{ download?: Record<string, unknown> }>(value)
  const download = payload?.download
  const issue = download?.['fallbackReason'] as Partial<DownloadDirectoryIssue> | undefined
  return download &&
    (issue === undefined ||
      (issue &&
        issue.code &&
        DOWNLOAD_DIRECTORY_ISSUE_CODES.includes(issue.code) &&
        isBoundedBrowserEventString(issue.message, 1024))) &&
    (download['directoryLabel'] === undefined ||
      isBoundedBrowserEventString(download['directoryLabel'], 4096)) &&
    isBoundedBrowserEventString(download['id'], 512) &&
    isBoundedBrowserEventString(download['tabId'], 512) &&
    isNullableBrowserString(download['workspaceKey'], 32_768) &&
    isBoundedBrowserEventString(download['sourceUrl'], 32_768, { allowEmpty: true }) &&
    isBoundedBrowserEventString(download['suggestedFilename'], 4_096) &&
    ['user', 'agent'].includes(String(download['trigger'])) &&
    ['temporary', 'kept', 'discarded'].includes(String(download['retention'])) &&
    browserDownloadStatuses.has(String(download['status'])) &&
    typeof download['createdAt'] === 'number' &&
    Number.isFinite(download['createdAt'])
    ? (value as BrowserDownloadChangedPayload)
    : null
}

export function parseBrowserViewStateChangedPayload(
  value: unknown,
): BrowserViewStateChangedPayload | null {
  const payload = parseBrowserEventRecord<Record<string, unknown>>(value)
  return payload &&
    isBoundedBrowserEventString(payload['tabId'], 512) &&
    ['desktop', 'mobile'].includes(String(payload['viewMode'])) &&
    ['fit', 'manual'].includes(String(payload['zoomMode'])) &&
    typeof payload['zoomFactor'] === 'number' &&
    Number.isFinite(payload['zoomFactor']) &&
    (payload['canGoBack'] === undefined || typeof payload['canGoBack'] === 'boolean') &&
    (payload['canGoForward'] === undefined || typeof payload['canGoForward'] === 'boolean') &&
    (payload['loading'] === undefined || typeof payload['loading'] === 'boolean') &&
    (payload['pagePointerSequence'] === undefined ||
      (Number.isSafeInteger(payload['pagePointerSequence']) &&
        (payload['pagePointerSequence'] as number) >= 0))
    ? (value as BrowserViewStateChangedPayload)
    : null
}

export type BrowserContextMediaType =
  | 'none'
  | 'image'
  | 'audio'
  | 'video'
  | 'canvas'
  | 'file'
  | 'plugin'

export interface BrowserContextEditFlags {
  canUndo: boolean
  canRedo: boolean
  canCut: boolean
  canCopy: boolean
  canPaste: boolean
  canDelete: boolean
  canSelectAll: boolean
}

/** WebContentsView 网页右键允许进入 Studio 的有界上下文。 */
export interface BrowserContext {
  workspaceKey: string | null
  tabId: string
  profileId: string | null
  pageUrl: string
  selectionText: string
  x: number
  y: number
  hasImageContents: boolean
  linkUrl: string | null
  srcUrl: string | null
  isEditable: boolean
  mediaType: BrowserContextMediaType
  editFlags: BrowserContextEditFlags
}

export interface BrowserContextAgentRequest {
  workspaceKey: string | null
  tabId: string
  profileId: string | null
  source: 'selection' | 'link' | 'image' | 'page'
  pageUrl: string
  text?: string
  url?: string
}

export interface BrowserNativeContextMenuOpenedPayload {
  workspaceKey: string | null
  tabId: string
  profileId: string | null
}

export interface BrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

/** 主窗口 Browser View 的内容区，以及不得覆盖的工作台顶栏下边界。 */
export interface BrowserWorkbenchBounds extends BrowserBounds {
  protectedTop: number
}

export interface BrowserApiContract {
  createView: (tabId: string, initialUrl?: string, opts?: BrowserCreateViewOptions) => Promise<void>
  destroyView: (tabId: string) => Promise<void>
  beginPopupAdoption: (tabId: string) => Promise<void>
  acceptPopup: (tabId: string) => Promise<void>
  rejectPopup: (tabId: string) => Promise<void>
  setActive: (tabId: string | null) => Promise<void>
  reconcileViews: (options: BrowserReconcileViewsOptions) => Promise<void>

  navigate: (tabId: string, url: string) => Promise<void>
  goBack: (tabId: string) => Promise<void>
  goForward: (tabId: string) => Promise<void>
  reload: (tabId: string) => Promise<void>
  /** 清理当前登录环境的网页缓存并重新加载；不清 Cookie、本地存储和登录状态。 */
  clearCacheAndReload: (tabId: string) => Promise<void>
  openConversationLink: (url: string) => Promise<boolean>
  pageAction: (tabId: string, action: BrowserPageAction) => Promise<boolean>
  previewScreenshot: (tabId: string, scope: ScreenshotScope) => Promise<ScreenshotPreview>
  outputScreenshot: (tabId: string, token: string, output: ScreenshotOutput) => Promise<void>
  capturePage: (tabId: string) => Promise<string | null>
  getCurrentURL: (tabId: string) => Promise<string>
  getActiveViewId: (workspaceKey?: string | null) => Promise<string | null>
  syncFindShortcut: (input: BrowserFindShortcutSyncInput) => Promise<BrowserFindShortcutSyncResult>
  getRuntimeIdentity: (tabId: string) => Promise<BrowserRuntimeIdentity | null>
  findInPage: (input: BrowserFindRequest) => Promise<BrowserFindRequestResult>
  stopFindInPage: (input: BrowserStopFindRequest) => Promise<void>
  dispatchFindShortcutForSmoke: (
    tabId: string,
    commandId?: 'workbench.find' | 'workbench.newTab',
  ) => Promise<void>
  onFindShortcutTriggered: (
    callback: (payload: BrowserFindShortcutTriggeredPayload) => void,
  ) => () => void
  onFindResult: (callback: (payload: BrowserFindResultPayload) => void) => () => void
  onShortcutHelpInput: (callback: (payload: BrowserShortcutHelpInputPayload) => void) => () => void
  getDiagnostics: (tabId: string) => Promise<BrowserPageDiagnosticSummary | null>
  getRuntimeDiagnostics: (tabId: string) => Promise<BrowserRuntimeDiagnosticSummary>
  getSessionDiagnostics: (
    request: BrowserSessionDiagnosticRequest,
  ) => Promise<BrowserSessionDiagnosticSummary>
  onUrlChanged: (callback: (payload: BrowserUrlChangedPayload) => void) => () => void
  onPageMetaChanged: (callback: (payload: BrowserPageMetaChangedPayload) => void) => () => void
  listAudioTabs: () => Promise<BrowserAudioTab[]>
  /** 只静音网页输出，不暂停播放。网页未加载或已关闭时返回 false。 */
  setTabMuted: (tabId: string, muted: boolean) => Promise<boolean>
  onAudioTabsChanged: (callback: (tabs: BrowserAudioTab[]) => void) => () => void
  onRequestOpenTab: (callback: (payload: BrowserOpenTabRequest) => void) => () => void
  onPopupCreated: (callback: (payload: BrowserPopupCreatedPayload) => void) => () => void
  onRuntimeTabClosed: (callback: (payload: BrowserRuntimeTabClosedPayload) => void) => () => void
  onNativeContextMenuOpened: (
    callback: (payload: BrowserNativeContextMenuOpenedPayload) => void,
  ) => () => void
  onContextAgentRequest: (callback: (payload: BrowserContextAgentRequest) => void) => () => void

  zoomIn: (tabId: string) => Promise<void>
  zoomOut: (tabId: string) => Promise<void>
  resetZoom: (tabId: string) => Promise<void>
  setZoom: (tabId: string, factor: number) => Promise<void>
  fitWidth: (tabId: string) => Promise<void>

  setDeviceMode: (tabId: string, mode: BrowserViewModeType) => Promise<void>
  getViewState: () => Promise<BrowserViewState | null>
  onViewStateChanged: (callback: (state: BrowserViewStateChangedPayload) => void) => () => void

  listSnapshots: () => Promise<BrowserInstanceSnapshot[]>
  removeSnapshot: (id: string) => Promise<void>
  clearSnapshots: () => Promise<void>
  listHistory: (limit?: number) => Promise<BrowserHistoryEntry[]>
  clearHistory: () => Promise<void>

  startTask: (tabId: string, goal: string) => Promise<BrowserTaskRun>
  listTasks: () => Promise<BrowserTaskRun[]>
  getTask: (taskRunId: string) => Promise<BrowserTaskRun | null>
  getActiveTaskForTab: (tabId: string) => Promise<BrowserTaskRun | null>
  pauseTask: (taskRunId: string) => Promise<BrowserTaskRun>
  resumeTask: (taskRunId: string, expectedOrigin?: string) => Promise<BrowserTaskRun>
  cancelTask: (taskRunId: string) => Promise<BrowserTaskRun>
  finishTask: (taskRunId: string) => Promise<BrowserTaskRun>
  listActionLogs: (taskRunId: string) => Promise<BrowserActionLog[]>
  onAccountWait: (callback: (payload: BrowserAccountWait) => void) => () => void
  onTaskChanged: (callback: (payload: BrowserTaskChangedPayload) => void) => () => void
  onActionLogChanged: (callback: (payload: BrowserActionLogChangedPayload) => void) => () => void

  copyOpenImage: (request: Pick<SaveImageRequest, 'sourceUrl' | 'workspaceKey'>) => Promise<boolean>
  onImageCopied: (callback: (kind: 'image' | 'path' | 'url') => void) => () => void
  saveImage: (request: SaveImageRequest) => Promise<ImageSaveResult>
  readImageForClipboard: (downloadId: string) => Promise<{ base64: string; mimeType: string }>
  listDownloads: () => Promise<BrowserDownloadRecord[]>
  getDownload: (downloadId: string) => Promise<BrowserDownloadRecord | null>
  keepDownloadToWorkspace: (downloadId: string) => Promise<BrowserDownloadRecord>
  saveDownloadAs: (downloadId: string) => Promise<BrowserDownloadRecord | null>
  discardDownload: (downloadId: string) => Promise<BrowserDownloadRecord>
  openDownload: (downloadId: string) => Promise<void>
  revealDownload: (downloadId: string) => Promise<void>
  cancelDownload: (downloadId: string) => Promise<BrowserDownloadRecord>
  onDownloadChanged: (callback: (payload: BrowserDownloadChangedPayload) => void) => () => void
}

export const browserIpc = {
  copyOpenImage: defineIpcCall<[Pick<SaveImageRequest, 'workspaceKey' | 'sourceUrl'>], boolean>(
    'browser:copyOpenImage',
  ),
  createView: defineIpcCall<
    [tabId: string, initialUrl?: string, opts?: BrowserCreateViewOptions],
    void
  >('browser:createView'),
  destroyView: defineIpcCall<[string], void>('browser:destroyView'),
  beginPopupAdoption: defineIpcCall<[string], void>('browser:beginPopupAdoption'),
  acceptPopup: defineIpcCall<[string], void>('browser:acceptPopup'),
  rejectPopup: defineIpcCall<[string], void>('browser:rejectPopup'),
  setActive: defineIpcCall<[string | null], void>('browser:setActive'),
  reconcileViews: defineIpcCall<[BrowserReconcileViewsOptions], void>('browser:reconcileViews'),
  navigate: defineIpcCall<[string, string], void>('browser:navigate'),
  goBack: defineIpcCall<[string], void>('browser:goBack'),
  goForward: defineIpcCall<[string], void>('browser:goForward'),
  reload: defineIpcCall<[string], void>('browser:reload'),
  clearCacheAndReload: defineIpcCall<[string], void>('browser:clearCacheAndReload'),
  openConversationLink: defineIpcCall<[string], boolean>('browser:openConversationLink', 'session'),
  pageAction: defineIpcCall<[string, BrowserPageAction], boolean>('browser:pageAction'),
  previewScreenshot: defineIpcCall<[string, ScreenshotScope], ScreenshotPreview>(
    'browser:previewScreenshot',
  ),
  outputScreenshot: defineIpcCall<[string, string, ScreenshotOutput], void>(
    'browser:outputScreenshot',
  ),
  capturePage: defineIpcCall<[string], string | null>('browser:capturePage'),
  getCurrentURL: defineIpcCall<[string], string>('browser:getCurrentURL'),
  getActiveViewId: defineIpcCall<[workspaceKey?: string | null], string | null>(
    'browser:getActiveViewId',
  ),
  syncFindShortcut: defineIpcCall<[BrowserFindShortcutSyncInput], BrowserFindShortcutSyncResult>(
    'browser:syncFindShortcut',
  ),
  getRuntimeIdentity: defineIpcCall<[string], BrowserRuntimeIdentity | null>(
    'browser:getRuntimeIdentity',
  ),
  findInPage: defineIpcCall<[BrowserFindRequest], BrowserFindRequestResult>('browser:findInPage'),
  stopFindInPage: defineIpcCall<[BrowserStopFindRequest], void>('browser:stopFindInPage'),
  dispatchFindShortcutForSmoke: defineIpcCall<
    [string, ('workbench.find' | 'workbench.newTab')?],
    void
  >('browser:dispatchFindShortcutForSmoke'),
  getDiagnostics: defineIpcCall<[string], BrowserPageDiagnosticSummary | null>(
    'browser:getDiagnostics',
  ),
  getRuntimeDiagnostics: defineIpcCall<[string], BrowserRuntimeDiagnosticSummary>(
    'browser:getRuntimeDiagnostics',
  ),
  getSessionDiagnostics: defineIpcCall<
    [BrowserSessionDiagnosticRequest],
    BrowserSessionDiagnosticSummary
  >('browser:getSessionDiagnostics'),
  zoomIn: defineIpcCall<[string], void>('browser:zoomIn'),
  zoomOut: defineIpcCall<[string], void>('browser:zoomOut'),
  resetZoom: defineIpcCall<[string], void>('browser:resetZoom'),
  setZoom: defineIpcCall<[string, number], void>('browser:setZoom'),
  fitWidth: defineIpcCall<[string], void>('browser:fitWidth'),
  listAudioTabs: defineIpcCall<[], BrowserAudioTab[]>('browser:listAudioTabs'),
  setTabMuted: defineIpcCall<[string, boolean], boolean>('browser:setTabMuted'),
  setDeviceMode: defineIpcCall<[string, BrowserViewModeType], void>('browser:setDeviceMode'),
  getViewState: defineIpcCall<[], BrowserViewState | null>('browser:getViewState'),
  listSnapshots: defineIpcCall<[], BrowserInstanceSnapshot[]>('browser:listSnapshots'),
  removeSnapshot: defineIpcCall<[string], void>('browser:removeSnapshot'),
  clearSnapshots: defineIpcCall<[], void>('browser:clearSnapshots'),
  listHistory: defineIpcCall<[limit?: number], BrowserHistoryEntry[]>('browser:listHistory'),
  clearHistory: defineIpcCall<[], void>('browser:clearHistory'),
} as const

export const browserTaskIpc = {
  start: defineIpcCall<[string, string], BrowserTaskRun>('browserTask:start'),
  list: defineIpcCall<[], BrowserTaskRun[]>('browserTask:list'),
  get: defineIpcCall<[string], BrowserTaskRun | null>('browserTask:get'),
  getActiveForTab: defineIpcCall<[string], BrowserTaskRun | null>('browserTask:getActiveForTab'),
  pause: defineIpcCall<[string], BrowserTaskRun>('browserTask:pause'),
  resume: defineIpcCall<[string, string?], BrowserTaskRun>('browserTask:resume'),
  cancel: defineIpcCall<[string], BrowserTaskRun>('browserTask:cancel'),
  finish: defineIpcCall<[string], BrowserTaskRun>('browserTask:finish'),
  listActionLogs: defineIpcCall<[string], BrowserActionLog[]>('browserTask:listActionLogs'),
} as const

export const browserDownloadIpc = {
  saveImage: defineIpcCall<[SaveImageRequest], ImageSaveResult>('browserDownload:saveImage'),
  readImageForClipboard: defineIpcCall<[string], { base64: string; mimeType: string }>(
    'browserDownload:readImageForClipboard',
  ),
  list: defineIpcCall<[], BrowserDownloadRecord[]>('browserDownload:list'),
  get: defineIpcCall<[string], BrowserDownloadRecord | null>('browserDownload:get'),
  keepToWorkspace: defineIpcCall<[string], BrowserDownloadRecord>(
    'browserDownload:keepToWorkspace',
  ),
  saveAs: defineIpcCall<[string], BrowserDownloadRecord | null>('browserDownload:saveAs'),
  discard: defineIpcCall<[string], BrowserDownloadRecord>('browserDownload:discard'),
  open: defineIpcCall<[string], void>('browserDownload:open'),
  reveal: defineIpcCall<[string], void>('browserDownload:reveal'),
  cancel: defineIpcCall<[string], BrowserDownloadRecord>('browserDownload:cancel'),
} as const

export const browserIpcEvents = {
  workbenchBounds: 'workbench:bounds',
  urlChanged: 'browser:urlChanged',
  pageMetaChanged: 'browser:pageMetaChanged',
  audioTabsChanged: 'browser:audioTabsChanged',
  requestOpenTab: 'browser:requestOpenTab',
  popupCreated: 'browser:popupCreated',
  runtimeTabClosed: 'browser:runtimeTabClosed',
  nativeContextMenuOpened: 'browser:nativeContextMenuOpened',
  contextAgentRequest: 'browser:contextAgentRequest',
  viewStateChanged: 'browser:viewStateChanged',
  accountWait: 'browserTask:accountWait',
  taskChanged: 'browserTask:changed',
  actionLogChanged: 'browserActionLog:changed',
  imageCopied: 'browser:imageCopied',
  downloadChanged: 'browserDownload:changed',
  findShortcutTriggered: 'browser:findShortcutTriggered',
  findResult: 'browser:findResult',
  shortcutHelpInput: 'browser:shortcutHelpInput',
} as const
