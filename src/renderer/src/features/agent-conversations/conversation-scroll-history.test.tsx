// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import {
  resetConversationScrollMemoryForTests,
  useConversationScroll,
} from './use-conversation-scroll'

it('keeps the visible reply when older pages arrive during reading or while away', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  vi.useFakeTimers()
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  function Timeline({ id, first, last }: { id: string; first: number; last: number }) {
    const { listRef, onScroll, onWheel } = useConversationScroll(id, [first, last])
    return (
      <div
        key={id}
        onScroll={onScroll}
        onWheel={onWheel}
        ref={(node) => {
          listRef.current = node
          if (!node) return
          let top = node.scrollTop
          Object.defineProperties(node, {
            scrollTop: {
              configurable: true,
              get: () => top,
              set: (value: number) => {
                top = Math.min(value, node.scrollHeight - node.clientHeight)
              },
            },
            clientHeight: { configurable: true, value: 200 },
            clientWidth: { configurable: true, value: 320 },
            scrollHeight: { configurable: true, get: () => node.children.length * 100 },
          })
          for (const [index, child] of Array.from(node.children).entries()) {
            child.getBoundingClientRect = () =>
              new DOMRect(0, index * 100 - node.scrollTop, 320, 100)
          }
        }}
      >
        {Array.from({ length: last - first + 1 }, (_, i) => (
          <div key={first + i} data-scroll-message={first + i}>
            {first + i}
          </div>
        ))}
      </div>
    )
  }
  const render = (id: string, first: number, last: number) => {
    act(() => root.render(<Timeline id={id} first={first} last={last} />))
    vi.advanceTimersByTime(50)
    return host.firstElementChild as HTMLElement
  }
  try {
    const list = render('a', 16, 20)
    list.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -175 }))
    vi.advanceTimersByTime(20)
    expect(list.scrollTop).toBe(125) // 25px into reply 17
    expect(render('a', 6, 20).scrollTop).toBe(1125)
    expect(render('a', 6, 21).scrollTop).toBe(1125)
    expect(render('b', 1, 10).scrollTop).toBe(800)
    expect(render('a', 1, 21).scrollTop).toBe(1625)
    expect(render('a', 19, 22).scrollTop).toBe(200)
    expect(render('a', 1, 22).scrollTop).toBe(1625)
    expect(render('b', 1, 11).scrollTop).toBe(900)
  } finally {
    act(() => root.unmount())
    host.remove()
    resetConversationScrollMemoryForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
