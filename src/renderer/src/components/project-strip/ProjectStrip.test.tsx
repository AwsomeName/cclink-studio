// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useOpenProjectsStore, useWorkspaceStore } from '../../stores'
import { WorkspaceSources } from '../../features/workspace-open/WorkspaceSources'
import type { BrowserAudioTab } from '@shared/ipc/browser'
import { useBrowserAudioStore } from '../../features/browser-audio/browser-audio-store'
import { useAgentStore } from '../../stores/agent-store'
import { usePendingProjects } from '../../features/project-affair/project-blockers'
import { useFixedSpacesStore } from '../../features/workspace-open/fixed-spaces-state'
import { createAgentConversationState } from '../../features/agent-conversations/conversation-state'
import { useCodexHostSessionStore } from '../../features/codexhost-workspace/codexhost-session-store'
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
  const strip = '.project-strip-item[data-workspace-key] > .project-status-icon > svg'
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
    expect(colors('.project-strip-item.active > .project-status-icon > svg')).toEqual([violet])
    await act(async () => {
      useOpenProjectsStore.setState({ pinnedWorkspaceKeys: [workspaceRefKey(second)!] })
      useWorkspaceStore.setState({ activeWorkspaceRef: cloud })
      container.querySelector<HTMLButtonElement>('.project-strip-history-button')!.click()
    })
    expect(colors(strip)).toEqual([mint, violet, cyan])
    expect(colors('[title^="已固定"] > .project-status-icon > svg')).toEqual([mint])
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

it('fuses counts into a single priority dot on the first icon or before a plain name', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', Observer)
  vi.stubGlobal('cclinkStudio', {
    workspaceState: {
      getFixedSpaces: async () => ({ personal: { workspacePath: '/home' } }),
      getSettings: async (path: string) => ({
        settings: { name: path.slice(1) },
        customSpace: path === '/app' || path === '/pin',
      }),
    },
  })
  const scroll = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = vi.fn()
  const container = document.createElement('div')
  const root = createRoot(container)
  const paths = ['/plain', '/app', '/pin', '/home']
  const locals = paths.map((path) => ({ kind: 'local' as const, path }))
  const host = remoteWorkspaceRef(
    { endpointId: 'host', endpointName: 'Mac', workspaceId: 'w', path: '/plain' },
    'codexhost',
  )
  const key = workspaceRefKey(host)!
  const agent = useAgentStore.getState()
  const workspace = useWorkspaceStore.getState()
  const projects = useOpenProjectsStore.getState()
  const hostState = useCodexHostSessionStore.getState()
  const spaces = useFixedSpacesStore.getState()
  const affairs = usePendingProjects.getState()
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: locals[0] })
    useOpenProjectsStore.setState({
      openProjectPaths: paths,
      openWorkspaceRefs: [host, ...locals],
      openRemoteWorkspaceRefs: [host],
      pinnedWorkspaceKeys: ['/pin'],
    })
    usePendingProjects.setState({ paths: new Set(['/plain', '/pin']) })
    const chats = locals.map((workspaceRef, i) => ({
      ...createAgentConversationState('agent-1-' + i, { workspaceRef }),
      loading: true,
    }))
    useAgentStore.setState({ conversations: Object.fromEntries(chats.map((c) => [c.id, c])) })
    useCodexHostSessionStore.setState({
      workspaces: {
        [key]: {
          selectedSessionId: null,
          data: {
            machineName: 'Mac',
            link: 'online',
            chatEnabled: true,
            sessions: ['a', 'b'].map((id) => ({
              id,
              machineId: 'host',
              workspacePath: '/plain',
              title: id,
              harness: 'codex',
              createdAt: 1,
              updatedAt: 2,
            })),
          },
        },
      },
      activities: {
        a: { turnId: 't', state: 'completed', waiting: false, preview: '' },
        b: { waiting: true, preview: '' },
      },
    })
    await act(async () => root.render(<ProjectStrip openButton={null} fixedSetup={undefined} />))
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      '.project-strip-item[data-project-path],.project-strip-item[data-workspace-key]',
    )
    expect(buttons).toHaveLength(5)
    for (const button of buttons) {
      const path = button.dataset.projectPath
      const dots = button.querySelectorAll('.project-status-dot')
      expect(dots).toHaveLength(1)
      expect(dots[0].getAttribute('aria-hidden')).toBe('true')
      expect(dots[0].parentElement === button).toBe(path === '/plain')
      expect(dots[0].getAttribute('data-dot')).toBe(!path || path === '/pin' ? 'unread' : 'running')
      expect(button.textContent).toBe(
        path?.slice(1) === 'home' ? '我的空间' : (path?.slice(1) ?? 'plain'),
      )
    }
    expect(container.querySelector('[data-project-path="/home"]')?.getAttribute('aria-label')).toBe(
      '我的空间',
    )
    expect(container.querySelector('[data-project-path="/pin"]')?.getAttribute('title')).toBe(
      '已固定 · /pin · 1 个会话运行中 · 有项目事务待处理',
    )
    const remote = container.querySelector<HTMLButtonElement>('[data-workspace-key]')!
    expect(remote.title).toBe(
      'CodexHost · Mac · /plain · 1 个原生主会话待查看 · 1 个会话运行中（其中 1 个待确认）',
    )
    await act(async () => useCodexHostSessionStore.setState({ seenTurns: { a: 't' } }))
    expect(remote.querySelector('[data-dot="running"]')).toBeTruthy()
  } finally {
    await act(async () => root.unmount())
    useAgentStore.setState(agent, true)
    useWorkspaceStore.setState(workspace, true)
    useOpenProjectsStore.setState(projects, true)
    useCodexHostSessionStore.setState(hostState, true)
    useFixedSpacesStore.setState(spaces, true)
    usePendingProjects.setState(affairs, true)

    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  }
})
