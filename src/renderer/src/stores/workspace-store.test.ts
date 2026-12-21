import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getWorkspaceOwnerRevision, setWorkspaceStateOwnerKey } from '../utils/workspace-state'
import { globalWorkspaceRef, localWorkspaceRef, remoteWorkspaceRef } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from './workspace-store'

describe('workspace command target generation', () => {
  beforeEach(() => {
    useWorkspaceStore.setState({ activeWorkspaceRef: globalWorkspaceRef(), generation: 0 })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('only accepts the latest device capabilities from the active workspace and transport', async () => {
    const ref = remoteWorkspaceRef({ endpointId: 'device', workspaceId: 'project', path: '/demo' })
    const getStatus = vi.fn()
    vi.stubGlobal('window', { cclinkStudio: { remote: { getStatus } } })
    const store = useWorkspaceStore.getState()
    store.commitActiveWorkspace(ref)
    const status = {
      ref,
      state: 'online',
      compatibility: 'compatible',
      capabilities: { shell: { pty: true } },
    }
    getStatus.mockResolvedValueOnce({ ...status, ref: { ...ref, transport: 'codexhost' } })
    await store.refreshRemoteStatus()
    expect(useWorkspaceStore.getState().remoteStatus).toBeNull()
    let finish!: (value: unknown) => void
    getStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    const old = store.refreshRemoteStatus()
    getStatus.mockResolvedValueOnce({ ...status, state: 'offline' })
    await store.refreshRemoteStatus()
    finish(status)
    await old
    expect(useWorkspaceStore.getState().remoteStatus?.state).toBe('offline')
    getStatus.mockResolvedValueOnce(status)
    const beforeSwitch = store.refreshRemoteStatus()
    store.commitActiveWorkspace(globalWorkspaceRef())
    store.commitActiveWorkspace(ref)
    await beforeSwitch
    expect(useWorkspaceStore.getState().remoteStatus).toBeUndefined()
  })

  it('keeps a captured target current until the workspace projection commits again', () => {
    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/workspace/a'))
    const target = captureActiveWorkspaceTarget()

    expect(target).toEqual({
      ref: localWorkspaceRef('/workspace/a'),
      generation: 1,
      ownerRevision: getWorkspaceOwnerRevision(),
    })
    expect(isWorkspaceTargetCurrent(target)).toBe(true)

    useWorkspaceStore.getState().commitActiveWorkspace(localWorkspaceRef('/workspace/b'))
    expect(isWorkspaceTargetCurrent(target)).toBe(false)
  })

  it('invalidates pending receipts after the same workspace owner is restored', () => {
    const target = captureActiveWorkspaceTarget()
    setWorkspaceStateOwnerKey('local:other')
    setWorkspaceStateOwnerKey(null)
    expect(isWorkspaceTargetCurrent(target)).toBe(false)
  })
  it('invalidates an old target even when the same workspace identity becomes active again', () => {
    const remote = remoteWorkspaceRef({
      endpointId: 'endpoint-1',
      workspaceId: 'workspace-1',
      path: '/workspace',
    })
    useWorkspaceStore.getState().commitActiveWorkspace(remote)
    const firstActivation = captureActiveWorkspaceTarget()

    useWorkspaceStore.getState().commitActiveWorkspace(globalWorkspaceRef())
    useWorkspaceStore.getState().commitActiveWorkspace(remote)

    expect(isWorkspaceTargetCurrent(firstActivation)).toBe(false)
    expect(captureActiveWorkspaceTarget().generation).toBe(3)
  })
})
