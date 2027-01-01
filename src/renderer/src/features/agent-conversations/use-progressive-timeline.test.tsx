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
let root: Root
let start = -1
const list = { current: null as HTMLDivElement | null }
const prepend = (update: () => void) => update()
function Probe({ items }: { items: { id: string }[] }) {
  start = useProgressiveTimelineStart('center', 'chat', items, list, prepend)
  return null
}
const render = (items: { id: string }[]) => act(async () => root.render(<Probe items={items} />))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  list.current = null
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  root = createRoot(document.createElement('div'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('adds older items one batch at a time while the reader is within a screen of the top', async () => {
  const element = document.createElement('div')
  Object.defineProperty(element, 'clientHeight', { value: 500 })
  list.current = element
  element.scrollTop = 2000
  await render(rows(0, 100))
  await act(async () => vi.advanceTimersByTime(1000))
  expect(start).toBe(100 - INITIAL_TIMELINE_ITEMS)
  element.scrollTop = 100
  await act(async () => {
    element.dispatchEvent(new Event('scroll'))
    vi.advanceTimersToNextFrame()
  })
  expect(start).toBe(72)
  for (let i = 0; i < 10; i++) await act(async () => vi.advanceTimersToNextFrame())
  expect(start).toBe(0)
})

it('keeps the same first item when replies arrive or history is paged in', async () => {
  await render(rows(0, 100))
  const first = 'row-' + start
  await render(rows(-20, 101))
  expect(rows(-20, 101)[start]!.id).toBe(first)
})

it('shows short conversations completely and long replaced histories from their end', async () => {
  await render(rows(0, INITIAL_TIMELINE_ITEMS))
  expect(start).toBe(0)
  await act(async () => root.unmount())
  root = createRoot(document.createElement('div'))
  await render(rows(0, 100))
  await render(rows(500, 600))
  expect(start).toBe(84)
})

it('waits for the first items of a history that is still being read', async () => {
  await render([])
  await render(rows(0, 100))
  expect(start).toBe(84)
})

it('shows the remembered row when it comes back after a reconnect', async () => {
  vi.spyOn(scroll, 'savedConversationScroll').mockReturnValue({
    scrollTop: 0,
    atBottom: false,
    anchor: { id: 'row-30', offset: 0, index: 0 },
  })
  await render(rows(60, 100))
  expect(start).toBe(24)
  await render(rows(0, 100))
  expect(start).toBe(26)
})

it('starts above the remembered reading position', () => {
  const saved = vi.spyOn(scroll, 'savedConversationScroll')
  saved.mockReturnValue({
    scrollTop: 900,
    atBottom: false,
    anchor: { id: 'row-30', offset: 0, index: 30 },
  })
  expect(initialTimelineStart('center:chat', rows(0, 100))).toBe(26)
  // Without an anchor the pixel position needs the complete list.
  saved.mockReturnValue({ scrollTop: 900, atBottom: false })
  expect(initialTimelineStart('center:chat', rows(0, 100))).toBe(0)
  saved.mockReturnValue({ scrollTop: 900, atBottom: true })
  expect(initialTimelineStart('center:chat', rows(0, 100))).toBe(84)
})

it('opens at the tail instead of loading back to an old anchor when a new reply arrived', () => {
  const saved = vi.spyOn(scroll, 'savedConversationScroll')
  const timeline = Array.from({ length: 100 }, (_, i) => ({
    kind: 'message',
    id: 'row-' + i,
    conversationId: 'chat',
    message: { id: 'row-' + i, role: 'assistant', timestamp: i + 1, isStreaming: false },
  }))
  saved.mockReturnValue({
    scrollTop: 900,
    atBottom: false,
    reply: { id: JSON.stringify(['chat', 'row-98']), timestamp: 99, streaming: false },
    anchor: { id: 'row-10', offset: 0, index: 10 },
  })
  expect(initialTimelineStart('center:chat', timeline)).toBe(84)
})
