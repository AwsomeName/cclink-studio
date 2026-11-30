import type { Tab } from '../../types'

/** 工作台状态分区：按项目保存的“最近关闭 Tab”记录。 */
export const RECENTLY_CLOSED_SECTION = 'recentlyClosedTabs'
export const MAX_CLOSED_BATCHES = 20
export const MAX_CLOSED_ENTRIES = 100

export type TabCloseReason = 'close' | 'close-others' | 'close-right'

export interface ClosedTabEntry {
  /** 关闭前的 Tab ID，仅用于批次内去重和诊断。 */
  id: string
  tabType: 'browser' | 'editor' | 'file-preview' | 'model'
  title: string
  icon: string
  /** 浏览器 Tab 关闭时停留的网址。 */
  url?: string
  filePath?: string
  browserProfile?: string | null
  webResourceRef?: { accountId: string }
  webResourceDraftRef?: { draftId: string }
  editorPresentation?: Tab['editorPresentation']
  pinned?: boolean
  /** 关闭前在 Tab 栏中的位置。 */
  index: number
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

const RESTORABLE_TYPES = new Set<ClosedTabEntry['tabType']>([
  'browser',
  'editor',
  'file-preview',
  'model',
])

function isBlankUrl(url: string | undefined): boolean {
  return !url || url === 'about:blank'
}

/**
 * 把将要关闭的 Tab 转成可恢复记录。只记录本地项目里的网页和文件 Tab：
 * Agent 会话、Terminal、设置、项目首页等不进入“最近关闭”。
 */
export function captureClosedTabEntry(
  tab: Tab,
  index: number,
  currentUrl: string | undefined,
  pageTitle?: string | null,
): ClosedTabEntry | null {
  if (!RESTORABLE_TYPES.has(tab.type as ClosedTabEntry['tabType'])) return null
  if (tab.workspaceRef?.kind !== 'local') return null
  const tabType = tab.type as ClosedTabEntry['tabType']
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
    ...(tab.filePath ? { filePath: tab.filePath } : {}),
    ...(tabType === 'browser' ? { browserProfile: tab.browserProfile ?? null } : {}),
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
  const raw = value as Partial<ClosedTabEntry>
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (!raw.tabType || !RESTORABLE_TYPES.has(raw.tabType)) return null
  if (typeof raw.title !== 'string' || typeof raw.icon !== 'string') return null
  if (typeof raw.index !== 'number' || !Number.isFinite(raw.index)) return null
  if (raw.tabType !== 'browser' && typeof raw.filePath !== 'string') return null
  if (raw.tabType === 'browser' && typeof raw.url !== 'string' && typeof raw.filePath !== 'string')
    return null
  return {
    id: raw.id,
    tabType: raw.tabType,
    title: raw.title,
    icon: raw.icon,
    ...(typeof raw.url === 'string' ? { url: raw.url } : {}),
    ...(typeof raw.filePath === 'string' ? { filePath: raw.filePath } : {}),
    ...(raw.tabType === 'browser'
      ? { browserProfile: typeof raw.browserProfile === 'string' ? raw.browserProfile : null }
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
      entries,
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

/** “6 个 Tab（4 个网页、2 个文件）” */
export function describeClosedEntries(entries: ClosedTabEntry[]): string {
  const browserCount = entries.filter((entry) => entry.tabType === 'browser').length
  const fileCount = entries.length - browserCount
  const parts = [
    browserCount > 0 ? `${browserCount} 个网页` : null,
    fileCount > 0 ? `${fileCount} 个文件` : null,
  ].filter(Boolean)
  return parts.length > 1
    ? `${entries.length} 个 Tab（${parts.join('、')}）`
    : `${entries.length} 个${browserCount > 0 ? '网页' : '文件'}`
}
