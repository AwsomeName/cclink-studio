import { describe, expect, it } from 'vitest'
import { employeeSignals } from './owner-contacts'
import { handoffGroup } from './owner-tree'
import type { Affair } from './affair'
import type { OwnerProfile } from '@shared/owner/profile'

const ownerId = '3f2b6c1e-8a4d-4c2e-9b1a-0d5e7f6a8b9c'
const owner = { id: ownerId, status: 'active' } as OwnerProfile
const base = (over: Partial<Affair>): Affair =>
  ({
    id: crypto.randomUUID(),
    title: '调研',
    goal: '调研',
    sources: [],
    confirmed: true,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    ownerId,
    research: {
      plan: null,
      phase: 'reading',
      chat: [],
      log: [],
      docs: [],
      report: null,
    },
    ...over,
  }) as Affair

describe('通讯录 and 交办', () => {
  it('only an affair blocked on the user turns an employee red', () => {
    const working = base({})
    const waiting = base({ confirmed: false, research: { ...working.research!, phase: 'ready' } })
    const paused = base({ paused: { at: 1, reason: '你暂停了' }, confirmed: false })
    const s = employeeSignals(owner, [working, waiting, paused], new Set([working.id]), 0)
    expect(s.red).toBe(1)
    expect(s.waiting?.id).toBe(waiting.id)
    expect(s.gray).toBe(false)
    expect(employeeSignals(owner, [working], new Set([working.id]), 2).gray).toBe(true)
  })

  it('groups 交办 by what each affair needs', () => {
    expect(handoffGroup(base({ paused: { at: 1, reason: 'x' } }), false, owner)).toBe('stopped')
    expect(handoffGroup(base({}), true, { ...owner, status: 'disabled' })).toBe('stopped')
    expect(handoffGroup(base({ ownerId: null }), false, undefined)).toBe('assign')
    expect(handoffGroup(base({ ownerId: null, research: undefined }), false, undefined)).toBe(
      'archived',
    )
    expect(handoffGroup(base({}), true, owner)).toBe('active')
  })

  it('a draft whose question went unanswered waits on the user once nobody is answering', () => {
    const draft = (chat: NonNullable<Affair['research']>['chat']) =>
      base({ confirmed: false, research: { ...base({}).research!, phase: 'draft', chat } })
    const asked = draft([{ who: '你', text: '调研 X', questionId: crypto.randomUUID() }])
    // Studio quit while the Bot drafted: nothing moves until the user asks again.
    expect(handoffGroup(asked, false, owner)).toBe('wait')
    expect(employeeSignals(owner, [asked], new Set(), 0).red).toBe(1)
    // The Bot is answering it right now.
    expect(handoffGroup(asked, true, owner)).toBe('active')
    // Answered, or nothing asked yet: not blocked.
    const answered = draft([
      { who: '你', text: '调研 X', questionId: crypto.randomUUID(), answer: '好的' },
    ])
    expect(handoffGroup(answered, false, owner)).toBe('active')
    expect(handoffGroup(draft([]), false, owner)).toBe('active')
  })
})
