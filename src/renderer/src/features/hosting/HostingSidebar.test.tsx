// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import type { CloudWorkspaceInput } from '@shared/ipc/cloud-services'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { readCloud } from '../cloud-services/cloud-store'
import { CloudPage } from '../cloud-services/CloudPage'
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
  const activate = async (path: string, generation: number) =>
    act(async () => {
      useWorkspaceStore.setState({
        activeWorkspaceRef: localWorkspaceRef(path),
        generation,
        committing: false,
      })
      app.render(<BackendSidebar key={path} root={path} />)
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

it('keeps the right cloud pane subscribed and polling when focus moves to the left frontend pane', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const previous = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  const off = vi.fn()
  const onChanged = vi.fn(() => off)
  let polls = 0
  const workspace = vi.fn(async (root: string, input: CloudWorkspaceInput) => {
    if (input.action === 'status') polls++
    return {
      ok: true,
      value: {
        accounts: [{ account: 'demo', verified: 'now' }],
        items: [
          {
            id: 'worker',
            alias: root + '-worker',
            kind: 'Worker',
            account: 'demo',
            environment: 'staging',
            history: [{ operation: 'op', phase: 'running', sha: 'abc', started: 1 }],
          },
        ],
      },
    }
  })
  vi.stubGlobal('cclinkStudio', {
    personalApp: { frontend: async () => ({}) },
    cloudServices: { workspace, onChanged },
  })
  function Split() {
    const [left, focusLeft] = React.useState(false)
    return (
      <>
        {!left && <BackendSidebar root="/one" />}
        <button id="frontend" onClick={() => focusLeft(true)}>
          前端总览
        </button>
        <CloudPage root="/one" />
      </>
    )
  }
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/one'), generation: 42 })
    await act(async () => app.render(<Split />))
    expect(onChanged).toHaveBeenCalledOnce()
    expect(polls).toBe(1)
    await act(async () => host.querySelector<HTMLButtonElement>('#frontend')!.click())
    expect(off).not.toHaveBeenCalled()
    expect(host.textContent).toContain('/one-worker')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000)
    })
    expect(polls).toBe(2)
    await act(async () => app.render(null))
    expect(off).toHaveBeenCalledOnce()
    expect(readCloud('/one').items).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(8000)
    expect(polls).toBe(2)
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/two'), generation: 43 })
    expect(readCloud('/two').items).toEqual([])
    expect(readCloud('/one').items).toEqual([])
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
