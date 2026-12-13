import { resolveContextBot } from './owner-tree'
import { describe, expect, it } from 'vitest'
import { deriveBotRuntimeState, topbarPendingCount } from './owner-signals'
import { deriveAffairPresentation } from '@shared/owner/affair-presentation'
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

function stateFor(
  profile: OwnerProfile,
  items: Affair[],
  active: Set<string>,
  desk: boolean,
  memory: number,
) {
  const views = Object.fromEntries(
    items.map((a) => [
      a.id,
      deriveAffairPresentation(a, { owner: profile, now: 1, runtimeBusy: active.has(a.id) }),
    ]),
  )
  return deriveBotRuntimeState(profile, items, views, desk, memory)
}

describe('通讯录 and 交办', () => {
  it('only an affair blocked on the user turns an employee red', () => {
    const working = base({})
    const waiting = base({
      confirmed: false,
      research: {
        ...working.research!,
        phase: 'ready',
        plan: { scope: 'a', output: 'b', repos: ['org/repo'] },
      },
    })
    const paused = base({ paused: { at: 1, reason: '你暂停了' }, confirmed: false })
    const s = stateFor(owner, [working, waiting, paused], new Set([working.id]), false, 0)
    expect(s.red).toBe(1)
    expect(s.activity.label).toBe('忙碌中')
    expect(stateFor(owner, [waiting], new Set(), false, 0).activity.label).toBe('空闲')
    expect(s.waiting?.id).toBe(waiting.id)
    expect(s.gray).toBe(false)
    expect(stateFor(owner, [working], new Set([working.id]), false, 2).gray).toBe(true)
  })

  it('orders disabled, waiting, working, paused and idle without hiding disabled blockers', () => {
    const paused = base({ paused: { at: 1, reason: '你暂停了' } })
    const blocked = base({ confirmed: false, research: undefined })
    const state = (items: Affair[], desk = false) => stateFor(owner, items, new Set(), desk, 1).kind
    expect(state([])).toBe('idle')
    expect(state([paused])).toBe('paused')
    expect(state([paused], true)).toBe('working')
    expect(state([paused, blocked], true)).toBe('waiting')
    expect(
      stateFor(
        { ...owner, status: 'disabled' },
        [{ ...blocked, paused: { at: 1, reason: '负责人已停用，待改派' } }],
        new Set(),
        true,
        0,
      ),
    ).toMatchObject({ kind: 'disabled', red: 1 })
  })
  it('counts idle drafts and stops counting while the Bot answers', () => {
    const draft = base({ confirmed: false, research: { ...base({}).research!, phase: 'draft' } })
    expect(stateFor(owner, [draft], new Set(), false, 0).red).toBe(1)
    expect(stateFor(owner, [draft], new Set([draft.id]), false, 0).kind).toBe('working')
  })
})

it('uses the project desk before its board and never treats an ordinary affair as Bot focus', () => {
  const other = { ...owner, id: crypto.randomUUID() }
  const project = [owner, other]
  expect(resolveContextBot('owner-desk-' + owner.id, { ownerId: other.id }, project)).toBe(owner)
  expect(resolveContextBot('ordinary', { ownerId: other.id }, project)).toBe(other)
  expect(
    resolveContextBot('owner-desk-elsewhere', { affairId: 'one', ownerId: other.id }, project),
  ).toBeUndefined()
})

it('keeps quiet Bot decisions in the desk and excludes them from external reminders', () => {
  const a = base({ confirmed: false, research: undefined })
  const quiet = { ...owner, doNotDisturb: true }
  expect(deriveAffairPresentation(a, { owner: quiet, now: 1 })).toMatchObject({
    blockedOnYou: true,
    notifyOutsideDesk: false,
  })
  expect(deriveAffairPresentation(a, { owner, now: 1 })).toMatchObject({
    blockedOnYou: true,
    notifyOutsideDesk: true,
  })
  expect(stateFor(quiet, [a], new Set(), false, 1)).toMatchObject({ red: 0, gray: false })
})

it('shows the global count only for a collapsed panel with reminders enabled', () => {
  expect(topbarPendingCount(2, false, true)).toBe(2)
  expect(topbarPendingCount(2, false, false)).toBe(0)
  expect(topbarPendingCount(2, true, true)).toBe(0)
  expect(topbarPendingCount(0, false, true)).toBe(0)
})
