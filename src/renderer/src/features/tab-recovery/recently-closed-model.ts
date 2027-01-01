import { supportsRemoteView } from '@shared/project-view'
import { migrateHostingTab, mergeHostingTabs } from '../hosting/hosting-tab-migration'
import { capabilityId } from '@shared/custom-capability/capability-schema'
import type { Tab, TabType } from '../../types'
import { validPromotion } from '../promotion/promotion-stages'

/** 工作台状态分区：按项目保存的“最近关闭 Tab”记录。 */
export const RECENTLY_CLOSED_SECTION = 'recentlyClosedTabs'
export const MAX_CLOSED_BATCHES = 20
export const MAX_CLOSED_ENTRIES = 100

export type TabCloseReason = 'close' | 'close-others' | 'close-right'

/** 网页和文件之外的 Tab 关闭时保存的引用字段；恢复时按原字段重新打开。 */
export type ClosedTabSnapshot = Omit<
  Tab,
  | 'id'
  | 'type'
  | 'title'
  | 'icon'
  | 'workspaceRef'
  | 'dirty'
  | 'initialContent'
  | 'restore'
  | 'pinned'
>

export interface ClosedTabEntry {
  /** 关闭前的 Tab ID，仅用于批次内去重和诊断。 */
  id: string
  tabType: TabType
  title: string
  icon: string
  /** 浏览器 Tab 关闭时停留的网址。 */
  url?: string
  filePath?: string
  localExternal?: true
  browserProfile?: string | null
  hostingEntryId?: string
  hostingEntryUrl?: string
  hostingNarrow?: boolean
  webResourceRef?: { accountId: string }
  webResourceDraftRef?: { draftId: string }
  editorPresentation?: Tab['editorPresentation']
  pinned?: boolean
  /** 网页和文件之外的 Tab：Agent 会话、Terminal、事务、远程桌面等的引用字段。 */
  snapshot?: ClosedTabSnapshot
  /** 关闭前在 Tab 栏中的位置。 */
  index: number
}

export function isNonLocalBatchAllowed(batch: ClosedTabBatch, remote = false) {
  return batch.entries.every(
    (entry) =>
      entry.localExternal ||
      entry.tabType === 'folder-browser' ||
      (remote &&
        (supportsRemoteView(entry.tabType) ||
          (entry.tabType === 'custom-capability' &&
            capabilityId.safeParse(entry.snapshot?.capabilityId).success))),
  )
}

export interface ClosedTabBatch {
  id: string
  reason: TabCloseReason
  closedAt: number
  /** 关闭前激活的 Tab；恢复整批后若它也在批次中则重新激活。 */
  activeTabIdBefore: string | null
  entries: ClosedTabEntry[]
}

export interface RecentlyClosedSection {
  version: 1
  batches: ClosedTabBatch[]
}

/** 按网址或文件路径恢复的 Tab 类型。 */
const URL_OR_FILE_TYPES = new Set<TabType>(['browser', 'editor', 'file-preview', 'model'])

/**
 * 不进最近关闭：项目首页不可关闭；全局设置单独打开；远程文件的修改由远程会话拥有；
 * 尚未保存的新建定时任务和尚未绑定稿件或事务的文章发布页，Tab 持久化同样不恢复。
 */
const NOT_RECORDED_TYPES = new Set<TabType>(['workspace-home', 'remote-file'])

const TAB_TYPES = new Set<TabType>([
  'workspace-home',
  'workspace-progress',
  'promotion',
  'app-development',
  'frontend-hosting',
  'backend-hosting',
  'cloud-storage',
  'workspace-frontend',
  'custom-capability',
  'browser',
  'editor',
  'settings',
  'preview',
  'file-preview',
  'remote-desktop',
  'folder-browser',
  'android',
  'model',
  'product-shape',
  'part',
  'conversation',
  'remote-conversation',
  'hardware-gerber',
  'terminal',
  'terminal-record',
  'data-source-query',
  'data-source-result',
  'scheduled-task',
  'web-resource',
  'web-affair',
  'article-publishing',
  'remote-file',
  'media-production',
  'company-accounts',
  'company-workspace',
  'product-design',
  'production-board',
  'project-document',
])

function isSnapshotType(type: TabType): boolean {
  return TAB_TYPES.has(type) && !URL_OR_FILE_TYPES.has(type) && !NOT_RECORDED_TYPES.has(type)
}

function isRestorableSnapshot(type: TabType, snapshot: ClosedTabSnapshot): boolean {
  if (type === 'settings')
    return (
      snapshot.settingsSection === 'workspace' || snapshot.settingsSection === 'personalization'
    )
  if (type === 'custom-capability') return capabilityId.safeParse(snapshot.capabilityId).success
  if (type === 'scheduled-task') return Boolean(snapshot.scheduledTask?.taskId)
  if (type === 'article-publishing')
    return Boolean(snapshot.articlePublishing?.affairId || snapshot.articlePublishing?.submission)
  if (type === 'promotion')
    return Boolean(validPromotion(snapshot.promotionStage, snapshot.writing))
  return true
}

function captureSnapshot(tab: Tab): ClosedTabSnapshot {
  const {
    id: _id,
    type: _type,
    title: _title,
    icon: _icon,
    workspaceRef: _workspaceRef,
    dirty: _dirty,
    initialContent: _initialContent,
    restore: _restore,
    folderView: _folderView,
    pinned: _pinned,
    ...snapshot
  } = tab
  // The close decision may discard drafts after capture. Undo restores the folder and mode only.
  if (snapshot.writing)
    snapshot.writing = { ...snapshot.writing, outline: undefined, body: undefined }
  // 只保留可序列化的引用字段，与工作台状态持久化 Tab 的方式一致。
  return JSON.parse(JSON.stringify(snapshot)) as ClosedTabSnapshot
}

export function hostingBrowserFields(
  source: Pick<Tab, 'hostingEntryId' | 'hostingEntryUrl' | 'hostingNarrow'>,
) {
  return {
    ...(typeof source.hostingEntryId === 'string' && source.hostingEntryId
      ? {
          hostingEntryId: source.hostingEntryId,
          ...(typeof source.hostingEntryUrl === 'string'
            ? { hostingEntryUrl: source.hostingEntryUrl }
            : {}),
        }
      : {}),
    ...(typeof source.hostingNarrow === 'boolean' ? { hostingNarrow: source.hostingNarrow } : {}),
  }
}

function isBlankUrl(url: string | undefined): boolean {
  return !url || url === 'about:blank'
}

/**
 * 把将要关闭的 Tab 转成可恢复记录。本地项目记录所有可恢复 Tab，远程项目另可恢复自定义能力和项目查看页，其余工作台只记录本机外部 Tab：网页按网址、文件按路径，
 * 其余类型（Agent 会话、Terminal、事务、远程桌面等）保存引用字段；项目首页和全局设置不记录。
 */
export function captureClosedTabEntry(
  tab: Tab,
  index: number,
  currentUrl: string | undefined,
  pageTitle?: string | null,
): ClosedTabEntry | null {
  if (
    !(
      tab.workspaceRef?.kind === 'remote' &&
      (tab.type === 'custom-capability' || supportsRemoteView(tab.type))
    ) &&
    tab.workspaceRef?.kind !== 'local' &&
    !tab.localExternal &&
    tab.type !== 'folder-browser'
  )
    return null
  // An unavailable HTML file is rendered by a placeholder, but history owns the original view.
  const tabType =
    tab.localExternal && (tab.localOriginalType === 'browser' || tab.localOriginalType === 'editor')
      ? tab.localOriginalType
      : tab.type
  if (isSnapshotType(tabType)) {
    const snapshot = captureSnapshot(tab)
    if (!isRestorableSnapshot(tabType, snapshot)) return null
    return {
      id: tab.id,
      tabType,
      title: tab.title,
      icon: tab.icon,
      snapshot,
      ...(tab.pinned ? { pinned: true } : {}),
      index,
    }
  }
  if (!URL_OR_FILE_TYPES.has(tabType)) return null
  if (tabType !== 'browser' && !tab.filePath) return null
  const url = tabType === 'browser' ? (currentUrl ?? tab.initialUrl) : undefined
  if (tabType === 'browser' && !tab.filePath && isBlankUrl(url)) return null
  // 未激活的网页 Tab 恢复后不会立即加载，用关闭时的网页标题代替默认的“浏览器”。
  const title =
    tabType === 'browser' && tab.title === '浏览器' && pageTitle?.trim()
      ? pageTitle.trim()
      : tab.title
  return {
    id: tab.id,
    tabType,
    title,
    icon: tab.icon,
    ...(url ? { url } : {}),
    ...(tab.localExternal ? { localExternal: true } : {}),
    ...(tab.filePath ? { filePath: tab.filePath } : {}),
    ...(tabType === 'browser'
      ? { browserProfile: tab.browserProfile ?? null, ...hostingBrowserFields(tab) }
      : {}),
    ...(tab.webResourceRef ? { webResourceRef: { accountId: tab.webResourceRef.accountId } } : {}),
    ...(tab.webResourceDraftRef
      ? { webResourceDraftRef: { draftId: tab.webResourceDraftRef.draftId } }
      : {}),
    ...(tab.editorPresentation ? { editorPresentation: tab.editorPresentation } : {}),
    ...(tab.pinned ? { pinned: true } : {}),
    index,
  }
}

/** 新批次放在最前；超过批次数或 Tab 总数上限时丢弃最旧的。 */
export function appendClosedBatch(
  batches: ClosedTabBatch[],
  batch: ClosedTabBatch,
): ClosedTabBatch[] {
  if (batch.entries.length === 0) return batches
  const next: ClosedTabBatch[] = []
  let entryCount = 0
  for (const candidate of [batch, ...batches]) {
    if (next.length >= MAX_CLOSED_BATCHES) break
    const room = MAX_CLOSED_ENTRIES - entryCount
    if (room <= 0) break
    const entries = candidate.entries.slice(0, room)
    next.push(entries.length === candidate.entries.length ? candidate : { ...candidate, entries })
    entryCount += entries.length
  }
  return next
}

/** 按关闭前的 Tab ID 找到所在批次；已恢复、已清空或未记录时返回 null。 */
export function findClosedTabBatch(
  batches: ClosedTabBatch[],
  tabId: string,
): ClosedTabBatch | null {
  return batches.find((batch) => batch.entries.some((entry) => entry.id === tabId)) ?? null
}

/** 从记录中移除整批或批次中的若干条；空批次一并移除。 */
export function removeClosedEntries(
  batches: ClosedTabBatch[],
  batchId: string,
  entryIds?: string[],
): ClosedTabBatch[] {
  if (!entryIds) return batches.filter((batch) => batch.id !== batchId)
  const removing = new Set(entryIds)
  return batches.flatMap((batch) => {
    if (batch.id !== batchId) return [batch]
    const entries = batch.entries.filter((entry) => !removing.has(entry.id))
    return entries.length > 0 ? [{ ...batch, entries }] : []
  })
}

function normalizeEntry(value: unknown): ClosedTabEntry | null {
  if (!value || typeof value !== 'object') return null
  const raw = { ...value } as Partial<ClosedTabEntry>
  const migration = migrateHostingTab(raw.tabType ?? '')
  if (migration) {
    raw.tabType = migration.type
    raw.title = migration.title
    if ('settingsSection' in migration)
      raw.snapshot = { ...raw.snapshot, settingsSection: migration.settingsSection }
    if ('hostingTarget' in migration)
      raw.snapshot = { ...raw.snapshot, hostingTarget: migration.hostingTarget }
  }
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (!raw.tabType || !TAB_TYPES.has(raw.tabType)) return null
  if (typeof raw.title !== 'string' || typeof raw.icon !== 'string') return null
  if (typeof raw.index !== 'number' || !Number.isFinite(raw.index)) return null
  if (isSnapshotType(raw.tabType)) {
    const snapshot = raw.snapshot
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
    if (!isRestorableSnapshot(raw.tabType, snapshot)) return null
    return {
      id: raw.id,
      tabType: raw.tabType,
      title: raw.title,
      icon: raw.icon,
      snapshot,
      ...(raw.pinned === true ? { pinned: true } : {}),
      index: Math.max(0, Math.floor(raw.index)),
    }
  }
  if (!URL_OR_FILE_TYPES.has(raw.tabType)) return null
  if (raw.tabType !== 'browser' && typeof raw.filePath !== 'string') return null
  if (raw.tabType === 'browser' && typeof raw.url !== 'string' && typeof raw.filePath !== 'string')
    return null
  return {
    id: raw.id,
    tabType: raw.tabType,
    title: raw.title,
    icon: raw.icon,
    ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
    ...(raw.localExternal === true ? { localExternal: true } : {}),
    ...(typeof raw.filePath === 'string' ? { filePath: raw.filePath } : {}),
    ...(raw.tabType === 'browser'
      ? {
          browserProfile: typeof raw.browserProfile === 'string' ? raw.browserProfile : null,
          ...hostingBrowserFields(raw),
        }
      : {}),
    ...(typeof raw.webResourceRef?.accountId === 'string'
      ? { webResourceRef: { accountId: raw.webResourceRef.accountId } }
      : {}),
    ...(typeof raw.webResourceDraftRef?.draftId === 'string'
      ? { webResourceDraftRef: { draftId: raw.webResourceDraftRef.draftId } }
      : {}),
    ...(raw.editorPresentation === 'markdown' || raw.editorPresentation === 'source'
      ? { editorPresentation: raw.editorPresentation }
      : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    index: Math.max(0, Math.floor(raw.index)),
  }
}

const REASONS = new Set<TabCloseReason>(['close', 'close-others', 'close-right'])

/** 读取持久化分区；非法记录直接丢弃，不影响启动。 */
export function normalizeRecentlyClosedSection(value: unknown): ClosedTabBatch[] {
  if (!value || typeof value !== 'object') return []
  const raw = value as { version?: unknown; batches?: unknown }
  if (raw.version !== 1 || !Array.isArray(raw.batches)) return []
  let batches: ClosedTabBatch[] = []
  for (const candidate of [...raw.batches].reverse()) {
    if (!candidate || typeof candidate !== 'object') continue
    const batch = candidate as Partial<ClosedTabBatch>
    if (typeof batch.id !== 'string' || !batch.id) continue
    if (!batch.reason || !REASONS.has(batch.reason)) continue
    if (typeof batch.closedAt !== 'number' || !Number.isFinite(batch.closedAt)) continue
    const entries = Array.isArray(batch.entries)
      ? batch.entries.map(normalizeEntry).filter((entry): entry is ClosedTabEntry => !!entry)
      : []
    batches = appendClosedBatch(batches, {
      id: batch.id,
      reason: batch.reason,
      closedAt: batch.closedAt,
      activeTabIdBefore:
        typeof batch.activeTabIdBefore === 'string' ? batch.activeTabIdBefore : null,
      entries: mergeHostingTabs(
        entries.map((e) => ({ ...e, type: e.tabType })),
        batch.activeTabIdBefore,
      ).map(({ type: _type, ...e }) => e),
    })
  }
  return batches
}

export function serializeRecentlyClosed(batches: ClosedTabBatch[]): RecentlyClosedSection {
  return { version: 1, batches }
}

export function closeReasonLabel(reason: TabCloseReason): string {
  if (reason === 'close-others') return '关闭其他 Tab'
  if (reason === 'close-right') return '关闭右侧 Tab'
  return '关闭 Tab'
}

export type ClosedEntryKind = '网页' | '文件' | '其他'

export function closedEntryKind(entry: ClosedTabEntry): ClosedEntryKind {
  if (entry.snapshot) return '其他'
  return entry.tabType === 'browser' ? '网页' : '文件'
}

/** “6 个 Tab（4 个网页、2 个文件）” */
export function describeClosedEntries(entries: ClosedTabEntry[]): string {
  const counts = new Map<ClosedEntryKind, number>()
  for (const entry of entries) {
    const kind = closedEntryKind(entry)
    counts.set(kind, (counts.get(kind) ?? 0) + 1)
  }
  const parts = (['网页', '文件', '其他'] as const).flatMap((kind) =>
    counts.get(kind) ? [`${counts.get(kind)} 个${kind === '其他' ? '其他 Tab' : kind}`] : [],
  )
  if (parts.length > 1) return `${entries.length} 个 Tab（${parts.join('、')}）`
  const only = [...counts.keys()][0]
  return `${entries.length} 个${only === '其他' || !only ? ' Tab' : only}`
}
