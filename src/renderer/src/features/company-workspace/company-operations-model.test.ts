import { describe, expect, it } from 'vitest'
import {
  describePageReading,
  foldOperations,
  formatMetric,
  isStale,
  loadAutoRefresh,
  metricDelta,
  metricDeltaApproximate,
  operationsDir,
  pageCommentsToAppend,
  parseCount,
  parseOperationEvent,
  saveAutoRefresh,
  verifiedPublications,
  workUrlMatchesSite,
  type OperationEvent,
} from './company-operations-model'

const m = (
  id: string,
  readAt: string,
  views: number | null,
  extra: Partial<Extract<OperationEvent, { type: 'metrics' }>> = {},
): OperationEvent => ({
  id,
  type: 'metrics',
  at: readAt,
  readAt,
  source: 'manual',
  approx: [],
  views,
  likes: null,
  favorites: null,
  comments: null,
  ...extra,
})

function memoryStorage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() {
      return map.size
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  }
}

describe('company operations model', () => {
  it('keeps only verified published works with links', () => {
    const out = verifiedPublications([
      { status: 'published', url: 'https://a' },
      { status: 'published' },
      { status: 'draft', url: 'https://b' },
    ])
    expect(out).toHaveLength(1)
  })

  it('folds metrics by read time and computes delta', () => {
    const s = foldOperations([m('2', '2026-01-02', 30), m('1', '2026-01-01', 10)])
    expect(s.latest?.views).toBe(30)
    expect(metricDelta(s.metrics, 'views')).toBe(20)
    expect(metricDelta(s.metrics, 'likes')).toBeNull()
  })

  it('reply confirmation needs a draft and is cleared by edits', () => {
    const base: OperationEvent[] = [
      {
        id: '1',
        type: 'comment',
        at: '1',
        source: 'manual',
        commentId: 'c',
        author: 'a',
        text: 't',
      },
      { id: '2', type: 'reply-confirmed', at: '2', commentId: 'c' },
    ]
    expect(foldOperations(base).comments[0].repliedAt).toBeNull()
    const drafted: OperationEvent[] = [
      ...base,
      { id: '3', type: 'reply-draft', at: '3', commentId: 'c', text: 'hi' },
      { id: '4', type: 'reply-confirmed', at: '4', commentId: 'c' },
    ]
    expect(foldOperations(drafted).comments[0].repliedAt).toBe('4')
    const edited = [
      ...drafted,
      { id: '5', type: 'reply-draft', at: '5', commentId: 'c', text: 'x' } as OperationEvent,
    ]
    expect(foldOperations(edited).comments[0].repliedAt).toBeNull()
  })

  it('only matches HTTPS work links on the account site', () => {
    const site = 'https://www.example.com'
    expect(workUrlMatchesSite('https://example.com/p/1', site)).toBe(true)
    expect(workUrlMatchesSite('https://m.example.com/p/1', site)).toBe(true)
    expect(workUrlMatchesSite('http://example.com/p/1', site)).toBe(false)
    expect(workUrlMatchesSite('https://evil-example.com/p', site)).toBe(false)
    expect(workUrlMatchesSite('https://example.com.evil.io/p', site)).toBe(false)
    expect(workUrlMatchesSite('https://u:p@example.com/p', site)).toBe(false)
    expect(workUrlMatchesSite('nonsense', site)).toBe(false)
  })

  it('validates input and paths', () => {
    expect(parseCount('')).toEqual({ ok: true, value: null })
    expect(parseCount('12')).toEqual({ ok: true, value: 12 })
    expect(parseCount('-1').ok).toBe(false)
    expect(parseOperationEvent('nope')).toBeNull()
    expect(operationsDir('/w/', '../x')).toBe('/w/.cclink-studio/operations/___x')
  })
})

describe('page-sourced records', () => {
  it('treats old event files without a source as manual', () => {
    const metrics = parseOperationEvent(
      JSON.stringify({ id: '1', type: 'metrics', at: 'a', readAt: 'a', views: 3 }),
    )
    expect(metrics).toMatchObject({ source: 'manual', approx: [], views: 3, likes: null })
    const comment = parseOperationEvent(
      JSON.stringify({ id: '2', type: 'comment', at: 'a', commentId: 'c', text: 't' }),
    )
    expect(comment).toMatchObject({ source: 'manual', author: '' })
  })

  it('keeps page source and approximate flags only for metrics that have a value', () => {
    const event = parseOperationEvent(
      JSON.stringify({
        id: '1',
        type: 'metrics',
        at: 'a',
        readAt: 'a',
        source: 'page',
        approx: ['views', 'likes', 'bogus'],
        views: 12000,
        likes: null,
      }),
    )
    expect(event).toMatchObject({ source: 'page', approx: ['views'] })
    expect(parseOperationEvent(JSON.stringify({ ...event, source: 'robot' }))).toMatchObject({
      source: 'manual',
    })
  })

  it('formats approximate values and their deltas honestly', () => {
    const s = foldOperations([
      m('1', '2026-01-01', 10000, { source: 'page', approx: ['views'] }),
      m('2', '2026-01-02', 12345, { source: 'page' }),
    ])
    expect(formatMetric(s.metrics[0], 'views')).toBe('约 10000')
    expect(formatMetric(s.latest, 'views')).toBe('12345')
    expect(formatMetric(s.latest, 'likes')).toBe('未记录')
    expect(formatMetric(s.latest, 'likes', '-')).toBe('-')
    expect(metricDeltaApproximate(s.metrics, 'views')).toBe(true)
    expect(s.latest?.source).toBe('page')
  })

  it('appends only new or changed page comments and never overwrites reply state', () => {
    const events: OperationEvent[] = [
      {
        id: '1',
        type: 'comment',
        at: '1',
        source: 'page',
        commentId: 'page:csdn:9',
        author: '甲',
        text: '好',
      },
      { id: '2', type: 'reply-draft', at: '2', commentId: 'page:csdn:9', text: '谢谢' },
      { id: '3', type: 'reply-confirmed', at: '3', commentId: 'page:csdn:9' },
    ]
    const state = foldOperations(events)
    const incoming = [
      { commentId: 'page:csdn:9', author: '甲', text: '好' },
      { commentId: 'page:csdn:10', author: '乙', text: '新评论' },
      { commentId: 'page:csdn:10', author: '乙', text: '新评论' },
    ]
    const toAdd = pageCommentsToAppend(state.comments, incoming)
    expect(toAdd.map((c) => c.commentId)).toEqual(['page:csdn:10'])
    // 即使同一评论被重复写入（例如两次读取并发），折叠后回复草稿与确认仍保留。
    const after = foldOperations([
      ...events,
      {
        id: '4',
        type: 'comment',
        at: '4',
        source: 'page',
        commentId: 'page:csdn:9',
        author: '甲',
        text: '好（已编辑）',
      },
    ])
    expect(after.comments).toHaveLength(1)
    expect(after.comments[0]).toMatchObject({ reply: '谢谢', repliedAt: '3', text: '好（已编辑）' })
  })

  it('describes partial reads with the missing and approximate metrics', () => {
    const outcome = describePageReading(
      {
        status: 'partial',
        missing: ['favorites'],
        notShown: ['views'],
        metrics: {
          views: null,
          likes: { approximate: true },
          favorites: null,
          comments: { approximate: false },
        },
      },
      2,
    )
    expect(outcome.kind).toBe('partial')
    expect(outcome.message).toContain('没读到收藏')
    expect(outcome.message).toContain('播放/阅读页面不公开')
    expect(outcome.message).toContain('点赞只显示约数')
    expect(outcome.message).toContain('2 条评论')
  })

  it('decides 24-hour staleness and keeps auto refresh off by default', () => {
    const now = Date.parse('2026-12-25T12:00:00Z')
    expect(isStale(null, now)).toBe(true)
    expect(isStale(foldOperations([m('1', '2026-12-25T00:00:00Z', 1)]).latest, now)).toBe(false)
    expect(isStale(foldOperations([m('1', '2026-12-24T11:59:00Z', 1)]).latest, now)).toBe(true)
    const storage = memoryStorage()
    expect(loadAutoRefresh('/w', storage)).toBe(false)
    saveAutoRefresh('/w', true, storage)
    expect(loadAutoRefresh('/w', storage)).toBe(true)
    expect(loadAutoRefresh('/other', storage)).toBe(false)
    saveAutoRefresh('/w', false, storage)
    expect(loadAutoRefresh('/w', storage)).toBe(false)
  })
})
