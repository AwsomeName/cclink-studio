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
