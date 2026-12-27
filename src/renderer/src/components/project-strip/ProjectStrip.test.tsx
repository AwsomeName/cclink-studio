// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { useOpenProjectsStore, useWorkspaceStore } from '../../stores'
import { WorkspaceSources } from '../../features/workspace-open/WorkspaceSources'
import { remoteHostColor } from '../common/RemoteHostIcon'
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
    { endpointId: 'host-1', workspaceId: 'one', path: '/cclink-studio' },
    'codexhost',
  )
  const second = { ...first, endpointId: 'host-2' }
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
    expect(colors(strip)).toEqual(opened.map(remoteHostColor))
    expect(colors('.project-strip-item.active > svg')).toEqual([remoteHostColor(first)])
    await act(async () => {
      useOpenProjectsStore.setState({ pinnedWorkspaceKeys: [workspaceRefKey(second)!] })
      useWorkspaceStore.setState({ activeWorkspaceRef: cloud })
      container.querySelector<HTMLButtonElement>('.project-strip-history-button')!.click()
    })
    expect(colors(strip)).toEqual([second, first, cloud].map(remoteHostColor))
    expect(colors('[title^="已固定"] > svg')).toEqual([remoteHostColor(second)])
    expect(colors('.project-history-item[title$="/old"] > svg')).toEqual([remoteHostColor(first)])
    expect(colors('.workspace-open-recent button > svg')).toEqual(
      [first, cloud].map(remoteHostColor),
    )
  } finally {
    await act(async () => root.unmount())
    useOpenProjectsStore.setState(projects)
    useWorkspaceStore.setState(workspace)
    HTMLElement.prototype.scrollIntoView = scroll
    vi.unstubAllGlobals()
  }
})
