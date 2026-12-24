import { describe, expect, it } from 'vitest'
import {
  foldOperations,
  metricDelta,
  operationsDir,
  parseCount,
  parseOperationEvent,
  verifiedPublications,
  workUrlMatchesSite,
  type OperationEvent,
} from './company-operations-model'

const m = (id: string, readAt: string, views: number | null): OperationEvent => ({
  id,
  type: 'metrics',
  at: readAt,
  readAt,
  views,
  likes: null,
  favorites: null,
  comments: null,
})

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
      { id: '1', type: 'comment', at: '1', commentId: 'c', author: 'a', text: 't' },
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
