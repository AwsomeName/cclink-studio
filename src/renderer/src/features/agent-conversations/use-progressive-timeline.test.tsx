// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as scroll from './use-conversation-scroll'
import {
  INITIAL_TIMELINE_ITEMS,
  initialTimelineStart,
  useProgressiveTimelineStart,
} from './use-progressive-timeline'

const rows = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => ({ id: 'row-' + (from + i) }))
const ids = rows(0, 100).map((row) => row.id)
let root: Root
let start = -1
function Probe({ items }: { items: { id: string }[] }) {
  start = useProgressiveTimelineStart('center:chat', items)
  return null
}
const render = (items: { id: string }[]) => act(async () => root.render(<Probe items={items} />))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('opens a long conversation at its latest items and then shows all older ones', async () => {
  await render(rows(0, 100))
  expect(start).toBe(100 - INITIAL_TIMELINE_ITEMS)
  const seen = [start]
  for (let i = 0; i < 20 && start > 0; i++) {
    await act(async () => vi.advanceTimersByTime(60))
    seen.push(start)
  }
  expect(start).toBe(0)
  expect(seen.length).toBeGreaterThan(3)
  expect(seen).toEqual([...seen].sort((a, b) => b - a))
})

it('keeps the same first item when replies arrive or history is paged in', async () => {
  await render(rows(0, 100))
  const first = 'row-' + start
  await render(rows(-20, 101))
  expect(rows(-20, 101)[start]!.id).toBe(first)
})

it('shows short conversations and replaced histories completely', async () => {
  await render(rows(0, INITIAL_TIMELINE_ITEMS))
  expect(start).toBe(0)
  await act(async () => root.unmount())
  root = createRoot(document.createElement('div'))
  await render(rows(0, 100))
  await render(rows(500, 600))
  expect(start).toBe(0)
})

it('starts above the remembered reading position', () => {
  const saved = vi.spyOn(scroll, 'savedConversationScroll')
  saved.mockReturnValue({
    scrollTop: 900,
    atBottom: false,
    anchor: { id: 'row-30', offset: 0, index: 30 },
  })
  expect(initialTimelineStart('center:chat', ids)).toBe(26)
  // Without an anchor the pixel position needs the complete list.
  saved.mockReturnValue({ scrollTop: 900, atBottom: false })
  expect(initialTimelineStart('center:chat', ids)).toBe(0)
  saved.mockReturnValue({ scrollTop: 900, atBottom: true })
  expect(initialTimelineStart('center:chat', ids)).toBe(84)
})
