import { workUrlMatchesSite } from '@shared/ipc/publication-metrics'
import { isVerifiedPublication } from './company-promote-model'

export { workUrlMatchesSite }

/** manual: 用户手工录入；page: Studio 从公开作品页读取。旧文件没有该字段，按 manual 处理。 */
export type OperationSource = 'manual' | 'page'

/**
 * Operations records for verified publications. Every record is an immutable event file
 * (one file per event, so concurrent writers never overwrite each other). Numbers come either
 * from the user (manual) or from a read of the public work page (page); approx lists the metrics
 * the page only showed as rounded or "+" values.
 */
export type OperationEvent =
  | {
      id: string
      type: 'metrics'
      at: string
      readAt: string
      source: OperationSource
      approx: MetricKey[]
      views: number | null
      likes: number | null
      favorites: number | null
      comments: number | null
    }
  | {
      id: string
      type: 'comment'
      at: string
      source: OperationSource
      commentId: string
      author: string
      text: string
    }
  | { id: string; type: 'reply-draft'; at: string; commentId: string; text: string }
  | { id: string; type: 'reply-confirmed'; at: string; commentId: string }

export interface MetricsPoint {
  readAt: string
  source: OperationSource
  approx: MetricKey[]
  views: number | null
  likes: number | null
  favorites: number | null
  comments: number | null
}

export interface OperationComment {
  commentId: string
  source: OperationSource
  author: string
  text: string
  reply: string
  repliedAt: string | null
}

export interface OperationState {
  metrics: MetricsPoint[]
  latest: MetricsPoint | null
  comments: OperationComment[]
}

const METRIC_KEYS = ['views', 'likes', 'favorites', 'comments'] as const
export type MetricKey = (typeof METRIC_KEYS)[number]

function sourceOf(value: unknown): OperationSource {
  return value === 'page' ? 'page' : 'manual'
}

export function parseOperationEvent(raw: string): OperationEvent | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>
    if (!value || typeof value !== 'object') return null
    if (typeof value.id !== 'string' || typeof value.at !== 'string') return null
    if (value.type === 'metrics') {
      if (typeof value.readAt !== 'string') return null
      const out: Record<string, number | null> = {}
      for (const key of METRIC_KEYS) {
        const n = value[key]
        out[key] = typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
      }
      const approx = Array.isArray(value.approx)
        ? METRIC_KEYS.filter(
            (key) => (value.approx as unknown[]).includes(key) && out[key] !== null,
          )
        : []
      return {
        id: value.id,
        type: 'metrics',
        at: value.at,
        readAt: value.readAt,
        source: sourceOf(value.source),
        approx,
        ...out,
      } as OperationEvent
    }
    if (typeof value.commentId !== 'string') return null
    if (value.type === 'comment' && typeof value.text === 'string')
      return {
        id: value.id,
        type: 'comment',
        at: value.at,
        source: sourceOf(value.source),
        commentId: value.commentId,
        author: typeof value.author === 'string' ? value.author : '',
        text: value.text,
      }
    if (value.type === 'reply-draft' && typeof value.text === 'string')
      return {
        id: value.id,
        type: 'reply-draft',
        at: value.at,
        commentId: value.commentId,
        text: value.text,
      }
    if (value.type === 'reply-confirmed')
      return { id: value.id, type: 'reply-confirmed', at: value.at, commentId: value.commentId }
  } catch {
    /* corrupt event files are skipped */
  }
  return null
}

export function foldOperations(events: OperationEvent[]): OperationState {
  const sorted = [...events].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id))
  const metrics: MetricsPoint[] = []
  const comments = new Map<string, OperationComment>()
  for (const event of sorted) {
    if (event.type === 'metrics') {
      const { views, likes, favorites, comments: count, readAt, source, approx } = event
      metrics.push({ readAt, source, approx, views, likes, favorites, comments: count })
    } else if (event.type === 'comment') {
      if (!comments.has(event.commentId))
        comments.set(event.commentId, {
          commentId: event.commentId,
          source: event.source,
          author: event.author,
          text: event.text,
          reply: '',
          repliedAt: null,
        })
      else {
        const old = comments.get(event.commentId)!
        comments.set(event.commentId, { ...old, author: event.author, text: event.text })
      }
    } else {
      const item = comments.get(event.commentId)
      if (!item) continue
      if (event.type === 'reply-draft')
        comments.set(item.commentId, { ...item, reply: event.text, repliedAt: null })
      else if (item.reply.trim()) comments.set(item.commentId, { ...item, repliedAt: event.at })
    }
  }
  metrics.sort((a, b) => a.readAt.localeCompare(b.readAt))
  return { metrics, latest: metrics.at(-1) ?? null, comments: [...comments.values()] }
}

/** Parse a user-typed count; blank means "not read", anything else must be a whole number >= 0. */
export function parseCount(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim()
  if (!trimmed) return { ok: true, value: null }
  if (!/^\d{1,12}$/u.test(trimmed)) return { ok: false }
  return { ok: true, value: Number(trimmed) }
}

/** Per-publication directory name; ids are never used as raw path segments. */
export function safeSegment(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 96) || '_'
}

export function operationsDir(workspacePath: string, publicationId: string): string {
  return `${workspacePath.replace(/\/+$/u, '')}/.cclink-studio/operations/${safeSegment(publicationId)}`
}

/** Publications eligible for operations: verified published, with a link. */
export function verifiedPublications<
  T extends { status: string; url?: string; observedAt?: string; updatedAt?: string },
>(items: T[]): T[] {
  return items
    .filter(isVerifiedPublication)
    .sort((a, b) =>
      (b.observedAt ?? b.updatedAt ?? '').localeCompare(a.observedAt ?? a.updatedAt ?? ''),
    )
}

export function metricDelta(points: MetricsPoint[], key: MetricKey): number | null {
  const values = points.map((p) => p[key]).filter((v): v is number => v !== null)
  if (values.length < 2) return null
  return values.at(-1)! - values.at(-2)!
}

/** 最近两次有值的读取里只要有一次是约数，差值也只能算约数。 */
export function metricDeltaApproximate(points: MetricsPoint[], key: MetricKey): boolean {
  const withValue = points.filter((p) => p[key] !== null).slice(-2)
  return withValue.some((p) => p.approx.includes(key))
}

/** 显示用：约数前加“约”，没读到显示占位。 */
export function formatMetric(
  point: MetricsPoint | null | undefined,
  key: MetricKey,
  empty = '未记录',
): string {
  const value = point?.[key]
  if (value === null || value === undefined) return empty
  return point!.approx.includes(key) ? `约 ${value}` : String(value)
}

export const AUTO_REFRESH_AFTER_MS = 24 * 60 * 60 * 1000

/** 最近一次读取（不论来源）已超过 24 小时，或从未读取过。 */
export function isStale(latest: MetricsPoint | null, now: number): boolean {
  if (!latest) return true
  const at = Date.parse(latest.readAt)
  return Number.isNaN(at) || now - at >= AUTO_REFRESH_AFTER_MS
}

/** “超过 24 小时自动更新”只是本机界面偏好，按工作空间记在 localStorage，默认关闭。 */
function autoRefreshKey(workspacePath: string): string {
  return `cclink.company-operations.auto-refresh:${workspacePath}`
}

export function loadAutoRefresh(workspacePath: string, storage: Storage = localStorage): boolean {
  try {
    return storage.getItem(autoRefreshKey(workspacePath)) === '1'
  } catch {
    return false
  }
}

export function saveAutoRefresh(
  workspacePath: string,
  enabled: boolean,
  storage: Storage = localStorage,
): void {
  try {
    if (enabled) storage.setItem(autoRefreshKey(workspacePath), '1')
    else storage.removeItem(autoRefreshKey(workspacePath))
  } catch {
    /* 偏好写不进去时保持默认关闭 */
  }
}

export const METRIC_LABELS: Record<MetricKey, string> = {
  views: '播放/阅读',
  likes: '点赞',
  favorites: '收藏',
  comments: '评论',
}

export type PageReadOutcome =
  | { kind: 'complete' | 'partial'; message: string }
  | { kind: 'failed' | 'unsupported'; message: string }

/** 把一次读取结果说成用户看得懂的一句话；约数和没读到的指标都如实说明。 */
export function describePageReading(
  reading: {
    status: 'complete' | 'partial'
    missing: MetricKey[]
    notShown: MetricKey[]
    metrics: Record<MetricKey, { approximate: boolean } | null>
  },
  addedComments: number,
): PageReadOutcome {
  const parts: string[] = []
  if (reading.missing.length)
    parts.push('没读到' + reading.missing.map((key) => METRIC_LABELS[key]).join('、'))
  if (reading.notShown.length)
    parts.push(reading.notShown.map((key) => METRIC_LABELS[key]).join('、') + '页面不公开')
  const approx = METRIC_KEYS.filter((key) => reading.metrics[key]?.approximate)
  if (approx.length) parts.push(approx.map((key) => METRIC_LABELS[key]).join('、') + '只显示约数')
  parts.push(addedComments ? `新增或更新 ${addedComments} 条评论` : '没有新评论')
  return reading.status === 'complete'
    ? { kind: 'complete', message: '已更新：' + parts.join('；') }
    : { kind: 'partial', message: '部分读到：' + parts.join('；') }
}

export interface PageCommentInput {
  commentId: string
  author: string
  text: string
}

/**
 * 页面评论只在新出现或作者/正文变了时追加事件；已有评论的回复草稿和确认状态由
 * foldOperations 保留，不会被覆盖。
 */
export function pageCommentsToAppend(
  existing: OperationComment[],
  incoming: PageCommentInput[],
): PageCommentInput[] {
  const known = new Map(existing.map((c) => [c.commentId, c]))
  const seen = new Set<string>()
  return incoming.filter((c) => {
    if (seen.has(c.commentId)) return false
    seen.add(c.commentId)
    const old = known.get(c.commentId)
    return !old || old.author !== c.author || old.text !== c.text
  })
}
