// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { CloudWorkspaceInput } from '@shared/ipc/cloud-services'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCloudChanges } from '../cloud-services/cloud-store'
import { BackendSidebar } from './HostingSidebar'

it('lists local snapshots only and scopes refresh and late notifications to the active project', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const previous = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  let changed: (root: string) => void = () => {}
  let finish: (() => void) | undefined
  let calls = 0
  const workspace = vi.fn(async (root: string, input: CloudWorkspaceInput) => {
    if (root === '/one' && input.action === 'list' && ++calls > 1)
      await new Promise<void>((resolve) => {
        finish = resolve
      })
    return {
      ok: true,
      value: {
        accounts: [],
        items: ['a', 'b', 'c'].map((id) => ({
          id,
          alias: root + id,
          environment: 'staging',
          kind: 'Worker',
          history: [],
        })),
      },
    }
  })
  const off = vi.fn()
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend: async () => ({}) },
    cloudServices: {
      workspace,
      onChanged: (listener: typeof changed) => {
        changed = listener
        return off
      },
    },
  })
  function Panel({ path }: { path: string }) {
    useCloudChanges(path)
    return <BackendSidebar root={path} />
  }
  const activate = async (path: string, generation: number) =>
    act(async () => {
      useWorkspaceStore.setState({
        activeWorkspaceRef: localWorkspaceRef(path),
        generation,
        committing: false,
      })
      app.render(<Panel key={path} path={path} />)
    })
  try {
    await activate('/one', 1)
    expect(host.textContent).toContain('/onec')
    await act(async () => changed('/two'))
    expect(workspace).toHaveBeenCalledTimes(1)
    await act(async () => changed('/one'))
    expect(finish).toBeDefined()
    await activate('/two', 2)
    expect(off).toHaveBeenCalledOnce()
    await act(async () => {
      finish?.()
    })
    expect(workspace.mock.calls).toEqual([
      ['/one', { action: 'list' }],
      ['/one', { action: 'list' }],
      ['/two', { action: 'list' }],
    ])
    expect(host.textContent).toContain('/twoa')
    expect(host.textContent).not.toContain('/one')
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    vi.unstubAllGlobals()
  }
})
