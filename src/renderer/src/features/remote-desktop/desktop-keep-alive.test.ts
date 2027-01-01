import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import {
  DESKTOP_KEEP_ALIVE_MS,
  mountedDesktopTabs,
  parkLiveDesktopTabs,
  releaseParkedDesktopsOf,
  unparkDesktopTabs,
  useDesktopKeepAliveStore,
} from './desktop-keep-alive'
import { useDesktopSessionStore, type DesktopPhase } from './desktop-session-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'

const desktop = (id: string, path = '/projects/a'): Tab => ({
  id,
  type: 'remote-desktop',
  title: '美国 Mac',
  icon: '🖥',
  workspaceRef: { kind: 'local', path },
})

function setPhase(id: string, phase: DesktopPhase): void {
  useDesktopSessionStore.getState().publish(id, {
    phase,
    deviceName: '美国 Mac',
    endpoint: '10.0.0.8:5900',
    interrupted: false,
    fullscreen: false,
    pointerSize: 'large',
    displays: [],
    mode: 'vnc',
    shownDisplay: null,
  })
}

describe('desktop keep-alive', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useDesktopSessionStore.setState({ sessions: {} })
  })
  afterEach(() => {
    unparkDesktopTabs(Object.keys(useDesktopKeepAliveStore.getState().parked))
    useTabStore.setState(useTabStore.getInitialState(), true)
    vi.useRealTimers()
  })

  it('never parks local previews even while opening, and preserves VNC', () => {
    const store = useDesktopSessionStore.getState()
    for (const id of ['preview', 'opening', 'vnc']) setPhase(id, 'connected')
    for (const id of ['preview', 'opening'])
      store.publish(id, {
        ...useDesktopSessionStore.getState().sessions[id],
        mode: 'local-capture',
        phase: id === 'preview' ? 'connected' : 'connecting',
      })
    parkLiveDesktopTabs(['preview', 'opening', 'vnc'].map((id) => desktop(id)))
    expect(Object.keys(useDesktopKeepAliveStore.getState().parked)).toEqual(['vnc'])
  })
  it('parks only the host left, preserves the deadline through project hydration and releases on close', () => {
    const a = { ...desktop('a', '/hosts'), tabScope: 'host:a' }
    const b = { ...desktop('b', '/hosts'), tabScope: 'host:b' }
    const tabs = [a, b]
    useTabStore.setState({ tabs, tabScope: a.tabScope })
    setPhase('a', 'connected')
    useTabStore.setState({ tabScope: b.tabScope })
    const parked = () => useDesktopKeepAliveStore.getState().parked
    expect(parked()).toEqual({ a })
    expect(mountedDesktopTabs([b], parked())).toEqual([b, a])
    vi.advanceTimersByTime(5000)
    setPhase('b', 'connected')
    useTabStore.setState({ tabScope: undefined, tabs: [...tabs, desktop('project')] })
    expect(parked()).toEqual({ a, b })
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS - 5000)
    expect(parked()).toEqual({ b })
    expect(useTabStore.getState().tabs).toContain(a)
    useTabStore.getState().closeTab('b')
    expect(parked()).toEqual({})
  })
  it('leases a hub desktop across spaces and cancels expiry on return', () => {
    const tab = { ...desktop('a', '/hub'), tabScope: 'hub:sales' }
    useTabStore.setState({ tabs: [tab], tabScope: tab.tabScope })
    setPhase('a', 'connected')
    useTabStore.setState({ tabScope: undefined })
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({ a: tab })
    useTabStore.setState({ tabScope: tab.tabScope })
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
    expect(vi.getTimerCount()).toBe(0)
    useTabStore.setState({ tabScope: 'hub:two' })
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS)
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
  })
  it('cancels host expiry on return and updates a parked scope without resetting the timer', () => {
    const tab = { ...desktop('a', '/hosts'), tabScope: 'host:cclink:c' }
    useTabStore.setState({ tabs: [tab], tabScope: tab.tabScope })
    setPhase('a', 'connected')
    useTabStore.setState({ tabScope: undefined })
    vi.advanceTimersByTime(100)
    useTabStore.setState({ tabScope: tab.tabScope })
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
    useTabStore.setState({ tabScope: 'host:b' })
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS - 1)
    useTabStore.setState({ tabs: [{ ...tab, tabScope: 'host:ssh' }] })
    expect(useDesktopKeepAliveStore.getState().parked.a.tabScope).toBe('host:ssh')
    vi.advanceTimersByTime(1)
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
  })

  it('parks only live remote desktops when their project is switched away', () => {
    setPhase('live', 'connected')
    setPhase('auth', 'credentials')
    setPhase('done', 'ended')
    const editor: Tab = { id: 'editor', type: 'editor', title: 'a.md', icon: '📄' }
    parkLiveDesktopTabs([
      desktop('live'),
      desktop('auth'),
      desktop('done'),
      desktop('idle'),
      editor,
    ])
    expect(Object.keys(useDesktopKeepAliveStore.getState().parked).sort()).toEqual(['auth', 'live'])
  })

  it('releases an interrupted background desktop immediately', () => {
    setPhase('lost', 'connected')
    parkLiveDesktopTabs([desktop('lost')])
    setPhase('lost', 'ended')
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps a parked desktop for ten minutes, then lets it disconnect', () => {
    setPhase('live', 'connected')
    parkLiveDesktopTabs([desktop('live')])
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS - 1)
    expect(useDesktopKeepAliveStore.getState().parked.live).toBeDefined()
    vi.advanceTimersByTime(1)
    expect(useDesktopKeepAliveStore.getState().parked.live).toBeUndefined()
  })

  it('returning to the project unparks the Tab and cancels its expiry', () => {
    setPhase('live', 'connected')
    parkLiveDesktopTabs([desktop('live')])
    unparkDesktopTabs(['live', 'other'])
    expect(useDesktopKeepAliveStore.getState().parked).toEqual({})
    // Switching away again starts a fresh window instead of inheriting the old deadline.
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS / 2)
    parkLiveDesktopTabs([desktop('live')])
    vi.advanceTimersByTime(DESKTOP_KEEP_ALIVE_MS - 1)
    expect(useDesktopKeepAliveStore.getState().parked.live).toBeDefined()
  })

  it('mounts current desktops first and parked ones once, without duplicates', () => {
    const editor: Tab = { id: 'editor', type: 'editor', title: 'a.md', icon: '📄' }
    const ids = mountedDesktopTabs([desktop('a'), editor], {
      a: desktop('a'),
      b: desktop('b'),
    }).map((tab) => tab.id)
    expect(ids).toEqual(['a', 'b'])
  })

  it('closing a project disconnects its parked desktops at once, and only those', () => {
    setPhase('a', 'connected')
    setPhase('b', 'connected')
    parkLiveDesktopTabs([desktop('a'), desktop('b', '/projects/b')])
    releaseParkedDesktopsOf(['/projects/a'])
    expect(Object.keys(useDesktopKeepAliveStore.getState().parked)).toEqual(['b'])
  })

  it('removing a project from the open list releases its parked desktops', () => {
    useOpenProjectsStore.setState({ openProjectPaths: ['/projects/a', '/projects/b'] })
    setPhase('a', 'connected')
    setPhase('b', 'connected')
    parkLiveDesktopTabs([desktop('a'), desktop('b', '/projects/b')])
    // A change that removes nothing (e.g. reorder) keeps them.
    useOpenProjectsStore.setState({ openProjectPaths: ['/projects/b', '/projects/a'] })
    expect(Object.keys(useDesktopKeepAliveStore.getState().parked).sort()).toEqual(['a', 'b'])
    useOpenProjectsStore.setState({ openProjectPaths: ['/projects/b'] })
    expect(Object.keys(useDesktopKeepAliveStore.getState().parked)).toEqual(['b'])
  })
})
