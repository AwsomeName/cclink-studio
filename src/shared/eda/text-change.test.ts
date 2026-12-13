import { describe, expect, it } from 'vitest'
import { applyEdits } from './sexpr'
import {
  applyBackward,
  applyForward,
  changeBetween,
  invertChange,
  replacementsOf,
  type TextChange,
} from './text-change'

describe('text changes', () => {
  it('replays and undoes several steps of several pieces exactly', () => {
    let seed = 3
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * n)
    }
    const start = Array.from({ length: 400 }, (_, i) => String.fromCharCode(97 + (i % 26))).join('')
    let text = start
    const change: TextChange = []
    for (let step = 0; step < 6; step += 1) {
      const cuts = new Set<number>()
      while (cuts.size < 6) cuts.add(random(text.length))
      const points = [...cuts].sort((a, b) => a - b)
      const edits = []
      for (let i = 0; i + 1 < points.length; i += 2) {
        const end = Math.min(points[i] + random(4), points[i + 1])
        edits.push({ start: points[i], end, text: 'X'.repeat(random(5)) })
      }
      change.push(replacementsOf(text, edits))
      text = applyEdits(text, edits)
    }
    expect(applyForward(start, change)).toBe(text)
    expect(applyBackward(text, change)).toBe(start)
    expect(applyForward(text, invertChange(change))).toBe(start)
  })

  it('falls back to one range between two texts', () => {
    const change = changeBetween('abcdef', 'abXYef')
    expect(change).toEqual([[{ start: 2, before: 'cd', after: 'XY' }]])
    expect(applyBackward('abXYef', change)).toBe('abcdef')
  })
})
