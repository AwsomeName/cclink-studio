// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useOpenProjectsStore, useWorkspaceStore } from '../../stores'
import { WorkspaceSources } from '../../features/workspace-open/WorkspaceSources'
import { ProjectStrip } from './ProjectStrip'

it('keeps host colors across active, inactive, pinned, history and recent project icons', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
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
