import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixedSpaces, WorkspaceActivation } from '../../shared/ipc/workspace-state'
import { standaloneJournal } from '../../shared/hub-journal'
import { writeHubCache } from './project-hub-cache'
import { readHubOverview } from './project-hub'
import { ProjectHubSession, type ProjectHubSessionHost } from './project-hub-session'

const mocks = vi.hoisted(() => ({
  readGithubBoard: vi.fn(),
  readGithubCliBoard: vi.fn(),
  readHubImage: vi.fn(),
}))

vi.mock('./project-hub-github', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./project-hub-github')>()
  return {
    ...actual,
    readGithubBoard: (...args: unknown[]) => mocks.readGithubBoard(...args),
  }
})

vi.mock('./project-hub-cli', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./project-hub-cli')>()
  return {
    ...actual,
    readGithubCliBoard: (...args: unknown[]) => mocks.readGithubCliBoard(...args),
  }
})

vi.mock('./project-hub-image', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./project-hub-image')>()
  return {
    ...actual,
    readHubImage: (...args: unknown[]) => mocks.readHubImage(...args),
  }
})

function makeFixedSpaces(overrides: Partial<FixedSpaces> = {}): FixedSpaces {
  return {
    version: 1,
    personal: null,
    company: null,
    legacyDefaultPath: '',
    ...overrides,
  }
}

describe('ProjectHubSession', () => {
  let homeDir: string
  let hubRoot: string

  beforeEach(async () => {
    mocks.readGithubBoard.mockReset()
    mocks.readGithubCliBoard.mockReset()
    mocks.readHubImage.mockReset()
    homeDir = await realpath(await mkdtemp(join(tmpdir(), 'hub-session-test-')))
    hubRoot = join(homeDir, 'hub')
    await mkdir(join(hubRoot, 'projects'), { recursive: true })
    await writeFile(
      join(hubRoot, 'projects', 'registry.json'),
      JSON.stringify({
        projects: [{ id: 'app', repo: 'demo/app', state: 'existing', scope: '客户端' }],
      }),
    )
  })

  afterEach(async () => {
    await rm(homeDir, { recursive: true, force: true, maxRetries: 3 })
  })

  function createHarness(options?: {
    fixedSpaces?: FixedSpaces
    token?: () => string | null
    activation?: WorkspaceActivation
  }) {
    let fixed = options?.fixedSpaces ?? makeFixedSpaces()
    let activation: WorkspaceActivation = options?.activation ?? {
      generation: 1,
      ref: { kind: 'local', path: join(homeDir, 'hub-space') },
    }
    const workspaceChangeListeners = new Set<() => void>()
    const events: string[] = []
    const tracked: Promise<unknown>[] = []

    const host: ProjectHubSessionHost = {
      getStateRoot: () => homeDir,
      githubToken: options?.token ?? (() => null),
      getFixedSpaces: () => structuredClone(fixed),
      runFixedOperation: async (task) => {
        events.push('fixedOperation:enter')
        try {
          return await task({
            getFixedSpaces: () => structuredClone(fixed),
            commitFixedSpaces: async (next) => {
              events.push('commitFixedSpaces')
              fixed = structuredClone(next)
              return structuredClone(fixed)
            },
            assertSeparateRoots: (first, second) => {
              if (first === second) throw Error('需要独立目录')
            },
          })
        } finally {
          events.push('fixedOperation:exit')
        }
      },
      trackOperation: (operation) => {
        events.push('trackOperation')
        tracked.push(operation)
        return operation
      },
      getActivation: () => activation,
      assertActivation: (expected) => {
        if (activation.generation !== expected.generation) throw Error('工作空间已切换')
      },
      onActiveWorkspaceChanged: (listener) => {
        workspaceChangeListeners.add(listener)
        return () => workspaceChangeListeners.delete(listener)
      },
    }

    return {
      session: new ProjectHubSession(host),
      events,
      tracked,
      getFixed: () => fixed,
      triggerWorkspaceChange: (next: WorkspaceActivation) => {
        activation = next
        for (const listener of workspaceChangeListeners) listener()
      },
    }
  }

  it('tracks operations and commits repository bindings through runFixedOperation in lock order', async () => {
    const overview = {
      ...(await readHubOverview(hubRoot)),
      directory: '',
      repository: 'demo/hub',
      revision: 'a'.repeat(40),
    }
    mocks.readGithubBoard.mockResolvedValue(overview)
    const { session, events, tracked, getFixed } = createHarness({
      token: () => 'ghp_initial',
    })

    const result = await session.requestHub({ connect: 'demo/hub' })
    expect(result?.repository).toBe('demo/hub')
    expect(getFixed().hubRepository).toBe('demo/hub')
    expect(tracked).toHaveLength(1)
    expect(events).toEqual([
      'trackOperation',
      'fixedOperation:enter',
      'commitFixedSpaces',
      'fixedOperation:exit',
    ])
  })

  it('rejects sync when token changes mid-request and degrades to offline cache when available', async () => {
    const cached = {
      ...(await readHubOverview(hubRoot)),
      directory: '',
      repository: 'demo/hub',
      revision: 'b'.repeat(40),
    }
    await writeHubCache(homeDir, cached)
    let currentToken: string | null = 'ghp_v1'
    mocks.readGithubBoard.mockImplementation(async () => {
      currentToken = 'ghp_v2'
      return { ...cached, readAt: cached.readAt + 10 }
    })

    const { session } = createHarness({
      fixedSpaces: makeFixedSpaces({ hubRepository: 'demo/hub' }),
      token: () => currentToken,
    })

    const result = await session.requestHub('sync')
    expect(result?.offline).toBe(true)
    expect(result?.issues[0]).toContain('连接已改变')
  })

  it('aborts prior in-flight image read and drops stale image when token changes or reads stop', async () => {
    const imgPath = 'projects/app/arch.png'
    await mkdir(join(hubRoot, 'projects', 'app'), { recursive: true })
    await writeFile(join(hubRoot, 'projects', 'app', 'arch.png'), Buffer.from([137, 80, 78, 71]))
    await writeFile(join(hubRoot, 'projects', 'app', 'README.md'), '![arch](./arch.png)\n')
    const overview = {
      ...(await readHubOverview(hubRoot)),
      directory: '',
      repository: 'demo/hub',
      revision: 'c'.repeat(40),
    }
    mocks.readGithubBoard.mockResolvedValue(overview)

    let currentToken: string | null = 'ghp_v1'
    const { session } = createHarness({
      fixedSpaces: makeFixedSpaces({ hubRepository: 'demo/hub' }),
      token: () => currentToken,
    })

    const synced = await session.requestHub('sync')
    expect(synced).not.toBeNull()

    let firstSignal: AbortSignal | undefined
    mocks.readHubImage
      .mockImplementationOnce(async (_source, _path, _token, signal: AbortSignal) => {
        firstSignal = signal
        return await new Promise<string | null>((resolve) => {
          signal.addEventListener('abort', () => resolve('data:image/png;base64,aborted'))
        })
      })
      .mockImplementationOnce(async () => {
        currentToken = 'ghp_v2'
        return 'data:image/png;base64,changed-token'
      })

    const first = session.hubImage({ readAt: synced!.readAt, path: imgPath })
    const second = session.hubImage({ readAt: synced!.readAt, path: imgPath })

    expect(firstSignal?.aborted).toBe(true)
    expect(await first).toBeNull()
    expect(await second).toBeNull()

    session.stopHubReads()
    expect(await session.hubImage({ readAt: synced!.readAt, path: imgPath })).toBeNull()
    await expect(session.requestHub('read')).rejects.toThrow('项目管理已关闭')
  })

  it('blocks standalone journal fallback when a hub binding exists and rejects non-hub workspace', async () => {
    const hubWorkspacePath = join(homeDir, 'hub-space')
    const { session } = createHarness({
      fixedSpaces: makeFixedSpaces({
        hubRepository: 'demo/hub',
        hub: {
          workspacePath: hubWorkspacePath,
          projectId: 'hub-id',
        },
      }),
      activation: {
        generation: 1,
        ref: { kind: 'local', path: hubWorkspacePath },
      },
    })

    const blocked = await session.requestJournal(
      { source: standaloneJournal, readAt: 1, action: { kind: 'open' } },
      async () => true,
    )
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.message).toContain('已绑定的汇总来源暂时无法读取')
    }

    const other = createHarness({
      fixedSpaces: makeFixedSpaces({
        hub: {
          workspacePath: hubWorkspacePath,
          projectId: 'hub-id',
        },
      }),
      activation: {
        generation: 2,
        ref: { kind: 'local', path: join(homeDir, 'other-workspace') },
      },
    })
    const wrongWorkspace = await other.session.requestJournal(
      { source: standaloneJournal, readAt: 1, action: { kind: 'open' } },
      async () => true,
    )
    expect(wrongWorkspace.ok).toBe(false)
    if (!wrongWorkspace.ok) {
      expect(wrongWorkspace.message).toContain('请在当前项目管理工作空间打开项目文档')
    }
  })

  it('rejects hubOverview directory overlapping fixed hub root', async () => {
    const { session } = createHarness({
      fixedSpaces: makeFixedSpaces({
        hub: {
          workspacePath: hubRoot,
          projectId: 'hub-id',
        },
      }),
    })

    await expect(session.hubOverview(hubRoot)).rejects.toThrow('独立目录')
  })
})
