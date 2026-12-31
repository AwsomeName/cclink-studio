import { expect, it } from 'vitest'
import { ComposerUndo } from './use-composer-undo'
const snap = (value: string, start = value.length) => ({ value, start, end: start })

it('keeps separate steps for forward and backward deletions and restores the selection', () => {
  const stack = new ComposerUndo()
  stack.record(snap('abc', 2), snap('ac', 1), 'delete', 0)
  stack.record(snap('ac', 1), snap('a', 1), 'delete', 10)
  expect(stack.travel(snap('a'), false)).toEqual(snap('ac', 1))
  expect(stack.travel(snap('ac', 1), false)).toEqual(snap('abc', 2))
})
it('bounds retained drafts by step count and by character budget in both directions', () => {
  const stack = new ComposerUndo()
  for (let n = 1; n <= 103; n++) stack.record(snap(String(n - 1)), snap(String(n)), 'external')
  let now = snap('103')
  while (stack.canUndo) now = stack.travel(now, false)!
  expect(now.value).toBe('3')
  const large = snap('a'.repeat(1_000_001))
  const larger = snap(large.value + 'b')
  stack.record(now, large, 'external')
  stack.record(large, larger, 'external')
  stack.record(larger, snap('done'), 'external')
  expect(stack.travel(snap('done'), false)).toEqual(larger)
  expect(stack.canUndo).toBe(false)
  expect(stack.travel(larger, true)).toEqual(snap('done'))
})
