// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useOwners } from './owner-store'
import { useOwnerProfiles } from './owner-profiles-store'
import { OwnerTreeSection } from './owner-tree'

describe('OwnerTreeSection remote workspace fallback', () => {
  const container = document.createElement('div')
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    document.body.append(container)
    root = createRoot(container)
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.spyOn(useOwnerProfiles.getState(), 'load').mockResolvedValue(undefined)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('disables creating local handoffs and shows the handoff remote notice', async () => {
    const previousWorkspace = useWorkspaceStore.getState()
    const previousOwners = useOwners.getState()
    useOwners.setState({ items: [], error: '' })
    useWorkspaceStore.setState({
      activeWorkspaceRef: remoteWorkspaceRef(
        { endpointId: 'host-1', workspaceId: 'ws-1', path: '/srv/project', label: '远程项目' },
        'codexhost',
      ),
    })
    try {
      await act(async () => root.render(<OwnerTreeSection />))
      const addButton = container.querySelector<HTMLButtonElement>(
        'button[aria-label="交办一件新事"]',
      )!
      expect(addButton.disabled).toBe(true)
      expect(addButton.title).toBe('远程项目暂不支持运行本地交办')
      expect(container.textContent).toContain('远程项目暂不支持运行本地交办。')
      expect(container.querySelector('.own-link')).toBeNull()
    } finally {
      act(() => {
        useWorkspaceStore.setState(previousWorkspace)
        useOwners.setState(previousOwners)
      })
    }
  })
})
