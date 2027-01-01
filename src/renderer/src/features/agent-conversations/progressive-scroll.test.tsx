// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  jumpInConversation,
  resetConversationScrollMemoryForTests,
  savedConversationScroll,
  useConversationScroll,
} from './use-conversation-scroll'
import {
  INITIAL_TIMELINE_ITEMS,
  revealTimelineMessage,
  useProgressiveTimelineStart,
} from './use-progressive-timeline'

const history = Array.from({ length: 100 }, (_, i) => ({
  id: 'row-' + i,
  conversationId: 'chat',
  message: { id: 'row-' + i },
}))

function Panel({ items = history }: { items?: typeof history }) {
  const scroll = useConversationScroll('center:chat', items.length)
  const start = useProgressiveTimelineStart(
    'center',
    'chat',
    items,
    scroll.listRef,
    scroll.keepPosition,
  )
  return (
    <div
      onScroll={scroll.onScroll}
      onWheel={scroll.onWheel}
      ref={(node) => {
        scroll.listRef.current = node
        if (!node || Object.hasOwn(node, 'scrollTop')) return
        let top = 0
        Object.defineProperties(node, {
          scrollTop: {
            get: () => top,
            set: (value: number) => {
              top = Math.max(0, Math.min(value, node.scrollHeight - node.clientHeight))
            },
          },
          clientHeight: { value: 200 },
          clientWidth: { value: 320 },
          scrollHeight: { get: () => node.children.length * 100 },
        })
      }}
    >
      {items.slice(start).map(({ id }) => (
        <div
          key={id}
          data-scroll-message={id}
          ref={(row) => {
            if (!row) return
            row.getBoundingClientRect = () => {
              const list = row.parentElement!
              const index = Array.from(list.children).indexOf(row)
              return new DOMRect(0, index * 100 - list.scrollTop, 320, 100)
            }
          }}
        />
      ))}
    </div>
  )
}

let host: HTMLElement
let root: Root
let frames: Map<number, FrameRequestCallback>
const list = () => host.firstElementChild as HTMLElement
const runFrame = () => {
  const due = [...frames.values()]
  frames.clear()
  act(() => due.forEach((run) => run(0)))
}
const wheel = (deltaY: number) =>
  list().dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY }))
const scrolled = () => act(() => list().dispatchEvent(new Event('scroll', { bubbles: true })))

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  // Never reports: the position must not depend on an observer running in time.
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  frames = new Map()
  let frame = 0
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
    frames.set(++frame, run)
    return frame
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root.render(<Panel />))
  for (let i = 0; i < 10; i++) runFrame()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetConversationScrollMemoryForTests()
  vi.unstubAllGlobals()
})

it('adds older rows only near the top, and keeps the row being read in place', () => {
  expect(list().children.length).toBe(INITIAL_TIMELINE_ITEMS)
  expect(list().scrollTop).toBe(1400)
  wheel(-1250)
  runFrame()
  expect(list().scrollTop).toBe(150) // 50px into row 85
  scrolled()
  // The next wheel event is still waiting for its frame when the rows are added.
  wheel(-20)
  runFrame()
  runFrame()
  expect(list().children.length).toBe(INITIAL_TIMELINE_ITEMS + 12)
  expect(list().scrollTop).toBe(1330)
  expect(savedConversationScroll('center:chat')?.anchor).toMatchObject({ id: 'row-85' })
  for (let i = 0; i < 10; i++) runFrame()
  expect(list().children.length).toBe(INITIAL_TIMELINE_ITEMS + 12)
})

it('opens at the remembered row again without adding everything above it', () => {
  wheel(-1250)
  runFrame()
  act(() => root.render(null))
  act(() => root.render(<Panel />))
  for (let i = 0; i < 10; i++) runFrame()
  expect(list().scrollTop % 100).toBe(50)
  expect(
    list().children[Math.floor(list().scrollTop / 100)]!.getAttribute('data-scroll-message'),
  ).toBe('row-85')
  expect(list().children.length).toBeLessThan(40)
})

it('shows a message above the loaded part and stays there when asked to jump to it', () => {
  act(() => revealTimelineMessage('side', 'chat', 'row-20'))
  act(() => revealTimelineMessage('center', 'other', 'row-20'))
  expect(list().children.length).toBe(INITIAL_TIMELINE_ITEMS)
  act(() => revealTimelineMessage('center', 'chat', 'row-20'))
  const row = list().querySelector('[data-scroll-message="row-20"]')!
  jumpInConversation(row, () => {
    list().scrollTop += row.getBoundingClientRect().top
  })
  expect(savedConversationScroll('center:chat')).toMatchObject({
    atBottom: false,
    anchor: { id: 'row-20', offset: 0 },
  })
})

it('keeps the row being read when an older remote page arrives between a wheel event and its frame', () => {
  act(() => root.render(null))
  resetConversationScrollMemoryForTests()
  act(() => root.render(<Panel items={history.slice(90)} />))
  for (let i = 0; i < 10; i++) runFrame()
  expect(list().children.length).toBe(10)
  wheel(-650)
  runFrame()
  expect(list().scrollTop).toBe(150) // 50px into row 91
  scrolled()
  wheel(-20)
  act(() => root.render(<Panel items={history.slice(60)} />))
  runFrame()
  expect(savedConversationScroll('center:chat')?.anchor).toMatchObject({
    id: 'row-91',
    offset: -30,
  })
  expect(list().scrollTop).toBe(3130)
})

it('keeps reading position and settled offsets aligned when prepended rows have fractional height', () => {
  act(() => root.render(null))
  resetConversationScrollMemoryForTests()
  function FractionalPanel() {
    const scroll = useConversationScroll('center:chat', history.length)
    const start = useProgressiveTimelineStart(
      'center',
      'chat',
      history,
      scroll.listRef,
      scroll.keepPosition,
    )
    return (
      <div
        onScroll={scroll.onScroll}
        onWheel={scroll.onWheel}
        ref={(node) => {
          scroll.listRef.current = node
          if (!node || Object.hasOwn(node, 'scrollTop')) return
          let top = 0
          Object.defineProperties(node, {
            scrollTop: {
              get: () => top,
              set: (value: number) => {
                top = Math.round(
                  Math.max(0, Math.min(value, node.scrollHeight - node.clientHeight)),
                )
              },
            },
            clientHeight: { value: 200 },
            clientWidth: { value: 320 },
            scrollHeight: { get: () => Math.round(node.children.length * 100.5) },
          })
        }}
      >
        {history.slice(start).map(({ id }) => (
          <div
            key={id}
            data-scroll-message={id}
            ref={(row) => {
              if (!row) return
              row.getBoundingClientRect = () => {
                const container = row.parentElement!
                const index = Array.from(container.children).indexOf(row)
                return new DOMRect(0, index * 100.5 - container.scrollTop, 320, 100.5)
              }
            }}
          />
        ))}
      </div>
    )
  }
  act(() => root.render(<FractionalPanel />))
  for (let i = 0; i < 10; i++) runFrame()
  wheel(-1260)
  runFrame()
  scrolled()
  const beforeRow =
    list().children[Math.floor(list().scrollTop / 100.5)]!.getAttribute('data-scroll-message')
  wheel(-20)
  runFrame()
  runFrame()
  expect(list().children.length).toBe(INITIAL_TIMELINE_ITEMS + 12)
  expect(savedConversationScroll('center:chat')?.anchor?.id).toBe(beforeRow)
  expect(savedConversationScroll('center:chat')?.scrollTop).toBe(list().scrollTop)
})
