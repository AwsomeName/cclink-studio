// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { ProjectAffairSidebar } from './ProjectAffairSidebar'
import { useProjectBlockers } from './project-blockers'

function Badge() {
  const { total } = useProjectBlockers()
  return <output>{total}</output>
}

it('opens native orders and drafts, follows project changes and isolates remote projects', async () => {
  const project = '/project'
  const path = project + '/交办/复核/事务.md'
  const listeners = new Set<(root: string) => void>()
  let activity = '待验收'
  const listProjectAffairs = vi.fn(async () => ({
    success: true,
    data: [{ id: 'order', title: '复核', path, activity, needsAttention: activity === '待验收' }],
  }))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  vi.stubGlobal('cclinkStudio', {
    projectAffair: {
      listProjectAffairs,
      onChanged: (listener: (root: string) => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  const previous = useWorkspaceStore.getState()
  const tabs = useTabStore.getState()
  const openTab = vi.fn()
  useTabStore.setState({ openTab })
  useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef(project) })
  try {
    await act(async () =>
      root.render(
        <>
          <Badge />
          <ProjectAffairSidebar />
        </>,
      ),
    )
    expect(listProjectAffairs).toHaveBeenCalledWith(project)
    expect(listProjectAffairs).toHaveBeenCalledWith()
    expect(container.querySelector('output')?.textContent).toBe('1')
    const button = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!
    act(() => button('[data-project-affair] button').click())
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'work-task', filePath: path }),
    )
    act(() => button('[aria-label="交办一件新事"]').click())
    expect(openTab).toHaveBeenCalledWith(
      expect.objectContaining({ workTaskDraft: { kind: 'affair', resources: [] } }),
    )
    activity = '执行中'
    await act(async () => listeners.forEach((listener) => listener('/elsewhere')))
    expect(listProjectAffairs).toHaveBeenCalledTimes(2)
    await act(async () => listeners.forEach((listener) => listener(project)))
    expect(container.querySelector('output')?.textContent).toBe('0')
    expect(container.textContent).toContain('执行中')
    await act(async () =>
      useWorkspaceStore.setState({
        activeWorkspaceRef: remoteWorkspaceRef(
          { endpointId: 'h', workspaceId: 'p', path: '/project', label: 'remote' },
          'codexhost',
        ),
      }),
    )
    expect(container.querySelector('[data-project-affair]')).toBeNull()
    expect(button('[aria-label="交办一件新事"]').disabled).toBe(true)
    expect(listeners.size).toBe(0)
  } finally {
    act(() => root.unmount())
    useWorkspaceStore.setState(previous)
    useTabStore.setState(tabs)
    vi.unstubAllGlobals()
  }
})
