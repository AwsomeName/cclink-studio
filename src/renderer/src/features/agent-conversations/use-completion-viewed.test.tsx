// @vitest-environment jsdom
import * as React from 'react'
import { act, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { useCompletionViewed } from './use-completion-viewed'

it('waits for the foreground timeline and its latest output, ignoring stale observers', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const notify: ((visible: boolean) => void)[] = []
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        notify.push((visible) => callback([{ isIntersecting: visible }]))
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  )
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const viewed = vi.fn()
  function Timeline({ id }: { id: string }) {
    const ref = useRef<HTMLDivElement>(null)
    useCompletionViewed(ref, id, viewed)
    return <div key={id} ref={ref} />
  }
  try {
    act(() => root.render(<Timeline id="a" />))
    const list = host.firstElementChild!
    Object.defineProperties(list, { clientHeight: { value: 200 }, scrollHeight: { value: 600 } })
    notify[0](true)
    expect(viewed).not.toHaveBeenCalled()
    focused.mockReturnValue(true)
    window.dispatchEvent(new Event('focus'))
    expect(viewed).not.toHaveBeenCalled()
    notify[0](false)
    list.scrollTop = 400
    list.dispatchEvent(new Event('scroll'))
    expect(viewed).not.toHaveBeenCalled()
    visibility.mockReturnValue('hidden')
    notify[0](true)
    expect(viewed).not.toHaveBeenCalled()
    act(() => root.render(<Timeline id="b" />))
    visibility.mockReturnValue('visible')
    notify[0](true)
    notify[1](true)
    expect(viewed).not.toHaveBeenCalled()
    Object.defineProperty(host.firstElementChild!, 'clientHeight', { value: 200 })
    document.dispatchEvent(new Event('visibilitychange'))
    window.dispatchEvent(new Event('focus'))
    expect(viewed).toHaveBeenCalledOnce()
  } finally {
    act(() => root.unmount())
    host.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})

it.each(['panel grows', 'content collapses'])(
  'acknowledges the end when %s without a scroll event',
  (change) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    let intersect!: (visible: boolean) => void
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          intersect = (visible) => callback([{ isIntersecting: visible }])
        }
        observe() {}
        disconnect() {}
      },
    )
    const observed = new Map<Element, () => void>()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: () => void) {}
        observe(element: Element) {
          observed.set(element, this.callback)
        }
        disconnect() {
          observed.clear()
        }
      },
    )
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    const viewed = vi.fn()
    function Timeline({ revision }: { revision: string }) {
      const ref = useRef<HTMLDivElement>(null)
      useCompletionViewed(ref, 'a', viewed, revision)
      return (
        <div ref={ref}>
          <p key={revision} />
        </div>
      )
    }
    try {
      act(() => root.render(<Timeline revision="initial" />))
      const list = host.firstElementChild!
      let clientHeight = 200
      let scrollHeight = 600
      Object.defineProperties(list, {
        clientHeight: { get: () => clientHeight },
        scrollHeight: { get: () => scrollHeight },
      })
      intersect(true)
      expect(viewed).not.toHaveBeenCalled()
      const grows = change === 'panel grows'
      if (!grows) {
        act(() => root.render(<Timeline revision="loaded" />))
        intersect(true)
      }
      if (grows) clientHeight = 600
      else scrollHeight = 200
      const resized = observed.get(grows ? list : list.firstElementChild!)
      expect(resized).toBeDefined()
      resized!()
      resized!()
      expect(viewed).toHaveBeenCalledOnce()
    } finally {
      act(() => root.unmount())
      expect(observed.size).toBe(0)
      host.remove()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  },
)
