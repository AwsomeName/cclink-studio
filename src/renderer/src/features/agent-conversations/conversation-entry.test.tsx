// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentPanelTimelineItem } from '../../components/agent-panel/agent-panel-view'
import {
  conversationEntryRead,
  hasNewReply,
  lastReply,
  trackConversationEntry,
} from './conversation-entry'
import {
  ConversationVisible,
  resetConversationScrollMemoryForTests,
  useConversationScroll,
} from './use-conversation-scroll'

let root: Root
let host: HTMLDivElement
let list: HTMLDivElement
let resize: () => void
const reach = vi.fn()
const frames = () => vi.advanceTimersByTime(60)

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  )
  vi.useFakeTimers()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  resetConversationScrollMemoryForTests()
  reach.mockClear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function rows(last: number, first = 1, streaming = false): AgentPanelTimelineItem[] {
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const n = i + first
    return {
      kind: 'message',
      id: String(n),
      conversationId: 's',
      workspaceKey: 'w',
      message: {
        id: String(n),
        timestamp: n,
        role: 'assistant',
        isStreaming: streaming && n === last,
        content: [],
        rawText: 'reply',
      },
    }
  })
}

function Chat({
  id,
  items,
  active,
}: {
  id: string
  items: AgentPanelTimelineItem[]
  active: boolean
}) {
  const { listRef, onWheel, onScroll, onPointerDown, onTouchStart } = useConversationScroll(
    id,
    items,
    reach,
    {
      items,
      entryRead: () => conversationEntryRead('w', 's'),
    },
  )
  return (
    <div
      key={id}
      hidden={!active}
      onWheel={onWheel}
      onScroll={onScroll}
      onPointerDown={onPointerDown}
      onTouchStart={onTouchStart}
      ref={(node) => {
        listRef.current = node
        if (!node) return
        list = node
        // jsdom has no layout. The viewport is 300px and each message is 100px.
        let top = node.scrollTop
        Object.defineProperties(node, {
          clientWidth: { configurable: true, get: () => (node.hidden ? 0 : 400) },
          clientHeight: { configurable: true, get: () => (node.hidden ? 0 : 300) },
          scrollHeight: { configurable: true, get: () => node.children.length * 100 },
          scrollTop: {
            configurable: true,
            get: () => Math.min(top, Math.max(0, node.scrollHeight - 300)),
            set: (value: number) => {
              top = Math.max(0, Math.min(value, node.scrollHeight - 300))
            },
          },
        })
        Array.from(node.children).forEach((row, i) => {
          row.getBoundingClientRect = () => new DOMRect(0, i * 100 - node.scrollTop, 400, 100)
        })
      }}
    >
      {items.map((item) => (
        <div key={item.id} data-scroll-message={item.id} />
      ))}
    </div>
  )
}

function render(items = rows(8), id = 'side:s', active = true, settle = true) {
  act(() =>
    root.render(
      <ConversationVisible.Provider value={active}>
        <Chat items={items} id={id} active={active} />
      </ConversationVisible.Provider>,
    ),
  )
  if (settle) frames()
}
function wheel(deltaY: number) {
  list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY }))
}
function scroll(top: number) {
  list.scrollTop = top
  list.dispatchEvent(new Event('scroll'))
}
function read(items = rows(8)) {
  render(items)
  wheel(-230)
  frames()
  expect(list.scrollTop).toBe(270)
}
function away() {
  render(rows(4), 'side:other')
}

it('keeps the same reading anchor while streaming, completing and replaying snapshots, then follows on reentry', () => {
  read()
  render(rows(9, 1, true))
  render(rows(9))
  render(rows(9))
  resize()
  expect(list.scrollTop).toBe(270)
  away()
  render(rows(9))
  expect(list.scrollTop).toBe(600)
  render(rows(10))
  expect(list.scrollTop).toBe(700)
})

it('compares with the last user positioning, not the state on departure or a layout scroll', () => {
  read()
  render(rows(9))
  wheel(-70)
  frames()
  away()
  render(rows(9))
  expect(list.scrollTop).toBe(200)
  render(rows(10))
  resize()
  scroll(200)
  away()
  render(rows(10))
  expect(list.scrollTop).toBe(700)
})

it('keeps surfaces independent and counts returning from a hidden list as an entry', () => {
  read(rows(8, 1, true))
  render(rows(8, 1, true), 'side:s', false)
  render(rows(8), 'side:s', false)
  render(rows(8))
  expect(list.scrollTop).toBe(500)
  wheel(-230)
  frames()
  render(rows(8), 'center:s')
  expect(list.scrollTop).toBe(500)
  wheel(-100)
  frames()
  render()
  expect(list.scrollTop).toBe(270)
  render(rows(8), 'center:s')
  expect(list.scrollTop).toBe(400)
})

it('keeps an anchor through prepends, missing pages, empty and shorter snapshots', () => {
  read()
  away()
  render(rows(6))
  expect(list.scrollTop).toBe(270)
  render(rows(0))
  render(rows(8, -4))
  expect(list.scrollTop).toBe(770)
  away()
  render(rows(8, 5))
  expect(list.scrollTop).toBe(100)
  render(rows(8, -4))
  expect(list.scrollTop).toBe(770)
  expect(reach).not.toHaveBeenCalled()
})

it('requires evidence of forward progress when a page has no overlap', () => {
  const previous = lastReply(rows(8))
  expect(hasNewReply(previous, lastReply(rows(3)), rows(3))).toBe(false)
  expect(hasNewReply(previous, undefined, [])).toBe(false)
  expect(hasNewReply(previous, lastReply(rows(13, 10)), rows(13, 10))).toBe(true)
  expect(hasNewReply(previous, lastReply(rows(8, -6)), rows(8, -6))).toBe(false)
  expect(hasNewReply(previous, lastReply(rows(8, 1, true)), rows(8, 1, true))).toBe(false)
})

async function pending(items = rows(8)) {
  let finish!: () => void
  const read = trackConversationEntry(
    'w',
    's',
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  render(items)
  await act(async () => {
    await Promise.resolve()
  })
  return async () =>
    act(async () => {
      finish()
      await read
    })
}

it.each([8, 0, 6])(
  'accepts only the opening read after a cache of %i messages, without a timeout',
  async (n) => {
    read()
    away()
    const finish = await pending(rows(n))
    vi.advanceTimersByTime(600000)
    render(rows(10))
    await finish()
    frames()
    expect(list.scrollTop).toBe(700)
  },
)

it('does not treat a late live completion as hydration after a repeated entry snapshot', async () => {
  read(rows(8, 1, true))
  away()
  const finish = await pending(rows(8, 1, true))
  render(rows(8, 1, true))
  await finish()
  vi.advanceTimersByTime(600000)
  render(rows(8))
  render(rows(9))
  expect(list.scrollTop).toBe(270)
})

it.each(['wheel', 'pointerdown', 'keydown', 'touchstart'])(
  'cancels pending catch-up on %s',
  async (kind) => {
    read()
    away()
    const finish = await pending()
    if (kind === 'wheel') wheel(-70)
    else list.dispatchEvent(new Event(kind, { bubbles: true }))
    frames()
    render(rows(10))
    await finish()
    frames()
    expect(list.scrollTop).toBe(kind === 'wheel' ? 200 : 270)
  },
)

it('discards a late read across a fast switch and scopes pending reads to the right project', async () => {
  read()
  away()
  const finish = await pending()
  expect(conversationEntryRead('different', 's')).toBeUndefined()
  away()
  await finish()
  expect(list.scrollTop).toBe(100)
  expect(conversationEntryRead('w', 's')).toBeUndefined()
})

it.each(['before', 'after', 'late', 'missing'])(
  'applies a wheel delta once when native movement is %s',
  (order) => {
    render()
    if (order === 'before') list.scrollTop = 470
    wheel(-30)
    if (order === 'after') scroll(470)
    frames()
    if (order === 'late') scroll(440)
    expect(list.scrollTop).toBe(470)
    render(rows(10))
    expect(list.scrollTop).toBe(700)
  },
)

it('does not duplicate a native wheel burst or unsolicited momentum', () => {
  render()
  list.scrollTop = 450
  wheel(-50)
  scroll(450)
  list.scrollTop = 410
  wheel(-40)
  scroll(410)
  frames()
  scroll(380)
  frames()
  expect(list.scrollTop).toBe(380)
  render(rows(9))
  expect(list.scrollTop).toBe(380)
})

it('clamps each failed wheel, preserves reversals at a boundary and follows output growing at bottom', () => {
  render()
  wheel(150)
  wheel(-100)
  frames()
  expect(list.scrollTop).toBe(400)
  wheel(-600)
  wheel(40)
  frames()
  expect(list.scrollTop).toBe(40)
  wheel(900)
  frames()
  wheel(35)
  render(rows(10), 'side:s', true, false)
  resize()
  frames()
  expect(list.scrollTop).toBe(700)
  wheel(-150)
  render(rows(12), 'side:s', true, false)
  resize()
  frames()
  expect(list.scrollTop).toBe(550)
})

it('detects the first answer to a long prompt without mistaking prepended answers for it', () => {
  const prompts = rows(8)
  for (const row of prompts) if (row.kind === 'message') row.message.role = 'user'
  read(prompts)
  away()
  render([...rows(0, -1), ...prompts])
  expect(list.scrollTop).toBe(470)
  away()
  render([...prompts, ...rows(9, 9)])
  expect(list.scrollTop).toBe(600)
})

it('does not double a native scroll notification delivered before a later wheel', () => {
  read()
  scroll(210)
  wheel(-60)
  frames()
  expect(list.scrollTop).toBe(210)
  wheel(-30)
  wheel(-40)
  frames()
  expect(list.scrollTop).toBe(140)
})

it('ignores a clamp after shrinking while a wheel is recent, then restores the original anchor', () => {
  read()
  render(rows(4), 'side:s', true, false)
  scroll(100)
  resize()
  render(rows(8))
  resize()
  expect(list.scrollTop).toBe(270)
})

it('uses a workspace opening read once and ignores later refreshes when no read was in flight', async () => {
  read()
  away()
  let finish!: () => void
  const readPromise = trackConversationEntry(
    'w',
    null,
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  render()
  await act(async () => {
    await Promise.resolve()
  })
  render(rows(9))
  await act(async () => {
    finish()
    await readPromise
  })
  expect(list.scrollTop).toBe(600)
  wheel(-200)
  frames()
  away()
  render(rows(9))
  await act(async () => {
    await Promise.resolve()
  })
  await act(async () => {
    await trackConversationEntry('w', 's', Promise.resolve())
  })
  render(rows(10))
  expect(list.scrollTop).toBe(400)
})

it('does not apply a wheel twice when the fallback scroll and its scrollend arrive before native movement', () => {
  render(rows(20))
  wheel(-400)
  frames()
  expect(list.scrollTop).toBe(1300)
  scroll(1300)
  list.dispatchEvent(new Event('scrollend'))
  vi.advanceTimersByTime(600) // the reading gesture timeout is independent of delivery
  scroll(900)
  expect(list.scrollTop).toBe(1300)
})

it('preserves smooth native movement, including momentum beyond the wheel delta', () => {
  render(rows(20))
  wheel(-400)
  scroll(1620)
  frames()
  scroll(1460)
  scroll(1300)
  scroll(1240)
  list.dispatchEvent(new Event('scrollend'))
  expect(list.scrollTop).toBe(1240)
})

it('honors separate inputs after a fallback even when they move by the same amount', () => {
  render(rows(20))
  wheel(-200)
  frames()
  scroll(1500)
  list.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
  scroll(1300)
  expect(list.scrollTop).toBe(1300)
  wheel(-200)
  frames()
  expect(list.scrollTop).toBe(1100)
  list.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 400 }))
  scroll(900)
  expect(list.scrollTop).toBe(900)
})

it('reconciles native movement delivered in parts after the fallback and releases momentum', () => {
  render(rows(20))
  wheel(-400)
  frames()
  scroll(1300)
  list.dispatchEvent(new Event('scrollend'))
  for (const step of [50, 150, 200]) {
    scroll(list.scrollTop - step)
    expect(list.scrollTop).toBe(1300)
  }
  scroll(1250)
  expect(list.scrollTop).toBe(1250)
})

it.each([[[-160, -240]], [[-400]]])('reconciles a late wheel burst arriving as %j', (steps) => {
  render(rows(20))
  for (const delta of [-160, -240]) {
    wheel(delta)
    frames()
    scroll(list.scrollTop)
    list.dispatchEvent(new Event('scrollend'))
  }
  for (const step of steps) scroll(list.scrollTop + step)
  expect(list.scrollTop).toBe(1300)
  wheel(-100)
  scroll(1200)
  frames()
  expect(list.scrollTop).toBe(1200)
})

it('gives a new wheel its own smooth native movement after a failed wheel', () => {
  render(rows(20))
  wheel(-400)
  frames()
  scroll(1300)
  list.dispatchEvent(new Event('scrollend'))
  wheel(-100)
  scroll(1280)
  frames()
  expect(list.scrollTop).toBe(1280)
  scroll(1200)
  scroll(1150)
  expect(list.scrollTop).toBe(1150)
})

it('cancels a pending fallback when touch takes over', () => {
  render(rows(20))
  wheel(-400)
  list.dispatchEvent(new Event('touchstart', { bubbles: true }))
  frames()
  expect(list.scrollTop).toBe(1700)
  scroll(1300)
  expect(list.scrollTop).toBe(1300)
})

it.each([-160, -240, -320])(
  'handles an earlier native delta between a %i wheel and its frame',
  (delta) => {
    render(rows(20))
    wheel(-240)
    frames()
    scroll(1460)
    list.dispatchEvent(new Event('scrollend'))
    wheel(delta)
    scroll(1220) // the first native wheel arrives during the second
    frames()
    scroll(list.scrollTop + delta)
    expect(list.scrollTop).toBe(1460 + delta)
  },
)

it('does not snap back to an old anchor when ResizeObserver fires before scroll after moving downward', () => {
  render(rows(20))
  wheel(-1500)
  frames()
  expect(list.scrollTop).toBe(200)
  // User scrolls downward to recent messages; streaming grows the list and triggers
  // ResizeObserver before the scroll event has been processed.
  list.scrollTop = 1600
  render(rows(21), 'side:s', true, false)
  resize()
  frames()
  expect(list.scrollTop).toBe(1600)
})

it('does not snap back to an old anchor when scrolling downward to the bottom while content shrinks', () => {
  render(rows(20))
  wheel(-1500)
  frames()
  expect(list.scrollTop).toBe(200)
  // Content shrinks slightly (e.g. a thinking block collapses) while the user scrolls down to bottom.
  render(rows(18), 'side:s', true, false)
  scroll(1500)
  resize()
  frames()
  expect(list.scrollTop).toBe(1500)
  render(rows(19))
  resize()
  expect(list.scrollTop).toBe(1600)
})
