// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useOpenProjectsStore, useWorkspaceStore } from '../../stores'
import { WorkspaceSources } from '../../features/workspace-open/WorkspaceSources'
import type { BrowserAudioTab } from '@shared/ipc/browser'
import { useBrowserAudioStore } from '../../features/browser-audio/browser-audio-store'
import { ProjectStrip } from './ProjectStrip'

class Observer {
  observe(): void {}
  disconnect(): void {}
}

it('keeps host colors across active, inactive, pinned, history and recent project icons', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('cclinkStudio', { workspaceState: { getFixedSpaces: async () => null } })
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const container = document.createElement('div')
  const root = createRoot(container)
  const projects = useOpenProjectsStore.getState()
  const workspace = useWorkspaceStore.getState()
  const first = remoteWorkspaceRef(
    {
      endpointId: '11111111-1111-4111-8111-111111111111',
      workspaceId: 'one',
      path: '/cclink-studio',
    },
    'codexhost',
  )
  const second = { ...first, endpointId: '11111111-1111-4111-8111-111111111119' }
  const cloud = { ...first, transport: 'cclink' as const }
  const closed = { ...first, workspaceId: 'old', path: '/old' }
  const opened = [first, second, cloud]
  const colors = (selector: string) =>
    Array.from(container.querySelectorAll<SVGElement>(selector), (svg) => svg.style.color)
  const strip = '.project-strip-item[data-workspace-key] > svg'
  try {
    useOpenProjectsStore.setState({
      openWorkspaceRefs: opened,
      openRemoteWorkspaceRefs: opened,
      recentWorkspaceRefs: [closed, cloud],
    })
    useWorkspaceStore.setState({ activeWorkspaceRef: first })
    await act(async () => {
      root.render(
        <>
          <ProjectStrip openButton={null} fixedSetup={undefined} />
          <WorkspaceSources onBusy={() => {}} />
        </>,
      )
    })
    const violet = 'var(--remote-host-violet)'
    const mint = 'var(--remote-host-mint)'
    const cyan = 'var(--remote-host-cyan)'
    expect(colors(strip)).toEqual([violet, mint, cyan])
    expect(colors('.project-strip-item.active > svg')).toEqual([violet])
    await act(async () => {
      useOpenProjectsStore.setState({ pinnedWorkspaceKeys: [workspaceRefKey(second)!] })
      useWorkspaceStore.setState({ activeWorkspaceRef: cloud })
      container.querySelector<HTMLButtonElement>('.project-strip-history-button')!.click()
    })
    expect(colors(strip)).toEqual([mint, violet, cyan])
    expect(colors('[title^="已固定"] > svg')).toEqual([mint])
    expect(colors('.project-history-item[title$="/old"] > svg')).toEqual([violet])
    expect(colors('.workspace-open-recent button > svg')).toEqual([violet, cyan])
  } finally {
    await act(async () => root.unmount())
    useOpenProjectsStore.setState(projects)
    useWorkspaceStore.setState(workspace)
    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  }
})

it('shows progress on the first click and does not restart the same request', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', Observer)
  let fail!: (error: Error) => void
  const ensurePersonalSpace = vi.fn(
    () => new Promise((_resolve, reject: (error: Error) => void) => (fail = reject)),
  )
  vi.stubGlobal('cclinkStudio', {
    workspaceState: { getFixedSpaces: async () => null, ensurePersonalSpace },
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  const home = () => container.querySelector<HTMLButtonElement>('[aria-label="我的空间"]')!
  try {
    await act(async () => root.render(<ProjectStrip openButton={null} fixedSetup={undefined} />))
    await act(async () => home().click())
    expect(home().getAttribute('aria-busy')).toBe('true')
    expect(home().classList.contains('pending')).toBe(true)
    await act(async () => home().click())
    expect(ensurePersonalSpace).toHaveBeenCalledTimes(1)
    await act(async () => fail(new Error('打不开')))
    expect(home().hasAttribute('aria-busy')).toBe(false)
    await act(async () => home().click())
    expect(ensurePersonalSpace).toHaveBeenCalledTimes(2)
    await act(async () => fail(new Error('打不开')))
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})

it('shows which project is playing sound, mutes without switching and falls back for closed projects', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', Observer)
  const setTabMuted = vi.fn(async () => true)
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      getFixedSpaces: async () => null,
      getSettings: async () => Promise.reject(Error('unused')),
    },
    browser: { setTabMuted },
  })
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const projects = useOpenProjectsStore.getState()
  const workspace = useWorkspaceStore.getState()
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  const refs = ['/a', '/b'].map((path) => ({ kind: 'local' as const, path }))
  const tab: BrowserAudioTab = {
    tabId: 'music',
    workspaceKey: '/b',
    title: '歌单',
    url: 'https://music.test/',
    faviconUrl: null,
    playing: true,
    muted: false,
    detached: false,
  }
  const rect = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockReturnValue(new DOMRect(0, 0, 100, 28))
  const speaker = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label^="${label}："]`)
  try {
    useOpenProjectsStore.setState({ openWorkspaceRefs: refs, openProjectPaths: ['/a', '/b'] })
    useWorkspaceStore.setState({ activeWorkspaceRef: refs[0] })
    useBrowserAudioStore.setState({ tabs: [tab] })
    await act(async () => root.render(<ProjectStrip openButton={null} fixedSetup={undefined} />))
    expect(speaker('a')).toBeNull()
    expect(speaker('b')?.getAttribute('aria-label')).toContain('1 个网页正在播放声音')
    expect(speaker('未显示的项目')).toBeNull()

    await act(async () => speaker('b')!.click())
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.page-audio-row .page-audio-button')!.click(),
    )
    expect(setTabMuted).toHaveBeenCalledWith('music', true)
    expect(useWorkspaceStore.getState().activeWorkspaceRef).toEqual(refs[0])

    // Fully muted pages keep a struck-through speaker while they play.
    await act(async () => useBrowserAudioStore.setState({ tabs: [{ ...tab, muted: true }] }))
    expect(speaker('b')?.getAttribute('aria-label')).toContain('已静音')
    // A muted page that has stopped is not a sound source.
    await act(async () =>
      useBrowserAudioStore.setState({ tabs: [{ ...tab, muted: true, playing: false }] }),
    )
    expect(speaker('b')).toBeNull()
    expect(document.querySelector('.page-audio-popover')).toBeNull()

    await act(async () => useBrowserAudioStore.setState({ tabs: [{ ...tab, workspaceKey: '/c' }] }))
    expect(speaker('未显示的项目')).not.toBeNull()
  } finally {
    await act(async () => root.unmount())
    container.remove()
    rect.mockRestore()
    useBrowserAudioStore.setState({ tabs: [] })
    useOpenProjectsStore.setState(projects)
    useWorkspaceStore.setState(workspace)
    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  }
})
