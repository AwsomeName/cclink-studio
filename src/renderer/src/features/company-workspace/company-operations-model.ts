import { isVerifiedPublication } from './company-promote-model'
/**
 * Manual operations records for verified publications. Every record is an immutable event file
 * (one file per event, so concurrent writers never overwrite each other). Nothing here is synced
 * from a platform: all numbers are typed in by the user with the time they were read.
 */
export type OperationEvent =
  | {
      id: string
      type: 'metrics'
      at: string
      readAt: string
      views: number | null
      likes: number | null
      favorites: number | null
      comments: number | null
    }
  | { id: string; type: 'comment'; at: string; commentId: string; author: string; text: string }
  | { id: string; type: 'reply-draft'; at: string; commentId: string; text: string }
  | { id: string; type: 'reply-confirmed'; at: string; commentId: string }

export interface MetricsPoint {
  readAt: string
  views: number | null
  likes: number | null
  favorites: number | null
  comments: number | null
}

export interface OperationComment {
  commentId: string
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
      return {
        id: value.id,
        type: 'metrics',
        at: value.at,
        readAt: value.readAt,
        ...out,
      } as OperationEvent
    }
    if (typeof value.commentId !== 'string') return null
    if (value.type === 'comment' && typeof value.text === 'string')
      return {
        id: value.id,
        type: 'comment',
        at: value.at,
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
      const { views, likes, favorites, comments: count, readAt } = event
      metrics.push({ readAt, views, likes, favorites, comments: count })
    } else if (event.type === 'comment') {
      if (!comments.has(event.commentId))
        comments.set(event.commentId, {
          commentId: event.commentId,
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

function bareHost(host: string): string {
  return host.toLowerCase().replace(/^www\./u, '')
}

/**
 * A work URL may be opened with an account's login profile only when it is HTTPS on the same
 * host (or a subdomain) as the account's website origin. Otherwise callers fall back.
 */
export function workUrlMatchesSite(workUrl: string, siteOrigin: string): boolean {
  try {
    const work = new URL(workUrl)
    const site = new URL(siteOrigin)
    if (work.protocol !== 'https:' || work.username || work.password) return false
    const w = bareHost(work.hostname)
    const s = bareHost(site.hostname)
    return w === s || w.endsWith('.' + s)
  } catch {
    return false
  }
}

export function metricDelta(
  points: MetricsPoint[],
  key: (typeof METRIC_KEYS)[number],
): number | null {
  const values = points.map((p) => p[key]).filter((v): v is number => v !== null)
  if (values.length < 2) return null
  return values.at(-1)! - values.at(-2)!
}
