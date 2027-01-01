import { ServiceRegistry } from '../runtime/service-registry'
import { writeConversationBody } from './conversation-body-store'
import {
  utimes,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'fs/promises'
import { createHash } from 'crypto'
import { join } from 'path'
import { tmpdir } from 'os'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceStateSnapshot } from '../../shared/ipc/workspace-state'

const mockPaths = vi.hoisted(() => ({ userDataDir: '', documentsDir: '' }))

const fault = vi.hoisted(() => ({ rename: '', count: 0, reads: 0 }))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (args[0] === join(mockPaths.userDataDir, 'workspace-state.json')) fault.reads++
      return actual.readFile(...args)
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (args[1] === fault.rename) {
        fault.count++
        throw Error('injected rename failure')
      }
      return actual.rename(...args)
    },
  }
})
vi.mock('electron', () => ({
  app: {
    getPath: (name: string) =>
      name === 'documents' ? mockPaths.documentsDir : mockPaths.userDataDir,
  },
}))

vi.mock('./conversation-body-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./conversation-body-store')>()
  return {
    ...actual,
    readConversationBody: vi.fn(actual.readConversationBody),
    readAllConversations: vi.fn(actual.readAllConversations),
    writeConversationBody: vi.fn(actual.writeConversationBody),
    deleteConversationBody: vi.fn(actual.deleteConversationBody),
  }
})

import * as conversationBodyStore from './conversation-body-store'
import { MissingConversationBaseError as CodecError } from './workspace-state-codec'
import { MissingConversationBaseError, WorkspaceStateService } from './workspace-state-service'

let tempDir = ''
let workspaceA = ''
let workspaceB = ''

function workspaceId(workspacePath: string, ownerKey?: string | null): string {
  return createHash('sha256').update(`${ownerKey}\0${workspacePath}`).digest('hex').slice(0, 16)
}

beforeEach(async () => {
  fault.rename = ''
  fault.count = 0
  fault.reads = 0
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-workspace-state-'))
  workspaceA = join(tempDir, 'workspace-a')
  workspaceB = join(tempDir, 'workspace-b')
  await Promise.all([
    mkdir(workspaceA, { recursive: true }),
    mkdir(workspaceB, { recursive: true }),
  ])
  workspaceA = await realpath(workspaceA)
  workspaceB = await realpath(workspaceB)
  mockPaths.userDataDir = tempDir
  mockPaths.documentsDir = join(tempDir, 'Documents')
})

afterEach(async () => {
  // The recovery log copy may still be written in the background.
  if (tempDir) await rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('WorkspaceStateService', () => {
  it('re-exports the same missing conversation error constructor', () => {
    expect(MissingConversationBaseError).toBe(CodecError)
    expect(new CodecError()).toBeInstanceOf(MissingConversationBaseError)
  })
  describe('project work outside the central queue', () => {
    const conversation = (id: string, text: string) => ({
      conversations: { [id]: { id, createdAt: 1, messages: [{ id: 'm-' + text, rawText: text }] } },
      conversationOrder: [id],
      activeConversationId: id,
    })
    async function registered() {
      const service = new WorkspaceStateService()
      await service.loadState()
      for (const root of [workspaceA, workspaceB])
        await service.setSection(root, 'agentConversations', conversation('c', 'first'), 'local:me')
      return service
    }
    function holdNextBodyWrite() {
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      let entered!: () => void
      const started = new Promise<void>((resolve) => (entered = resolve))
      const write = vi.mocked(conversationBodyStore.writeConversationBody)
      const actual = write.getMockImplementation()!
      write.mockImplementationOnce(async (...args) => {
        entered()
        await gate
        return actual(...args)
      })
      return { release, started }
    }

    it('serves a covered switch from the queued index during a blocked body write', async () => {
      const service = await registered()
      const owner = 'local:me'
      await service.setSection(workspaceA, 'editorDrafts', { files: {} }, owner)
      const { release, started } = holdNextBodyWrite()
      const slow = service.setSection(
        workspaceA,
        'agentConversations',
        conversation('c', 'later'),
        owner,
      )
      try {
        await started
        const fast = await service.getSnapshot(workspaceA, owner, [], true, ['c'])
        expect(fast.conversationFiles).toEqual({ live: true, versions: [], reused: [] })
        expect(fast.sections.editorDrafts).toEqual({ files: {} })
        const done = vi.fn()
        const missing = service.getSnapshot(workspaceA, owner, [], true, ['another']).then(done)
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(done).not.toHaveBeenCalled()
        release()
        await missing
        expect(done.mock.calls[0]![0].conversationFiles?.live).toBeUndefined()
      } finally {
        release()
        await slow
        await service.flush()
      }
    })

    it('reads and saves other projects while one project save is slow', async () => {
      const service = await registered()
      const { release, started } = holdNextBodyWrite()
      const slow = service.setSection(
        workspaceA,
        'agentConversations',
        conversation('c', 'slow'),
        'local:me',
      )
      await started
      try {
        // Each of these would wait forever behind A if A still held the central queue.
        await service.getWorkbenchSnapshot(workspaceB, 'local:me')
        await service.setSection(workspaceB, 'layout', { width: 7 }, 'local:me')
        await service.setSection(
          workspaceB,
          'agentConversations',
          conversation('c', 'b'),
          'local:me',
        )
        const other = await service.getSnapshot(workspaceB, 'local:me')
        expect(other.sections.layout).toEqual({ width: 7 })
        await service.setSection(null, 'layout', { width: 9 }, 'local:me')
        // The slow project itself stays ordered: a read never overtakes its own save.
        const read = vi.fn()
        const same = service.getSnapshot(workspaceA, 'local:me').then((value) => {
          read()
          return value
        })
        await new Promise((resolve) => setTimeout(resolve, 30))
        expect(read).not.toHaveBeenCalled()
        release()
        await slow
        expect(JSON.stringify((await same).sections.agentConversations)).toContain('slow')
      } finally {
        release()
      }
      await service.flush()
    })

    it('settles running project saves before a change that can bind or initialize a folder', async () => {
      const service = await registered()
      const { release, started } = holdNextBodyWrite()
      const slow = service.setSection(
        workspaceA,
        'agentConversations',
        conversation('c', 'slow'),
        'local:me',
      )
      await started
      const order: string[] = []
      const bind = service.ensureDefaultWorkspace().then(() => order.push('bind'))
      const later = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        await service.setSection(workspaceB, 'layout', { width: 8 }, 'local:me')
        order.push('later')
      })()
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(order).toEqual([])
      release()
      await Promise.all([slow, bind, later])
      expect(order).toEqual(['bind', 'later'])
    })

    it('never overlaps saves from missing owners that share one project file', async () => {
      const service = new WorkspaceStateService()
      await service.loadState()
      await service.setSection(workspaceA, 'layout', { n: 0 })
      await service.setSection(workspaceA, 'layout', { n: 0 }, null)
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          service.setSection(workspaceA, 's' + i, { i }, i % 2 ? null : undefined),
        ),
      )
      const { sections } = await service.getSnapshot(workspaceA, null)
      for (let i = 0; i < 20; i++) expect(sections['s' + i]).toEqual({ i })
    })

    it('still records central changes found halfway through a project save', async () => {
      const service = await registered()
      const outside = join(tempDir, 'outside.md')
      await writeFile(outside, 'x')
      await service.setSection(
        workspaceA,
        'editorDrafts',
        { files: { [outside]: { filePath: outside, content: 'draft', dirty: true } } },
        'local:me',
      )
      await service.flush()
      const state = join(workspaceA, '.cclink-studio', 'state')
      const names = (await readdir(state)).filter((name) => name.endsWith('.json'))
      expect(names).toHaveLength(1)
      expect(await readFile(join(state, names[0]!), 'utf8')).not.toContain('outside.md')
      expect(await readFile(join(tempDir, 'workspace-state.json'), 'utf8')).toContain('outside.md')
    })
  })

  it('rejects session checkout roots, descendants and aliases before creating project files', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const root = join(tempDir, '.cclink-worktrees', 'hash', 'session-worktree-test')
    const child = join(root, 'child')
    await mkdir(child, { recursive: true })
    const alias = join(workspaceA, 'alias')
    await symlink(child, alias)
    for (const path of [root, child, alias]) {
      await expect(service.getLocalProjectId(path)).rejects.toThrow('独立目录')
      expect(await service.resolveLocalWorkspace(path)).toMatchObject({ valid: false })
    }
    expect(await readdir(root)).toEqual(['child'])
    expect(await readdir(child)).toEqual([])
  })
  it('rejects package roots and their aliases before registering projects', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const pkg = join(workspaceA, 'Example.app')
    const alias = join(workspaceA, 'alias')
    await mkdir(pkg)
    await symlink(pkg, alias)
    for (const path of [pkg, alias])
      expect(await service.resolveLocalWorkspace(path)).toMatchObject({
        valid: false,
        error: expect.stringContaining('应用程序包'),
      })
  })

  it('rechecks registered workspace identity, fixed roots, descendants and open state before cleanup', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const fixed = await service.initializePersonalSpace()
    const personal = fixed.personal!
    const nested = join(personal.workspacePath, 'nested')
    await mkdir(nested)
    const action = vi.fn(async () => true)
    for (const path of [personal.workspacePath, nested, workspaceA]) {
      await service.getSnapshot(path)
      const id = (await service.getLocalProjectId(path))!
      if (path === workspaceA) {
        await expect(service.withBackgroundWorkScope(path, id, true, null, action)).resolves.toBe(
          true,
        )
        await service.setActiveLocalWorkspace(path)
      }
      await expect(service.withBackgroundWorkScope(path, id, true, null, action)).rejects.toThrow()
    }
    expect(action).toHaveBeenCalledTimes(1)
    expect(service.getFixedSpaces()).toEqual(fixed)
  })
  it('previews a bounded unique folder without touching existing data or following links', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const authorize = vi.fn()
    await mkdir(join(workspaceA, 'demo'))
    await writeFile(join(workspaceA, 'demo 2'), 'kept')
    await symlink(workspaceB, join(workspaceA, 'link'))
    expect(await service.previewWorkspaceDestination(workspaceA, 'demo', authorize)).toEqual({
      status: 'directory',
      path: join(workspaceA, 'demo'),
      displayParent: expect.stringContaining('workspace-a'),
      suggestion: 'demo 3',
    })
    expect(await service.previewWorkspaceDestination(workspaceA, 'link', authorize)).toMatchObject({
      status: 'occupied',
    })
    expect(
      await service.previewWorkspaceDestination(workspaceA, 'demo 3', authorize),
    ).toMatchObject({ status: 'available' })
    expect(authorize).toHaveBeenCalledWith(workspaceA)
    await expect(
      service.previewWorkspaceDestination(workspaceA, '../escape', authorize),
    ).rejects.toThrow()
    await expect(
      service.previewWorkspaceDestination(workspaceA, 'demo', () => {
        throw Error('denied')
      }),
    ).rejects.toThrow('denied')
    await expect(
      service.createWorkspace({
        parentPath: workspaceA,
        directoryName: 'demo',
        settings: { version: 1, type: 'general', name: 'demo' },
      }),
    ).rejects.toMatchObject({ code: 'EEXIST' })
    expect(await readdir(join(workspaceA, 'demo'))).toEqual([])
    expect(await service.inspectWorkspaceEntry(join(workspaceA, 'demo 3'), authorize)).toBeNull()
    expect(await service.inspectWorkspaceEntry(workspaceB, authorize)).toMatchObject({
      projectId: null,
      type: 'general',
    })
    expect(await readdir(workspaceB)).toEqual([])
  })
  it('leaves inactive project history untouched and refuses legacy desk deletion', async () => {
    const id = 'owner-desk-test'
    const service = new WorkspaceStateService()
    await service.loadState()
    const original = {
      conversations: {
        [id]: {
          id,
          sessionId: 'old',
          sessionCompatibilityFingerprint: 'fp',
          messages: [{ id: 'm', content: '保留记录' }],
        },
        'owner-other-chat': { sessionId: 'other' },
      },
      activeConversationId: id,
      conversationOrder: [id, 'owner-other-chat'],
    }
    await service.setSection(workspaceB, 'agentConversations', original, 'local-user')
    await service.getSnapshot(workspaceA)
    expect(
      (await service.getSnapshot(workspaceB, 'local-user')).sections.agentConversations,
    ).toMatchObject(original)
    await expect(
      service.setSection(workspaceB, 'agentConversations', original, 'local-user', {
        conversationHistoryMutation: { type: 'delete-conversation', conversationId: id },
      }),
    ).rejects.toThrow('只读')
    expect(
      (await service.getSnapshot(workspaceB, 'local-user')).sections.agentConversations,
    ).toMatchObject(original)
  })
  it('shares one new project identity across concurrent startup reads and snapshot recovery', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const reads = await Promise.allSettled([
      service.getSnapshot(workspaceA, 'local:startup'),
      ...Array.from({ length: 4 }, () => service.getLocalProjectId(workspaceA)),
    ])
    const manifest = JSON.parse(
      await readFile(join(workspaceA, '.cclink-studio/project.json'), 'utf8'),
    )
    expect(manifest.projectId).toBeTruthy()
    expect(reads[0]).toMatchObject({ status: 'fulfilled', value: { workspacePath: workspaceA } })
    for (const read of reads.slice(1))
      expect(read).toEqual({ status: 'fulfilled', value: manifest.projectId })
    await service.assertWorkspaceOrigin(workspaceA)
    await expect(service.getLocalProjectId(workspaceB)).resolves.not.toBe(manifest.projectId)
  })

  it('creates and registers exactly one default identity across concurrent requests and restart', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const [a, b] = await Promise.all([
      service.ensureDefaultWorkspace(),
      service.ensureDefaultWorkspace(),
    ])
    expect(a).toBe(b)
    const identity = await service.getLocalProjectId(a)
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    expect(await restarted.ensureDefaultWorkspace(a)).toBe(a)
    expect(await restarted.getLocalProjectId(a)).toBe(identity)
  })

  it.each(['new project', 'copied project'])(
    'settles one identity when a %s is first opened by concurrent requests',
    async (kind) => {
      const service = new WorkspaceStateService()
      await service.loadState()
      const metadata = join(workspaceB, '.cclink-studio')
      let originalId: string | null = null
      if (kind === 'copied project') {
        await service.setSection(workspaceA, 'tabs', { activeTabId: 'original' })
        originalId = await service.getLocalProjectId(workspaceA)
        await mkdir(metadata)
        await cp(join(workspaceA, '.cclink-studio', 'project.json'), join(metadata, 'project.json'))
      }
      const alias = join(await realpath(tempDir), 'alias-b')
      await symlink(workspaceB, alias)
      const [ids] = await Promise.all([
        Promise.all(
          Array.from({ length: 12 }, (_, i) =>
            service.getLocalProjectId(i % 2 ? workspaceB : alias),
          ),
        ),
        service.getSnapshot(workspaceB),
        service.setSection(workspaceB, 'tabs', { activeTabId: 'first' }),
        service.setSection(workspaceB, 'agentConversations', null, 'owner'),
      ])
      expect(new Set(ids).size).toBe(1)
      expect(ids[0]).toBeTruthy()
      expect(ids[0]).not.toBe(originalId)
      const manifest = JSON.parse(await readFile(join(metadata, 'project.json'), 'utf8'))
      expect(manifest.projectId).toBe(ids[0])
      const files = await readdir(metadata)
      expect(files.filter((name) => name.endsWith('.tmp'))).toEqual([])
      if (originalId) {
        expect(manifest.forkedFromProjectId).toBe(originalId)
        // The only backup is the copied identity, never a second generated one.
        const backup = JSON.parse(await readFile(join(metadata, 'project.json.bak'), 'utf8'))
        expect(backup.projectId).toBe(originalId)
      } else expect(files).not.toContain('project.json.bak')
      await service.flush()
      const restarted = new WorkspaceStateService()
      await restarted.loadState()
      expect(await restarted.getLocalProjectId(workspaceB)).toBe(ids[0])
      expect((await restarted.getSnapshot(workspaceB)).sections.tabs).toEqual({
        activeTabId: 'first',
      })
    },
  )

  it('retries first-open initialization after concurrent failures', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const metadata = join(workspaceA, '.cclink-studio')
    const path = join(metadata, 'project.json')
    const open = () =>
      Promise.allSettled(Array.from({ length: 3 }, () => service.getLocalProjectId(workspaceA)))
    await mkdir(metadata)
    await writeFile(path, '{broken')
    for (const result of await open())
      expect(result).toMatchObject({
        status: 'rejected',
        reason: { message: expect.stringContaining('项目身份文件损坏') },
      })
    await rm(path)

    // An unwritable folder opens without an identity, then recovers once it is writable.
    fault.rename = path
    for (const result of await open()) expect(result).toEqual({ status: 'fulfilled', value: null })
    fault.rename = ''
    const ids = (await open()).map((result) => result.status === 'fulfilled' && result.value)
    expect(new Set(ids).size).toBe(1)
    expect(ids[0]).toBe(JSON.parse(await readFile(path, 'utf8')).projectId)
    await expect(stat(path + '.bak')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('locates a project at its path, after a move by its id, or reports it missing (ADR 0042)', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const id = (await service.getLocalProjectId(workspaceA))!
    expect(await service.locateProject(workspaceA, id)).toEqual({
      status: 'here',
      path: workspaceA,
    })
    // Another project at the stored path is not this one.
    const other = (await service.getLocalProjectId(workspaceB))!
    expect(await service.locateProject(workspaceB, id)).toEqual({ status: 'missing' })
    const moved = join(await realpath(tempDir), 'workspace-a-renamed')
    await rename(workspaceA, moved)
    expect(await service.locateProject(workspaceA, id)).toEqual({ status: 'missing' })
    // Opening the project at its new place registers it there.
    await service.setSection(moved, 'tabs', { activeTabId: 'browser' })
    expect(await service.locateProject(workspaceA, id)).toEqual({ status: 'moved', path: moved })
    expect(await service.locateProject(workspaceB, other)).toEqual({
      status: 'here',
      path: workspaceB,
    })
  })

  it('does not adopt occupied data or recreate an unavailable registered root', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const path = join(await realpath(tempDir), 'CCLink Studio', '默认工作空间')
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'existing.md'), 'original')
    await expect(service.ensureDefaultWorkspace()).rejects.toThrow('已被占用')
    expect(await readFile(join(path, 'existing.md'), 'utf8')).toBe('original')
    await rm(path, { recursive: true })
    const initialized = await service.ensureDefaultWorkspace()
    await rename(initialized, initialized + '-moved')
    await expect(service.ensureDefaultWorkspace(initialized)).rejects.toThrow('不会新建空目录')
  })

  it('flushes an accepted default initialization before shutdown completes', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const creation = service.ensureDefaultWorkspace()
    await service.flush()
    const index = JSON.parse(await readFile(join(tempDir, 'workspace-state.json'), 'utf8'))
    const path = await creation
    expect(
      Object.values(index.localWorkspaces).some((entry: any) => entry.workspacePath === path),
    ).toBe(true)
  })

  it('rejects a symlink default ancestor and identity replacement without overwriting either', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const home = await realpath(tempDir)
    const ancestor = join(home, 'CCLink Studio')
    await symlink(workspaceA, ancestor)
    await expect(service.ensureDefaultWorkspace()).rejects.toThrow('符号链接')
    await rm(ancestor)
    const path = await service.ensureDefaultWorkspace()
    const manifest = join(path, '.cclink-studio', 'project.json')
    const replaced = JSON.stringify({ version: 1, projectId: 'replaced-identity', createdAt: 1 })
    await writeFile(manifest, replaced)
    await expect(service.ensureDefaultWorkspace(path)).rejects.toThrow('不一致')
    expect(await readFile(manifest, 'utf8')).toBe(replaced)
  })
  it('owns a canonical, generation-stamped active local workspace projection', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    expect(service.getActiveLocalWorkspace()).toEqual({ workspacePath: null, generation: 0 })
    await expect(service.setActiveLocalWorkspace(join(workspaceA, '.'))).resolves.toEqual({
      workspacePath: workspaceA,
      generation: 1,
    })
    await expect(service.setActiveLocalWorkspace(null)).resolves.toEqual({
      workspacePath: null,
      generation: 2,
    })
  })

  it('fences a timed out request and refuses a previous activation of the same root', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setActiveLocalWorkspace(workspaceA)
    const request = { expected: service.getActivation(), requestId: crypto.randomUUID() }
    const leave = vi.fn()
    service.onActiveWorkspaceChanged(leave)
    const pending = service.setActiveLocalWorkspace(workspaceB, false, request, () => false)
    await expect(pending).rejects.toThrow('失效')
    expect(service.getActivation()).toEqual(request.expected)
    expect(leave).not.toHaveBeenCalled()
    const remote = {
      kind: 'remote',
      transport: 'codexhost',
      endpointId: 'host',
      workspaceId: '/x',
      path: '/x',
    } as const
    await service.setActiveLocalWorkspace(null, true, { ...request, remote }, () => true)
    expect(service.getActivation()).toMatchObject({ ref: remote, requestId: request.requestId })
    expect(service.getActiveLocalWorkspace().workspacePath).toBeNull()
    expect(() =>
      service.assertActivation({ ...service.getActivation(), ref: { ...remote, path: '/other' } }),
    ).toThrow('已变化')
    await service.setActiveLocalWorkspace(workspaceA)
    await expect(
      service.setActiveLocalWorkspace(workspaceB, false, request, () => true),
    ).rejects.toThrow('已变化')
    expect(leave).toHaveBeenCalledTimes(2)
    expect(service.getActiveLocalWorkspace().workspacePath).toBe(workspaceA)
  })

  it('distinguishes switching to a local or remote project from a project closure', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setActiveLocalWorkspace(workspaceA)
    const leave = vi.fn()
    const unsubscribe = service.onActiveWorkspaceChanged(leave)
    expect(service.isLocalProjectOpen(workspaceA)).toBe(true)
    await service.setSection(null, 'projectStrip', { openProjectPaths: [workspaceA, workspaceB] })
    await service.setActiveLocalWorkspace(workspaceB)
    expect(leave).toHaveBeenLastCalledWith(workspaceA, false)
    expect(service.isLocalProjectOpen(workspaceA)).toBe(true)
    await service.setActiveLocalWorkspace(null, true)
    expect(leave).toHaveBeenLastCalledWith(workspaceB, false)
    await service.setSection(null, 'projectStrip', { openProjectPaths: [workspaceB] })
    expect(service.isLocalProjectOpen(workspaceA)).toBe(false)
    await service.setActiveLocalWorkspace(workspaceB)
    await service.setActiveLocalWorkspace(null)
    expect(leave).toHaveBeenLastCalledWith(workspaceB, true)
    unsubscribe()
    await service.setActiveLocalWorkspace(workspaceA)
    expect(leave).toHaveBeenCalledTimes(4)
  })

  it('returns an empty global snapshot when no state file exists', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    const snapshot = await service.getSnapshot(null)

    expect(snapshot.version).toBe(1)
    expect(snapshot.workspaceId).toBe('global')
    expect(snapshot.ownerKey).toBeNull()
    expect(snapshot.workspaceKey).toBeNull()
    expect(snapshot.workspacePath).toBeNull()
    expect(snapshot.sections).toEqual({})
  })

  it('persists sections and loads them in a new service instance', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'tabs', { activeTabId: 'browser' })

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()

    expect((await reloaded.getSnapshot(null)).sections.tabs).toEqual({
      activeTabId: 'browser',
    })
  })

  it('flushes writes that were submitted before shutdown', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const expectedConversations = {
      conversations: {
        'archived-conversation': {
          id: 'archived-conversation',
          createdAt: 1,
          messages: [{ id: 'm1', rawText: 'flushed' }],
        },
      },
      conversationOrder: ['archived-conversation'],
      activeConversationId: 'archived-conversation',
    }

    const pendingWrite = service.setSection(workspaceA, 'agentConversations', expectedConversations)
    await service.flush()
    await pendingWrite

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    expect((await reloaded.getSnapshot(workspaceA)).sections.agentConversations).toEqual(
      expectedConversations,
    )
  })

  it('keeps workspace scoped state isolated', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'fileTree', {
      selectedPath: join(workspaceA, 'one.md'),
    })
    await service.setSection(workspaceB, 'fileTree', {
      selectedPath: join(workspaceB, 'two.md'),
    })

    expect((await service.getSnapshot(workspaceA)).sections.fileTree).toEqual({
      selectedPath: join(workspaceA, 'one.md'),
    })
    expect((await service.getSnapshot(workspaceB)).sections.fileTree).toEqual({
      selectedPath: join(workspaceB, 'two.md'),
    })
  })

  it('keeps owner scoped state isolated for the same workspace', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'tabs', { activeTabId: 'owner-a' }, 'local:a')
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'owner-b' }, 'local:b')

    expect((await service.getSnapshot(workspaceA, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'owner-a',
    })
    expect((await service.getSnapshot(workspaceA, 'local:b')).sections.tabs).toEqual({
      activeTabId: 'owner-b',
    })
  })

  it('does not mix unowned state into owner scoped state', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'layout', { activePanel: 'files' })

    const owned = await service.getSnapshot(workspaceA, 'local:new')

    expect(owned.ownerKey).toBe('local:new')
    expect(owned.workspaceKey).toBe(workspaceA)
    expect(owned.sections).toEqual({})
  })

  it('lists local workspace summaries for recent project recovery', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'tabs', { activeTabId: 'legacy' })
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'owner-a' }, 'local:a')
    await service.setSection(workspaceB, 'tabs', { activeTabId: 'owner-b' }, 'local:a')
    await service.setSection('official://device/%2Ftmp%2Fremote', 'tabs', { activeTabId: 'remote' })

    const summaries = service.listLocalWorkspaces('local:a')

    expect(summaries.map((summary) => summary.workspacePath).sort()).toEqual(
      [workspaceA, workspaceB].sort(),
    )
    expect(summaries.find((summary) => summary.workspacePath === workspaceA)?.ownerKey).toBe(
      'local:a',
    )
  })

  it('keeps namespaced workspace keys isolated from local paths', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    const namespacedKey = `official://mac-mini/${encodeURIComponent(workspaceA)}`
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'local' })
    await service.setSection(namespacedKey, 'tabs', { activeTabId: 'namespaced' })

    const localSnapshot = await service.getSnapshot(workspaceA)
    const namespacedSnapshot = await service.getSnapshot(namespacedKey)

    expect(localSnapshot.workspaceKey).toBe(workspaceA)
    expect(namespacedSnapshot.workspaceKey).toBe(namespacedKey)
    expect(localSnapshot.sections.tabs).toEqual({ activeTabId: 'local' })
    expect(namespacedSnapshot.sections.tabs).toEqual({ activeTabId: 'namespaced' })
  })

  it('rejects project-state access outside the user home directory', async () => {
    const outsideHome = await mkdtemp(join(tmpdir(), 'cclink-studio-outside-home-'))
    const service = new WorkspaceStateService()
    await service.loadState()

    try {
      expect(await service.resolveLocalWorkspace(outsideHome)).toEqual(
        expect.objectContaining({ valid: false, workspacePath: null }),
      )
      await expect(service.setSection(outsideHome, 'tabs', {})).rejects.toThrow(
        '工作区路径不在用户主目录下',
      )
    } finally {
      await rm(outsideHome, { recursive: true, force: true })
    }
  })

  it('clears only the requested workspace', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'layout', { sidebarVisible: false })
    await service.setSection(workspaceB, 'layout', { sidebarVisible: true })
    await service.clear(workspaceA)

    expect((await service.getSnapshot(workspaceA)).sections).toEqual({})
    expect((await service.getSnapshot(workspaceB)).sections.layout).toEqual({
      sidebarVisible: true,
    })
  })

  it.each([
    '{broken',
    '{"version":2,"workspaces":null}',
    null,
    '{"version":2,"workspaces":{},"localWorkspaces":[]}',
    '{"version":2,"workspaces":{},"localWorkspaces":false}',
    '{"version":2,"workspaces":{},"localWorkspaces":{"x":null}}',
    '{"version":2,"workspaces":{},"localExternalTabs":[]}',
    '{"version":2,"workspaces":{"global":null}}',
    '{"version":2,"workspaces":{"global":{"sections":[]}}}',
    '{"version":1,"workspaces":{"global":{}}}',
  ])('keeps the recoverable backup through failed repair of %s', async (broken) => {
    const file = join(tempDir, 'workspace-state.json')
    const initial = new WorkspaceStateService()
    await initial.loadState()
    await initial.setSection(null, 'layout', { activePanel: 'files' })
    await expect(stat(file + '.bak')).rejects.toMatchObject({ code: 'ENOENT' })
    const good = await readFile(file, 'utf8')
    await writeFile(file + '.bak', good)
    if (broken === null) await rm(file)
    else await writeFile(file, broken)
    const service = new WorkspaceStateService()
    await service.loadState()
    fault.rename = file
    await expect(service.setSection(null, 'tabs', { activeTabId: 'new' })).rejects.toThrow(
      'injected',
    )
    expect(fault.count).toBe(1)
    expect(await readFile(file + '.bak', 'utf8')).toBe(good)
    fault.rename = ''
    const retry = new WorkspaceStateService()
    await retry.loadState()
    expect((await retry.getSnapshot(null)).sections.layout).toEqual({ activePanel: 'files' })
    await retry.setSection(null, 'tabs', { activeTabId: 'new' })
    expect(await readFile(file + '.bak', 'utf8')).toBe(good)
  })
  it('retains V2 snapshots whose optional local index is absent', async () => {
    const file = join(tempDir, 'workspace-state.json')
    const bytes = '{"version":2,"workspaces":{}}'
    await writeFile(file, bytes)
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'layout', { activePanel: 'files' })
    expect(await readFile(file + '.bak', 'utf8')).toBe(bytes)
  })
  it.each(['project', 'remote'])(
    'merges concurrent tabs and drafts at their actual %s partition',
    async (kind) => {
      const service = new WorkspaceStateService()
      await service.loadState()
      const root = kind === 'project' ? workspaceA : 'remote:example'
      const external = join(workspaceB, 'private.md')
      await service.setSection(root, 'tabs', { tabs: [] }, null)
      await service.setSection(root, 'editorDrafts', { files: {} })
      await Promise.all([
        service.setSection(root, 'editorDrafts', {
          files: { [external]: { dirty: true, content: 'keep-me' } },
        }),
        service.setSection(
          root,
          'tabs',
          {
            tabs: [{ type: 'editor', filePath: external, localExternal: true, id: 'other' }],
            activeTabId: 'other',
          },
          null,
        ),
      ])
      await service.flush()
      const file = JSON.parse(await readFile(join(tempDir, 'workspace-state.json'), 'utf8'))
      expect(file.localExternalTabs[workspaceId(root, null)]).toMatchObject({
        editorDrafts: { files: { [external]: { content: 'keep-me' } } },
        tabs: { items: [{ tab: { id: 'other' } }] },
      })
    },
  )
  it('keeps a recovered draft through two rotations and a restart', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const file = join(tempDir, 'workspace-state.json')
    const external = join(workspaceB, 'private.md')
    await service.setSection(null, 'layout', { activePanel: 'files' })
    await writeFile(external, 'original')
    await service.setSection(null, 'tabs', {
      tabs: [{ type: 'editor', id: 'keep', filePath: external, localExternal: true }],
      activeTabId: 'keep',
    })
    await service.setSection(null, 'editorDrafts', {
      files: { [external]: { dirty: true, content: 'keep-me' } },
    })
    const bytes = await readFile(file, 'utf8')
    const damaged = JSON.parse(bytes)
    damaged.localExternalTabs.global.browserTabs = []
    await writeFile(file + '.bak', bytes)
    await writeFile(file, JSON.stringify(damaged))
    const recovery = new WorkspaceStateService()
    await recovery.loadState()
    for (const activePanel of ['search', 'files'])
      await recovery.setSection(null, 'layout', { activePanel })
    const restored = new WorkspaceStateService()
    await restored.loadState()
    for (const path of [file, file + '.bak'])
      expect(
        JSON.parse(await readFile(path, 'utf8')).localExternalTabs.global.editorDrafts.files[
          external
        ].content,
      ).toBe('keep-me')
    expect((await restored.getSnapshot(null)).sections.editorDrafts).toMatchObject({
      files: { [external]: { content: 'keep-me' } },
    })
  })
  it('keeps verified project writes independent when both central sources are corrupt', async () => {
    const initial = new WorkspaceStateService()
    await initial.loadState()
    await initial.setSection(workspaceA, 'tabs', { activeTabId: 'old' }, 'local:a')
    const file = join(tempDir, 'workspace-state.json')
    await writeFile(file, '{broken')
    await writeFile(file + '.bak', '{also broken')
    const service = new WorkspaceStateService()
    await service.loadState()
    fault.reads = 0
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'updated' }, 'local:a')
    await service.setSection(
      workspaceA,
      'editorDrafts',
      { files: { [join(workspaceA, 'a.md')]: { dirty: true, content: 'project' } } },
      'local:a',
    )
    await service.setSection(
      workspaceA,
      'agentConversations',
      { conversations: { chat: { id: 'chat', messages: [] } }, conversationOrder: ['chat'] },
      'local:a',
    )
    await expect(
      service.setSection(
        workspaceA,
        'tabs',
        { tabs: [{ id: 'external', localExternal: true }] },
        'local:a',
      ),
    ).rejects.toThrow('索引及备份')
    expect(fault.reads).toBe(0)
    const reopened = new WorkspaceStateService()
    await reopened.loadState()
    expect((await reopened.getSnapshot(workspaceA, 'local:a')).sections).toMatchObject({
      tabs: { activeTabId: 'updated' },
      editorDrafts: { files: { [join(workspaceA, 'a.md')]: { content: 'project' } } },
      agentConversations: { conversationOrder: ['chat'] },
    })
    expect(await readFile(file, 'utf8')).toBe('{broken')
    expect(await readFile(file + '.bak', 'utf8')).toBe('{also broken')
  })
  it('does not turn a delayed project-only save into a central touch', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'layout', { activePanel: 'files' })
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60000)
    try {
      fault.reads = 0
      await service.setSection(workspaceA, 'layout', { activePanel: 'search' })
      await service.setSection(workspaceA, 'layout', { activePanel: 'files' })
      expect(fault.reads).toBe(0)
    } finally {
      now.mockRestore()
    }
  })
  it('does not read the central file for registered project saves', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'layout', { activePanel: 'files' })
    fault.reads = 0
    await service.setSection(workspaceA, 'layout', { activePanel: 'search' })
    await service.setSection(workspaceA, 'agentConversations', {
      conversations: { chat: { id: 'chat', messages: [] } },
      conversationOrder: ['chat'],
    })
    expect(fault.reads).toBe(0)
  })
  it.each(['layout', 'tabs', 'conversation', 'clear', 'settings', 'personal', 'register'])(
    'reads the current primary once for %s',
    async (mode) => {
      const service = new WorkspaceStateService()
      await service.loadState()
      await service.setSection(null, 'layout', { activePanel: 'files' })
      fault.reads = 0
      switch (mode) {
        case 'layout':
          await service.setSection(null, 'layout', { activePanel: 'search' })
          break
        case 'tabs':
          await service.setSection(null, 'tabs', { tabs: [{ id: 'outside', localExternal: true }] })
          break
        case 'conversation':
          await service.setSection(null, 'agentConversations', {
            conversations: { chat: { id: 'chat', messages: [] } },
            conversationOrder: ['chat'],
          })
          break
        case 'clear':
          await service.clear(null)
          break
        case 'settings':
          await service.resolveFixedSpace('settings')
          break
        case 'personal':
          await service.initializePersonalSpace()
          break
        case 'register':
          await service.setSection(workspaceA, 'tabs', { activeTabId: 'first' })
          break
      }
      expect(fault.reads).toBe(1)
    },
  )
  it.each(['optional', 'malformed', 'invalid-fixed'])(
    'continues startup with %s central damage and no backup',
    async (kind) => {
      const file = join(tempDir, 'workspace-state.json')
      const bytes =
        kind === 'malformed'
          ? '{broken'
          : JSON.stringify({
              version: 2,
              workspaces: { global: { sections: { layout: { activePanel: 'files' } } } },
              ...(kind === 'optional'
                ? { localExternalTabs: [] }
                : { fixedSpaces: { version: 1, personal: 7 } }),
            })
      await writeFile(file, bytes)
      const service = new WorkspaceStateService()
      const registry = new ServiceRegistry()
      const windowStart = vi.fn()
      registry.register({
        name: 'state-services',
        start: async () => {
          await service.loadState()
          expect(service.getFixedSpaces().settings).toBeFalsy()
          expect(service.listLocalWorkspaces()).toEqual([])
        },
      })
      registry.register({ name: 'window', start: windowStart })
      await registry.startAll()
      expect(windowStart).toHaveBeenCalledOnce()
      expect(await readFile(file, 'utf8')).toBe(bytes)
      await expect(service.ensurePersonalSpace()).rejects.toThrow()
      await expect(service.setSection(null, 'tabs', { activeTabId: 'next' })).rejects.toThrow(
        '索引及备份',
      )
      expect(await readFile(file, 'utf8')).toBe(bytes)
      await expect(stat(file + '.bak')).rejects.toMatchObject({ code: 'ENOENT' })
    },
  )
  it.each([{ value: [] }, { value: false }])(
    'restores the complete backup after malformed optional local index %j',
    async ({ value: localWorkspaces }) => {
      const file = join(tempDir, 'workspace-state.json')
      const backup =
        '{"version":2,"workspaces":{"global":{"sections":{"layout":{"activePanel":"files"}}}}}'
      await writeFile(file + '.bak', backup)
      await writeFile(
        file,
        JSON.stringify({
          version: 2,
          localWorkspaces,
          workspaces: { global: { sections: { layout: { activePanel: 'search' } } } },
        }),
      )
      const service = new WorkspaceStateService()
      await service.loadState()
      expect((await service.getSnapshot(null)).sections.layout).toEqual({ activePanel: 'files' })
      await service.setSection(null, 'tabs', { tabs: [] })
      expect(await readFile(file + '.bak', 'utf8')).toBe(backup)
    },
  )
  it.each(['path', 'items', 'identity', 'tab'])(
    'keeps backup and restores valid state after nested %s corruption',
    async (kind) => {
      const file = join(tempDir, 'workspace-state.json')
      const good = JSON.stringify({
        version: 2,
        workspaces: { global: { sections: { layout: { activePanel: 'files' } } } },
      })
      const raw = JSON.parse(good)
      if (kind === 'path') raw.workspaces.global.workspacePath = 7
      if (kind === 'identity') raw.workspaces.global.ownerKey = {}
      if (kind === 'items' || kind === 'tab')
        raw.localExternalTabs = {
          global: { tabs: { items: kind === 'items' ? null : [{ index: 0, tab: null }] } },
        }
      await writeFile(file, JSON.stringify(raw))
      await writeFile(file + '.bak', good)
      const service = new WorkspaceStateService()
      await service.loadState()
      expect(service.listLocalWorkspaces()).toEqual([])
      expect((await service.getSnapshot(null)).sections.layout).toEqual({ activePanel: 'files' })
      await service.setSection(null, 'tabs', { tabs: [] })
      expect(await readFile(file + '.bak', 'utf8')).toBe(good)
    },
  )
  it.each(['settings', 'clear', 'replace', 'local', 'initialize'] as const)(
    'fences %s before side effects after a live upgrade',
    async (mode) => {
      const service = new WorkspaceStateService()
      await service.loadState()
      const file = join(tempDir, 'workspace-state.json')
      const section = {
        conversations: {
          chat: { id: 'chat', createdAt: 1, messages: [{ id: 'm', rawText: 'intact' }] },
        },
        conversationOrder: ['chat'],
        activeConversationId: 'chat',
      }
      await service.setSection(null, 'agentConversations', section)
      const dir = join(tempDir, 'workspace-conversations', 'global')
      const names = await readdir(dir)
      expect(names.length).toBeGreaterThan(0)
      const body = join(dir, names[0]!)
      const bytes = await readFile(body)
      const future = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), version: 99 })
      await writeFile(file, future)
      const actions = {
        settings: () => service.resolveFixedSpace('settings'),
        clear: () => service.clear(null),
        replace: () =>
          service.setSection(null, 'agentConversations', {
            ...section,
            conversations: { chat: { id: 'chat', messages: [{ id: 'new', rawText: 'changed' }] } },
          }),
        local: () => service.setSection(workspaceA, 'layout', { activePanel: 'new' }),
        initialize: () => service.initializePersonalSpace(),
      }
      await expect(actions[mode]()).rejects.toThrow('较新版本')
      expect(await readFile(body)).toEqual(bytes)
      expect(await readdir(dir)).toEqual(names)
      expect(await readdir(workspaceA)).toEqual([])
      await expect(stat(join(tempDir, 'CCLink Studio'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await readFile(file, 'utf8')).toBe(future)
      const restarted = new WorkspaceStateService()
      await restarted.loadState()
      expect((await restarted.getSnapshot(null)).sections.agentConversations).toMatchObject({
        conversationOrder: ['chat'],
      })
    },
  )
  it('checks a live upgrade on write without probing the disk on a read', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const file = join(tempDir, 'workspace-state.json')
    await writeFile(file, '{"version":99,"workspaces":{}}')
    fault.reads = 0
    await service.getSnapshot(null)
    expect(fault.reads).toBe(0)
    await expect(service.setSection(null, 'layout', { activePanel: 'search' })).rejects.toThrow(
      '较新版本',
    )
    expect(fault.reads).toBe(1)
    await writeFile(file, '{"version":2,"workspaces":{}}')
    await expect(service.initializePersonalSpace()).rejects.toThrow('较新版本')
    await expect(stat(join(tempDir, 'CCLink Studio'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each(['upgrade', 'rename'])(
    'rejects identical retries without publishing a failed %s projection',
    async (mode) => {
      const service = new WorkspaceStateService()
      await service.loadState()
      const file = join(tempDir, 'workspace-state.json')
      await service.setSection(null, 'layout', { activePanel: 'files' })
      if (mode === 'upgrade')
        await writeFile(
          file,
          JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), version: 3 }),
        )
      else fault.rename = file
      const save = () => service.setSection(null, 'layout', { activePanel: 'search' })
      for (let i = 0; i < 2; i++)
        await expect(save()).rejects.toThrow(mode === 'upgrade' ? '较新版本' : 'injected')
      expect((await service.getSnapshot(null)).sections.layout).toEqual({ activePanel: 'files' })
      if (mode === 'rename') {
        fault.rename = ''
        await save()
        expect(
          JSON.parse(await readFile(file, 'utf8')).workspaces.global.sections.layout.activePanel,
        ).toBe('search')
      }
    },
  )
  it('keeps retrying a rejected removal of the last external tab', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const file = join(tempDir, 'workspace-state.json')
    await service.setSection(null, 'tabs', {
      tabs: [{ id: 'outside', type: 'folder-browser' }],
      activeTabId: 'outside',
    })
    const save = () => service.setSection(null, 'tabs', { tabs: [], activeTabId: null })
    const before = await readFile(file, 'utf8')
    expect(JSON.parse(before).localExternalTabs.global.tabs.items).toHaveLength(1)
    fault.rename = file
    await expect(save()).rejects.toThrow('injected')
    await expect(save()).rejects.toThrow('injected')
    expect(await readFile(file, 'utf8')).toBe(before)
    fault.rename = ''
    await save()
    expect(JSON.parse(await readFile(file, 'utf8')).localExternalTabs?.global).toBeUndefined()
  })
  it('retains conversation bodies if central clear cannot commit', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'agentConversations', {
      conversations: { chat: { id: 'chat', messages: [] } },
      conversationOrder: ['chat'],
      activeConversationId: 'chat',
    })
    fault.rename = join(tempDir, 'workspace-state.json')
    await expect(service.clear(null)).rejects.toThrow('injected')
    expect((await service.getSnapshot(null)).sections.agentConversations).toMatchObject({
      conversationOrder: ['chat'],
    })
  })
  it('rotates the actual pre-upgrade V1 bytes', async () => {
    const file = join(tempDir, 'workspace-state.json')
    const v1 = ' { "version":1,"workspaces":{} } '
    await writeFile(file, v1)
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'layout', { activePanel: 'files' })
    expect(await readFile(file + '.bak', 'utf8')).toBe(v1)
    expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2)
  })
  it('protects incompatible future versions before any fixed-space initialization', async () => {
    const file = join(tempDir, 'workspace-state.json')
    const future = '{"version":99,"workspaces":null}'
    const old = JSON.stringify({
      version: 2,
      workspaces: {},
      fixedSpaces: { version: 1, personal: null, company: null, legacyDefaultPath: 'old' },
    })
    await writeFile(file, future)
    await writeFile(file + '.bak', old)
    const service = new WorkspaceStateService()
    await service.loadState()
    expect(service.getFixedSpaces().legacyDefaultPath).toBe('')
    const message = '工作台数据来自较新版本，已暂停写回'
    for (const action of [
      () => service.ensurePersonalSpace(),
      () => service.initializePersonalSpace(),
      () => service.ensureDefaultWorkspace(),
      () =>
        service.prepareCompanySpace(
          { initializeName: 'test', expectedCompany: null },
          async () => {},
        ),
      () => service.setSection(null, 'layout', { activePanel: 'files' }),
      ...(['settings', 'hub', 'hosts', 'personal', 'company'] as const).map(
        (role) => () => service.resolveFixedSpace(role),
      ),
    ]) {
      await expect(action()).rejects.toThrow(message)
    }
    await expect(stat(join(tempDir, 'CCLink Studio'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(file, 'utf8')).toBe(future)
    expect(await readFile(file + '.bak', 'utf8')).toBe(old)
  })
  it.each(['future', 'invalid'])(
    'rechecks bytes on equal-sized %s rewrite with identical mtime',
    async (mode) => {
      const file = join(tempDir, 'workspace-state.json')
      const before = '{"version":2,"workspaces":{}}'
      const after = mode === 'future' ? before.replace('2', '3') : '!' + before.slice(1)
      await writeFile(file, before)
      await writeFile(file + '.bak', before)
      await utimes(file, 1000, 1000)
      const meta = await stat(file)
      const service = new WorkspaceStateService()
      await service.loadState()
      await writeFile(file, after)
      await utimes(file, 1000, 1000)
      expect(await stat(file)).toMatchObject({
        ino: meta.ino,
        size: meta.size,
        mtimeMs: meta.mtimeMs,
      })
      const save = service.setSection(null, 'layout', { activePanel: 'files' })
      if (mode === 'future') {
        await expect(save).rejects.toThrow('较新版本')
        expect(await readFile(file, 'utf8')).toBe(after)
      } else {
        await save
        expect(JSON.parse(await readFile(file, 'utf8')).version).toBe(2)
      }
      expect(await readFile(file + '.bak', 'utf8')).toBe(before)
    },
  )
  it('refuses an unavailable primary even with a readable backup', async () => {
    const file = join(tempDir, 'workspace-state.json')
    await mkdir(file)
    const backup = '{"version":2,"workspaces":{}}'
    await writeFile(file + '.bak', backup)
    const service = new WorkspaceStateService()
    await service.loadState()
    await expect(stat(join(tempDir, 'workspace-recovery-diagnostics.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await expect(service.setSection(null, 'layout', { activePanel: 'files' })).rejects.toThrow()
    expect((await stat(file)).isDirectory()).toBe(true)
    expect(await readFile(file + '.bak', 'utf8')).toBe(backup)
  })
  it('keeps the matching project backup when the primary belongs to another project and rename fails', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'own' })
    const file = join(workspaceA, '.cclink-studio/state/unowned.json')
    const own = await readFile(file, 'utf8')
    await writeFile(file + '.bak', own)
    await writeFile(file, JSON.stringify({ ...JSON.parse(own), projectId: 'foreign' }))
    fault.rename = file
    await service.setSection(workspaceA, 'layout', { activePanel: 'files' })
    expect(fault.count).toBeGreaterThan(0)
    expect(await readFile(file + '.bak', 'utf8')).toBe(own)
  })
  it('publishes a fixed binding only after the central rename succeeds', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const listener = vi.fn()
    service.onFixedSpacesChanged(listener)
    fault.rename = join(tempDir, 'workspace-state.json')
    const next = { ...service.getFixedSpaces(), legacyDefaultPath: 'next' }
    await expect(service['commitFixedSpaces'](next)).rejects.toThrow('injected')
    expect(service.getFixedSpaces().legacyDefaultPath).toBe('')
    expect(listener).not.toHaveBeenCalled()
    fault.rename = ''
    await service['commitFixedSpaces'](next)
    expect(listener).toHaveBeenCalledOnce()
    expect(service.getFixedSpaces()).toEqual(next)
  })
  it('writes a versioned state file', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'layout', { activePanel: 'files' })

    const raw = await readFile(join(tempDir, 'workspace-state.json'), 'utf-8')
    const parsed = JSON.parse(raw) as { version?: number; workspaces?: unknown }

    expect(parsed.version).toBe(2)
    expect(parsed.workspaces).toBeTruthy()
  })

  it('treats a missing version field as V1 and loads normally', async () => {
    await writeFile(
      join(tempDir, 'workspace-state.json'),
      JSON.stringify({ workspaces: {} }),
      'utf-8',
    )

    const service = new WorkspaceStateService()
    await service.loadState()

    expect((await service.getSnapshot(null)).version).toBe(1)
  })

  it.each(['future', 'unavailable'])(
    'reads embedded conversations without writing in %s mode',
    async (mode) => {
      const file = join(tempDir, 'workspace-state.json')
      const unavailable = mode === 'unavailable'
      if (unavailable) await mkdir(file)
      const embedded = {
        conversations: {
          'owner-desk-one': {
            id: 'owner-desk-one',
            sessionId: 'expired',
            createdAt: 1,
            messages: [{ id: 'm', rawText: 'saved' }],
          },
        },
        conversationOrder: ['owner-desk-one'],
        activeConversationId: 'owner-desk-one',
      }
      const bytes = JSON.stringify({
        version: unavailable ? 2 : 99,
        workspaces: {
          global: {
            version: 1,
            workspaceId: 'global',
            ownerKey: null,
            workspaceKey: null,
            workspacePath: null,
            updatedAt: 1,
            sections: { agentConversations: embedded },
          },
        },
      })
      const source = unavailable ? file + '.bak' : file
      await writeFile(source, bytes)
      const service = new WorkspaceStateService()
      vi.mocked(writeConversationBody).mockClear()
      const before = await readdir(tempDir)
      await service.loadState()
      expect((await service.getWorkbenchSnapshot(null, null)).sections.agentConversations).toEqual(
        embedded,
      )
      expect(writeConversationBody).not.toHaveBeenCalled()
      const full = await service.getSnapshot(null, null)
      expect(full.sections.agentConversations).toMatchObject({
        conversations: {
          'owner-desk-one': { sessionId: 'expired', messages: [{ id: 'm', rawText: 'saved' }] },
        },
      })
      await service.flush()
      expect(writeConversationBody).not.toHaveBeenCalled()
      expect(await readFile(source, 'utf8')).toBe(bytes)
      expect(await readdir(tempDir)).toEqual(before)
    },
  )
  it('does not initialize a project or write diagnostics from future snapshot queries', async () => {
    await writeFile(join(tempDir, 'workspace-state.json'), '{"version":99,"workspaces":{}}')
    const before = await readdir(tempDir)
    const service = new WorkspaceStateService()
    await service.loadState()
    expect((await service.getSnapshot(workspaceA)).sections).toEqual({})
    await service.flush()
    expect(await readdir(workspaceA)).toEqual([])
    expect(await readdir(tempDir)).toEqual(before)
  })
  it('projects a registered project without repairing its manifest or splitting its bodies', async () => {
    const dir = join(workspaceA, '.cclink-studio')
    const states = join(dir, 'state')
    await mkdir(states, { recursive: true })
    const index = join(tempDir, 'workspace-state.json')
    const id = workspaceId(workspaceA, null)
    const snapshot = {
      version: 1,
      workspaceId: id,
      workspacePath: workspaceA,
      workspaceKey: workspaceA,
      ownerKey: null,
      updatedAt: 1,
      sections: {
        agentConversations: {
          conversations: { chat: { id: 'chat', createdAt: 1, messages: [] } },
          conversationOrder: ['chat'],
          activeConversationId: 'chat',
        },
      },
    }
    const projectId = 'project'
    const bytes = JSON.stringify({ version: 1, projectId, snapshot })
    await writeFile(join(states, 'unowned.json'), bytes)
    await writeFile(
      join(dir, 'project.json.bak'),
      JSON.stringify({ version: 1, projectId, createdAt: 1 }),
    )
    await writeFile(
      index,
      JSON.stringify({
        version: 99,
        workspaces: {},
        localWorkspaces: {
          [id]: {
            projectId,
            workspacePath: workspaceA,
            workspaceKey: workspaceA,
            ownerKey: null,
            updatedAt: 1,
            storage: 'project',
          },
        },
      }),
    )
    const service = new WorkspaceStateService()
    await service.loadState()
    expect((await service.getSnapshot(workspaceA, null)).sections.agentConversations).toMatchObject(
      { conversationOrder: ['chat'] },
    )
    await expect(service.clear(workspaceA, null)).rejects.toThrow('较新版本')
    expect(await readdir(states)).toEqual(['unowned.json'])
    expect(await readFile(join(states, 'unowned.json'), 'utf8')).toBe(bytes)
    expect((await readdir(dir)).sort()).toEqual(['project.json.bak', 'state'])
  })
  it('allows verified background inspection on a future index but still blocks creation', async () => {
    const initial = new WorkspaceStateService()
    await initial.loadState()
    await initial.getSnapshot(workspaceA, null)
    const id = (await initial.getLocalProjectId(workspaceA))!
    await initial.flush()
    const file = join(tempDir, 'workspace-state.json')
    const future = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), version: 99 })
    await writeFile(file, future)
    const service = new WorkspaceStateService()
    await service.loadState()
    const inspect = vi.fn(async (verify: () => Promise<void>) => {
      await verify()
      return 'preview'
    })
    await expect(
      service.withBackgroundWorkScope(workspaceA, id, true, null, inspect),
    ).resolves.toBe('preview')
    await expect(
      service.withBackgroundWorkScope(workspaceA, 'wrong', true, null, inspect),
    ).rejects.toThrow('登记已变化')
    expect(inspect).toHaveBeenCalledOnce()
    await expect(service.initializePersonalSpace()).rejects.toThrow('较新版本')
    await expect(stat(join(tempDir, 'CCLink Studio'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(file, 'utf8')).toBe(future)
  })
  it('preserves a future-version state file without downgrading or wiping data', async () => {
    const futureSnapshot = {
      version: 1,
      workspaceId: 'global',
      ownerKey: null,
      workspaceKey: null,
      workspacePath: null,
      updatedAt: 0,
      sections: { tabs: { activeTabId: 'future' } },
    }
    await writeFile(
      join(tempDir, 'workspace-state.json'),
      JSON.stringify({ version: 99, workspaces: { global: futureSnapshot } }),
      'utf-8',
    )

    const service = new WorkspaceStateService()
    await service.loadState()

    expect((await service.getSnapshot(null)).sections.tabs).toEqual({
      activeTabId: 'future',
    })
    await expect(service.setSection(null, 'tabs', { activeTabId: 'overwrite' })).rejects.toThrow(
      '较新版本',
    )
    expect((await service.getSnapshot(null)).sections.tabs).toEqual({ activeTabId: 'future' })

    const raw = await readFile(join(tempDir, 'workspace-state.json'), 'utf-8')
    const parsed = JSON.parse(raw) as { version?: number }
    expect(parsed.version).toBe(99)
  })

  it('passes a current-version file through migration unchanged', async () => {
    await writeFile(
      join(tempDir, 'workspace-state.json'),
      JSON.stringify({
        version: 1,
        workspaces: {
          global: {
            version: 1,
            workspaceId: 'global',
            ownerKey: null,
            workspaceKey: null,
            workspacePath: null,
            updatedAt: 0,
            sections: { layout: { activePanel: 'files' } },
          },
        },
      }),
      'utf-8',
    )

    const service = new WorkspaceStateService()
    await service.loadState()

    expect((await service.getSnapshot(null)).sections.layout).toEqual({
      activePanel: 'files',
    })
  })

  it('does not publish a legacy tab cleanup after rejected index replacement', async () => {
    const file = join(tempDir, 'workspace-state.json')
    const tabs = {
      tabs: [
        {
          id: 'old',
          type: 'browser',
          title: '恢复的页面',
          initialUrl: 'https://example.com',
          restore: {},
        },
      ],
      activeTabId: 'old',
    }
    const bytes = JSON.stringify({ version: 2, workspaces: { global: { sections: { tabs } } } })
    await writeFile(file, bytes)
    fault.rename = file
    const service = new WorkspaceStateService()
    await service.loadState()
    expect(fault.count).toBe(1)
    expect((await service.getSnapshot(null)).sections.tabs).toEqual(tabs)
    expect(await readFile(file, 'utf8')).toBe(bytes)
  })
  it('removes browser tabs created by the legacy global restore flow', async () => {
    await writeFile(
      join(tempDir, 'workspace-state.json'),
      JSON.stringify({
        version: 1,
        workspaces: {
          global: {
            version: 1,
            workspaceId: 'global',
            ownerKey: null,
            workspaceKey: null,
            workspacePath: null,
            updatedAt: 0,
            sections: {
              tabs: {
                tabs: [
                  {
                    id: 'legacy-browser',
                    type: 'browser',
                    title: '恢复的页面',
                    initialUrl: 'https://www.zhihu.com/signin',
                    restore: { viewMode: 'desktop', zoomMode: 'fit', manualZoom: 1 },
                  },
                  { id: 'editor', type: 'editor', title: 'README.md', icon: 'file' },
                ],
                activeTabId: 'legacy-browser',
              },
              browserTabs: {
                tabs: {
                  'legacy-browser': { url: 'https://www.zhihu.com/signin' },
                },
              },
            },
          },
        },
      }),
      'utf-8',
    )

    const service = new WorkspaceStateService()
    await service.loadState()

    expect((await service.getSnapshot(null)).sections.tabs).toEqual({
      tabs: [{ id: 'editor', type: 'editor', title: 'README.md', icon: 'file' }],
      activeTabId: 'editor',
    })
    expect((await service.getSnapshot(null)).sections.browserTabs).toEqual({ tabs: {} })
  })

  it('serializes concurrent section writes without losing sections', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const expectedConversations = {
      conversations: {
        'agent-a': { id: 'agent-a', createdAt: 1, messages: [] },
      },
      conversationOrder: ['agent-a'],
      activeConversationId: 'agent-a',
    }

    await Promise.all([
      service.setSection(workspaceA, 'tabs', { activeTabId: 'tab-a' }),
      service.setSection(workspaceA, 'browserTabs', {
        tabs: { browser: { url: 'https://example.com' } },
      }),
      service.setSection(workspaceA, 'editorDrafts', { files: { draft: { dirty: true } } }),
      service.setSection(workspaceA, 'agentConversations', expectedConversations),
    ])

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const sections = (await reloaded.getSnapshot(workspaceA)).sections

    expect(sections.tabs).toEqual({ activeTabId: 'tab-a' })
    expect(sections.browserTabs).toEqual({ tabs: { browser: { url: 'https://example.com' } } })
    expect(sections.editorDrafts).toEqual({ files: { draft: { dirty: true } } })
    expect(sections.agentConversations).toEqual(expectedConversations)
  })

  it('preserves legacy bookmarks when Browser Tab state is rewritten during migration', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const legacyBookmarks = [
      {
        id: 'legacy',
        url: 'https://legacy.example',
        title: 'Legacy',
        faviconUrl: null,
        createdAt: 1,
      },
    ]
    await service.setSection(workspaceA, 'browserTabs', {
      tabs: { old: { url: 'https://old.example' } },
      bookmarks: legacyBookmarks,
    })

    await service.setSection(workspaceA, 'browserTabs', {
      tabs: { current: { url: 'https://current.example' } },
    })

    expect((await service.getSnapshot(workspaceA)).sections.browserTabs).toEqual({
      tabs: { current: { url: 'https://current.example' } },
      bookmarks: legacyBookmarks,
    })
  })

  it('atomically removes the migrated legacy bookmark copy without losing concurrent tabs', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'browserTabs', {
      tabs: { old: { url: 'https://old.example' } },
      bookmarks: [{ id: 'legacy', url: 'https://legacy.example' }],
    })
    await service.setSection(workspaceA, 'browserBookmarks', {
      bookmarks: [{ id: 'legacy', url: 'https://legacy.example' }],
    })

    await Promise.all([
      service.clearLegacyBrowserBookmarks(workspaceA),
      service.setSection(workspaceA, 'browserTabs', {
        tabs: { current: { url: 'https://current.example' } },
      }),
    ])

    expect((await service.getSnapshot(workspaceA)).sections.browserTabs).toEqual({
      tabs: { current: { url: 'https://current.example' } },
    })
  })

  it('stores local project state under the project hidden directory', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await mkdir(join(workspaceA, '.git', 'info'), { recursive: true })

    await service.setSection(workspaceA, 'tabs', { activeTabId: 'project-tab' }, 'local:a')

    const ownerFile = `${createHash('sha256').update('local:a').digest('hex').slice(0, 16)}.json`
    const projectState = JSON.parse(
      await readFile(join(workspaceA, '.cclink-studio', 'state', ownerFile), 'utf-8'),
    ) as { snapshot: WorkspaceStateSnapshot }
    const centralState = JSON.parse(
      await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
    ) as { workspaces: Record<string, unknown> }
    const gitExclude = await readFile(join(workspaceA, '.git', 'info', 'exclude'), 'utf-8')

    expect(projectState.snapshot.sections.tabs).toEqual({ activeTabId: 'project-tab' })
    expect(centralState.workspaces[workspaceId(workspaceA, 'local:a')]).toBeUndefined()
    expect(gitExclude).toContain('/.cclink-studio/state/')
  })

  it('adds project-state exclusions for Git worktrees whose .git marker is a file', async () => {
    const commonGitDir = join(tempDir, 'git-common')
    const worktreeGitDir = join(commonGitDir, 'worktrees', 'workspace-a')
    await mkdir(join(commonGitDir, 'info'), { recursive: true })
    await mkdir(worktreeGitDir, { recursive: true })
    await writeFile(join(worktreeGitDir, 'commondir'), '../..\n', 'utf-8')
    await writeFile(join(workspaceA, '.git'), `gitdir: ${worktreeGitDir}\n`, 'utf-8')
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'tabs', { activeTabId: 'worktree-tab' }, 'local:a')

    const gitExclude = await readFile(join(commonGitDir, 'info', 'exclude'), 'utf-8')
    expect(gitExclude).toContain('/.cclink-studio/project.json')
    expect(gitExclude).toContain('/.cclink-studio/state/')
  })

  it('migrates a legacy central project snapshot into the project directory', async () => {
    const legacySnapshot: WorkspaceStateSnapshot = {
      version: 1,
      workspaceId: workspaceId(workspaceA),
      ownerKey: null,
      workspaceKey: workspaceA,
      workspacePath: workspaceA,
      updatedAt: 10,
      sections: { tabs: { activeTabId: 'legacy-tab' } },
    }
    await writeFile(
      join(tempDir, 'workspace-state.json'),
      JSON.stringify({
        version: 1,
        workspaces: { [legacySnapshot.workspaceId]: legacySnapshot },
      }),
      'utf-8',
    )
    const service = new WorkspaceStateService()
    await service.loadState()

    await expect(service.getSnapshot(workspaceA)).rejects.toThrow('缺少可靠绑定')
    await expect(service.setSection(workspaceA, 'tabs', {})).rejects.toThrow('缺少可靠绑定')
    const original = JSON.parse(await readFile(join(tempDir, 'workspace-state.json'), 'utf8'))
    expect(original.workspaces[legacySnapshot.workspaceId]).toEqual(legacySnapshot)
    const projectId = await service.getLocalProjectId(workspaceA)
    original.version = 2
    original.localWorkspaces = {
      [legacySnapshot.workspaceId]: {
        ownerKey: null,
        workspacePath: workspaceA,
        workspaceKey: workspaceA,
        storage: 'fallback',
        projectId,
        updatedAt: 10,
      },
    }
    await writeFile(join(tempDir, 'workspace-state.json'), JSON.stringify(original))
    const restart = new WorkspaceStateService()
    await restart.loadState()
    const migrated = await restart.getSnapshot(workspaceA)
    await restart.setSection(workspaceA, 'tabs', { activeTabId: 'new' })
    const backups = join(tempDir, 'workspace-recovery')
    const [copy] = await readdir(backups)
    const before = JSON.parse(await readFile(join(backups, copy!, 'snapshot.json'), 'utf8'))
    expect(before.snapshot).toEqual(legacySnapshot)
    expect((await restart.getSnapshot(workspaceA)).sections.tabs).toEqual({ activeTabId: 'new' })
    const projectState = JSON.parse(
      await readFile(join(workspaceA, '.cclink-studio', 'state', 'unowned.json'), 'utf-8'),
    ) as { snapshot: WorkspaceStateSnapshot }
    const centralState = JSON.parse(
      await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
    ) as { workspaces: Record<string, unknown> }

    expect(migrated.sections.tabs).toEqual({ activeTabId: 'legacy-tab' })
    expect(projectState.snapshot.sections.tabs).toEqual({ activeTabId: 'new' })
    expect(centralState.workspaces[legacySnapshot.workspaceId]).toBeUndefined()
  })

  it('preserves distinct message bytes under an identical index and refuses an incomplete backup before migration', async () => {
    const id = workspaceId(workspaceA)
    const file = join(tempDir, 'workspace-state.json')
    const bodies = join(tempDir, 'workspace-conversations', id)
    const backups = join(tempDir, 'workspace-recovery')
    const service = new WorkspaceStateService()
    await service.loadState()
    const projectId = await service.getLocalProjectId(workspaceA)
    const snapshot = {
      version: 1,
      workspaceId: id,
      ownerKey: null,
      workspaceKey: workspaceA,
      workspacePath: workspaceA,
      updatedAt: 1,
      sections: { tabs: { activeTabId: 'recover' } },
    }
    const entry = {
      ownerKey: null,
      workspacePath: workspaceA,
      workspaceKey: workspaceA,
      storage: 'fallback',
      projectId,
      updatedAt: 1,
    }
    const seed = async (text: string) => {
      await mkdir(bodies, { recursive: true })
      await writeFile(join(bodies, 'body.json'), text)
      await writeFile(
        file,
        JSON.stringify({
          version: 2,
          workspaces: { [id]: snapshot },
          localWorkspaces: { [id]: entry },
        }),
      )
      const restarted = new WorkspaceStateService()
      await restarted.loadState()
      return restarted
    }
    const first = await seed('first')
    await first.getSnapshot(workspaceA)
    await first.flush()
    const [copy] = await readdir(backups)
    const saved = join(backups, copy!, 'conversations', 'body.json')
    expect(await readFile(saved, 'utf8')).toBe('first')
    const second = await seed('other')
    await second.getSnapshot(workspaceA)
    await second.flush()
    expect(await readdir(backups)).toHaveLength(2)
    expect(await readFile(saved, 'utf8')).toBe('first')
    await rm(saved)
    const retry = await seed('first')
    await expect(retry.getSnapshot(workspaceA)).rejects.toThrow('副本不完整')
    expect(await readFile(join(bodies, 'body.json'), 'utf8')).toBe('first')
    expect(JSON.parse(await readFile(file, 'utf8')).workspaces[id]).toEqual(snapshot)
  })

  it('rejects writes and fallback adoption after replacing the directory at the same path', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await writeFile(join(workspaceA, '.cclink-studio'), 'blocked')
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'private' })
    await rename(workspaceA, join(tempDir, 'original'))
    await mkdir(workspaceA)
    await expect(service.assertWorkspaceOrigin(workspaceA)).rejects.toThrow('替换')
    await expect(service.setSection(workspaceA, 'tabs', {})).rejects.toThrow('替换')
    expect(await readdir(workspaceA)).toEqual([])
    const next = new WorkspaceStateService()
    await next.loadState()
    await expect(next.getSnapshot(workspaceA)).rejects.toThrow('缺少可靠绑定')
    expect(await readFile(join(tempDir, 'workspace-state.json'), 'utf8')).toContain('private')
  })

  it('does not downgrade an existing project to an unbound fallback on a transient read failure', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'before' })
    await service.flush()
    const manifest = join(workspaceA, '.cclink-studio', 'project.json')
    await rename(manifest, manifest + '.hold')
    await mkdir(manifest)
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    await expect(restarted.getSnapshot(workspaceA)).rejects.toThrow('暂不可读')
    await expect(restarted.setSection(workspaceA, 'tabs', {})).rejects.toThrow('暂不可读')
    await rm(manifest, { recursive: true })
    await rename(manifest + '.hold', manifest)
    expect((await restarted.getSnapshot(workspaceA)).sections.tabs).toEqual({
      activeTabId: 'before',
    })
  })

  it('checks copies even when the copied manifest is missing', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'private' })
    await cp(workspaceA, workspaceB, { recursive: true })
    await rm(join(workspaceB, '.cclink-studio', 'project.json'))
    expect((await service.getSnapshot(workspaceB)).sections).toEqual({})
    expect(await service.getLocalProjectId(workspaceB)).not.toBe(
      await service.getLocalProjectId(workspaceA),
    )
  })

  it('keeps project state when the project directory is moved', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'moved-tab' }, 'local:a')
    const movedPath = join(tempDir, 'workspace-moved')

    await rename(workspaceA, movedPath)
    const resolvedMovedPath = await realpath(movedPath)
    const restored = await service.getSnapshot(resolvedMovedPath, 'local:a')

    expect(restored.workspacePath).toBe(resolvedMovedPath)
    expect(restored.sections.tabs).toEqual({ activeTabId: 'moved-tab' })
    expect(service.listLocalWorkspaces('local:a').map((entry) => entry.workspacePath)).toEqual([
      resolvedMovedPath,
    ])
  })

  it('forks project identity when a project directory is copied', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'source-tab' }, 'local:a')
    await rm(workspaceB, { recursive: true, force: true })
    await cp(workspaceA, workspaceB, { recursive: true })
    workspaceB = await realpath(workspaceB)

    const copiedBeforeWrite = await service.getSnapshot(workspaceB, 'local:a')
    await service.setSection(workspaceB, 'tabs', { activeTabId: 'copy-tab' }, 'local:a')

    expect(copiedBeforeWrite.sections).toEqual({})
    expect((await service.getSnapshot(workspaceA, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'source-tab',
    })
    expect((await service.getSnapshot(workspaceB, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'copy-tab',
    })
  })

  it('recovers project identity from project state when the manifest is corrupted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'recoverable-tab' }, 'local:a')
    await writeFile(join(workspaceA, '.cclink-studio', 'project.json'), '{broken-manifest', 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()

    expect((await reloaded.getSnapshot(workspaceA, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'recoverable-tab',
    })
    const repairedManifest = JSON.parse(
      await readFile(join(workspaceA, '.cclink-studio', 'project.json'), 'utf-8'),
    ) as { projectId?: string }
    expect(repairedManifest.projectId).toBeTruthy()
  })

  it('rejects corrupted project state instead of treating it as an empty workspace', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'important-tab' }, 'local:a')
    const ownerFile = `${createHash('sha256').update('local:a').digest('hex').slice(0, 16)}.json`
    const statePath = join(workspaceA, '.cclink-studio', 'state', ownerFile)
    await writeFile(statePath, '{broken-state', 'utf-8')
    await rm(`${statePath}.bak`, { force: true })

    await expect(service.getSnapshot(workspaceA, 'local:a')).rejects.toThrow(
      '项目状态及备份均不可读取',
    )

    const trace = JSON.parse(
      await readFile(join(tempDir, 'workspace-recovery-diagnostics.json'), 'utf-8'),
    ) as { entries: Array<{ outcome?: string; primaryStatus?: string; backupStatus?: string }> }
    expect(trace.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          outcome: 'project-primary-and-backup-unreadable',
          primaryStatus: 'invalid',
          backupStatus: 'missing',
        }),
        expect.objectContaining({ outcome: 'local-snapshot-read-failed' }),
      ]),
    )
  })

  it('keeps a valid project backup when the primary state file is corrupted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'first-tab' }, 'local:a')
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'second-tab' }, 'local:a')
    const ownerFile = `${createHash('sha256').update('local:a').digest('hex').slice(0, 16)}.json`
    const statePath = join(workspaceA, '.cclink-studio', 'state', ownerFile)
    await writeFile(statePath, '{broken-state', 'utf-8')

    expect((await service.getSnapshot(workspaceA, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'first-tab',
    })
    await service.setSection(workspaceA, 'layout', { sidebarVisible: false }, 'local:a')

    const backup = JSON.parse(await readFile(`${statePath}.bak`, 'utf-8')) as {
      snapshot: WorkspaceStateSnapshot
    }
    expect(backup.snapshot.sections.tabs).toEqual({ activeTabId: 'first-tab' })
  })

  it.each(['local', 'global'])(
    'never acknowledges an identical draft after a failed %s fallback write',
    async (kind) => {
      const key = kind === 'local' ? workspaceA : null
      if (key) await writeFile(join(workspaceA, '.cclink-studio'), 'blocked')
      const service = new WorkspaceStateService()
      await service.loadState()
      const save = (currentContent: string) =>
        service.setSection(
          key,
          'editorDrafts',
          { files: { draft: { dirty: true, currentContent } } },
          'local:a',
        )
      await save('before')
      const blocked = join(tempDir, 'workspace-state.json.' + process.pid + '.tmp')
      await mkdir(blocked)
      await expect(save('after')).rejects.toThrow()
      await expect(save('after')).rejects.toThrow()
      await rm(blocked, { recursive: true })
      await save('after')
      const reopened = new WorkspaceStateService()
      await reopened.loadState()
      expect((await reopened.getSnapshot(key, 'local:a')).sections.editorDrafts).toMatchObject({
        files: { draft: { currentContent: 'after' } },
      })
    },
  )

  it('uses the central fallback only when project metadata cannot be written', async () => {
    await writeFile(join(workspaceA, '.cclink-studio'), 'blocked', 'utf-8')
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(workspaceA, 'tabs', { activeTabId: 'fallback-tab' }, 'local:a')

    const centralState = JSON.parse(
      await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
    ) as { workspaces: Record<string, WorkspaceStateSnapshot> }
    const summary = service
      .listLocalWorkspaces('local:a')
      .find((entry) => entry.workspacePath === workspaceA)

    expect(centralState.workspaces[workspaceId(workspaceA, 'local:a')].sections.tabs).toEqual({
      activeTabId: 'fallback-tab',
    })
    expect(summary?.storage).toBe('fallback')
  })

  it('still shows fallback conversations while the project identity cannot be read', async () => {
    await writeFile(join(workspaceA, '.cclink-studio'), 'blocked', 'utf-8')
    const service = new WorkspaceStateService()
    await service.loadState()
    const conversation = { id: 'c1', messages: [{ id: 'm1', rawText: '保留' }] }
    await service.setSection(
      workspaceA,
      'agentConversations',
      { conversations: { c1: conversation }, conversationOrder: ['c1'] },
      'local:a',
    )
    // The same conversation, saved earlier while the project identity was still readable.
    const directory = join(tempDir, 'workspace-conversations', workspaceId(workspaceA, 'local:a'))
    await writeConversationBody(directory, 'c1', 'earlier-project-id', conversation)

    const section = (await service.getSnapshot(workspaceA, 'local:a')).sections
      .agentConversations as { conversations: Record<string, unknown> }

    expect(section.conversations.c1).toEqual(conversation)
  })

  it('falls back to the backup file when the primary state file is corrupted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'layout', { activePanel: 'files' })
    await service.setSection(null, 'tabs', { activeTabId: 'browser' })
    await writeFile(join(tempDir, 'workspace-state.json'), '{broken-json', 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const trace = JSON.parse(
      await readFile(join(tempDir, 'workspace-recovery-diagnostics.json'), 'utf8'),
    )
    expect(trace.entries.at(-1)).toMatchObject({
      event: 'state-index-recovered',
      outcome: 'backup',
    })

    expect((await reloaded.getSnapshot(null)).sections.layout).toEqual({
      activePanel: 'files',
    })
  })

  it('does not overwrite global state when both the primary file and backup are corrupted', async () => {
    await writeFile(join(tempDir, 'workspace-state.json'), '{broken-primary', 'utf-8')
    await writeFile(join(tempDir, 'workspace-state.json.bak'), '{broken-backup', 'utf-8')
    const service = new WorkspaceStateService()

    await service.loadState()

    await expect(service.getSnapshot(null)).rejects.toThrow('工作台状态索引及备份均不可读取')
    await expect(service.setSection(null, 'layout', { activePanel: 'files' })).rejects.toThrow(
      '工作台状态索引及备份均不可读取',
    )
    expect(await readFile(join(tempDir, 'workspace-state.json'), 'utf-8')).toBe('{broken-primary')
  })

  it('still restores project-local state when the central index is corrupted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'local-project' }, 'local:a')
    await writeFile(join(tempDir, 'workspace-state.json'), '{broken-primary', 'utf-8')
    await writeFile(join(tempDir, 'workspace-state.json.bak'), '{broken-backup', 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()

    expect((await reloaded.getSnapshot(workspaceA, 'local:a')).sections.tabs).toEqual({
      activeTabId: 'local-project',
    })
  })

  it('reports workspace state diagnostics', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'tab-a' })

    // The Documents copy is written in the background.
    await vi.waitFor(() =>
      expect(service.getDiagnostics().recoveryTrace?.documentStatus).toBe('ok'),
    )
    const diagnostics = service.getDiagnostics()

    expect(diagnostics.userDataPath).toBe(tempDir)
    expect(diagnostics.stateFilePath).toBe(join(tempDir, 'workspace-state.json'))
    expect(diagnostics.backupFilePath).toBe(join(tempDir, 'workspace-state.json.bak'))
    expect(diagnostics.workspaceCount).toBe(1)
    expect(diagnostics.fileVersion).toBe(2)
    expect(diagnostics.recoveryTrace?.filePath).toBe(
      join(tempDir, 'workspace-recovery-diagnostics.json'),
    )
    expect(diagnostics.recoveryTrace?.documentFilePath).toBe(
      join(tempDir, 'Documents', 'CCLink Studio', 'Diagnostics', 'conversation-recovery-log.md'),
    )
  })

  it('compare-clears a migrated global selection on disk and keeps its process transcript', async () => {
    const owner = 'local:test'
    const id = 'owner-2c1e7f4a-1111-4222-8333-444455556666-chat'
    const prior = {
      conversations: { [id]: { messages: [{ id: 'm1', rawText: '过程记录' }] } },
      conversationOrder: [id],
      activeConversationId: id,
    }
    const service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(null, 'agentConversations', prior, owner)
    await service.setSection(null, 'agentConversations', null, owner, {
      clearActiveConversationId: 'other',
    })
    expect((await service.getSnapshot(null, owner)).sections.agentConversations).toEqual(prior)
    await service.setSection(null, 'agentConversations', null, owner, {
      clearActiveConversationId: id,
    })
    await service.setSection(
      null,
      'agentConversations',
      { conversations: {}, conversationOrder: [], activeConversationId: null },
      owner,
    )
    const restart = new WorkspaceStateService()
    await restart.loadState()
    expect((await restart.getSnapshot(null, owner)).sections.agentConversations).toEqual({
      ...prior,
      activeConversationId: null,
    })
  })

  it('protects persisted conversation history from smaller snapshots and records the regression', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:private-owner'
    const first = {
      activeConversationId: 'private-conversation',
      conversationOrder: ['private-conversation'],
      conversations: {
        'private-conversation': {
          title: 'private title',
          sessionId: 'private-session',
          messages: [
            { id: 'user-1', role: 'user', rawText: 'private prompt' },
            { id: 'assistant-1', role: 'assistant', rawText: 'private answer' },
          ],
        },
      },
    }
    const smaller = {
      ...first,
      conversations: {
        'private-conversation': {
          ...first.conversations['private-conversation'],
          messages: [{ id: 'user-1', role: 'user', rawText: 'short' }],
        },
      },
    }

    await service.setSection(workspaceA, 'agentConversations', first, ownerKey)
    await service.setSection(workspaceA, 'agentConversations', smaller, ownerKey)
    await service.flush()

    const protectedSnapshot = await service.getSnapshot(workspaceA, ownerKey)
    const protectedConversation = (protectedSnapshot.sections.agentConversations as typeof first)
      .conversations['private-conversation']
    expect(protectedConversation.messages).toEqual(
      first.conversations['private-conversation'].messages,
    )

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const trace = reloaded.getDiagnostics().recoveryTrace
    expect(trace?.entries.some((entry) => entry.event === 'conversation-write-regression')).toBe(
      true,
    )
    const serialized = JSON.stringify(trace)
    expect(serialized).not.toContain(workspaceA)
    expect(serialized).not.toContain(ownerKey)
    expect(serialized).not.toContain('private prompt')
    expect(serialized).not.toContain('private-session')

    await vi.waitFor(() =>
      expect(reloaded.getDiagnostics().recoveryTrace?.documentStatus).toBe('ok'),
    )
    const document = await readFile(
      join(tempDir, 'Documents', 'CCLink Studio', 'Diagnostics', 'conversation-recovery-log.md'),
      'utf-8',
    )
    expect(document).toContain('# CCLink Studio 会话恢复日志')
    expect(document).toContain('conversation-write-regression/protected-smaller-snapshot')
    expect(document).not.toContain(workspaceA)
    expect(document).not.toContain(ownerKey)
    expect(document).not.toContain('private prompt')
    expect(document).not.toContain('private-session')
  })

  it('accepts a v2 snapshot that only removes derivable rawText without restoring the redundancy', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:projection-owner'
    const content = [
      { type: 'thinking', thinking: '先分析' },
      { type: 'text', text: '再回答' },
    ]
    const initial = {
      activeConversationId: 'conversation',
      conversationOrder: ['conversation'],
      conversations: {
        conversation: {
          id: 'conversation',
          createdAt: 1,
          messages: [
            {
              id: 'assistant-1',
              role: 'assistant',
              content,
              rawText: '先分析再回答',
              timestamp: 1,
            },
          ],
        },
      },
    }
    const projected = {
      ...initial,
      schemaVersion: 2,
      conversations: {
        conversation: {
          ...initial.conversations.conversation,
          messages: [
            {
              id: 'assistant-1',
              role: 'assistant',
              content,
              timestamp: 1,
            },
          ],
        },
      },
    }

    await service.setSection(workspaceA, 'agentConversations', initial, ownerKey)
    await service.setSection(workspaceA, 'agentConversations', projected, ownerKey)

    const restored = (await service.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as typeof projected
    expect(restored.schemaVersion).toBe(2)
    expect(restored.conversations.conversation.messages[0]).not.toHaveProperty('rawText')
  })

  it('keeps new text when a large legacy reply loses only its redundant rawText', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const text = '文🙂'.repeat(700_000)
    const save = (legacy: boolean, suffix: string, rawText?: string) =>
      service.setSection(workspaceA, 'agentConversations', {
        schemaVersion: legacy ? 1 : 2,
        conversationOrder: ['c'],
        conversations: {
          c: {
            id: 'c',
            messages: [
              {
                id: 'reply',
                role: 'assistant',
                content: [
                  { type: 'thinking', thinking: 'think' },
                  { type: 'text', text: text + suffix },
                ],
                ...(rawText === undefined ? {} : { rawText }),
              },
            ],
          },
        },
      })
    await save(true, '', 'think' + text)
    await save(false, 'end')
    await save(false, '')
    const section = (await service.getSnapshot(workspaceA)).sections.agentConversations as {
      conversations: { c: { messages: { content: { text: string }[] }[] } }
    }
    const reply = section.conversations.c.messages[0]!
    expect(reply.content[1]!.text.endsWith('end')).toBe(true)
    expect(reply).not.toHaveProperty('rawText')
  })

  it('allows only the explicitly targeted conversation history to be cleared or deleted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:owner'
    const initial = {
      activeConversationId: 'a',
      conversationOrder: ['a', 'b'],
      conversations: {
        a: { id: 'a', createdAt: 1, messages: [{ id: 'a-1', rawText: 'keep-a' }] },
        b: { id: 'b', createdAt: 2, messages: [{ id: 'b-1', rawText: 'keep-b' }] },
      },
    }
    await service.setSection(workspaceA, 'agentConversations', initial, ownerKey)

    const cleared = {
      ...initial,
      conversations: {
        ...initial.conversations,
        a: { ...initial.conversations.a, messages: [{ id: 'welcome', rawText: 'welcome' }] },
      },
    }
    await service.setSection(workspaceA, 'agentConversations', cleared, ownerKey, {
      conversationHistoryMutation: { type: 'clear-messages', conversationId: 'a' },
    })
    let restored = (await service.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as typeof cleared
    expect(restored.conversations.a.messages).toEqual(cleared.conversations.a.messages)
    expect(restored.conversations.b.messages).toEqual(initial.conversations.b.messages)

    const deleted = {
      activeConversationId: 'a',
      conversationOrder: ['a'],
      conversations: { a: cleared.conversations.a },
    }
    await service.setSection(workspaceA, 'agentConversations', deleted, ownerKey, {
      conversationHistoryMutation: { type: 'delete-conversation', conversationId: 'b' },
    })
    restored = (await service.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as typeof cleared
    expect(restored.conversations.b).toBeUndefined()
  })

  it('does not rotate a project backup when a section write has no content change', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:a'
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'first' }, ownerKey)
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'second' }, ownerKey)
    const ownerFile = `${createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)}.json`
    const statePath = join(workspaceA, '.cclink-studio', 'state', ownerFile)
    const backupBefore = await readFile(`${statePath}.bak`, 'utf-8')

    const before = await service.getSnapshot(workspaceA, ownerKey)
    const after = await service.setSection(workspaceA, 'tabs', { activeTabId: 'second' }, ownerKey)

    expect(after.updatedAt).toBe(before.updatedAt)
    expect(await readFile(`${statePath}.bak`, 'utf-8')).toBe(backupBefore)
  })

  it('keeps workspace recovery working when the fixed diagnostic document is unavailable', async () => {
    mockPaths.documentsDir = join(tempDir, 'blocked-documents')
    await writeFile(mockPaths.documentsDir, 'not-a-directory', 'utf-8')
    const service = new WorkspaceStateService()

    await expect(service.loadState()).resolves.toBeUndefined()
    await expect(service.setSection(workspaceA, 'tabs', { activeTabId: 'safe' })).resolves.toEqual(
      expect.objectContaining({ sections: { tabs: { activeTabId: 'safe' } } }),
    )

    await vi.waitFor(() =>
      expect(service.getDiagnostics().recoveryTrace?.documentStatus).toBe('unavailable'),
    )
    expect(await readFile(join(tempDir, 'workspace-recovery-diagnostics.json'), 'utf-8')).toContain(
      'state-index-reset',
    )
  })

  it('persists >32 MiB of conversations across batches and reassembles them after restart', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:large-batches'
    const ids = ['conv-1', 'conv-2', 'conv-3', 'conv-4', 'conv-5']
    const sevenPointFiveMiB = 'x'.repeat(7.5 * 1024 * 1024)

    for (const [index, id] of ids.entries()) {
      await service.setSection(
        workspaceA,
        'agentConversations',
        {
          schemaVersion: 2,
          conversations: {
            [id]: {
              id,
              createdAt: index + 1,
              updatedAt: index + 10,
              messages: [
                {
                  id: `${id}-m1`,
                  role: 'user',
                  content: [{ type: 'text', text: `${id}:${sevenPointFiveMiB}` }],
                  timestamp: index + 1,
                },
              ],
            },
          },
          conversationOrder: ids,
          // Early batches request conv-5 before conv-5's body batch is written.
          activeConversationId: 'conv-5',
        },
        ownerKey,
      )
    }

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const indexFile = JSON.parse(
      await readFile(join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.json`), 'utf-8'),
    ) as { snapshot: WorkspaceStateSnapshot }
    expect(indexFile.snapshot.sections.agentConversations).toEqual({
      schemaVersion: 2,
      storage: 'split',
      conversations: {},
      conversationOrder: ids,
      activeConversationId: 'conv-5',
    })

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      schemaVersion?: number
      storage?: unknown
      conversations: Record<string, { messages: Array<{ content: Array<{ text: string }> }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }

    expect(restored).not.toHaveProperty('storage')
    expect(restored.schemaVersion).toBe(2)
    expect(restored.conversationOrder).toEqual(ids)
    expect(restored.activeConversationId).toBe('conv-5')
    let totalChars = 0
    for (const id of ids) {
      const text = restored.conversations[id].messages[0].content[0].text
      expect(text.startsWith(`${id}:`)).toBe(true)
      totalChars += text.length
    }
    expect(totalChars).toBeGreaterThan(36 * 1024 * 1024)
  })

  it('patches a large multibyte tail without touching the previous body or its backup', async () => {
    const dir = join(workspaceA, 'history')
    const first = {
      id: 'x',
      messages: [
        { id: 'a', text: '历史😀'.repeat(280000) },
        { id: 'tail', text: '原文'.repeat(5000) },
      ],
    }
    const second = { ...first, messages: [first.messages[0], { id: 'tail', text: '修订😀' }] }
    await writeConversationBody(dir, 'x', null, first)
    await writeConversationBody(dir, 'x', null, second)
    const file = conversationBodyStore.conversationFilePath(dir, 'x')
    expect(JSON.parse(await readFile(file, 'utf8')).conversation).toEqual(second)
    expect(JSON.parse(await readFile(file + '.bak', 'utf8')).conversation).toEqual(first)
    await writeFile(file, '{broken')
    expect(await conversationBodyStore.readConversationBody(dir, 'x', null)).toMatchObject({
      source: 'backup',
      conversation: first,
    })
    await writeConversationBody(dir, 'x', null, second)
    expect(JSON.parse(await readFile(file, 'utf8')).conversation).toEqual(second)
    expect(JSON.parse(await readFile(file + '.bak', 'utf8')).conversation).toEqual(first)
    expect((await readdir(dir)).some((f) => f.endsWith('.tmp'))).toBe(false)
  })

  it('reuses only unchanged files for the same owner and never loads bodies for workbench projections', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const save = (owner: string, text: string) =>
      service.setSection(
        workspaceA,
        'agentConversations',
        {
          conversations: {
            a: { id: 'a', messages: [{ id: 'one', rawText: text }] },
            b: { id: 'b', messages: [{ id: 'two', rawText: 'history' }] },
          },
          conversationOrder: ['a', 'b'],
          activeConversationId: 'b',
        },
        owner,
      )
    await save('one', 'original')
    vi.mocked(conversationBodyStore.readAllConversations).mockClear()
    await service.getWorkbenchSnapshot(workspaceA, 'one')
    expect(conversationBodyStore.readAllConversations).not.toHaveBeenCalled()
    const first = await service.getSnapshot(workspaceA, 'one', [])
    expect(
      conversationBodyStore.assembledCharacterCount(
        first.sections.agentConversations as { conversations: Record<string, unknown> },
      ),
    ).toBe(JSON.stringify(first.sections.agentConversations).length)
    const versions = first.conversationFiles!.versions
    expect(versions).toHaveLength(2)
    await save('one', 'updated history')
    const partial = await service.getSnapshot(workspaceA, 'one', versions)
    expect(partial.conversationFiles?.reused).toEqual(['b'])
    expect(partial.sections.agentConversations).toMatchObject({
      conversations: { a: { messages: [{ rawText: 'updated history' }] }, b: { id: 'b' } },
      conversationOrder: ['a', 'b'],
      activeConversationId: 'b',
    })
    await save('two', 'different owner')
    const other = await service.getSnapshot(workspaceA, 'two', versions)
    expect(other.conversationFiles?.reused).toEqual([])
    expect(other.sections.agentConversations).toMatchObject({
      conversations: { a: { messages: [{ rawText: 'different owner' }] } },
    })
    const cold = await service.getSnapshot(workspaceA, 'one')
    expect(cold.sections.agentConversations).toMatchObject({
      conversations: { b: { messages: [{ rawText: 'history' }] } },
    })
  })

  it('reuses an unchanged default chat that its migrated copy replaced in the index', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const save = (id: string) =>
      service.setSection(workspaceA, 'agentConversations', {
        conversations: { [id]: { id, messages: [{ id: 'one', rawText: 'history' }] } },
        conversationOrder: [id],
        activeConversationId: id,
      })
    await save('agent-default')
    await save('agent-default-abc123')
    const first = await service.getSnapshot(workspaceA, null, [])
    const versions = first.conversationFiles!.versions
    const next = await service.getSnapshot(workspaceA, null, versions)
    expect(next.conversationFiles?.reused.sort()).toEqual(['agent-default', 'agent-default-abc123'])
  })

  it('reuses unmodified historical shards across restarts and protects longer history', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const id = 'owner-desk-one'
    const body = (sessionId: string, texts: string[]) => ({
      id,
      sessionId,
      updatedAt: 5,
      messages: texts.map((rawText, i) => ({ id: 'm' + i, rawText })),
    })
    const save = (conversation: unknown) =>
      service.setSection(workspaceA, 'agentConversations', {
        conversations: { [id]: conversation },
        conversationOrder: [id],
        activeConversationId: null,
      })
    const saved = await save(body('live', ['one', 'two']))
    const versions = saved.conversationFiles!.versions
    expect(versions).toHaveLength(1)
    const reused = await service.getSnapshot(workspaceA, null, versions)
    expect(reused.conversationFiles).toEqual({ versions, reused: [id] })
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    const cold = await restarted.getSnapshot(workspaceA, null, versions)
    expect(cold.conversationFiles?.reused).toEqual([id])
    // Protected history differs from the submitted copy and must be read back.
    const shorter = await save(body('live', ['one']))
    expect(shorter.conversationFiles?.versions).toEqual([])
  })

  it('merges message deltas in order, rejects missing bases and restores complete history after restart', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const save = (body: unknown) =>
      service.setSection(
        workspaceA,
        'agentConversations',
        {
          conversations: { a: body },
          conversationOrder: ['a'],
          activeConversationId: 'a',
        },
        'owner',
      )
    const delta = {
      id: 'a',
      messageOrder: ['old', 'new', 'last'],
      messageDelta: true,
      messages: [{ id: 'new', rawText: 'new' }],
    }
    await expect(save(delta)).rejects.toThrow('完整会话')
    await save({ id: 'a', messages: [{ id: 'old', rawText: 'old' }] })
    await expect(save(delta)).rejects.toThrow('完整会话')
    await save({
      id: 'a',
      messages: [
        { id: 'old', rawText: 'old' },
        { id: 'last', rawText: 'last' },
      ],
    })
    await save(delta)
    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    const section = (await restarted.getSnapshot(workspaceA, 'owner')).sections.agentConversations
    expect(section).toMatchObject({
      conversations: {
        a: { messages: [{ rawText: 'old' }, { rawText: 'new' }, { rawText: 'last' }] },
      },
    })
    expect(section).not.toHaveProperty('conversations.a.messageDelta')
    expect(section).not.toHaveProperty('conversations.a.messageOrder')
  })

  it('updates only conversations in a partial payload without deleting or reading others', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:partial'

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          a: { id: 'a', createdAt: 200, messages: [{ id: 'a1', rawText: 'alpha' }] },
          b: { id: 'b', createdAt: 100, messages: [{ id: 'b1', rawText: 'beta' }] },
          c: { id: 'c', createdAt: 300, messages: [{ id: 'c1', rawText: 'gamma' }] },
        },
        conversationOrder: ['a', 'b', 'c'],
        activeConversationId: 'a',
      },
      ownerKey,
    )

    vi.mocked(conversationBodyStore.readConversationBody).mockClear()
    vi.mocked(conversationBodyStore.readAllConversations).mockClear()
    vi.mocked(conversationBodyStore.writeConversationBody).mockClear()

    const partialResult = await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          c: {
            id: 'c',
            createdAt: 300,
            messages: [
              { id: 'c1', rawText: 'gamma' },
              { id: 'c2', rawText: 'gamma-2' },
            ],
          },
        },
        conversationOrder: ['c'],
        activeConversationId: 'a',
      },
      ownerKey,
    )
    expect(conversationBodyStore.readAllConversations).not.toHaveBeenCalled()
    expect(
      vi.mocked(conversationBodyStore.readConversationBody).mock.calls.map((call) => call[1]),
    ).toEqual(['c'])
    expect(
      vi.mocked(conversationBodyStore.writeConversationBody).mock.calls.map((call) => call[1]),
    ).toEqual(['c'])

    const partialSection = partialResult.sections.agentConversations as {
      conversations: Record<string, unknown>
    }
    expect(Object.keys(partialSection.conversations)).toEqual(['c'])

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ id: string }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }

    // Payload order ['c'] first, then unlisted disk files by createdAt (b=100, a=200).
    expect(restored.conversationOrder).toEqual(['c', 'b', 'a'])
    expect(restored.activeConversationId).toBe('a')
    expect(restored.conversations.a.messages.map((m) => m.id)).toEqual(['a1'])
    expect(restored.conversations.b.messages.map((m) => m.id)).toEqual(['b1'])
    expect(restored.conversations.c.messages.map((m) => m.id)).toEqual(['c1', 'c2'])
  })

  it('orders multi-batch messages by messageOrder with identical timestamps', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:msg-order'
    const convId = 'conv-ordered'
    const sameTs = 1_700_000_000_000
    const fullOrder = ['m1', 'm2', 'm3', 'm4']

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          [convId]: {
            id: convId,
            createdAt: 1,
            messages: [
              { id: 'm3', rawText: 'third', timestamp: sameTs },
              { id: 'm1', rawText: 'first', timestamp: sameTs },
              { id: 'm-early', rawText: 'early-unlisted', timestamp: sameTs - 10 },
              { id: 'm-notime', rawText: 'no-timestamp-unlisted' },
            ],
            messageOrder: fullOrder,
          },
        },
        conversationOrder: [convId],
        activeConversationId: convId,
      },
      ownerKey,
    )

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          [convId]: {
            id: convId,
            createdAt: 1,
            messages: [
              { id: 'm4', rawText: 'fourth', timestamp: sameTs },
              { id: 'm2', rawText: 'second', timestamp: sameTs },
            ],
            messageOrder: fullOrder,
          },
        },
        conversationOrder: [convId],
        activeConversationId: convId,
      },
      ownerKey,
    )

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const bodyFilePath = conversationBodyStore.conversationFilePath(
      join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.conversations`),
      convId,
    )
    const rawStoredBody = JSON.parse(await readFile(bodyFilePath, 'utf-8')) as {
      conversation: Record<string, unknown>
    }
    expect(rawStoredBody.conversation).not.toHaveProperty('messageOrder')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    let restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ id: string }> }>
    }
    expect(restored.conversations[convId].messages.map((m) => m.id)).toEqual([
      'm-early',
      'm1',
      'm2',
      'm3',
      'm4',
      'm-notime',
    ])

    // Multi-batch clear-messages: batch 1 clears old history, batch 2 merges normally.
    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          [convId]: {
            id: convId,
            createdAt: 1,
            messages: [{ id: 'n2', rawText: 'new-second', timestamp: sameTs }],
            messageOrder: ['n1', 'n2'],
          },
        },
        conversationOrder: [convId],
        activeConversationId: convId,
      },
      ownerKey,
      { conversationHistoryMutation: { type: 'clear-messages', conversationId: convId } },
    )
    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          [convId]: {
            id: convId,
            createdAt: 1,
            messages: [{ id: 'n1', rawText: 'new-first', timestamp: sameTs }],
            messageOrder: ['n1', 'n2'],
          },
        },
        conversationOrder: [convId],
        activeConversationId: convId,
      },
      ownerKey,
    )

    restored = (await service.getSnapshot(workspaceA, ownerKey)).sections.agentConversations as {
      conversations: Record<string, { messages: Array<{ id: string }> }>
    }
    expect(restored.conversations[convId].messages.map((m) => m.id)).toEqual(['n1', 'n2'])
  })

  it('recovers a corrupted conversation body file from its .bak backup', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:backup-recover'

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          c1: { id: 'c1', createdAt: 1, messages: [{ id: 'm1', rawText: 'v1' }] },
          c2: { id: 'c2', createdAt: 2, messages: [{ id: 'm2', rawText: 'ok-2' }] },
        },
        conversationOrder: ['c1', 'c2'],
        activeConversationId: 'c1',
      },
      ownerKey,
    )
    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          c1: {
            id: 'c1',
            createdAt: 1,
            messages: [
              { id: 'm1', rawText: 'v1' },
              { id: 'm1-b', rawText: 'v2' },
            ],
          },
        },
        conversationOrder: ['c1', 'c2'],
        activeConversationId: 'c1',
      },
      ownerKey,
    )

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const c1Path = conversationBodyStore.conversationFilePath(
      join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.conversations`),
      'c1',
    )
    await writeFile(c1Path, '{corrupted-primary', 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ rawText: string }> }>
    }
    expect(restored.conversations.c1.messages.map((m) => m.rawText)).toEqual(['v1'])
    expect(restored.conversations.c2.messages.map((m) => m.rawText)).toEqual(['ok-2'])
  })

  it('reports a broken indexed video history on real cold and incremental reads until repaired', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:bound-video'
    const id = 'video-' + 'a'.repeat(64)
    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          [id]: { id, createdAt: 1, messages: [{ id: 'one', rawText: 'original' }] },
        },
        conversationOrder: [id],
        activeConversationId: id,
      },
      ownerKey,
    )
    const stem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const path = conversationBodyStore.conversationFilePath(
      join(workspaceA, '.cclink-studio', 'state', stem + '.conversations'),
      id,
    )
    const good = await readFile(path)
    await writeFile(path, '{broken')
    await writeFile(path + '.bak', '{broken backup')
    const reopened = new WorkspaceStateService()
    await reopened.loadState()
    for (const known of [undefined, []]) {
      const snapshot = await reopened.getSnapshot(workspaceA, ownerKey, known)
      expect(snapshot.sections.agentConversations).toMatchObject({
        conversationOrder: [],
        conversations: {},
        unavailableConversationIds: [id],
      })
    }
    await reopened.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: { ordinary: { id: 'ordinary', messages: [], input: '新草稿' } },
        conversationOrder: ['ordinary'],
        activeConversationId: 'ordinary',
      },
      ownerKey,
    )
    const second = new WorkspaceStateService()
    await second.loadState()
    const afterSave = await second.getSnapshot(workspaceA, ownerKey)
    expect(afterSave.sections.agentConversations).toMatchObject({
      unavailableConversationIds: [id],
      conversationOrder: ['ordinary'],
      conversations: { ordinary: { input: '新草稿' } },
    })
    expect(await readFile(path, 'utf8')).toBe('{broken')
    await writeFile(path + '.bak', good)
    const repaired = (await second.getSnapshot(workspaceA, ownerKey)).sections.agentConversations
    expect(repaired).not.toHaveProperty('unavailableConversationIds')
    expect(repaired).toMatchObject({
      conversationOrder: ['ordinary', id],
      conversations: { [id]: { messages: [{ rawText: 'original' }] } },
    })
    await writeFile(path, '{broken')
    await writeFile(path + '.bak', '{broken backup')
    await second.setSection(
      workspaceA,
      'agentConversations',
      { conversationOrder: ['ordinary'] },
      ownerKey,
      {
        conversationHistoryMutation: { type: 'delete-conversation', conversationId: id },
      },
    )
    const deleted = await second.getSnapshot(workspaceA, ownerKey)
    expect(deleted.sections.agentConversations).not.toHaveProperty('unavailableConversationIds')
    expect(deleted.sections.agentConversations).toMatchObject({ conversationOrder: ['ordinary'] })
  })

  it('isolates a conversation when both primary and .bak files are corrupted', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:double-corrupt'

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          broken: { id: 'broken', createdAt: 1, messages: [{ id: 'b1', rawText: 'lost' }] },
          healthy: { id: 'healthy', createdAt: 2, messages: [{ id: 'h1', rawText: 'kept' }] },
        },
        conversationOrder: ['broken', 'healthy'],
        activeConversationId: 'broken',
      },
      ownerKey,
    )

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const brokenPath = conversationBodyStore.conversationFilePath(
      join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.conversations`),
      'broken',
    )
    await writeFile(brokenPath, '{corrupted-primary', 'utf-8')
    await writeFile(`${brokenPath}.bak`, '{corrupted-backup', 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ rawText: string }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }

    expect(Object.keys(restored.conversations)).toEqual(['healthy'])
    expect(restored.conversationOrder).toEqual(['healthy'])
    expect(restored.activeConversationId).toBe('healthy')
    expect(restored.conversations.healthy.messages[0].rawText).toBe('kept')
  })

  it('migrates legacy project conversations with re-entrancy and read-only fallback', async () => {
    const ownerKey = 'local:migrate'
    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const projectId = 'proj-legacy-1'
    const stateDir = join(workspaceA, '.cclink-studio', 'state')
    const convDir = join(stateDir, `${ownerStem}.conversations`)
    await mkdir(stateDir, { recursive: true })
    await writeFile(
      join(workspaceA, '.cclink-studio', 'project.json'),
      JSON.stringify({ version: 1, projectId, createdAt: 1 }),
      'utf-8',
    )

    // Simulate a previous interrupted migration that already wrote conv-1 with a newer message.
    await conversationBodyStore.writeConversationBody(convDir, 'conv-1', projectId, {
      id: 'conv-1',
      createdAt: 1,
      updatedAt: 20,
      messages: [
        { id: 'm1', rawText: 'from-legacy', timestamp: 1 },
        { id: 'm2', rawText: 'from-partial-run', timestamp: 2 },
      ],
    })

    const legacyProjectPayload = JSON.stringify(
      {
        version: 1,
        projectId,
        snapshot: {
          version: 1,
          workspaceId: workspaceId(workspaceA, ownerKey),
          ownerKey,
          workspaceKey: workspaceA,
          workspacePath: workspaceA,
          updatedAt: 10,
          sections: {
            tabs: { activeTabId: 't1' },
            agentConversations: {
              conversations: {
                'conv-1': {
                  id: 'conv-1',
                  createdAt: 1,
                  updatedAt: 10,
                  messages: [{ id: 'm1', rawText: 'from-legacy', timestamp: 1 }],
                },
                'conv-2': {
                  id: 'conv-2',
                  createdAt: 2,
                  updatedAt: 10,
                  messages: [{ id: 'm3', rawText: 'second-conv', timestamp: 3 }],
                },
              },
              conversationOrder: ['conv-1', 'conv-2'],
              activeConversationId: 'conv-2',
            },
          },
        },
      },
      null,
      2,
    )
    const stateFilePath = join(stateDir, `${ownerStem}.json`)
    const preSplitPath = join(stateDir, `${ownerStem}.pre-split.json`)
    await writeFile(stateFilePath, legacyProjectPayload, 'utf-8')

    const service = new WorkspaceStateService()
    await service.loadState()
    const migrated = (await service.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ id: string }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }

    expect(migrated.conversationOrder).toEqual(['conv-1', 'conv-2'])
    expect(migrated.activeConversationId).toBe('conv-2')
    expect(migrated.conversations['conv-1'].messages.map((m) => m.id)).toEqual(['m1', 'm2'])
    expect(migrated.conversations['conv-2'].messages.map((m) => m.id)).toEqual(['m3'])
    expect(await readFile(preSplitPath, 'utf-8')).toBe(legacyProjectPayload)

    // Re-entering migration must not overwrite an existing *.pre-split.json.
    await writeFile(
      stateFilePath,
      legacyProjectPayload.replace('second-conv', 'second-conv-modified'),
      'utf-8',
    )
    const reentered = new WorkspaceStateService()
    await reentered.loadState()
    await reentered.getSnapshot(workspaceA, ownerKey)
    expect(await readFile(preSplitPath, 'utf-8')).toBe(legacyProjectPayload)

    // recoverProjectIdFromStateFiles ignores .pre-split.json and .conversations/ without throwing.
    await writeFile(join(workspaceA, '.cclink-studio', 'project.json'), '{broken', 'utf-8')
    await rm(join(workspaceA, '.cclink-studio', 'project.json.bak'), { force: true })
    const recoveredManifestService = new WorkspaceStateService()
    await recoveredManifestService.loadState()
    expect(await recoveredManifestService.getLocalProjectId(workspaceA)).toBe(projectId)

    // Read-only project migrates legacy embedded conversations via central fallback.
    const roStateDir = join(workspaceB, '.cclink-studio', 'state')
    await mkdir(roStateDir, { recursive: true })
    await writeFile(
      join(workspaceB, '.cclink-studio', 'project.json'),
      JSON.stringify({ version: 1, projectId: 'proj-ro', createdAt: 1 }),
      'utf-8',
    )
    await writeFile(
      join(roStateDir, `${ownerStem}.json`),
      JSON.stringify({
        version: 1,
        projectId: 'proj-ro',
        snapshot: {
          version: 1,
          workspaceId: workspaceId(workspaceB, ownerKey),
          ownerKey,
          workspaceKey: workspaceB,
          workspacePath: workspaceB,
          updatedAt: 5,
          sections: {
            agentConversations: {
              conversations: {
                'ro-conv': {
                  id: 'ro-conv',
                  createdAt: 1,
                  messages: [{ id: 'ro-1', rawText: 'readonly-body' }],
                },
              },
              conversationOrder: ['ro-conv'],
              activeConversationId: 'ro-conv',
            },
          },
        },
      }),
      'utf-8',
    )
    await chmod(roStateDir, 0o555)
    try {
      const roService = new WorkspaceStateService()
      await roService.loadState()
      const roSnap = await roService.getSnapshot(workspaceB, ownerKey)
      expect(roSnap.sections.agentConversations).toEqual({
        conversations: {
          'ro-conv': {
            id: 'ro-conv',
            createdAt: 1,
            messages: [{ id: 'ro-1', rawText: 'readonly-body' }],
          },
        },
        conversationOrder: ['ro-conv'],
        activeConversationId: 'ro-conv',
      })
    } finally {
      await chmod(roStateDir, 0o755)
    }
  })

  it('merges recover-claude-conversations.mjs output into an already split workspace', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const remoteKey = 'cclink://device/project-1'

    await service.setSection(remoteKey, 'agentConversations', {
      conversations: {
        'existing-split': {
          id: 'existing-split',
          createdAt: 10,
          messages: [{ id: 'e1', rawText: 'kept-split' }],
        },
      },
      conversationOrder: ['existing-split'],
      activeConversationId: 'existing-split',
    })
    await service.setSection(workspaceA, 'agentConversations', {
      conversations: {
        'local-existing': {
          id: 'local-existing',
          createdAt: 5,
          messages: [{ id: 'le-1', rawText: 'local-split' }],
        },
      },
      conversationOrder: ['local-existing'],
      activeConversationId: 'local-existing',
    })

    // Simulate recover-claude-conversations.mjs rewriting workspace-state.json after service stops.
    const centralPath = join(tempDir, 'workspace-state.json')
    const rawState = JSON.parse(await readFile(centralPath, 'utf-8')) as {
      workspaces: Record<string, WorkspaceStateSnapshot>
    }
    const wsId = workspaceId(remoteKey)
    rawState.workspaces[wsId].sections.agentConversations = {
      conversations: {
        'agent-claude-recovered': {
          id: 'agent-claude-recovered',
          sessionId: 'claude-s1',
          createdAt: 20,
          updatedAt: 30,
          messages: [{ id: 'r1', rawText: 'recovered-from-jsonl' }],
        },
      },
      conversationOrder: ['agent-claude-recovered'],
      activeConversationId: 'agent-claude-recovered',
    }
    rawState.workspaces[wsId].updatedAt = Date.now() + 1_000
    const scriptLocalId = createHash('sha256').update(`\0${workspaceA}`).digest('hex').slice(0, 16)
    rawState.workspaces[scriptLocalId] = {
      version: 1,
      workspaceId: scriptLocalId,
      ownerKey: null,
      workspaceKey: workspaceA,
      workspacePath: workspaceA,
      updatedAt: Date.now() + 2_000,
      sections: {
        agentConversations: {
          conversations: {
            'agent-claude-local': {
              id: 'agent-claude-local',
              createdAt: 15,
              updatedAt: 25,
              messages: [{ id: 'lr-1', rawText: 'local-recovered' }],
            },
          },
          conversationOrder: ['agent-claude-local'],
          activeConversationId: 'agent-claude-local',
        },
      },
    }
    const finalEmbeddedCentral = JSON.stringify(rawState, null, 2)
    await writeFile(centralPath, finalEmbeddedCentral, 'utf-8')

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    expect(await readFile(join(tempDir, 'workspace-state.pre-split.json'), 'utf-8')).toBe(
      finalEmbeddedCentral,
    )

    const remoteRestored = (await reloaded.getSnapshot(remoteKey)).sections.agentConversations as {
      conversations: Record<string, unknown>
      conversationOrder: string[]
      activeConversationId: string | null
    }
    expect(Object.keys(remoteRestored.conversations).sort()).toEqual([
      'agent-claude-recovered',
      'existing-split',
    ])
    expect(remoteRestored.conversationOrder).toEqual(['agent-claude-recovered', 'existing-split'])
    expect(remoteRestored.activeConversationId).toBe('agent-claude-recovered')

    const localRestored = (await reloaded.getSnapshot(workspaceA)).sections.agentConversations as {
      conversations: Record<string, unknown>
      conversationOrder: string[]
      activeConversationId: string | null
    }
    expect(Object.keys(localRestored.conversations).sort()).toEqual([
      'agent-claude-local',
      'local-existing',
    ])
    expect(localRestored.activeConversationId).toBe('agent-claude-local')
  })

  it('prevents deleted conversations from resurrecting and removes dirs on clear()', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:delete-test'

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          doomed: { id: 'doomed', createdAt: 1, messages: [{ id: 'd1', rawText: 'v1' }] },
          survivor: { id: 'survivor', createdAt: 2, messages: [{ id: 's1', rawText: 'keep' }] },
        },
        conversationOrder: ['doomed', 'survivor'],
        activeConversationId: 'doomed',
      },
      ownerKey,
    )
    // Second write rotates v1 into .bak.
    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          doomed: {
            id: 'doomed',
            createdAt: 1,
            messages: [
              { id: 'd1', rawText: 'v1' },
              { id: 'd2', rawText: 'v2' },
            ],
          },
        },
        conversationOrder: ['doomed', 'survivor'],
        activeConversationId: 'doomed',
      },
      ownerKey,
    )

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const convDir = join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.conversations`)
    const doomedPath = conversationBodyStore.conversationFilePath(convDir, 'doomed')
    await expect(stat(`${doomedPath}.bak`)).resolves.toBeTruthy()

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {},
        conversationOrder: ['survivor'],
        activeConversationId: 'survivor',
      },
      ownerKey,
      { conversationHistoryMutation: { type: 'delete-conversation', conversationId: 'doomed' } },
    )

    await expect(stat(doomedPath)).rejects.toThrow()
    await expect(stat(`${doomedPath}.bak`)).rejects.toThrow()

    const restarted = new WorkspaceStateService()
    await restarted.loadState()
    const restored = (await restarted.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, unknown>
      conversationOrder: string[]
      activeConversationId: string | null
    }
    expect(Object.keys(restored.conversations)).toEqual(['survivor'])
    expect(restored.conversationOrder).toEqual(['survivor'])
    expect(restored.activeConversationId).toBe('survivor')

    await restarted.clear(workspaceA, ownerKey)
    await expect(stat(convDir)).rejects.toThrow()
  })

  it('ignores conversation files belonging to another projectId without deleting them', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:project-isolation'

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          mine: { id: 'mine', createdAt: 1, messages: [{ id: 'm1', rawText: 'own' }] },
        },
        conversationOrder: ['mine'],
        activeConversationId: 'mine',
      },
      ownerKey,
    )

    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const convDir = join(workspaceA, '.cclink-studio', 'state', `${ownerStem}.conversations`)
    await conversationBodyStore.writeConversationBody(convDir, 'foreign', 'different-project-id', {
      id: 'foreign',
      createdAt: 2,
      messages: [{ id: 'f1', rawText: 'other-project' }],
    })
    const foreignPath = conversationBodyStore.conversationFilePath(convDir, 'foreign')

    const restored = (await service.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, unknown>
      conversationOrder: string[]
    }
    expect(Object.keys(restored.conversations)).toEqual(['mine'])
    expect(restored.conversationOrder).toEqual(['mine'])
    await expect(stat(foreignPath)).resolves.toBeTruthy()

    // Copying the project directory forks projectId and ignores inherited conversation body files.
    await rm(workspaceB, { recursive: true, force: true })
    await cp(workspaceA, workspaceB, { recursive: true })
    workspaceB = await realpath(workspaceB)
    const copiedSnapshot = await service.getSnapshot(workspaceB, ownerKey)
    expect(copiedSnapshot.sections).toEqual({})
  })

  it('invalidates the memory reader only on writes or clears for its project and identity', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const owner = 'local:one'
    const token = () => service.getConversationRevision(workspaceA, owner)
    const initial = token()
    const section = {
      conversations: { c: { id: 'c', createdAt: 1, messages: [] } },
      conversationOrder: ['c'],
      activeConversationId: 'c',
    }
    await service.setSection(workspaceB, 'agentConversations', section, owner)
    await service.setSection(workspaceA, 'agentConversations', section, 'local:two')
    expect(token()).toBe(initial)
    await service.setSection(workspaceA, 'agentConversations', section, owner)
    const written = token()
    expect(written).toBeGreaterThan(initial)
    await service.clear(workspaceA, owner)
    expect(token()).toBeGreaterThan(written)
    expect((await service.memoryConversationIndex(workspaceA, owner)).ids).toEqual([])
  })

  it('skips conversation file reads on other sections and skips unchanged writes', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:no-unneeded-reads'
    const payload = {
      conversations: {
        c1: { id: 'c1', createdAt: 1, messages: [{ id: 'm1', rawText: 'hello' }] },
      },
      conversationOrder: ['c1'],
      activeConversationId: 'c1',
    }
    const afterFirstConvWrite = await service.setSection(
      workspaceA,
      'agentConversations',
      payload,
      ownerKey,
    )

    vi.mocked(conversationBodyStore.readConversationBody).mockClear()
    vi.mocked(conversationBodyStore.readAllConversations).mockClear()
    vi.mocked(conversationBodyStore.writeConversationBody).mockClear()

    await service.setSection(workspaceA, 'layout', { sidebarVisible: false }, ownerKey)
    await service.setSection(workspaceA, 'tabs', { activeTabId: 'editor-1' }, ownerKey)
    await service.setSection(null, 'layout', { sidebarVisible: true }, ownerKey)

    expect(conversationBodyStore.readConversationBody).not.toHaveBeenCalled()
    expect(conversationBodyStore.readAllConversations).not.toHaveBeenCalled()
    expect(conversationBodyStore.writeConversationBody).not.toHaveBeenCalled()

    const afterNoopConvWrite = await service.setSection(
      workspaceA,
      'agentConversations',
      payload,
      ownerKey,
    )
    expect(conversationBodyStore.writeConversationBody).not.toHaveBeenCalled()
    expect(afterNoopConvWrite.updatedAt).toBe(
      (await service.getSnapshot(workspaceA, ownerKey)).updatedAt,
    )
    expect(afterFirstConvWrite.updatedAt).toBeLessThanOrEqual(afterNoopConvWrite.updatedAt)
  })

  it('supports split conversation storage for the global workspace (workspaceKey = null)', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()

    await service.setSection(null, 'agentConversations', {
      schemaVersion: 2,
      conversations: {
        g1: { id: 'g1', createdAt: 1, messages: [{ id: 'gm1', rawText: 'global-1' }] },
        g2: { id: 'g2', createdAt: 2, messages: [{ id: 'gm2', rawText: 'global-2' }] },
      },
      conversationOrder: ['g1', 'g2'],
      activeConversationId: 'g2',
    })
    await service.setSection(null, 'agentConversations', {
      schemaVersion: 2,
      conversations: {
        g2: {
          id: 'g2',
          createdAt: 2,
          messages: [
            { id: 'gm2', rawText: 'global-2' },
            { id: 'gm3', rawText: 'global-3' },
          ],
        },
      },
      conversationOrder: ['g1', 'g2'],
      activeConversationId: 'g2',
    })

    const central = JSON.parse(await readFile(join(tempDir, 'workspace-state.json'), 'utf-8')) as {
      workspaces: Record<string, WorkspaceStateSnapshot>
    }
    expect(central.workspaces.global.sections.agentConversations).toEqual({
      schemaVersion: 2,
      storage: 'split',
      conversations: {},
      conversationOrder: ['g1', 'g2'],
      activeConversationId: 'g2',
    })

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(null)).sections.agentConversations as {
      schemaVersion?: number
      storage?: unknown
      conversations: Record<string, { messages: Array<{ id: string }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }
    expect(restored).not.toHaveProperty('storage')
    expect(restored.conversationOrder).toEqual(['g1', 'g2'])
    expect(restored.activeConversationId).toBe('g2')
    expect(restored.conversations.g1.messages.map((m) => m.id)).toEqual(['gm1'])
    expect(restored.conversations.g2.messages.map((m) => m.id)).toEqual(['gm2', 'gm3'])

    await reloaded.clear(null)
    await expect(stat(join(tempDir, 'workspace-conversations', 'global'))).rejects.toThrow()
  })

  it('retains unmerged central fallback across subsequent project writes after a failed merge and merges on next read', async () => {
    const service = new WorkspaceStateService()
    await service.loadState()
    const ownerKey = 'local:unmerged-fallback'
    const wsId = workspaceId(workspaceA, ownerKey)
    const stateDir = join(workspaceA, '.cclink-studio', 'state')
    const centralConvDir = join(tempDir, 'workspace-conversations', wsId)

    await service.setSection(
      workspaceA,
      'agentConversations',
      {
        conversations: {
          'proj-1': { id: 'proj-1', createdAt: 1, messages: [{ id: 'p1', rawText: 'from-proj' }] },
        },
        conversationOrder: ['proj-1'],
        activeConversationId: 'proj-1',
      },
      ownerKey,
    )

    // Force a write into central fallback while project state directory is read-only.
    const projectConvDir = join(
      stateDir,
      (await readdir(stateDir)).find((name) => name.endsWith('.conversations'))!,
    )
    await chmod(projectConvDir, 0o555)
    await chmod(stateDir, 0o555)
    try {
      await service.setSection(
        workspaceA,
        'agentConversations',
        {
          conversations: {
            'fb-1': {
              id: 'fb-1',
              createdAt: 2,
              messages: [{ id: 'f1', rawText: 'from-fallback' }],
            },
          },
          conversationOrder: ['proj-1', 'fb-1'],
          activeConversationId: 'fb-1',
        },
        ownerKey,
      )
    } finally {
      await chmod(stateDir, 0o755)
      await chmod(projectConvDir, 0o755)
    }

    const writeBodyMock = vi.mocked(conversationBodyStore.writeConversationBody)
    const originalWriteBody = writeBodyMock.getMockImplementation()!
    try {
      // First merge attempt fails while copying fb-1, then persistLocalSnapshot writes tabs to project.
      writeBodyMock.mockImplementationOnce(async () => {
        throw new Error('ENOSPC during merge 1')
      })
      await service.setSection(workspaceA, 'tabs', { activeTabId: 'after-failed-merge' }, ownerKey)

      const centralAfterTabs = JSON.parse(
        await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
      ) as { workspaces: Record<string, unknown> }
      expect(centralAfterTabs.workspaces[wsId]).toBeDefined()
      await expect(stat(centralConvDir)).resolves.toBeTruthy()

      // Second merge attempt also fails on fb-1, while project conversation write proj-2 succeeds.
      writeBodyMock.mockImplementationOnce(async () => {
        throw new Error('ENOSPC during merge 2')
      })
      await service.setSection(
        workspaceA,
        'agentConversations',
        {
          conversations: {
            'proj-2': {
              id: 'proj-2',
              createdAt: 3,
              messages: [{ id: 'p2', rawText: 'from-proj-2' }],
            },
          },
          conversationOrder: ['proj-1', 'proj-2'],
          activeConversationId: 'proj-2',
        },
        ownerKey,
      )

      const centralAfterConv = JSON.parse(
        await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
      ) as { workspaces: Record<string, unknown> }
      expect(centralAfterConv.workspaces[wsId]).toBeDefined()
      await expect(stat(centralConvDir)).resolves.toBeTruthy()
    } finally {
      writeBodyMock.mockImplementation(originalWriteBody)
    }

    // Next read merges the retained fallback into project and cleans up central fallback.
    const merged = await service.getSnapshot(workspaceA, ownerKey)
    const convSection = merged.sections.agentConversations as {
      conversations: Record<string, { messages: Array<{ rawText: string }> }>
      conversationOrder: string[]
    }
    expect(Object.keys(convSection.conversations).sort()).toEqual(['fb-1', 'proj-1', 'proj-2'])
    expect(convSection.conversations['fb-1'].messages[0].rawText).toBe('from-fallback')
    expect(convSection.conversations['proj-1'].messages[0].rawText).toBe('from-proj')
    expect(convSection.conversations['proj-2'].messages[0].rawText).toBe('from-proj-2')
    expect(merged.sections.tabs).toEqual({ activeTabId: 'after-failed-merge' })

    const centralAfterMerge = JSON.parse(
      await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
    ) as { workspaces: Record<string, unknown> }
    expect(centralAfterMerge.workspaces[wsId]).toBeUndefined()
    await expect(stat(centralConvDir)).rejects.toThrow()
  })

  it('keeps a damaged conversation file aside instead of overwriting it', async () => {
    const dir = join(tempDir, 'bodies')
    await conversationBodyStore.writeConversationBody(dir, 'c', null, { id: 'c', messages: [] })
    const file = conversationBodyStore.conversationFilePath(dir, 'c')
    await writeFile(file, '{damaged', 'utf-8')
    await conversationBodyStore.writeConversationBody(dir, 'c', null, { id: 'c', messages: [1] })
    const kept = (await readdir(dir)).find((name) => name.includes('.corrupt-'))!
    expect(await readFile(join(dir, kept), 'utf-8')).toBe('{damaged')
    expect((await conversationBodyStore.readAllConversations(dir, null)).failures).toEqual([])
  })

  it('preserves source conversation directory when copyConversationsToDir encounters unreadable files and keeps index order on failed fallback copy', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const readAllMock = vi.mocked(conversationBodyStore.readAllConversations)
    const originalReadAll = readAllMock.getMockImplementation()!
    try {
      const service = new WorkspaceStateService()
      await service.loadState()
      const ownerKey = 'local:copy-failures'
      const wsId = workspaceId(workspaceA, ownerKey)
      const stateDir = join(workspaceA, '.cclink-studio', 'state')
      const centralConvDir = join(tempDir, 'workspace-conversations', wsId)

      await service.setSection(
        workspaceA,
        'agentConversations',
        {
          conversations: {
            'proj-ok': { id: 'proj-ok', createdAt: 1, messages: [{ id: 'p1', rawText: 'proj' }] },
          },
          conversationOrder: ['proj-ok'],
          activeConversationId: 'proj-ok',
        },
        ownerKey,
      )

      const projectConvDir = join(
        stateDir,
        (await readdir(stateDir)).find((name) => name.endsWith('.conversations'))!,
      )
      await chmod(projectConvDir, 0o555)
      await chmod(stateDir, 0o555)
      try {
        await service.setSection(
          workspaceA,
          'agentConversations',
          {
            conversations: {
              'fb-ok': {
                id: 'fb-ok',
                createdAt: 2,
                messages: [{ id: 'f1', rawText: 'fb-good' }],
              },
              'fb-bad': {
                id: 'fb-bad',
                createdAt: 3,
                messages: [{ id: 'f2', rawText: 'fb-bad' }],
              },
            },
            conversationOrder: ['proj-ok', 'fb-ok', 'fb-bad'],
            activeConversationId: 'fb-ok',
          },
          ownerKey,
        )
      } finally {
        await chmod(stateDir, 0o755)
        await chmod(projectConvDir, 0o755)
      }

      const badFilePath = conversationBodyStore.conversationFilePath(centralConvDir, 'fb-bad')
      await writeFile(badFilePath, '{corrupt-fallback-body', 'utf-8')
      await rm(`${badFilePath}.bak`, { force: true })

      const merged = await service.getSnapshot(workspaceA, ownerKey)
      const mergedConvs = merged.sections.agentConversations as {
        conversations: Record<string, unknown>
        conversationOrder: string[]
      }
      expect(Object.keys(mergedConvs.conversations).sort()).toEqual(['fb-ok', 'proj-ok'])
      // Unreadable file in centralConvDir prevented rm(centralConvDir), preserving it for recovery.
      expect(await readFile(badFilePath, 'utf-8')).toBe('{corrupt-fallback-body')

      // Part 2: When switching to fallback and copyConversationsToDir fails, warn and keep full index order.
      const ownerB = 'local:fallback-order'
      const wsIdB = workspaceId(workspaceB, ownerB)
      const stateDirB = join(workspaceB, '.cclink-studio', 'state')
      await service.setSection(
        workspaceB,
        'agentConversations',
        {
          conversations: {
            c1: { id: 'c1', createdAt: 1, messages: [{ id: 'm1', rawText: 'one' }] },
            c2: { id: 'c2', createdAt: 2, messages: [{ id: 'm2', rawText: 'two' }] },
            c3: { id: 'c3', createdAt: 3, messages: [{ id: 'm3', rawText: 'three' }] },
          },
          conversationOrder: ['c1', 'c2', 'c3'],
          activeConversationId: 'c1',
        },
        ownerB,
      )

      warnSpy.mockClear()
      await chmod(stateDirB, 0o555)
      try {
        readAllMock.mockImplementationOnce(async () => {
          throw new Error('EIO reading project conversations')
        })
        await service.setSection(
          workspaceB,
          'agentConversations',
          {
            conversations: {
              c3: {
                id: 'c3',
                createdAt: 3,
                messages: [
                  { id: 'm3', rawText: 'three' },
                  { id: 'm4', rawText: 'three-updated' },
                ],
              },
            },
            conversationOrder: ['c3'],
            activeConversationId: 'c1',
          },
          ownerB,
        )

        const warnMessages = warnSpy.mock.calls.map((args) => String(args[0]))
        expect(warnMessages.some((msg) => msg.includes('复制项目会话失败'))).toBe(true)

        const centralRaw = JSON.parse(
          await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
        ) as { workspaces: Record<string, WorkspaceStateSnapshot> }
        const storedFallbackIndex = centralRaw.workspaces[wsIdB].sections.agentConversations as {
          conversationOrder: string[]
        }
        expect(storedFallbackIndex.conversationOrder).toEqual(['c1', 'c2', 'c3'])

        // Reading while c1 and c2 are absent from fallback skips missing bodies without throwing.
        const fallbackRead = (await service.getSnapshot(workspaceB, ownerB)).sections
          .agentConversations as {
          conversations: Record<string, { messages: Array<{ id: string }> }>
          conversationOrder: string[]
        }
        expect(fallbackRead.conversationOrder).toEqual(['c3'])
        expect(fallbackRead.conversations.c3.messages.map((m) => m.id)).toEqual(['m3', 'm4'])
      } finally {
        await chmod(stateDirB, 0o755)
      }
    } finally {
      readAllMock.mockImplementation(originalReadAll)
      warnSpy.mockRestore()
    }
  })

  it('serializes concurrent getSnapshot migration and setSection on legacy embedded projects and central workspaces', async () => {
    const ownerKey = 'local:concurrent-migrate'
    const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
    const projectId = 'proj-concurrent-1'
    const stateDir = join(workspaceA, '.cclink-studio', 'state')
    await mkdir(stateDir, { recursive: true })
    await writeFile(
      join(workspaceA, '.cclink-studio', 'project.json'),
      JSON.stringify({ version: 1, projectId, createdAt: 1 }),
      'utf-8',
    )
    await writeFile(
      join(stateDir, `${ownerStem}.json`),
      JSON.stringify({
        version: 1,
        projectId,
        snapshot: {
          version: 1,
          workspaceId: workspaceId(workspaceA, ownerKey),
          ownerKey,
          workspaceKey: workspaceA,
          workspacePath: workspaceA,
          updatedAt: 10,
          sections: {
            agentConversations: {
              conversations: {
                'legacy-c1': {
                  id: 'legacy-c1',
                  createdAt: 1,
                  updatedAt: 10,
                  messages: [{ id: 'm1', rawText: 'legacy-msg', timestamp: 1 }],
                },
              },
              conversationOrder: ['legacy-c1'],
              activeConversationId: 'legacy-c1',
            },
          },
        },
      }),
      'utf-8',
    )

    const service = new WorkspaceStateService()
    await service.loadState()

    const writeBodyMock = vi.mocked(conversationBodyStore.writeConversationBody)
    const originalWriteBody = writeBodyMock.getMockImplementation()!
    try {
      writeBodyMock.mockImplementationOnce(async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, 30))
        return originalWriteBody(...args)
      })

      await Promise.all([
        service.getSnapshot(workspaceA, ownerKey),
        service.setSection(
          workspaceA,
          'agentConversations',
          {
            conversations: {
              'legacy-c1': {
                id: 'legacy-c1',
                createdAt: 1,
                updatedAt: 50,
                messages: [
                  { id: 'm1', rawText: 'legacy-msg', timestamp: 1 },
                  { id: 'm2', rawText: 'concurrent-new-msg', timestamp: 2 },
                ],
              },
              'new-c2': {
                id: 'new-c2',
                createdAt: 2,
                updatedAt: 50,
                messages: [{ id: 'n1', rawText: 'added-during-migrate', timestamp: 3 }],
              },
            },
            conversationOrder: ['legacy-c1', 'new-c2'],
            activeConversationId: 'new-c2',
          },
          ownerKey,
        ),
      ])
    } finally {
      writeBodyMock.mockImplementation(originalWriteBody)
    }

    const reloaded = new WorkspaceStateService()
    await reloaded.loadState()
    const restored = (await reloaded.getSnapshot(workspaceA, ownerKey)).sections
      .agentConversations as {
      conversations: Record<string, { messages: Array<{ id: string; rawText: string }> }>
      conversationOrder: string[]
      activeConversationId: string | null
    }
    expect(restored.conversationOrder).toEqual(['legacy-c1', 'new-c2'])
    expect(restored.activeConversationId).toBe('new-c2')
    expect(restored.conversations['legacy-c1'].messages.map((m) => m.rawText)).toEqual([
      'legacy-msg',
      'concurrent-new-msg',
    ])
    expect(restored.conversations['new-c2'].messages.map((m) => m.rawText)).toEqual([
      'added-during-migrate',
    ])
  })

  it('degrades to read-only embedded conversations without blocking startup or throwing when central or project migration fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const writeBodyMock = vi.mocked(conversationBodyStore.writeConversationBody)
    const originalWriteBody = writeBodyMock.getMockImplementation()!
    try {
      // 1. Central embedded conversations: loadState fails migration -> retains embedded -> retries on getSnapshot.
      const embeddedGlobal = {
        conversations: {
          'g-1': { id: 'g-1', createdAt: 1, messages: [{ id: 'gm-1', rawText: 'global-one' }] },
          'g-2': { id: 'g-2', createdAt: 2, messages: [{ id: 'gm-2', rawText: 'global-two' }] },
        },
        conversationOrder: ['g-1', 'g-2'],
        activeConversationId: 'g-2',
      }
      await writeFile(
        join(tempDir, 'workspace-state.json'),
        JSON.stringify({
          version: 2,
          workspaces: {
            global: {
              version: 1,
              workspaceId: 'global',
              ownerKey: null,
              workspaceKey: null,
              workspacePath: null,
              updatedAt: 100,
              sections: { agentConversations: embeddedGlobal },
            },
          },
          localWorkspaces: {},
        }),
        'utf-8',
      )

      writeBodyMock.mockImplementation(async () => {
        throw Object.assign(new Error('ENOSPC: disk full'), { code: 'ENOSPC' })
      })

      const service = new WorkspaceStateService()
      await expect(service.loadState()).resolves.toBeUndefined()
      expect(warnSpy).toHaveBeenCalled()
      const centralEntries = service.getDiagnostics().recoveryTrace?.entries ?? []
      expect(
        centralEntries.some(
          (entry) =>
            entry.event === 'conversation-write-failed' &&
            entry.outcome === 'central-embedded-migration-failed',
        ),
      ).toBe(true)

      // Retry during getSnapshot still fails -> returns complete embedded conversations read-only.
      const globalWhileFull = await service.getSnapshot(null)
      expect(globalWhileFull.sections.agentConversations).toEqual(embeddedGlobal)

      // Disk space recovers -> next getSnapshot completes migration to split storage.
      writeBodyMock.mockImplementation(originalWriteBody)
      const globalAfterRecover = await service.getSnapshot(null)
      expect(globalAfterRecover.sections.agentConversations).toEqual(embeddedGlobal)
      const centralAfterRecover = JSON.parse(
        await readFile(join(tempDir, 'workspace-state.json'), 'utf-8'),
      ) as { workspaces: Record<string, WorkspaceStateSnapshot> }
      expect(centralAfterRecover.workspaces.global.sections.agentConversations).toMatchObject({
        storage: 'split',
        conversationOrder: ['g-1', 'g-2'],
        activeConversationId: 'g-2',
      })

      // 2. Project embedded conversations: both project dir and central fallback fail -> returns embedded conversations.
      const ownerKey = 'local:project-final-fail'
      const ownerStem = createHash('sha256').update(ownerKey).digest('hex').slice(0, 16)
      const projectId = 'proj-final-fail'
      const stateDir = join(workspaceA, '.cclink-studio', 'state')
      await mkdir(stateDir, { recursive: true })
      await writeFile(
        join(workspaceA, '.cclink-studio', 'project.json'),
        JSON.stringify({ version: 1, projectId, createdAt: 1 }),
        'utf-8',
      )
      const embeddedProject = {
        conversations: {
          'p-1': { id: 'p-1', createdAt: 1, messages: [{ id: 'pm-1', rawText: 'project-one' }] },
          'p-2': { id: 'p-2', createdAt: 2, messages: [{ id: 'pm-2', rawText: 'project-two' }] },
        },
        conversationOrder: ['p-1', 'p-2'],
        activeConversationId: 'p-1',
      }
      await writeFile(
        join(stateDir, `${ownerStem}.json`),
        JSON.stringify({
          version: 1,
          projectId,
          snapshot: {
            version: 1,
            workspaceId: workspaceId(workspaceA, ownerKey),
            ownerKey,
            workspaceKey: workspaceA,
            workspacePath: workspaceA,
            updatedAt: 200,
            sections: { agentConversations: embeddedProject },
          },
        }),
        'utf-8',
      )

      writeBodyMock.mockImplementation(async () => {
        throw Object.assign(new Error('ENOSPC: disk full everywhere'), { code: 'ENOSPC' })
      })
      const projectWhileFull = await service.getSnapshot(workspaceA, ownerKey)
      expect(projectWhileFull.sections.agentConversations).toEqual(embeddedProject)
      const projectEntries = service.getDiagnostics().recoveryTrace?.entries ?? []
      expect(
        projectEntries.some(
          (entry) =>
            entry.event === 'conversation-write-failed' &&
            entry.outcome === 'project-embedded-migration-failed',
        ),
      ).toBe(true)

      // Disk space recovers -> next getSnapshot migrates project conversations cleanly.
      writeBodyMock.mockImplementation(originalWriteBody)
      const projectAfterRecover = await service.getSnapshot(workspaceA, ownerKey)
      expect(projectAfterRecover.sections.agentConversations).toEqual(embeddedProject)
      const projectIndexOnDisk = JSON.parse(
        await readFile(join(stateDir, `${ownerStem}.json`), 'utf-8'),
      ) as { snapshot: WorkspaceStateSnapshot }
      expect(projectIndexOnDisk.snapshot.sections.agentConversations).toMatchObject({
        storage: 'split',
        conversationOrder: ['p-1', 'p-2'],
        activeConversationId: 'p-1',
      })
    } finally {
      writeBodyMock.mockImplementation(originalWriteBody)
      warnSpy.mockRestore()
    }
  })
})

it('preserves a retired draft across a cold external run write until its hydrated composer clears it', async () => {
  const service = new WorkspaceStateService()
  await service.loadState()
  const id = 'owner-example-main'
  const save = (input: string, loaded = false) =>
    service.setSection(null, 'agentConversations', {
      conversations: {
        [id]: { id, messages: [], input, ...(loaded ? { affairDraftLoaded: true } : {}) },
      },
      conversationOrder: [id],
    })
  await save('旧草稿')
  await save('')
  const read = async () => (await service.getSnapshot(null)).sections.agentConversations
  expect(await read()).toMatchObject({ conversations: { [id]: { input: '旧草稿' } } })
  await save('', true)
  expect(await read()).toMatchObject({ conversations: { [id]: { input: '' } } })
})

it('authorizes the resolved project before reading or saving through a directory alias', async () => {
  const alias = join(workspaceA, 'alias')
  await symlink(workspaceB, alias)
  const service = new WorkspaceStateService()
  await service.loadState()
  expect(await service.resolveLocalWorkspace(alias)).toEqual({
    valid: true,
    workspacePath: workspaceB,
  })
  const authorize = vi.fn((root: string) => {
    if (root !== workspaceA) throw Error('denied')
  })
  await expect(service.getBrief(alias, authorize)).rejects.toThrow('denied')
  await expect(
    service.saveBrief(
      {
        workspacePath: alias,
        expectedGitMode: 'non-git',
        tracked: false,
        revision: null,
        brief: { version: 1, summary: '修改', facts: [] },
      },
      authorize,
    ),
  ).rejects.toThrow('denied')
  expect(authorize.mock.calls).toEqual([[workspaceB], [workspaceB]])
  await expect(
    readFile(join(workspaceB, '.cclink-studio/workspace-brief.json')),
  ).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reads a sync-marked brief without creating project metadata and rejects a changed sync policy', async () => {
  const { execFileSync } = await import('node:child_process')
  const { markProjectSyncRepository } = await import('../git/project-sync-scope')
  const { PROJECT_SYNC_SECTION } = await import('../../shared/git/project-sync')
  execFileSync('git', ['init', '-q'], { cwd: workspaceA })
  await markProjectSyncRepository(workspaceA)
  const service = new WorkspaceStateService()
  await service.loadState()
  const authorize = vi.fn()
  const snapshot = await service.getBrief(workspaceA, authorize)
  expect(snapshot).toMatchObject({ status: 'missing', gitMode: 'git-local' })
  await expect(readFile(join(workspaceA, '.cclink-studio/project.json'))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  await service.setSection(workspaceA, PROJECT_SYNC_SECTION, {
    remoteUrl: 'https://example.org/private.git',
  })
  await expect(
    service.saveBrief(
      {
        workspacePath: workspaceA,
        revision: snapshot.revision,
        expectedGitMode: 'git-local',
        tracked: false,
        brief: { version: 1, summary: 'private', facts: [] },
      },
      authorize,
    ),
  ).rejects.toThrow('确认同步方式')
  expect(await service.getBrief(workspaceA, authorize)).toMatchObject({
    status: 'missing',
    gitMode: 'project-sync',
  })
})

it('checks only the existing owner index without creating state or loading bodies', async () => {
  const service = new WorkspaceStateService()
  await service.loadState()
  const id = 'agent-1-old'
  const owner = 'local:user'
  const check = () => service.indexedConversationIds(workspaceA, owner, [id, 'agent-2-unknown'])
  expect(await check()).toEqual(new Set())
  expect(await readdir(workspaceA)).toEqual([])
  await service.setSection(
    workspaceA,
    'agentConversations',
    { conversationOrder: [id], conversations: { [id]: { id, messages: [] } } },
    owner,
  )
  vi.clearAllMocks()
  const before = await readdir(workspaceA, { recursive: true })
  expect(await check()).toEqual(new Set([id]))
  expect(await service.indexedConversationIds(workspaceA, 'local:other', [id])).toEqual(new Set())
  expect(await service.indexedConversationIds(workspaceB, owner, [id])).toEqual(new Set())
  expect(await readdir(workspaceB)).toEqual([])
  expect(await readdir(workspaceA, { recursive: true })).toEqual(before)
  for (const action of [
    conversationBodyStore.readConversationBody,
    conversationBodyStore.readAllConversations,
    conversationBodyStore.writeConversationBody,
  ])
    expect(action).not.toHaveBeenCalled()
})

describe('permanent conversation deletion', () => {
  let service: WorkspaceStateService
  afterEach(async () => {
    await vi.waitFor(() => expect(service['recoveryDiagnostics']['documentWriting']).toBe(false))
  })
  const ownerKey = 'local:delete'
  const initial = {
    conversationOrder: ['a', 'b'],
    conversations: { a: { id: 'a', messages: [] }, b: { id: 'b', messages: [] } },
    activeConversationId: 'a',
  }
  const deletion = {
    conversationHistoryMutation: { type: 'delete-conversation' as const, conversationId: 'b' },
  }
  const removed = { ...initial, conversationOrder: ['a'], conversations: {} }

  it('checks the active owner, project, references, archive stamp, sizes and retries failed unlinks', async () => {
    const refs = new Set<string>()
    const checks = {
      owner: () => ownerKey,
      references: async () => refs,
      bot: (id: string) => id === 'a',
      busy: () => false,
    }
    service = new WorkspaceStateService(undefined, checks)
    await service.loadState()
    await service.setActiveLocalWorkspace(workspaceA)
    const activation = service.getActivation()
    const saved = {
      ...initial,
      conversations: { ...initial.conversations, b: { ...initial.conversations.b, archivedAt: 1 } },
    }
    const save = (value: unknown) =>
      service.setSection(workspaceA, 'agentConversations', value, ownerKey)
    await save(initial)
    await save(saved)
    const inspect = () => service.inspectArchived(activation, ownerKey, ['a', 'b', 'elsewhere'])
    const rows = await inspect()
    expect(rows.map((r) => r.id)).toEqual(['a', 'b'])
    expect(rows[0]?.blocked).toBe('bot')
    const dir = service['getProjectConversationsDirPath'](workspaceA, ownerKey)
    const path = conversationBodyStore.conversationFilePath(dir, 'b')
    expect(rows[1]?.bytes).toBe((await stat(path)).size + (await stat(path + '.bak')).size)
    await rename(path, path + '.hidden')
    expect((await inspect())[1]?.bytes).toBeNull()
    await rename(path + '.hidden', path)
    const erase = (stamp = 1, workspace = workspaceA, owner = ownerKey) =>
      service.setSection(workspace, 'agentConversations', removed, owner, {
        conversationHistoryMutation: {
          ...deletion.conversationHistoryMutation,
          expectedArchivedAt: stamp,
          expectedGeneration: activation.generation,
        },
      })
    await expect(service.inspectArchived(activation, 'local:other', ['b'])).rejects.toThrow('切换')
    await expect(erase(1, workspaceB)).rejects.toThrow('已变化')
    await expect(erase(1, workspaceA, 'local:other')).rejects.toThrow('已变化')
    await expect(erase(2)).rejects.toThrow('已变化')
    refs.add('b')
    expect((await inspect())[1]?.blocked).toBe('affair')
    await expect(erase()).rejects.toThrow('已变化')
    refs.clear()
    const { getProjectStateFilePath } = await import('./workspace-state-storage')
    fault.rename = getProjectStateFilePath(workspaceA, ownerKey)
    await expect(erase()).rejects.toThrow('项目目录写入失败')
    fault.rename = ''
    vi.mocked(conversationBodyStore.deleteConversationBody).mockRejectedValueOnce(Error('busy'))
    await expect(erase()).rejects.toThrow('busy')
    expect((await inspect()).map((r) => r.id)).toContain('b')
    await erase()
    expect((await inspect()).map((r) => r.id)).toEqual(['a'])
    expect(await service.conversationAbsent(workspaceA, ownerKey, 'b')).toBe(true)
    await service.setActiveLocalWorkspace(workspaceB)
    await expect(inspect()).rejects.toThrow('已变化')
  })

  it.each(['project', 'fallback', 'migrated'])(
    'guards the committed archive in %s, rolls back a failed unlink and retries after restart',
    async (mode) => {
      const checks = {
        owner: () => ownerKey,
        references: vi.fn(async () => new Set<string>()),
        bot: () => false,
        busy: () => false,
      }
      const start = async () => {
        service = new WorkspaceStateService(undefined, checks)
        await service.loadState()
        await service.setActiveLocalWorkspace(workspaceA)
      }
      const blocker = join(workspaceA, '.cclink-studio')
      if (mode !== 'project') await writeFile(blocker, 'blocked')
      await start()
      const save = (archivedAt: number | null) =>
        service.setSection(
          workspaceA,
          'agentConversations',
          {
            ...initial,
            conversations: {
              ...initial.conversations,
              b: { ...initial.conversations.b, archivedAt },
            },
          },
          ownerKey,
        )
      const erase = (stamp = 1, generation = service.getActivation().generation) =>
        service.setSection(
          workspaceA,
          'agentConversations',
          { conversationOrder: [], conversations: { a: { id: 'a', archivedAt: 2 } } },
          ownerKey,
          {
            conversationHistoryMutation: {
              ...deletion.conversationHistoryMutation,
              expectedArchivedAt: stamp,
              expectedGeneration: generation,
            },
          },
        )
      const indexed = () => service.indexedConversationIds(workspaceA, ownerKey, ['a', 'b'])
      await save(1)
      expect(await service.inspectArchived(service.getActivation(), ownerKey, ['b'])).toHaveLength(
        1,
      )
      await save(null)
      if (mode === 'migrated') {
        await rm(blocker)
        await service.getSnapshot(workspaceA, ownerKey)
        expect(
          await readdir(service['getProjectConversationsDirPath'](workspaceA, ownerKey)),
        ).not.toHaveLength(0)
      }
      await expect(erase()).rejects.toThrow('已变化')
      const recent = Date.now() - 1000
      await save(recent)
      await expect(erase(recent)).rejects.toThrow('已变化')
      await save(2)
      await expect(erase()).rejects.toThrow('已变化')
      // A binding acquired after the index write must still veto the unlink.
      checks.references.mockResolvedValueOnce(new Set()).mockResolvedValueOnce(new Set(['b']))
      await expect(erase(2)).rejects.toThrow('已变化')
      expect(await indexed()).toEqual(new Set(['a', 'b']))
      vi.mocked(conversationBodyStore.deleteConversationBody).mockRejectedValueOnce(
        Error('unlink failed'),
      )
      await expect(erase(2)).rejects.toThrow('unlink failed')
      expect(await indexed()).toEqual(new Set(['a', 'b']))
      await service.flush()
      await vi.waitFor(() => expect(service['recoveryDiagnostics']['documentWriting']).toBe(false))
      await start()
      expect(await indexed()).toEqual(new Set(['a', 'b']))
      expect(
        (await service.getSnapshot(workspaceA, ownerKey)).sections.agentConversations,
      ).toMatchObject({ conversations: { b: { archivedAt: 2 } } })
      await erase(2)
      expect(await indexed()).toEqual(new Set(['a']))
      expect(
        (await service.getSnapshot(workspaceA, ownerKey)).sections.agentConversations,
      ).toMatchObject({ conversationOrder: ['a'], conversations: { a: initial.conversations.a } })
    },
  )

  it('rejects a queued delete on switching away and back, a changed source and a stale backup', async () => {
    let owner = ownerKey
    const checks = {
      owner: () => owner,
      references: vi.fn(async () => new Set<string>()),
      bot: vi.fn<() => boolean | undefined>(() => false),
      busy: () => false,
    }
    service = new WorkspaceStateService(undefined, checks)
    await service.loadState()
    await service.setActiveLocalWorkspace(workspaceA)
    const archived = { ...initial.conversations.b, archivedAt: 1, hubSource: 'a' }
    await service.setSection(
      workspaceA,
      'agentConversations',
      { ...initial, conversations: { a: initial.conversations.a, b: archived } },
      ownerKey,
    )
    const erase = (source = 'a') =>
      service.setSection(workspaceA, 'agentConversations', removed, ownerKey, {
        conversationHistoryMutation: {
          ...deletion.conversationHistoryMutation,
          expectedArchivedAt: 1,
          expectedGeneration: service.getActivation().generation,
          expectedHubSource: source,
        },
      })
    checks.bot.mockReturnValueOnce(undefined)
    await expect(service.inspectArchived(service.getActivation(), ownerKey, ['b'])).rejects.toThrow(
      'Bot 服务暂不可用',
    )
    checks.bot.mockReturnValueOnce(undefined)
    await expect(erase()).rejects.toThrow('Bot 服务暂不可用')
    await expect(erase('b')).rejects.toThrow('已变化')
    checks.references.mockImplementationOnce(async () => {
      await service.setActiveLocalWorkspace(workspaceB)
      await service.setActiveLocalWorkspace(workspaceA)
      return new Set()
    })
    await expect(erase()).rejects.toThrow('已变化')
    checks.references.mockImplementationOnce(async () => {
      owner = 'other'
      return new Set()
    })
    await expect(erase()).rejects.toThrow('已变化')
    owner = ownerKey
    checks.references.mockRejectedValueOnce(Error('交办索引不可用'))
    await expect(erase()).rejects.toThrow('交办索引不可用')
    await service.setSection(
      workspaceA,
      'agentConversations',
      { ...initial, conversations: { b: { ...archived, archivedAt: null } } },
      ownerKey,
    )
    const path = conversationBodyStore.conversationFilePath(
      service['getProjectConversationsDirPath'](workspaceA, ownerKey),
      'b',
    )
    await writeFile(path, '{broken')
    await expect(erase()).rejects.toThrow('无法核验')
    expect(await readFile(path + '.bak', 'utf8')).toContain('"archivedAt"')
  })

  it('keeps both copies during an incomplete migration and vetoes a body replaced during the final check', async () => {
    const checks = {
      owner: () => ownerKey,
      references: vi.fn(async () => new Set<string>()),
      bot: () => false,
      busy: () => false,
    }
    service = new WorkspaceStateService(undefined, checks)
    await service.loadState()
    await service.setActiveLocalWorkspace(workspaceA)
    const archived = { ...initial.conversations.b, archivedAt: 1 }
    await service.setSection(
      workspaceA,
      'agentConversations',
      { ...initial, conversations: { ...initial.conversations, b: archived } },
      ownerKey,
    )
    const erase = () =>
      service.setSection(workspaceA, 'agentConversations', removed, ownerKey, {
        conversationHistoryMutation: {
          ...deletion.conversationHistoryMutation,
          expectedArchivedAt: 1,
          expectedGeneration: service.getActivation().generation,
        },
      })
    const primary = conversationBodyStore.conversationFilePath(
      service['getProjectConversationsDirPath'](workspaceA, ownerKey),
      'b',
    )
    const copy = service['getCentralConversationsDirPath'](workspaceId(workspaceA, ownerKey))
    await writeConversationBody(copy, 'b', null, { ...archived, archivedAt: null })
    await expect(erase()).rejects.toThrow('迁移副本')
    expect(JSON.parse(await readFile(primary, 'utf8')).conversation.archivedAt).toBe(1)
    expect(
      JSON.parse(await readFile(conversationBodyStore.conversationFilePath(copy, 'b'), 'utf8'))
        .conversation.archivedAt,
    ).toBeNull()
    await rm(copy, { recursive: true })
    checks.references.mockResolvedValueOnce(new Set()).mockImplementationOnce(async () => {
      const value = JSON.parse(await readFile(primary, 'utf8'))
      value.conversation.archivedAt = null
      await writeFile(primary, JSON.stringify(value))
      return new Set()
    })
    await expect(erase()).rejects.toThrow('已变化')
    expect(await service.indexedConversationIds(workspaceA, ownerKey, ['b'])).toEqual(
      new Set(['b']),
    )
    expect(JSON.parse(await readFile(primary, 'utf8')).conversation.archivedAt).toBeNull()
  })

  it.each(['project', 'central', 'fallback'])(
    'notifies once after committing both index and body in %s',
    async (mode) => {
      service = new WorkspaceStateService()
      await service.loadState()
      if (mode === 'fallback') await writeFile(join(workspaceA, '.cclink-studio'), 'blocked')
      const key = mode === 'central' ? null : workspaceA
      const save = (value: unknown, options?: typeof deletion) =>
        service.setSection(key, 'agentConversations', value, ownerKey, options)
      const listener = vi.fn()
      const off = service.onConversationDeleted(listener)
      service.onConversationDeleted(async () => {
        throw Error('cleanup unavailable')
      })
      await save(initial)
      await save({
        ...initial,
        conversations: { b: { ...initial.conversations.b, archivedAt: 1 } },
      })
      await service.setSection(key, 'agentConversations', initial, ownerKey, {
        conversationHistoryMutation: { type: 'clear-messages', conversationId: 'b' },
      })
      expect(listener).not.toHaveBeenCalled()
      const saved = await save(removed, deletion)
      expect(saved.sections.agentConversations).toMatchObject({ conversationOrder: ['a'] })
      expect(listener).toHaveBeenCalledExactlyOnceWith({
        workspaceKey: key,
        ownerKey,
        conversationId: 'b',
      })
      if (mode === 'project') {
        expect(await service.conversationAbsent(workspaceA, ownerKey, 'b')).toBe(true)
        expect(await service.conversationAbsent(workspaceA, ownerKey, 'a')).toBe(false)
        expect(await service.conversationAbsent(workspaceA, 'local:other', 'b')).toBe(false)
      }
      await save(removed, deletion)
      expect(listener).toHaveBeenCalledOnce()
      off()
      await save(initial)
      await save(removed, deletion)
      expect(listener).toHaveBeenCalledOnce()
    },
  )

  it.each(['project', 'central', 'fallback'])(
    'publishes once on successful retry after body deletion failed in %s, outside the write queue',
    async (mode) => {
      service = new WorkspaceStateService()
      await service.loadState()
      const key = mode === 'central' ? null : workspaceA
      if (mode === 'fallback') await writeFile(join(workspaceA, '.cclink-studio'), 'blocked')
      await service.setSection(key, 'agentConversations', initial, ownerKey)
      const listener = vi.fn(() => service['workspaceQueues'].size)
      service.onConversationDeleted(() => {
        listener()
      })
      const remove = () =>
        service.setSection(key, 'agentConversations', removed, ownerKey, deletion)
      vi.mocked(conversationBodyStore.deleteConversationBody).mockRejectedValueOnce(Error('busy'))
      await expect(remove()).rejects.toThrow('busy')
      expect(listener).not.toHaveBeenCalled()
      await remove()
      await remove()
      expect(listener).toHaveBeenCalledOnce()
      expect(listener).toHaveReturnedWith(0)
    },
  )

  it('requires a verified primary and no unindexed bodies or backups to prove absence', async () => {
    service = new WorkspaceStateService()
    await service.loadState()
    await service.setSection(workspaceA, 'agentConversations', initial, ownerKey)
    await service.setSection(workspaceA, 'agentConversations', removed, ownerKey, deletion)
    const { getProjectStateFilePath } = await import('./workspace-state-storage')
    const path = getProjectStateFilePath(workspaceA, ownerKey)
    const absent = () => service.conversationAbsent(workspaceA, ownerKey, 'b')
    expect(await absent()).toBe(true)
    const dir = join(tempDir, 'workspace-conversations', workspaceId(workspaceA, ownerKey))
    await writeConversationBody(dir, 'b', null, initial.conversations.b)
    const body = conversationBodyStore.conversationFilePath(dir, 'b')
    expect(await absent()).toBe(false)
    await rename(body, body + '.bak')
    expect(await absent()).toBe(false)
    await rm(body + '.bak')
    await rename(path, path + '.bak')
    expect(await absent()).toBe(false)
  })

  it.each(['project', 'central', 'commit', 'incomplete', 'switch'])(
    'does not publish failed or incomplete deletions (%s)',
    async (mode) => {
      service = new WorkspaceStateService()
      await service.loadState()
      const key = mode === 'central' || mode === 'commit' ? null : workspaceA
      const listener = vi.fn()
      service.onConversationDeleted(listener)
      await service.setSection(key, 'agentConversations', initial, ownerKey)
      if (mode === 'commit') fault.rename = join(tempDir, 'workspace-state.json')
      else if (mode === 'incomplete' || mode === 'switch') {
        const { getProjectStateFilePath } = await import('./workspace-state-storage')
        fault.rename = getProjectStateFilePath(workspaceA, ownerKey)
        if (mode === 'incomplete')
          vi.mocked(conversationBodyStore.readAllConversations).mockRejectedValueOnce(
            Error('incomplete'),
          )
      } else
        vi.mocked(conversationBodyStore.deleteConversationBody).mockRejectedValueOnce(
          Error('body failed'),
        )
      const write = service.setSection(key, 'agentConversations', removed, ownerKey, deletion)
      if (mode === 'incomplete' || mode === 'switch') {
        await write
        expect(fault.count).toBeGreaterThan(0)
      } else await expect(write).rejects.toThrow()
      expect(listener).not.toHaveBeenCalled()
      if (key) expect(await service.conversationAbsent(key, ownerKey, 'b')).toBe(false)
    },
  )
})
it('publishes committed project strip deltas, tolerates activation gaps and ignores switches', async () => {
  const service = new WorkspaceStateService()
  await service.loadState()
  const listener = vi.fn()
  const off = service.onLocalProjectsChanged(listener)
  const strip = (...openProjectPaths: string[]) =>
    service.setSection(null, 'projectStrip', { version: 3, openProjectPaths }, null)
  try {
    await service.setActiveLocalWorkspace(workspaceA)
    await service.setActiveLocalWorkspace(workspaceB)
    await strip(workspaceA, workspaceB)
    await service.setActiveLocalWorkspace(null)
    await strip(workspaceB)
    await strip(workspaceA, workspaceB)
    expect(service.listOpenLocalProjects()).toEqual([workspaceA, workspaceB])
    await service.setActiveLocalWorkspace(workspaceB)
    await strip(workspaceB)
    await strip()
    await service.setActiveLocalWorkspace(null)
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(4), { timeout: 2500 })
    expect(listener.mock.calls.map((c) => c[0])).toEqual([
      { opened: [workspaceA], closed: [] },
      { opened: [workspaceB], closed: [] },
      { opened: [], closed: [workspaceA] },
      { opened: [], closed: [workspaceB] },
    ])
  } finally {
    off()
  }
})
it('does not convert failed central reads to closures', async () => {
  await writeFile(join(tempDir, 'workspace-state.json'), '{')
  const service = new WorkspaceStateService()
  await service.loadState()
  const listener = vi.fn()
  const off = service.onLocalProjectsChanged(listener)
  await service.setActiveLocalWorkspace(workspaceA).catch(() => {})
  expect(listener).not.toHaveBeenCalled()
  off()
})
