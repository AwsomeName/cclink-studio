// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import { localWorkspaceRef } from '@shared/workspace-ref'
import { backendDraft } from '@shared/local-backends'
import type { LocalInput } from '@shared/ipc/local-backends'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { LocalBackendPage } from './LocalBackendPage'
import { readBackends, refresh } from './local-backend-store'
import { openHosting } from '../personal-app/hosting-navigation'

vi.mock('../personal-app/hosting-navigation', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openHosting: vi.fn(),
}))

it('keeps detection read-only, saves without starting, and isolates blocked states across projects', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const previous = useWorkspaceStore.getState()
  const host = document.createElement('div')
  const app = createRoot(host)
  const draft = backendDraft.parse({
    name: 'example',
    runtime: 'node',
    environment: 'staging',
    runMode: 'project',
    start: { executable: '/fixture/node', args: ['server.js'], env: {} },
    envFiles: [],
    dataDirs: [],
    open: { mode: 'isolated', path: '/' },
  })
  const workspace = vi.fn(async (root: string, input: LocalInput) => ({
    ok: true,
    value: {
      items: [
        'PORT_BUSY',
        'COMMAND_CHANGED',
        'PROJECT_MOVED',
        'RUNTIME_MISSING',
        'LEFTOVER_UNVERIFIED',
      ].map((code) => ({
        ...draft,
        project: { path: root, id: root },
        revision: 1,
        events: [],
        crashes: 0,
        id: code,
        code,
        state: 'blocked',
        reason: root + ' ' + code,
        command: 'node new.js',
        approved: { command: 'node old.js' },
      })),
      drafts: [{ draft, sources: ['package.json'], ports: [], keys: [] }],
      preview: { command: 'node server.js', fingerprint: 'approved' },
      action: input.action,
    },
  }))
  vi.stubGlobal('cclinkStudio', { localBackends: { workspace } })
  try {
    useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/one'), generation: 111 })
    await act(async () => app.render(<LocalBackendPage root="/one" />))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250))
    })
    expect(host.querySelector<HTMLInputElement>('.local-toggle input')?.checked).toBe(false)
    expect(host.textContent).toContain('git pull')
    await act(async () => host.querySelector<HTMLButtonElement>('button.primary')!.click())
    expect(openHosting).toHaveBeenCalledWith('/one', {
      platform: 'local-service',
      id: 'LEFTOVER_UNVERIFIED',
    })
    expect(workspace.mock.calls.map(([, input]) => input.action)).not.toContain('start')
    expect(workspace).toHaveBeenCalledWith(
      '/one',
      expect.objectContaining({ action: 'configure', draft, acceptFingerprint: 'approved' }),
    )
    for (const { id } of readBackends('/one').items) {
      await act(async () => app.render(<LocalBackendPage key={id} root="/one" id={id} />))
      expect(host.querySelector('[role=alert]')?.textContent).toBe('/one ' + id)
      if (id === 'PORT_BUSY') expect(host.textContent).toContain('重新检查')
      if (id === 'COMMAND_CHANGED')
        expect(host.textContent).toContain('node old.js新命令node new.js')
      if (id === 'LEFTOVER_UNVERIFIED')
        expect(host.querySelector<HTMLButtonElement>('button.primary')?.disabled).toBe(true)
    }
    await act(async () => {
      useWorkspaceStore.setState({ activeWorkspaceRef: localWorkspaceRef('/two'), generation: 112 })
      await refresh('/two')
    })
    expect(readBackends('/one').items).toEqual([])
    expect(readBackends('/two').items[0].reason).toBe('/two PORT_BUSY')
  } finally {
    await act(async () => app.unmount())
    useWorkspaceStore.setState(previous, true)
    vi.unstubAllGlobals()
  }
})
