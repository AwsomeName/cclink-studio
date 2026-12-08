import { expect, it } from 'vitest'
import { electedHome } from './owner-home-migration'
import type { WorkspaceHome } from '../../shared/owner/affair'

const a: WorkspaceHome = { kind: 'local', path: '/a' }
const b: WorkspaceHome = { kind: 'local', path: '/b' }
const personal: WorkspaceHome = { kind: 'personal' }
const vote = (workspaceHome: WorkspaceHome, updated = 0, active = true) => ({
  workspaceHome,
  updated,
  result: null,
  id: 'affair',
  paused: active ? null : { at: 1, reason: '暂停' },
})
it('breaks ties by active count, total, recency, personal and stable identity in order', () => {
  const cases: [ReturnType<typeof vote>[], WorkspaceHome][] = [
    [[], personal],
    [[vote(a), vote(b, 9, false), vote(b, 10, false)], a],
    [[vote(a, 20), vote(b), vote(b, 1, false)], b],
    [[vote(a, 3), vote(personal, 2)], a],
    [[vote(b), vote(personal)], personal],
    [[vote(b), vote(a)], a],
  ]
  for (const [items, winner] of cases) {
    expect(electedHome(items)).toEqual(winner)
    expect(electedHome(items.reverse())).toEqual(winner)
  }
})

it('counts verified receipts from the legacy workflow as delivered', () => {
  expect(electedHome([vote(a), { ...vote(b, 10), result: [] }])).toEqual(a)
})
