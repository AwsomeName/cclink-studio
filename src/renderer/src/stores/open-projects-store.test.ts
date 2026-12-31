import { workspaceRefKey, remoteWorkspaceRef } from '@shared/workspace-ref'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureProjectOpening,
  getProjectCloseSuccessor,
  normalizeOpenProjectPaths,
  projectStripEntries,
  recentClosedWorkspaces,
  reorderWorkspaceKeys,
  resetOpenProjectsBootstrapForTests,
  restoreOpenProjects,
  useOpenProjectsStore,
} from './open-projects-store'
import {
  beginWorkspaceStateRestore,
  endWorkspaceStateRestore,
  flushPendingWorkspaceStateWrites,
  setWorkspaceStateOwnerKey,
} from '../utils/workspace-state'

describe('open-projects-store', () => {
  it('invalidates a cleanup after a second closure and a pending close after remote rebinding', () => {
    useOpenProjectsStore.setState({ closedAt: { '/old': 1 } })
    const old = captureProjectOpening('/old', 'closed')
    expect(old()).toBe(true)
    useOpenProjectsStore.setState({ closedAt: { '/old': 2 } })
    expect(old()).toBe(false)
    const remote = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'a',
      workspaceId: 'b',
      path: '/old',
    }
    useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [remote] })
    const open = captureProjectOpening('cclink://a/b')
    expect(open()).toBe(true)
    useOpenProjectsStore.setState({ openRemoteWorkspaceRefs: [{ ...remote, path: '/new' }] })
    expect(open()).toBe(false)
  })
  beforeEach(() => {
    useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
    resetOpenProjectsBootstrapForTests()
    setWorkspaceStateOwnerKey('local:owner-1')
    vi.stubGlobal('window', {
      cclinkStudio: {
        workspaceState: {
          get: vi.fn().mockResolvedValue({
            sections: {
              projectStrip: {
                version: 1,
                openProjectPaths: ['/workspace/a', '/workspace/b'],
              },
            },
          }),
          resolveLocalWorkspace: vi.fn(async (path: string) => ({
            valid: path !== '/workspace/missing',
            workspacePath: path === '/workspace/missing' ? null : path,
          })),
          setSection: vi.fn().mockResolvedValue({ success: true }),
        },
      },
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    setWorkspaceStateOwnerKey(null)
  })

  it('persists a close made during workbench restoration only after the restore completes', async () => {
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/workspace/a', '/workspace/b'])
    const writes = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    beginWorkspaceStateRestore()
    try {
      store.removeProject('/workspace/a')
      await flushPendingWorkspaceStateWrites()
      expect(writes).not.toHaveBeenCalled()
    } finally {
      endWorkspaceStateRestore()
    }
    await flushPendingWorkspaceStateWrites()
    expect(writes).toHaveBeenCalledTimes(1)
    expect(writes).toHaveBeenCalledWith(
      null,
      'projectStrip',
      expect.objectContaining({ openProjectPaths: ['/workspace/b'] }),
      null,
    )
  })

  it('keeps only the last seven days of actual closures, independently of opening history', async () => {
    const day = 86400000
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/workspace/a'])
    store.removeProject('/workspace/a')
    clock.mockReturnValue(now + 7 * day)
    store.removeProject('/workspace/a')
    expect(recentClosedWorkspaces()).toEqual({ '/workspace/a': now })
    store.addProject('/workspace/a')
    expect(recentClosedWorkspaces()).toEqual({})
    store.removeProject('/workspace/a')
    const second = now + 7 * day
    expect(recentClosedWorkspaces()).toEqual({ '/workspace/a': second })
    await flushPendingWorkspaceStateWrites()
    const writes = vi.mocked(window.cclinkStudio.workspaceState.setSection)
    expect(writes).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      expect.objectContaining({ closedAt: { '/workspace/a': second } }),
      null,
    )
    clock.mockReturnValue(second + 7 * day + 1)
    expect(recentClosedWorkspaces()).toEqual({})
    await flushPendingWorkspaceStateWrites()
    expect(writes.mock.calls.at(-1)?.[2]).not.toHaveProperty('closedAt')
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toContainEqual({
      kind: 'local',
      path: '/workspace/a',
    })
  })

  it('prunes stale, invalid and reopened paths on restore without dating legacy entries', async () => {
    const now = Date.now()
    vi.mocked(window.cclinkStudio.workspaceState.get).mockResolvedValue({
      sections: {
        projectStrip: {
          version: 3,
          openProjectPaths: ['/open'],
          closedAt: {
            '/open': now,
            '/recent': now,
            '/old': now - 8 * 86400000,
            '/future': now + 86400000,
            '/bad': 'today',
          },
        },
      },
    } as never)
    await restoreOpenProjects(null, ['/legacy'])
    expect(useOpenProjectsStore.getState().closedAt).toEqual({ '/recent': now })
    await flushPendingWorkspaceStateWrites()
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      expect.objectContaining({ closedAt: { '/recent': now } }),
      null,
    )
    useOpenProjectsStore.getState().forgetLocalProject('/recent')
    expect(recentClosedWorkspaces()).toEqual({})
    await flushPendingWorkspaceStateWrites()
  })

  it('normalizes empty and duplicate project paths without changing their first-open order', () => {
    expect(
      normalizeOpenProjectPaths([' /workspace/a ', '', '/workspace/b', '/workspace/a']),
    ).toEqual(['/workspace/a', '/workspace/b'])
  })

  it('appends newly opened projects and does not reorder an existing project', () => {
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/workspace/a', '/workspace/b'])
    store.addProject('/workspace/c')
    store.addProject('/workspace/a')

    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([
      '/workspace/a',
      '/workspace/b',
      '/workspace/c',
    ])
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      { kind: 'local', path: '/workspace/a' },
      { kind: 'local', path: '/workspace/c' },
    ])
  })

  it('forgets a missing local project without removing remote history', async () => {
    const remote = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-a',
      path: '/srv/a',
    }
    useOpenProjectsStore.setState({
      openProjectPaths: ['/workspace/missing', '/workspace/a'],
      openRemoteWorkspaceRefs: [remote],
      recentWorkspaceRefs: [
        { kind: 'local', path: '/workspace/missing' },
        remote,
        { kind: 'local', path: '/workspace/a' },
      ],
    })

    useOpenProjectsStore.getState().forgetLocalProject('/workspace/missing')
    await flushPendingWorkspaceStateWrites()

    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual(['/workspace/a'])
    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([remote])
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      remote,
      { kind: 'local', path: '/workspace/a' },
    ])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: ['/workspace/a'],
        openRemoteWorkspaceRefs: [remote],
        recentWorkspaceRefs: [remote, { kind: 'local', path: '/workspace/a' }],
      },
      null,
    )
  })

  it('replaces a restored remote reference with the Agent-confirmed opaque workspace identity', async () => {
    const store = useOpenProjectsStore.getState()
    const stale = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'studio-local-hash',
      path: '/srv/project',
    }
    const confirmed = { ...stale, workspaceId: 'ws_agent_canonical' }
    store.addRemoteProject(stale)

    store.replaceRemoteProject(stale, confirmed)
    await flushPendingWorkspaceStateWrites()

    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([confirmed])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: [],
        openRemoteWorkspaceRefs: [confirmed],
        recentWorkspaceRefs: [confirmed],
      },
      null,
    )
  })

  it('reorders by insertion position instead of swapping two projects', () => {
    expect(
      reorderWorkspaceKeys(
        ['/workspace/a', '/workspace/b', '/workspace/c', '/workspace/d'],
        '/workspace/a',
        '/workspace/c',
        'after',
      ),
    ).toEqual(['/workspace/b', '/workspace/c', '/workspace/a', '/workspace/d'])
  })

  it('persists a manually reordered project list', () => {
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/workspace/a', '/workspace/b', '/workspace/c'])
    store.reorderProject('/workspace/c', '/workspace/a', 'before')

    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([
      '/workspace/c',
      '/workspace/a',
      '/workspace/b',
    ])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: ['/workspace/c', '/workspace/a', '/workspace/b'],
      },
      null,
    )
  })

  const host = remoteWorkspaceRef(
    { endpointId: 'host', workspaceId: 'same', path: '/a' },
    'codexhost',
  )
  const cloud = remoteWorkspaceRef({ endpointId: 'host', workspaceId: 'same', path: '/a' })
  const hostKey = workspaceRefKey(host)!
  const cloudKey = workspaceRefKey(cloud)!
  const visible = () => projectStripEntries(useOpenProjectsStore.getState()).map(workspaceRefKey)

  it('persists mixed order without touching remote subscriptions or opening history', async () => {
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/a', '/b'])
    store.addRemoteProject(host)
    store.addRemoteProject(cloud)
    const before = useOpenProjectsStore.getState()
    store.reorderProject(cloudKey, '/b', 'before')
    store.reorderProject('/a', hostKey, 'after')
    expect(visible()).toEqual([cloudKey, '/b', hostKey, '/a'])
    const after = useOpenProjectsStore.getState()
    expect(after.openRemoteWorkspaceRefs).toBe(before.openRemoteWorkspaceRefs)
    expect(after.recentWorkspaceRefs).toBe(before.recentWorkspaceRefs)
    expect(after.openedAt).toBe(before.openedAt)
    await flushPendingWorkspaceStateWrites()
    const snapshot = vi.mocked(window.cclinkStudio.workspaceState.setSection).mock.calls.at(-1)![2]
    expect(snapshot).toMatchObject({ workspaceOrder: visible(), openProjectPaths: ['/b', '/a'] })
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValue({ sections: { projectStrip: snapshot } })
    useOpenProjectsStore.setState(useOpenProjectsStore.getInitialState(), true)
    await restoreOpenProjects('/a')
    expect(visible()).toEqual([cloudKey, '/b', hostKey, '/a'])
    store.addProject('/b')
    store.addRemoteProject(host)
    expect(visible()).toEqual([cloudKey, '/b', hostKey, '/a'])
    store.removeRemoteProject(host)
    store.addRemoteProject(host)
    expect(visible()).toEqual([cloudKey, '/b', '/a', hostKey])
  })

  it('orders pinned items within their group and keeps the slot when a remote identity changes', () => {
    const store = useOpenProjectsStore.getState()
    store.hydrate(['/a', '/b'])
    store.addRemoteProject(host)
    store.addRemoteProject(cloud)
    store.toggleWorkspacePinned('/a')
    store.toggleWorkspacePinned(hostKey)
    store.reorderProject(hostKey, '/a', 'before')
    store.reorderProject(cloudKey, hostKey, 'before')
    store.reorderProject('/a', '/b', 'after')
    expect(visible()).toEqual([hostKey, '/a', '/b', cloudKey])
    store.replaceRemoteProject(host, { ...host, workspaceId: 'confirmed' })
    expect(visible()).toEqual(['codexhost://host/confirmed', '/a', '/b', cloudKey])
    expect(useOpenProjectsStore.getState().pinnedWorkspaceKeys).toContain(
      'codexhost://host/confirmed',
    )
  })

  it('restores legacy order, ignores duplicate or missing keys and appends unlisted items', async () => {
    const strip = {
      version: 3,
      openProjectPaths: ['/a', '/workspace/missing', '/b'],
      openRemoteWorkspaceRefs: [host, cloud],
    }
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValue({ sections: { projectStrip: strip } })
    await restoreOpenProjects(null)
    expect(visible()).toEqual(['/a', '/b', hostKey, cloudKey])
    get.mockResolvedValue({
      sections: {
        projectStrip: {
          ...strip,
          workspaceOrder: [cloudKey, cloudKey, '/workspace/missing', '/b', '/ghost', null],
        },
      },
    })
    await restoreOpenProjects(null)
    expect(visible()).toEqual([cloudKey, '/b', '/a', hostKey])
  })

  it('chooses the right neighbor before falling back to the left when closing', () => {
    const paths = ['/workspace/a', '/workspace/b', '/workspace/c']
    expect(getProjectCloseSuccessor(paths, '/workspace/b')).toBe('/workspace/c')
    expect(getProjectCloseSuccessor(paths, '/workspace/c')).toBe('/workspace/b')
    expect(getProjectCloseSuccessor(['/workspace/a'], '/workspace/a')).toBeNull()
  })

  it('restores the persisted order, drops missing projects, and appends the current project', async () => {
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValue({
      sections: {
        projectStrip: {
          version: 1,
          openProjectPaths: ['/workspace/a', '/workspace/missing', '/workspace/b'],
        },
      },
    })

    await restoreOpenProjects('/workspace/c')

    expect(get).toHaveBeenCalledWith(null, null)
    expect(useOpenProjectsStore.getState().openProjectPaths).toEqual([
      '/workspace/a',
      '/workspace/b',
      '/workspace/c',
    ])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: ['/workspace/a', '/workspace/b', '/workspace/c'],
        recentWorkspaceRefs: [
          { kind: 'local', path: '/workspace/c' },
          { kind: 'local', path: '/workspace/a' },
          { kind: 'local', path: '/workspace/b' },
        ],
      },
      null,
    )
  })

  it('migrates the legacy owner-scoped project list into the single global list', async () => {
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValueOnce({ sections: {} }).mockResolvedValueOnce({
      sections: {
        projectStrip: {
          version: 1,
          openProjectPaths: ['/workspace/a', '/workspace/b'],
        },
      },
    })

    await restoreOpenProjects('/workspace/a')

    expect(get).toHaveBeenNthCalledWith(1, null, null)
    expect(get).toHaveBeenNthCalledWith(2, null, 'local:owner-1')
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: ['/workspace/a', '/workspace/b'],
        recentWorkspaceRefs: [
          { kind: 'local', path: '/workspace/a' },
          { kind: 'local', path: '/workspace/b' },
        ],
      },
      null,
    )
  })

  it('keeps a removed remote project in history and promotes it when reopened', async () => {
    const remoteA = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-a',
      path: '/srv/a',
    }
    const remoteB = { ...remoteA, workspaceId: 'workspace-b', path: '/srv/b' }
    const store = useOpenProjectsStore.getState()

    store.addRemoteProject(remoteA)
    store.addRemoteProject(remoteB)
    store.removeRemoteProject(remoteA)

    expect(useOpenProjectsStore.getState().openRemoteWorkspaceRefs).toEqual([remoteB])
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([remoteB, remoteA])

    useOpenProjectsStore.getState().addRemoteProject(remoteA)
    await flushPendingWorkspaceStateWrites()
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([remoteA, remoteB])
  })

  it('migrates open remote projects from version 1 into remote history', async () => {
    const remote = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-a',
      path: '/srv/a',
    }
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValue({
      sections: {
        projectStrip: {
          version: 1,
          openProjectPaths: [],
          openRemoteWorkspaceRefs: [remote],
        },
      },
    })

    await restoreOpenProjects(null)
    await flushPendingWorkspaceStateWrites()

    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([remote])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: [],
        openRemoteWorkspaceRefs: [remote],
        recentWorkspaceRefs: [remote],
      },
      null,
    )
  })

  it('recovers valid local history when the persisted v3 recent path is stale', async () => {
    const remote = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-a',
      path: '/srv/a',
    }
    const get = window.cclinkStudio.workspaceState.get as ReturnType<typeof vi.fn>
    get.mockResolvedValue({
      sections: {
        projectStrip: {
          version: 3,
          openProjectPaths: [],
          recentWorkspaceRefs: [{ kind: 'local', path: '/workspace/missing' }, remote],
        },
      },
    })

    await restoreOpenProjects(null, ['/workspace/recovered'])
    await flushPendingWorkspaceStateWrites()

    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      { kind: 'local', path: '/workspace/recovered' },
      remote,
    ])
    expect(window.cclinkStudio.workspaceState.setSection).toHaveBeenLastCalledWith(
      null,
      'projectStrip',
      {
        version: 3,
        openProjectPaths: [],
        recentWorkspaceRefs: [{ kind: 'local', path: '/workspace/recovered' }, remote],
      },
      null,
    )
  })

  it('keeps a moved folder recoverable until the new path has opened', async () => {
    vi.mocked(window.cclinkStudio.workspaceState.resolveLocalWorkspace).mockResolvedValue({
      valid: false,
      workspacePath: null,
      error: 'ENOENT',
    })
    await restoreOpenProjects(null, ['/workspace/old'])
    const store = useOpenProjectsStore.getState()
    expect(store.openProjectPaths).toEqual([])
    expect(store.recentWorkspaceRefs).toEqual([{ kind: 'local', path: '/workspace/old' }])
    store.replaceMovedWorkspace('/workspace/old', '/workspace/new')
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual(store.recentWorkspaceRefs)
    store.addProject('/workspace/new')
    store.replaceMovedWorkspace('/workspace/old', '/workspace/new')
    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      { kind: 'local', path: '/workspace/new' },
    ])
    expect(useOpenProjectsStore.getState().openedAt['/workspace/new']).toBeGreaterThan(0)
  })

  it('keeps one recency order across local and remote workspaces', () => {
    const remote = {
      kind: 'remote' as const,
      transport: 'cclink' as const,
      endpointId: 'agent-1',
      workspaceId: 'workspace-a',
      path: '/srv/a',
    }
    const store = useOpenProjectsStore.getState()

    store.addProject('/workspace/a')
    store.addRemoteProject(remote)
    store.addProject('/workspace/b')
    store.addProject('/workspace/a')

    expect(useOpenProjectsStore.getState().recentWorkspaceRefs).toEqual([
      { kind: 'local', path: '/workspace/a' },
      { kind: 'local', path: '/workspace/b' },
      remote,
    ])
  })
})
