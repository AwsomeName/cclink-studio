import { describe, expect, it } from 'vitest'
import type { Affair } from './affair'
import { freshResearch } from './research-model'
import { affairChatEntries, affairPill, affairRunBar, affairWaiting } from './affair-chat'

const Q = '22222222-2222-4222-8222-222222222222'
const base = (patch: Partial<Affair> = {}, research = {}): Affair => ({
  id: '11111111-1111-4111-8111-111111111111',
  ownerId: 'o1',
  title: '甲状腺乳头状癌调研',
  goal: '交付简报',
  sources: [],
  confirmed: false,
  updated: 0,
  attempt: null,
  run: null,
  issue: '',
  result: null,
  method: null,
  research: { ...freshResearch(), ...research },
  directory: { path: '/x', revision: 1, files: [], reportFile: '调研简报.md' },
  ...patch,
})
const plan = { scope: 's', output: 'o', repos: [] }

describe('affair chat projection', () => {
  it('maps you and the Bot to user and assistant messages without inventing times', () => {
    const a = base(
      {},
      {
        chat: [
          { who: '你', text: '请调研 **甲状腺乳头状癌**' },
          { who: 'Owner', text: '可以。' },
        ],
      },
    )
    const entries = affairChatEntries(a, { id: null, queued: false })
    expect(entries.map((e) => e.kind === 'message' && e.message.role)).toEqual([
      'user',
      'assistant',
    ])
    const first = entries[0]
    expect(first.kind === 'message' && first.message.rawText).toBe('请调研 **甲状腺乳头状癌**')
    expect(first.kind === 'message' && first.message.timestamp).toBe(0)
    // Ids are stable across renders so scrolling and React keys keep their place.
    expect(affairChatEntries(a, { id: null, queued: false })).toEqual(entries)
  })

  it('shows a question as answered, answering or failed', () => {
    const chat = [{ who: '你' as const, text: '查到几篇了？', questionId: Q }]
    const answering = affairChatEntries(base({}, { chat }), { id: Q, queued: true })
    expect(answering[1]).toMatchObject({ kind: 'pending', queued: true })
    const failed = affairChatEntries(base({}, { chat }), { id: null, queued: false })
    expect(failed[1]).toMatchObject({
      kind: 'failed',
      questionId: Q,
      question: '查到几篇了？',
      error: '上次提问尚未取得答复。',
    })
    const answered = affairChatEntries(base({}, { chat: [{ ...chat[0], answer: '**9 篇**' }] }), {
      id: null,
      queued: false,
    })
    expect(answered[1]).toMatchObject({ kind: 'message', answers: Q })
    expect(answered[1].kind === 'message' && answered[1].message.role).toBe('assistant')
  })

  it('turns the delivery into a summary with the report button', () => {
    const report = { conclusion: '结论全文', items: [{}, {}], gaps: [] }
    const a = base({}, { report, chat: [{ who: 'Owner', text: '结论全文' }] })
    const [delivered] = affairChatEntries(a, { id: null, queued: false })
    expect(delivered).toMatchObject({ kind: 'message', report: true })
    expect(delivered.kind === 'message' && delivered.message.rawText).toContain('已核对 2 条引文')
    const unsaved = base(
      { directory: { path: '/x', revision: 1, files: [], error: '冲突' } },
      { report, chat: [{ who: 'Owner', text: '结论全文' }] },
    )
    expect(affairChatEntries(unsaved, { id: null, queued: false })[0]).toMatchObject({
      report: false,
    })
  })
})

describe('affair strip status', () => {
  const idle = { active: false, questionId: null, permissions: 0 }

  it('puts what waits on you before work in progress', () => {
    const ready = base({}, { plan, phase: 'ready' })
    const waiting = affairWaiting(ready, idle)
    expect(waiting.canConfirm).toBe(true)
    expect(affairPill(ready, false, waiting.count)).toEqual({ tone: 'amber', label: '等你 1' })
    const permission = affairWaiting(base({ confirmed: true }, { plan, phase: 'reading' }), {
      ...idle,
      active: true,
      permissions: 1,
    })
    expect(affairPill(base(), true, permission.count)).toEqual({ tone: 'amber', label: '等你 1' })
  })

  it('never shows a green no-todo badge while the Bot works', () => {
    const reading = base({ confirmed: true }, { plan, phase: 'reading' })
    const count = affairWaiting(reading, { ...idle, active: true }).count
    expect(affairPill(reading, true, count)).toEqual({ tone: 'blue', label: '进行中' })
    const done = base({ confirmed: true }, { plan, phase: 'done' })
    expect(affairPill(done, false, 0).tone).toBe('green')
  })

  it('shows the run bar only while the affair runs', () => {
    const reading = base(
      { confirmed: true },
      {
        plan,
        phase: 'reading',
        log: ['检索 PubMed'],
        web: { used: 6, extra: 0, searches: [], pages: [] },
      },
    )
    expect(affairRunBar(reading, { active: false, workerLoading: false, webLimit: 20 })).toBeNull()
    expect(
      affairRunBar(reading, { active: true, workerLoading: true, webLimit: 20 }),
    ).toMatchObject({
      latest: '检索 PubMed',
      web: '联网 6 / 20',
    })
  })
})
