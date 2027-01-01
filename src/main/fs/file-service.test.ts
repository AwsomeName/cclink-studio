import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { presentationPreviewSchema } from '../../shared/ipc/fs-schema'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  realpath,
  lstat,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  home: '',
  trashItem: vi.fn(async () => {}),
  showItemInFolder: vi.fn(),
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.home,
  },
  shell: {
    trashItem: electronMock.trashItem,
    showItemInFolder: electronMock.showItemInFolder,
  },
}))

import { FileService } from './file-service'

let tempDir = ''

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-studio-fs-'))
  electronMock.home = tempDir
  electronMock.trashItem.mockClear()
  electronMock.showItemInFolder.mockClear()
})

afterEach(async () => {
  if (tempDir) await rm(tempDir, { recursive: true, force: true })
})

function createFileService(): FileService {
  return new FileService({ getActiveWorkspace: () => tempDir })
}

it('keeps the canonical Bot write boundary when an approved directory becomes a link', async () => {
  const service = createFileService()
  const root = await realpath(tempDir)
  const picked = join(root, 'picked')
  const elsewhere = join(root, 'elsewhere')
  await mkdir(picked)
  await mkdir(elsewhere)
  const access = {
    trustedWorkspace: {
      kind: 'local' as const,
      rootPath: picked,
      writeBoundary: { root: picked, protectedPaths: [] },
    },
  }
  await rename(picked, join(root, 'original'))
  await symlink(elsewhere, picked)
  await expect(
    service.withAccess(access, () => service.mkdirEntries({ paths: ['new'] })),
  ).rejects.toThrow('OUTSIDE_WORKSPACE')
  expect(await readdir(elsewhere)).toEqual([])
})

describe('linked directories in the local file tree', () => {
  async function fixture() {
    const workspace = join(tempDir, 'project')
    const outside = join(tempDir, 'notes')
    const link = join(workspace, '研发日记')
    const grants = join(tempDir, 'private-state', 'links.json')
    await Promise.all([mkdir(workspace), mkdir(outside)])
    await writeFile(join(outside, 'note.md'), '# Original')
    await symlink(outside, link)
    const service = new FileService({
      getActiveWorkspace: () => workspace,
      linkedDirectoryGrantsPath: grants,
    })
    const ui = <T>(operation: () => T) => service.withAccess({ rendererId: 7 }, operation)
    return { workspace, outside, link, grants, service, ui }
  }

  it('grants external files only to the full-access Agent call, including a Bot desk', async () => {
    const { workspace, outside, link, service, ui } = await fixture()
    for (const desk of [
      undefined,
      { workspace, readRoots: [], deniedRoots: [join(await realpath(outside), 'private')] },
    ]) {
      await service.withAccess(
        {
          trustedWorkspace: {
            kind: 'local',
            rootPath: workspace,
            fullLocalAccess: true,
            ...(desk
              ? { writeBoundary: { root: workspace, protectedPaths: desk.deniedRoots } }
              : {}),
          },
          ownerDeskFiles: desk,
        },
        async () => {
          expect(await service.readDir(link)).toContainEqual(
            expect.objectContaining({ name: 'note.md' }),
          )
          const file = join(link, 'note.md')
          const opened = await service.readTextDocument(file)
          expect(
            await service.saveTextDocument({
              filePath: file,
              expectedHash: opened.hash,
              content: 'saved',
            }),
          ).toMatchObject({ status: 'saved' })
          expect((await service.readFile(join(outside, 'note.md'))).content).toBe('saved')
          await service.mkdirEntries({ paths: [join(outside, 'new', 'nested')] })
          if (desk)
            await expect(service.createFile(join(link, 'private'))).rejects.toThrow(
              'OUTSIDE_WORKSPACE',
            )
        },
      )
    }
    await expect(ui(() => service.readDir(link))).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(service.readDir(link)).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('lists directory links and supports approved browse, read, save and restart', async () => {
    const { workspace, outside, link, grants, service, ui } = await fixture()
    expect(await ui(() => service.readDir(workspace))).toContainEqual({
      name: '研发日记',
      path: link,
      type: 'directory',
      symbolicLink: { target: await realpath(outside) },
    })
    await expect(ui(() => service.readDir(link))).rejects.toThrow('OUTSIDE_WORKSPACE')
    const confirm = vi.fn(async () => true)
    await expect(ui(() => service.authorizeLinkedDirectory(link, confirm))).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledWith(await realpath(outside))
    expect(await ui(() => service.readDir(link))).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'note.md' })]),
    )
    const file = join(link, 'note.md')
    const opened = await ui(() => service.readTextDocument(file))
    expect(
      await ui(() =>
        service.saveTextDocument({
          filePath: file,
          expectedHash: opened.hash,
          content: '# Edited',
        }),
      ),
    ).toMatchObject({ status: 'saved' })
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('# Edited')
    await ui(() => service.createFile(join(link, 'new.txt')))
    expect((await stat(join(outside, 'new.txt'))).isFile()).toBe(true)
    const restarted = new FileService({
      getActiveWorkspace: () => workspace,
      linkedDirectoryGrantsPath: grants,
    })
    await expect(
      restarted.withAccess({ rendererId: 8 }, () =>
        restarted.authorizeLinkedDirectory(link, confirm),
      ),
    ).resolves.toBe(true)
    expect(confirm).toHaveBeenCalledTimes(1)
    await expect(
      restarted.withAccess({ rendererId: 8 }, () => restarted.readTextDocument(file)),
    ).resolves.toMatchObject({ content: '# Edited' })
    expect((await stat(grants)).mode & 0o777).toBe(0o600)
  })

  it('names the first unauthorized link so the UI can re-authorize instead of failing silently', async () => {
    const { workspace, outside, link, service, ui } = await fixture()
    await mkdir(join(outside, 'deep'))
    const file = join(link, 'deep', 'note.md')
    await writeFile(join(outside, 'deep', 'note.md'), '# Deep')
    await expect(ui(() => service.readDir(link))).rejects.toThrow(
      `OUTSIDE_WORKSPACE: LINK_AUTH_REQUIRED: 链接目录需要重新授权: ${link}`,
    )
    await expect(ui(() => service.readTextDocument(file))).rejects.toThrow(
      `LINK_AUTH_REQUIRED: 链接目录需要重新授权: ${link}`,
    )
    // Agent / 非交互访问不提示授权，保持普通越界错误
    await expect(
      service.withAccess(
        { rendererId: 7, trustedWorkspace: { kind: 'local', rootPath: workspace } },
        () => service.readDir(link),
      ),
    ).rejects.toThrow(/^OUTSIDE_WORKSPACE: 路径的真实目标/)

    await ui(() => service.authorizeLinkedDirectory(link, async () => true))
    const secrets = join(tempDir, 'secrets')
    await mkdir(secrets)
    await symlink(secrets, join(outside, 'nested'))
    await expect(ui(() => service.readDir(join(link, 'nested')))).rejects.toThrow(
      `LINK_AUTH_REQUIRED: 链接目录需要重新授权: ${join(link, 'nested')}`,
    )
  })

  it('does not extend grants to Agent runs, direct external paths or another workspace', async () => {
    const { workspace, outside, link, grants, service, ui } = await fixture()
    await ui(() => service.authorizeLinkedDirectory(link, async () => true))
    await expect(service.readDir(link)).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.withAccess(
        { rendererId: 7, trustedWorkspace: { kind: 'local', rootPath: workspace } },
        () => service.readDir(link),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(ui(() => service.readFile(join(outside, 'note.md')))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    const other = join(tempDir, 'other')
    await mkdir(other)
    await symlink(outside, join(other, 'notes'))
    const otherService = new FileService({
      getActiveWorkspace: () => other,
      linkedDirectoryGrantsPath: grants,
    })
    await expect(
      otherService.withAccess({ rendererId: 7 }, () => otherService.readDir(join(other, 'notes'))),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('requires new approval after a link changes and rejects nested escapes', async () => {
    const { outside, link, service, ui } = await fixture()
    const other = join(tempDir, 'secrets')
    await mkdir(other)
    await writeFile(join(other, 'secret.txt'), 'secret')
    await symlink(other, join(outside, 'nested'))
    await ui(() => service.authorizeLinkedDirectory(link, async () => true))
    await expect(ui(() => service.readFile(join(link, 'nested', 'secret.txt')))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    await rm(link)
    await symlink(other, link)
    await expect(ui(() => service.readDir(link))).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(ui(() => service.writeFile(join(link, 'secret.txt'), 'changed'))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    expect(await readFile(join(other, 'secret.txt'), 'utf8')).toBe('secret')
  })

  it('rejects cancellation, changes during confirmation and a workspace switch', async () => {
    const { workspace, outside, link, service, ui } = await fixture()
    expect(await ui(() => service.authorizeLinkedDirectory(link, async () => false))).toBe(false)
    await expect(ui(() => service.readDir(link))).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      ui(() =>
        service.authorizeLinkedDirectory(link, async () => {
          await rename(link, `${link}-old`)
          await symlink(outside, link)
          return true
        }),
      ),
    ).rejects.toThrow('LINK_CHANGED')
    let active = workspace
    const switching = new FileService({ getActiveWorkspace: () => active })
    await expect(
      switching.withAccess({ rendererId: 7 }, () =>
        switching.authorizeLinkedDirectory(link, async () => {
          active = outside
          return true
        }),
      ),
    ).rejects.toThrow('STALE_WORKSPACE')
  })

  it('opens internal directory links without confirmation and labels broken/cyclic links', async () => {
    const { workspace, service, ui } = await fixture()
    const folder = join(workspace, 'folder')
    await mkdir(folder)
    await writeFile(join(folder, 'inside.txt'), 'inside')
    const internal = join(workspace, 'internal')
    await symlink(folder, internal)
    await symlink(workspace, join(folder, 'cycle'))
    await symlink(join(tempDir, 'missing'), join(workspace, 'broken'))
    const confirm = vi.fn(async () => true)
    expect(await ui(() => service.authorizeLinkedDirectory(internal, confirm))).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    expect(await ui(() => service.readFile(join(internal, 'inside.txt')))).toMatchObject({
      content: 'inside',
    })
    expect(await ui(() => service.readDir(workspace))).toContainEqual(
      expect.objectContaining({
        name: 'broken',
        symbolicLink: { error: '链接目标不存在', rawTarget: join(tempDir, 'missing') },
      }),
    )
    expect(await ui(() => service.readDir(internal))).toContainEqual(
      expect.objectContaining({
        name: 'cycle',
        symbolicLink: { error: '链接循环或目标不可访问', rawTarget: workspace },
      }),
    )
    await expect(ui(() => service.readDir(join(internal, 'cycle')))).rejects.toThrow('LINK_CYCLE')
  })

  it('renames and removes only the link entry, including without target authorization', async () => {
    const { workspace, outside, link, service, ui } = await fixture()
    const renamed = join(workspace, 'renamed')
    await ui(() => service.rename(link, renamed))
    expect((await lstat(renamed)).isSymbolicLink()).toBe(true)
    await ui(() => service.trashPath({ workspacePath: workspace, targetPath: renamed }))
    expect(electronMock.trashItem).toHaveBeenCalledWith(renamed)
    await ui(() => service.delete(renamed))
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('# Original')
  })
})

describe('FileService', () => {
  it('searches deep workspace paths, skips ignored directories and symlinks, and reports truncation', async () => {
    const workspace = join(tempDir, 'workspace')
    const outside = join(tempDir, 'outside')
    const deep = join(workspace, 'one', 'two', 'three', 'four', 'five')
    await Promise.all([mkdir(deep, { recursive: true }), mkdir(outside)])
    await Promise.all([
      writeFile(join(deep, 'deep-canary.txt'), 'deep'),
      mkdir(join(workspace, 'node_modules')),
      writeFile(join(outside, 'outside-canary.txt'), 'outside'),
    ])
    await writeFile(join(workspace, 'node_modules', 'ignored-canary.txt'), 'ignored')
    await symlink(outside, join(workspace, 'linked-outside'))
    const service = new FileService({ getActiveWorkspace: () => workspace })

    const deepResult = await service.searchWorkspace({
      workspaceKey: workspace,
      generation: 3,
      requestId: '4eab7167-728c-4a62-b55a-70b7eab0640d',
      query: 'canary',
    })
    expect(deepResult.results.map((entry) => entry.name)).toEqual(['deep-canary.txt'])
    expect(deepResult).toMatchObject({ generation: 3, truncated: false })

    await Promise.all([
      writeFile(join(workspace, 'canary-a.txt'), 'a'),
      writeFile(join(workspace, 'canary-b.txt'), 'b'),
    ])
    const limited = await service.searchWorkspace({
      workspaceKey: workspace,
      generation: 4,
      requestId: '0d91f44f-24f4-45f2-833f-0a729caf3465',
      query: 'canary',
      maxResults: 1,
    })
    expect(limited.results).toHaveLength(1)
    expect(limited.truncated).toBe(true)
  })

  it('limits text hits to the active project or requested registered roots and ignores links and hidden content', async () => {
    const [current, other, outside] = ['current', 'other', 'outside'].map((name) =>
      join(tempDir, name),
    )
    for (const dir of [current, other, outside]) {
      await mkdir(dir)
      await writeFile(join(dir, 'example.ts'), 'first\nconst word="SearchNeedle"')
      await writeFile(join(dir, '.private.md'), 'SearchNeedle')
    }
    await symlink(join(outside, 'example.ts'), join(current, 'link.ts'))
    const service = new FileService({
      getActiveWorkspace: () => current,
      listRegisteredWorkspaces: () => [current, other],
    })
    const request = {
      workspaceKey: current,
      requestId: 'query',
      generation: 1,
      query: 'searchneedle',
      includeText: true,
      projectPaths: [other, outside],
    }
    const a = await service.searchWorkspace({ ...request, scope: 'current' })
    expect(a.results).toMatchObject([{ root: current, line: 2, name: 'example.ts' }])
    const b = await service.withAccess({ rendererId: 3 }, () =>
      service.searchWorkspace({ ...request, scope: 'registered' }),
    )
    expect(b.results.map((hit) => hit.root)).toEqual([current, other])
    expect(b.results[1].snippet).toContain('SearchNeedle')
    await expect(service.searchWorkspace({ ...request, scope: 'registered' })).rejects.toThrow(
      '工作台',
    )
  })

  it('rejects a search bound to another or switched workspace', async () => {
    const workspaceA = join(tempDir, 'workspace-a')
    const workspaceB = join(tempDir, 'workspace-b')
    await Promise.all([mkdir(workspaceA), mkdir(workspaceB)])
    let activeWorkspace = workspaceA
    const service = new FileService({ getActiveWorkspace: () => activeWorkspace })

    await expect(
      service.searchWorkspace({
        workspaceKey: workspaceB,
        generation: 1,
        requestId: 'fab51b8d-9ab7-43bd-8ddf-1836f7aa4b68',
        query: 'x',
      }),
    ).rejects.toThrow('STALE_WORKSPACE')
    activeWorkspace = workspaceB
    await expect(
      service.searchWorkspace({
        workspaceKey: workspaceA,
        generation: 1,
        requestId: '3475c868-9078-423d-98e6-e4b614993012',
        query: 'x',
      }),
    ).rejects.toThrow('STALE_WORKSPACE')
  })

  it('persists relocation intent before disk changes and recovers it after service restart', async () => {
    const workspace = join(tempDir, 'workspace')
    const journalPath = join(tempDir, 'user-data', 'relocations.json')
    await mkdir(workspace)
    const sourcePath = join(workspace, 'old.md')
    const targetPath = join(workspace, 'new.md')
    await writeFile(sourcePath, 'draft')
    const input = {
      operationId: 'file-relocation-100-1',
      workspacePath: workspace,
      moves: [{ sourcePath, targetPath }],
    }
    const first = new FileService({
      getActiveWorkspace: () => workspace,
      relocationJournalPath: journalPath,
    })
    await first.beginFileRelocation(input)
    await rename(sourcePath, targetPath)

    const restarted = new FileService({
      getActiveWorkspace: () => workspace,
      relocationJournalPath: journalPath,
    })
    await expect(restarted.listPendingFileRelocations(workspace)).resolves.toMatchObject([
      { operationId: input.operationId, state: 'disk-committed', moves: input.moves },
    ])
    await restarted.removeFileRelocation(input.operationId)
    await expect(restarted.listPendingFileRelocations(workspace)).resolves.toEqual([])
  })

  it('enforces the active workspace for existing and not-yet-created paths', async () => {
    const workspaceA = join(tempDir, 'workspace-a')
    const workspaceB = join(tempDir, 'workspace-b')
    await Promise.all([mkdir(workspaceA), mkdir(workspaceB)])
    const fileA = join(workspaceA, 'a.txt')
    const fileB = join(workspaceB, 'b.txt')
    await Promise.all([writeFile(fileA, 'a'), writeFile(fileB, 'b')])
    const service = new FileService({ getActiveWorkspace: () => workspaceA })

    await expect(service.readFile(fileA)).resolves.toMatchObject({ content: 'a' })
    await expect(service.readFile(fileB)).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(service.writeFile(join(workspaceB, 'new.txt'), 'escape')).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
  })

  it('rejects symlink escapes and final-component symlinks', async () => {
    const workspace = join(tempDir, 'workspace')
    const outside = join(tempDir, 'outside')
    await Promise.all([mkdir(workspace), mkdir(outside)])
    const outsideFile = join(outside, 'secret.txt')
    const insideFile = join(workspace, 'inside.txt')
    await Promise.all([writeFile(outsideFile, 'secret'), writeFile(insideFile, 'inside')])
    const outsideLink = join(workspace, 'outside-link.txt')
    const insideLink = join(workspace, 'inside-link.txt')
    const outsideDirectoryLink = join(workspace, 'outside-directory')
    await Promise.all([
      symlink(outsideFile, outsideLink),
      symlink(insideFile, insideLink),
      symlink(outside, outsideDirectoryLink),
    ])
    const service = new FileService({ getActiveWorkspace: () => workspace })

    await expect(service.readFile(outsideLink)).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.writeFile(join(outsideDirectoryLink, 'new.txt'), 'escape'),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(service.readFile(insideLink)).rejects.toThrow()
  })

  it('binds short-lived picker capabilities to one renderer and exact path', async () => {
    const workspace = join(tempDir, 'workspace')
    const outside = join(tempDir, 'outside')
    await Promise.all([mkdir(workspace), mkdir(outside)])
    const selected = join(outside, 'selected.txt')
    const sibling = join(outside, 'sibling.txt')
    await Promise.all([writeFile(selected, 'selected'), writeFile(sibling, 'sibling')])
    let now = 1_000
    const service = new FileService({ getActiveWorkspace: () => workspace, now: () => now })
    service.registerPickerSelection(7, [selected], 'file-read')

    await expect(
      service.withAccess({ rendererId: 7 }, () => service.readFile(selected)),
    ).resolves.toMatchObject({ content: 'selected' })
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.writeFile(selected, 'changed')),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.withAccess({ rendererId: 8 }, () => service.readFile(selected)),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.readFile(sibling)),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')

    service.registerPickerSelection(7, [selected], 'file-write')
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.writeFile(selected, 'changed')),
    ).resolves.toBeUndefined()
    await expect(readFile(selected, 'utf-8')).resolves.toBe('changed')

    now += 2 * 60 * 1000 + 1
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.readFile(selected)),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('keeps a Run bound to its startup workspace after the visible workspace switches', async () => {
    const workspaceA = join(tempDir, 'workspace-a')
    const workspaceB = join(tempDir, 'workspace-b')
    await Promise.all([mkdir(workspaceA), mkdir(workspaceB)])
    const fileA = join(workspaceA, 'a.txt')
    const fileB = join(workspaceB, 'b.txt')
    await Promise.all([writeFile(fileA, 'a'), writeFile(fileB, 'b')])
    let activeWorkspace = workspaceA
    const service = new FileService({ getActiveWorkspace: () => activeWorkspace })

    await service.withAccess(
      {
        trustedWorkspace: {
          kind: 'local',
          rootPath: workspaceA,
        },
      },
      async () => {
        activeWorkspace = workspaceB
        await expect(service.readFile(fileA)).resolves.toMatchObject({ content: 'a' })
        await expect(service.readFile(fileB)).rejects.toThrow('OUTSIDE_WORKSPACE')
        await expect(service.rename(fileA, join(workspaceB, 'moved.txt'))).rejects.toThrow(
          'OUTSIDE_WORKSPACE',
        )
      },
    )
  })

  it('requires a picker workspace capability before activation', async () => {
    const workspace = join(tempDir, 'selected-workspace')
    await mkdir(workspace)
    const filePath = join(workspace, 'README.md')
    await writeFile(filePath, '# Selected')
    const service = new FileService({ getActiveWorkspace: () => null })

    expect(service.canActivateWorkspace(7, workspace)).toBe(false)
    service.registerPickerSelection(7, [workspace], 'workspace')
    expect(service.canActivateWorkspace(7, workspace)).toBe(true)
    const nestedWorkspace = join(workspace, 'nested')
    await mkdir(nestedWorkspace)
    expect(service.canActivateWorkspace(7, nestedWorkspace)).toBe(true)
    expect(service.canActivateWorkspace(8, workspace)).toBe(false)
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.readDir(workspace)),
    ).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ name: 'README.md' })]))
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.readFile(filePath)),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.withAccess({ rendererId: 7 }, () => service.writeFile(filePath, 'changed')),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(service.consumeWorkspaceActivation(7, workspace)).toBe(true)
    expect(service.consumeWorkspaceActivation(7, workspace)).toBe(true)
  })

  it('reactivates a local project after switching away and its picker grant expires', async () => {
    const workspace = join(tempDir, 'selected-workspace')
    await mkdir(workspace)
    let now = 1_000
    let activeWorkspace: string | null = null
    const service = new FileService({ getActiveWorkspace: () => activeWorkspace, now: () => now })

    service.registerPickerSelection(7, [workspace], 'workspace')
    expect(service.consumeWorkspaceActivation(7, workspace)).toBe(true)
    activeWorkspace = workspace

    // Switching to a remote/global workspace clears the active local root. The
    // already-open project must not fall back to the expiring picker grant.
    activeWorkspace = null

    now += 10 * 60 * 1000
    expect(service.canActivateWorkspace(7, workspace)).toBe(true)
    expect(service.consumeWorkspaceActivation(7, workspace)).toBe(true)
    expect(service.canActivateWorkspace(8, workspace)).toBe(false)

    service.releaseRendererCapabilities(7)
    expect(service.canActivateWorkspace(7, workspace)).toBe(false)
  })

  it('does not keep an unused picker project grant after its expiry', async () => {
    const workspace = join(tempDir, 'unopened-workspace')
    await mkdir(workspace)
    let now = 1_000
    const service = new FileService({ getActiveWorkspace: () => null, now: () => now })

    service.registerPickerSelection(7, [workspace], 'workspace')
    now += 10 * 60 * 1000

    expect(service.canActivateWorkspace(7, workspace)).toBe(false)
    expect(service.consumeWorkspaceActivation(7, workspace)).toBe(false)
  })

  it('creates files exclusively without truncating an existing target', async () => {
    const service = createFileService()
    const nestedPath = join(tempDir, 'notes', 'new.md')

    await service.createFile(nestedPath)
    await expect(readFile(nestedPath, 'utf-8')).resolves.toBe('')
    await writeFile(nestedPath, '# Existing content', 'utf-8')

    await expect(service.createFile(nestedPath)).rejects.toThrow('EEXIST')
    await expect(readFile(nestedPath, 'utf-8')).resolves.toBe('# Existing content')
  })

  it('moves files without overwriting an existing target', async () => {
    const service = createFileService()
    const sourceDir = join(tempDir, 'source')
    const targetDir = join(tempDir, 'target')
    await mkdir(sourceDir)
    await mkdir(targetDir)
    const sourcePath = join(sourceDir, 'note.md')
    const targetPath = join(targetDir, 'note.md')
    await writeFile(sourcePath, 'source', 'utf-8')

    await service.move(sourcePath, targetPath)

    await expect(readFile(targetPath, 'utf-8')).resolves.toBe('source')
    await writeFile(sourcePath, 'new source', 'utf-8')
    await expect(service.move(sourcePath, targetPath)).rejects.toThrow('EEXIST')
    await expect(readFile(targetPath, 'utf-8')).resolves.toBe('source')
    await expect(readFile(sourcePath, 'utf-8')).resolves.toBe('new source')
  })

  it('renames files without overwriting an existing target', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'source.txt')
    const targetPath = join(tempDir, 'target.txt')
    await writeFile(sourcePath, 'source', 'utf-8')
    await writeFile(targetPath, 'target', 'utf-8')

    await expect(service.rename(sourcePath, targetPath)).rejects.toThrow('EEXIST')
    await expect(readFile(sourcePath, 'utf-8')).resolves.toBe('source')
    await expect(readFile(targetPath, 'utf-8')).resolves.toBe('target')
  })

  it('copies files and directories without overwriting existing entries', async () => {
    const service = createFileService()
    const sourceFile = join(tempDir, 'note.txt')
    const sourceDir = join(tempDir, '资料')
    const targetDir = join(tempDir, 'archive')
    await writeFile(sourceFile, 'source', 'utf-8')
    await mkdir(sourceDir)
    await writeFile(join(sourceDir, 'nested.txt'), 'nested', 'utf-8')
    await mkdir(targetDir)

    const firstFileCopy = await service.copyEntry({
      sourceWorkspacePath: tempDir,
      sourcePath: sourceFile,
      targetWorkspacePath: tempDir,
      targetDirectory: tempDir,
    })
    const secondFileCopy = await service.copyEntry({
      sourceWorkspacePath: tempDir,
      sourcePath: sourceFile,
      targetWorkspacePath: tempDir,
      targetDirectory: tempDir,
    })
    const directoryCopy = await service.copyEntry({
      sourceWorkspacePath: tempDir,
      sourcePath: sourceDir,
      targetWorkspacePath: tempDir,
      targetDirectory: targetDir,
    })

    expect(firstFileCopy.destinationPath).toBe(join(tempDir, 'note 副本.txt'))
    expect(secondFileCopy.destinationPath).toBe(join(tempDir, 'note 副本 2.txt'))
    await expect(readFile(firstFileCopy.destinationPath, 'utf-8')).resolves.toBe('source')
    await expect(
      readFile(join(directoryCopy.destinationPath, 'nested.txt'), 'utf-8'),
    ).resolves.toBe('nested')
  })

  it('rejects copying a directory into itself or a descendant', async () => {
    const service = createFileService()
    const sourceDir = join(tempDir, 'docs')
    const childDir = join(sourceDir, 'archive')
    await mkdir(childDir, { recursive: true })

    await expect(
      service.copyEntry({
        sourceWorkspacePath: tempDir,
        sourcePath: sourceDir,
        targetWorkspacePath: tempDir,
        targetDirectory: childDir,
      }),
    ).rejects.toThrow('不能复制到自身或其子目录')
  })

  it('copies Markdown with its visible asset directory as an independent document', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'notes.md')
    const imagePath = join(tempDir, 'diagram.png')
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(sourcePath, imagePath)
    await service.saveTextDocument({
      filePath: sourcePath,
      content: `![diagram](${asset.relativePath})\n`,
      force: true,
    })

    const result = await service.copyEntry({
      sourceWorkspacePath: tempDir,
      sourcePath,
      targetWorkspacePath: tempDir,
      targetDirectory: tempDir,
    })

    expect(result.destinationPath).toBe(join(tempDir, 'notes 副本.md'))
    const copiedContent = await readFile(result.destinationPath, 'utf-8')
    const copiedImageReference = copiedContent.match(/!\[diagram\]\(([^)]+)\)/)?.[1]
    expect(copiedImageReference).toBeDefined()
    expect(decodeURI(copiedImageReference!)).toBe('notes 副本.assets/diagram.png')
    await expect(readFile(join(tempDir, 'notes 副本.assets', 'diagram.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
  })

  it('avoids an existing Markdown companion asset directory when choosing a copy name', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'notes.md')
    const imagePath = join(tempDir, 'diagram.png')
    const occupiedAssetDir = join(tempDir, 'notes 副本.assets')
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(sourcePath, imagePath)
    await service.saveTextDocument({
      filePath: sourcePath,
      content: `![diagram](${asset.relativePath})\n`,
      force: true,
    })
    await mkdir(occupiedAssetDir)
    await writeFile(join(occupiedAssetDir, 'keep.txt'), 'existing', 'utf-8')

    const result = await service.copyEntry({
      sourceWorkspacePath: tempDir,
      sourcePath,
      targetWorkspacePath: tempDir,
      targetDirectory: tempDir,
    })

    expect(result.destinationPath).toBe(join(tempDir, 'notes 副本 2.md'))
    expect(await readFile(result.destinationPath, 'utf-8')).toContain(
      'notes%20%E5%89%AF%E6%9C%AC%202.assets/diagram.png',
    )
    await expect(readFile(join(occupiedAssetDir, 'keep.txt'), 'utf-8')).resolves.toBe('existing')
    await expect(readFile(join(tempDir, 'notes 副本 2.assets', 'diagram.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
  })

  it('reads markdown as UTF-8 text', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'README.md')
    await writeFile(filePath, '# CCLink Studio', 'utf-8')

    await expect(service.readFile(filePath)).resolves.toEqual({
      content: '# CCLink Studio',
      encoding: 'utf-8',
    })
  })

  it('reads text documents with stable version fingerprints', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'README.md')
    await writeFile(filePath, '# CCLink Studio', 'utf-8')

    const first = await service.readTextDocument(filePath)
    const second = await service.readTextDocument(filePath)

    expect(first).toMatchObject({
      path: filePath,
      content: '# CCLink Studio',
      size: Buffer.byteLength('# CCLink Studio'),
    })
    expect(first.hash).toHaveLength(64)
    expect(second.hash).toBe(first.hash)
  })

  it('atomically saves text documents and reports external conflicts', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'README.md')
    await writeFile(filePath, 'version one', 'utf-8')
    const opened = await service.readTextDocument(filePath)

    await writeFile(filePath, 'external edit', 'utf-8')
    await expect(
      service.saveTextDocument({
        filePath,
        content: 'studio edit',
        expectedHash: opened.hash,
      }),
    ).resolves.toMatchObject({
      status: 'conflict',
      current: { content: 'external edit' },
    })
    await expect(readFile(filePath, 'utf-8')).resolves.toBe('external edit')

    await expect(
      service.saveTextDocument({
        filePath,
        content: 'studio edit',
        expectedHash: opened.hash,
        force: true,
      }),
    ).resolves.toMatchObject({
      status: 'saved',
      snapshot: { content: 'studio edit' },
    })
    await expect(readFile(filePath, 'utf-8')).resolves.toBe('studio edit')
  })

  it('copies and writes images into a non-overwriting document asset directory', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const sourcePath = join(tempDir, 'diagram.png')
    await writeFile(documentPath, '# Notes', 'utf-8')
    await writeFile(sourcePath, Buffer.from([1, 2, 3]))

    const imported = await service.importDocumentAsset(documentPath, sourcePath)
    const pasted = await service.saveDocumentAsset({
      documentPath,
      fileName: 'diagram.png',
      mimeType: 'image/png',
      content: Buffer.from([4, 5, 6]).toString('base64'),
      encoding: 'base64',
    })

    expect(imported.relativePath).toBe('notes.assets/diagram.png')
    expect(pasted.relativePath).toBe('notes.assets/diagram-1.png')
    await expect(readFile(imported.path)).resolves.toEqual(Buffer.from([1, 2, 3]))
    await expect(readFile(pasted.path)).resolves.toEqual(Buffer.from([4, 5, 6]))
    await expect(stat(join(tempDir, 'notes.assets', 'manifest.json'))).resolves.toBeDefined()
  })

  it('inserts generated Markdown illustrations with version and anchor protection', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'article.md')
    await writeFile(documentPath, '# Article\n\nFirst paragraph.\n\n## Details\n\nBody.\n', 'utf-8')
    const snapshot = await service.preflightMarkdownIllustrations({
      documentPath,
      illustrations: [
        { anchorText: '# Article', placement: 'after' },
        { anchorText: '## Details', placement: 'after' },
      ],
    })

    const result = await service.applyMarkdownIllustrations({
      documentPath,
      expectedHash: snapshot.hash,
      illustrations: [
        {
          fileName: 'cover',
          mimeType: 'image/png',
          content: Buffer.from([1, 2, 3]),
          alt: 'Cover',
          anchorText: '# Article',
          placement: 'after',
        },
        {
          fileName: 'details',
          mimeType: 'image/webp',
          content: Buffer.from([4, 5, 6]),
          alt: 'Details',
          anchorText: '## Details',
          placement: 'after',
        },
      ],
    })

    expect(result.assets.map((asset) => asset.relativePath)).toEqual([
      'article.assets/cover.png',
      'article.assets/details.webp',
    ])
    const content = await readFile(documentPath, 'utf-8')
    expect(content).toContain('![Cover](<article.assets/cover.png>)')
    expect(content).toContain('![Details](<article.assets/details.webp>)')
    expect(content).toContain('<!-- cclink-document:')
  })

  it('rejects stale or ambiguous Markdown illustration anchors before writing assets', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'article.md')
    await writeFile(documentPath, 'Repeated\n\nRepeated\n', 'utf-8')

    await expect(
      service.preflightMarkdownIllustrations({
        documentPath,
        illustrations: [{ anchorText: 'Repeated', placement: 'after' }],
      }),
    ).rejects.toThrow('锚点不唯一')

    const snapshot = await service.readTextDocument(documentPath)
    await writeFile(documentPath, 'Changed\n', 'utf-8')
    await expect(
      service.applyMarkdownIllustrations({
        documentPath,
        expectedHash: snapshot.hash,
        illustrations: [
          {
            fileName: 'image.png',
            mimeType: 'image/png',
            content: Buffer.from([1]),
            alt: 'Image',
            placement: 'end',
          },
        ],
      }),
    ).rejects.toThrow('文档已发生变化')
    await expect(stat(join(tempDir, 'article.assets'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('writes a controlled declaration and migrates legacy hidden Markdown assets safely', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const legacyDir = join(tempDir, '.assets', 'notes')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(join(legacyDir, 'old.png'), Buffer.from([1, 2, 3]))
    await writeFile(documentPath, '![old](.assets/notes/old.png)\n', 'utf-8')

    const saved = await service.saveTextDocument({
      filePath: documentPath,
      content: '![old](.assets/notes/old.png)\n',
      force: true,
    })

    expect(saved.status).toBe('saved')
    const content = await readFile(documentPath, 'utf-8')
    expect(content).toContain('<!-- cclink-document:')
    expect(content).toContain('![old](notes.assets/old.png)')
    await expect(readFile(join(tempDir, 'notes.assets', 'old.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
    await expect(stat(legacyDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('inspects missing, modified, and orphan Markdown resources', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const sourcePath = join(tempDir, 'diagram.png')
    await writeFile(documentPath, '# Notes\n', 'utf-8')
    await writeFile(sourcePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(documentPath, sourcePath)
    await service.saveTextDocument({
      filePath: documentPath,
      content: `![diagram](${asset.relativePath})\n![missing](notes.assets/missing.png)\n`,
      force: true,
    })
    await writeFile(asset.path, Buffer.from([9, 9, 9]))
    await writeFile(join(tempDir, 'notes.assets', 'orphan.png'), Buffer.from([4]))

    const inspection = await service.inspectMarkdownDocument(documentPath)

    expect(inspection.manifestStatus).toBe('current')
    expect(inspection.missingAssets).toEqual(['notes.assets/missing.png'])
    expect(inspection.modifiedAssets).toEqual(['diagram.png'])
    expect(inspection.orphanAssets).toEqual(['orphan.png'])
  })

  it('rebases loose images and links on Save As even without a managed asset directory', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'note.md')
    const targetPath = join(tempDir, 'sub', 'new.md')
    await mkdir(join(tempDir, 'images'))
    await writeFile(join(tempDir, 'images', 'a.png'), 'picture')
    await writeFile(join(tempDir, 'link.md'), 'link')
    const content = [
      '![甲](./images/a.png) <img src="images/a.png" alt="乙" width="180">',
      '[正文](./link.md?tab=1#part)',
      '[定义]: ./link.md',
      '![网络](https://example.org/a.png) [锚点](#here)',
      '\x60![示例](./images/a.png)\x60',
    ].join('\n\n')
    await writeFile(sourcePath, content)
    const copy = await service.saveMarkdownDocumentAs({ sourcePath, targetPath, content })
    expect(copy.copiedAssets).toBe(0)
    expect(await readFile(targetPath, 'utf8')).toBe(
      content
        .replace('./images/', '../images/')
        .replace('src="images/', 'src="../images/')
        .replaceAll('./link.md', '../link.md'),
    )
    expect((await service.inspectMarkdownDocument(targetPath)).missingAssets).toEqual([])
    expect(await readFile(sourcePath, 'utf8')).toBe(content)
  })

  it('keeps sized and plain images linked across Save As, rename and resource inspection', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'note.md')
    const targetPath = join(tempDir, 'archive', 'copy.md')
    const renamed = join(tempDir, 'archive', 'renamed.md')
    await writeFile(sourcePath, '# Notes\n')
    for (const name of ['a.png', 'b.png']) {
      const file = join(tempDir, name)
      await writeFile(file, Buffer.from(name))
      await service.importDocumentAsset(sourcePath, file)
    }
    const content =
      '<img src="note.assets/a.png" alt="甲" title="说明" width="208">![乙](note.assets/b.png)'
    await service.saveMarkdownDocumentAs({ sourcePath, targetPath, content })
    for (const [file, name] of [
      [targetPath, 'copy'],
      [renamed, 'renamed'],
    ]) {
      if (file === renamed)
        await service.relocateMarkdownDocument({ sourcePath: targetPath, targetPath: renamed })
      expect(await readFile(file, 'utf8')).toContain(
        content.replaceAll('note.assets', name + '.assets'),
      )
      expect(await service.inspectMarkdownDocument(file)).toMatchObject({
        missingAssets: [],
        orphanAssets: [],
        referencedAssets: ['a.png', 'b.png'],
      })
      expect(await readFile(join(tempDir, 'archive', name + '.assets', 'a.png'), 'utf8')).toBe(
        'a.png',
      )
    }
    expect(await readFile(join(tempDir, 'note.assets', 'a.png'), 'utf8')).toBe('a.png')
    await writeFile(renamed, '<img src="renamed.assets/gone.png" width="160">')
    expect((await service.inspectMarkdownDocument(renamed)).missingAssets).toEqual([
      'renamed.assets/gone.png',
    ])
  })

  it('saves a Markdown resource group under a new visible name', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'notes.md')
    const targetPath = join(tempDir, 'archive', 'renamed.md')
    const imagePath = join(tempDir, 'diagram.png')
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(sourcePath, imagePath)

    const result = await service.saveMarkdownDocumentAs({
      sourcePath,
      targetPath,
      content: `![diagram](${asset.relativePath})\n`,
    })

    expect(result.copiedAssets).toBe(1)
    expect(await readFile(targetPath, 'utf-8')).toContain('renamed.assets/diagram.png')
    await expect(
      readFile(join(tempDir, 'archive', 'renamed.assets', 'diagram.png')),
    ).resolves.toEqual(Buffer.from([1, 2, 3]))
  })

  it('merges legacy and visible assets before Save As without overwriting collisions', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'notes.md')
    const targetPath = join(tempDir, 'copy.md')
    const legacyDir = join(tempDir, '.assets', 'notes')
    const imagePath = join(tempDir, 'diagram.png')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(join(legacyDir, 'diagram.png'), Buffer.from([1]))
    await writeFile(imagePath, Buffer.from([2]))
    const visibleAsset = await service.importDocumentAsset(sourcePath, imagePath)

    const result = await service.saveMarkdownDocumentAs({
      sourcePath,
      targetPath,
      content: [
        '![legacy](.assets/notes/diagram.png)',
        `![visible](${visibleAsset.relativePath})`,
      ].join('\n'),
    })

    expect(result.copiedAssets).toBe(2)
    const targetContent = await readFile(targetPath, 'utf-8')
    expect(targetContent).toContain('![legacy](copy.assets/diagram-1.png)')
    expect(targetContent).toContain('![visible](copy.assets/diagram.png)')
    await expect(readFile(join(tempDir, 'copy.assets', 'diagram.png'))).resolves.toEqual(
      Buffer.from([2]),
    )
    await expect(readFile(join(tempDir, 'copy.assets', 'diagram-1.png'))).resolves.toEqual(
      Buffer.from([1]),
    )
  })

  it('relocates a Markdown file and its visible resource directory together', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'notes.md')
    const targetPath = join(tempDir, 'renamed.md')
    const imagePath = join(tempDir, 'diagram.png')
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(sourcePath, imagePath)
    await service.saveTextDocument({
      filePath: sourcePath,
      content: `![diagram](${asset.relativePath})\n`,
      force: true,
    })

    const result = await service.relocateMarkdownDocument({ sourcePath, targetPath })

    expect(result.newAssetDir).toBe(join(tempDir, 'renamed.assets'))
    expect(await readFile(targetPath, 'utf-8')).toContain('renamed.assets/diagram.png')
    await expect(stat(sourcePath)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(readFile(join(tempDir, 'renamed.assets', 'diagram.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
  })

  it('relocates encoded Chinese Markdown asset references', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, '旧文档.md')
    const targetPath = join(tempDir, '新文档.md')
    const imagePath = join(tempDir, '配图.png')
    await writeFile(sourcePath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(sourcePath, imagePath)
    await service.saveTextDocument({
      filePath: sourcePath,
      content: `![diagram](${asset.relativePath})\n`,
      force: true,
    })

    await service.relocateMarkdownDocument({ sourcePath, targetPath })

    expect(await readFile(targetPath, 'utf-8')).toContain(
      '%E6%96%B0%E6%96%87%E6%A1%A3.assets/%E9%85%8D%E5%9B%BE.png',
    )
    await expect(readFile(join(tempDir, '新文档.assets', '配图.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
  })

  it('exports a standard ZIP that expands to Markdown and visible resources', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const imagePath = join(tempDir, 'diagram.png')
    const zipPath = join(tempDir, 'notes-export.zip')
    await writeFile(documentPath, '# Notes\n', 'utf-8')
    await writeFile(imagePath, Buffer.from([1, 2, 3]))
    const asset = await service.importDocumentAsset(documentPath, imagePath)
    await service.saveTextDocument({
      filePath: documentPath,
      content: `![diagram](${asset.relativePath})\n`,
      force: true,
    })

    const exported = await service.exportMarkdownDocumentZip({
      documentPath,
      targetPath: zipPath,
    })
    const extracted = await service.extractZip(zipPath)

    expect(exported.entries).toBe(3)
    expect(await readdir(join(extracted.targetDir, 'notes'))).toEqual(['notes.assets', 'notes.md'])
    await expect(
      readFile(join(extracted.targetDir, 'notes', 'notes.assets', 'diagram.png')),
    ).resolves.toEqual(Buffer.from([1, 2, 3]))
  })

  it('refuses ZIP export when existing local references are outside the managed asset directory', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const externalPath = join(tempDir, 'external.png')
    const zipPath = join(tempDir, 'notes.zip')
    await writeFile(documentPath, '![external](external.png)\n', 'utf-8')
    await writeFile(externalPath, Buffer.from([1, 2, 3]))

    const inspection = await service.inspectMarkdownDocument(documentPath)

    expect(inspection.unmanagedLocalAssets).toEqual(['external.png'])
    await expect(
      service.exportMarkdownDocumentZip({ documentPath, targetPath: zipPath }),
    ).rejects.toThrow('本地引用不在 notes.assets 中')
    await expect(stat(zipPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('moves Markdown and its resources to the system trash when requested', async () => {
    const service = createFileService()
    const documentPath = join(tempDir, 'notes.md')
    const assetDir = join(tempDir, 'notes.assets')
    await mkdir(assetDir)
    await writeFile(documentPath, '# Notes\n', 'utf-8')
    await writeFile(join(assetDir, 'image.png'), Buffer.from([1]))
    await writeFile(
      join(tempDir, 'unrelated.md'),
      '`![example](notes.assets/image.png)`\n\n![other](notes.assets-copy/image.png)',
    )

    const result = await service.trashMarkdownDocument({
      workspacePath: tempDir,
      documentPath,
      includeAssets: true,
    })

    expect(result).toEqual({ trashedPaths: [documentPath, assetDir], failedPaths: [] })
    expect(electronMock.trashItem.mock.calls).toEqual([[documentPath], [assetDir]])
  })

  it('trashes only descendants of the declared workspace and protects its root', async () => {
    const service = createFileService()
    const workspacePath = join(tempDir, 'workspace')
    const targetPath = join(workspacePath, 'note.txt')
    const outsidePath = join(tempDir, 'outside.txt')
    await mkdir(workspacePath)
    await writeFile(targetPath, 'note', 'utf-8')
    await writeFile(outsidePath, 'outside', 'utf-8')

    await expect(service.trashPath({ workspacePath, targetPath })).resolves.toEqual({
      trashedPath: targetPath,
    })
    await expect(service.trashPath({ workspacePath, targetPath: workspacePath })).rejects.toThrow(
      '不能从文件树删除工作区根目录',
    )
    await expect(service.trashPath({ workspacePath, targetPath: outsidePath })).rejects.toThrow(
      '目标路径不属于当前工作区',
    )
    expect(electronMock.trashItem).toHaveBeenCalledTimes(1)
  })

  it('accepts a claimed canonical machine target while preserving protected roots and ordinary IPC scope', async () => {
    const root = await realpath(tempDir)
    const workspacePath = join(root, 'project'),
      targetPath = join(root, 'outside'),
      privatePath = join(root, 'private')
    await mkdir(workspacePath)
    await writeFile(targetPath, 'outside')
    await mkdir(privatePath)
    const service = new FileService({
      getActiveWorkspace: () => workspacePath,
      machineBrowse: { protectedRoots: [privatePath] },
    })
    const claim = vi.fn()
    await expect(service.trashPath({ workspacePath, targetPath })).rejects.toThrow()
    for (const path of [workspacePath, privatePath])
      await expect(service.trashPath({ workspacePath, targetPath: path }, claim)).rejects.toThrow()
    expect(claim).not.toHaveBeenCalled()
    await service.trashPath({ workspacePath, targetPath }, claim)
    expect(claim).toHaveBeenCalledOnce()
    expect(electronMock.trashItem.mock.calls).toEqual([[targetPath]])
  })
  it('reveals only paths associated with the declared workspace', async () => {
    const service = createFileService()
    const workspacePath = join(tempDir, 'workspace')
    const targetPath = join(workspacePath, 'note.txt')

    await service.revealPath({ workspacePath, targetPath })
    expect(electronMock.showItemInFolder).toHaveBeenCalledWith(targetPath)
    await expect(
      service.revealPath({ workspacePath, targetPath: join(tempDir, 'outside.txt') }),
    ).rejects.toThrow('目标路径不属于当前工作区')
  })

  it('checks directories without throwing for missing paths', async () => {
    const service = createFileService()
    const dirPath = join(tempDir, 'workspace')
    const filePath = join(tempDir, 'note.txt')
    await mkdir(dirPath)
    await writeFile(filePath, 'note', 'utf-8')

    await expect(service.isDirectory(dirPath)).resolves.toBe(true)
    await expect(service.isDirectory(filePath)).resolves.toBe(false)
    await expect(service.isDirectory(join(tempDir, 'missing'))).resolves.toBe(false)
  })

  it.each([
    '.3mf',
    '.stl',
    '.glb',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.ppt',
    '.pptx',
    '.odt',
    '.ods',
    '.odp',
    '.pages',
    '.numbers',
    '.key',
    '.mp4',
    '.mov',
    '.webm',
    '.m4v',
    '.mp3',
    '.wav',
    '.zip',
    '.tar',
    '.7z',
    '.rar',
    '.pdf',
    '.png',
  ])('reads binary file %s as base64', async (extension) => {
    const service = createFileService()
    const filePath = join(tempDir, `asset${extension}`)
    const content = Buffer.from([0x00, 0xff, 0x10, 0x20])
    await mkdir(tempDir, { recursive: true })
    await writeFile(filePath, content)

    await expect(service.readFile(filePath)).resolves.toEqual({
      content: content.toString('base64'),
      encoding: 'base64',
    })
  })

  it('renders image files as image previews', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'pixel.png')
    const content = Buffer.from('89504e470d0a1a0a', 'hex')
    await writeFile(filePath, content)

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'image',
      content: content.toString('base64'),
      encoding: 'base64',
      mimeType: 'image/png',
      fileName: 'pixel.png',
    })
  })

  it('uses the byte signature for mislabeled images and refuses a non-PDF', async () => {
    const service = createFileService()
    const target = join(tempDir, 'sample.jpg')
    await writeFile(target, Buffer.from('89504e470d0a1a0a', 'hex'))
    expect(await service.renderFile(target)).toMatchObject({ kind: 'image', mimeType: 'image/png' })
    await writeFile(target, 'not an image')
    expect(await service.renderFile(target)).toMatchObject({ kind: 'unsupported' })
    const pdf = join(tempDir, 'sample.pdf')
    await writeFile(pdf, 'not a pdf')
    expect(await service.renderFile(pdf)).toMatchObject({ kind: 'unsupported' })
  })

  it('renders pdf files as pdf previews', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'brief.pdf')
    const content = Buffer.from('%PDF-1.7\n', 'utf-8')
    await writeFile(filePath, content)

    const result = await service.renderFile(filePath)
    expect(result).toMatchObject({
      kind: 'pdf',
      encoding: 'binary',
      mimeType: 'application/pdf',
      fileName: 'brief.pdf',
    })
    if (result.kind !== 'pdf') throw new Error('expected pdf preview')
    expect(result.content).toBeInstanceOf(Uint8Array)
    expect(Buffer.from(result.content).equals(content)).toBe(true)
  })

  it('renders native media files as playable previews', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'clip.mp4')
    const content = Buffer.from([0x00, 0x00, 0x00, 0x18])
    await writeFile(filePath, content)

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'media',
      mediaKind: 'video',
      playable: true,
      content: content.toString('base64'),
      encoding: 'base64',
      mimeType: 'video/mp4',
      fileName: 'clip.mp4',
    })
  })

  it('does not inline videos larger than 300MB', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'large.mp4')
    await writeFile(filePath, Buffer.alloc(0))
    await truncate(filePath, 300 * 1024 * 1024 + 1)

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'media',
      mediaKind: 'video',
      playable: false,
      mimeType: 'video/mp4',
      fileName: 'large.mp4',
    })
  })

  it('renders docx files as read-only office previews', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'note.docx')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'word/document.xml',
          content: Buffer.from(
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
              '<w:body>' +
              '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>标题</w:t></w:r></w:p>' +
              '<w:p><w:r><w:t>第一段正文</w:t></w:r></w:p>' +
              '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>列表项</w:t></w:r></w:p>' +
              '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>A1</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B1</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
              '</w:body>' +
              '</w:document>',
            'utf-8',
          ),
        },
      ]),
    )

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'office-preview',
      officeKind: 'word',
      fileName: 'note.docx',
      blocks: [
        { type: 'heading', level: 1, text: '标题' },
        { type: 'paragraph', text: '第一段正文' },
        { type: 'list-item', text: '列表项' },
        { type: 'table', rows: [['A1', 'B1']] },
      ],
    })
  })

  it('offers system open for a presentation over the inline limit', async () => {
    const filePath = join(tempDir, 'oversized.pptx')
    await writeFile(filePath, '')
    await truncate(filePath, 32 * 1024 * 1024 + 1)
    await expect(createFileService().renderFile(filePath)).resolves.toMatchObject({
      kind: 'unsupported',
      reason: expect.stringContaining('32 MB'),
    })
  })

  it('rejects PPTX directories and links, including links to oversized files', async () => {
    const service = createFileService()
    const dir = join(tempDir, 'folder.pptx')
    await mkdir(dir)
    await expect(service.renderFile(dir)).rejects.toThrow()
    const target = join(tempDir, 'target.pptx')
    const link = join(tempDir, 'link.pptx')
    await writeFile(target, '')
    await truncate(target, 32 * 1024 * 1024 + 1)
    await symlink(target, link)
    await expect(service.renderFile(link)).rejects.toThrow()
    await expect(service.renderFile(join(tempDir, '..', 'outside.pptx'))).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
  })

  it('rejects a mismatched or oversized backing buffer at the presentation boundary', () => {
    const preview = {
      kind: 'presentation',
      fileName: 'x.pptx',
      path: '/x.pptx',
      digest: '0'.repeat(64),
      blocks: [],
      truncated: false,
      size: 1,
    }
    const oversized = new Uint8Array(32 * 1024 * 1024 + 1)
    expect(
      presentationPreviewSchema.safeParse({ ...preview, bytes: new Uint8Array(2) }).success,
    ).toBe(false)
    expect(
      presentationPreviewSchema.safeParse({ ...preview, bytes: oversized.subarray(0, 1) }).success,
    ).toBe(false)
    expect(
      presentationPreviewSchema.safeParse({ ...preview, bytes: oversized, size: oversized.length })
        .success,
    ).toBe(false)
  })

  it('returns bounded PPTX bytes and ordered fallback text', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'deck.pptx')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'ppt/slides/slide2.xml',
          content: Buffer.from(
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
              '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第二页标题</a:t></a:r></a:p><a:p><a:r><a:t>第二页要点</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>' +
              '</p:sld>',
            'utf-8',
          ),
        },
        {
          name: 'ppt/slides/slide1.xml',
          content: Buffer.from(
            '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
              '<p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p><a:p><a:r><a:t>第一页要点</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>' +
              '</p:sld>',
            'utf-8',
          ),
        },
      ]),
    )

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'presentation',
      digest: createHash('sha256')
        .update(await readFile(filePath))
        .digest('hex'),
      bytes: new Uint8Array(await readFile(filePath)),
      size: (await stat(filePath)).size,
      fileName: 'deck.pptx',
      blocks: [
        { type: 'slide', index: 1, title: '第一页标题', lines: ['第一页要点'] },
        { type: 'slide', index: 2, title: '第二页标题', lines: ['第二页要点'] },
      ],
    })
  })

  it('renders xlsx files as read-only spreadsheet previews', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'bom.xlsx')
    const xml = (text: string): Buffer => Buffer.from(text, 'utf-8')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'xl/workbook.xml',
          content: xml(
            '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
              '<sheets><sheet name="物料" sheetId="1" r:id="rId1"/><sheet name="备注" sheetId="2" state="hidden" r:id="rId2"/></sheets>' +
              '</workbook>',
          ),
        },
        {
          name: 'xl/_rels/workbook.xml.rels',
          content: xml(
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
              '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>' +
              '<Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/>' +
              '</Relationships>',
          ),
        },
        {
          name: 'xl/sharedStrings.xml',
          content: xml(
            '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
              '<si><t>型号</t></si><si><t>00123</t></si><si><r><t>电阻</t></r><r><t xml:space="preserve"> 10k</t></r></si>' +
              '</sst>',
          ),
        },
        {
          name: 'xl/styles.xml',
          content: xml(
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
              '<cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="10"/></cellXfs>' +
              '</styleSheet>',
          ),
        },
        {
          name: 'xl/worksheets/sheet1.xml',
          content: xml(
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
              '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>2</v></c></row>' +
              '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>0.30000000000000004</v></c><c r="C2" s="1"><v>45627</v></c><c r="D2" s="2"><v>0.125</v></c></row>' +
              '<row r="3"><c r="A3" t="b"><v>1</v></c><c r="B3"><f>B2*2</f><v>0.6</v></c><c r="C3" t="inlineStr"><is><t>内联</t></is></c></row>' +
              '</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells></worksheet>',
          ),
        },
        {
          name: 'xl/worksheets/sheet2.xml',
          content: xml(
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>',
          ),
        },
      ]),
    )

    const result = await service.renderFile(filePath)
    expect(result).toMatchObject({
      kind: 'spreadsheet-preview',
      fileName: 'bom.xlsx',
      sheetsTruncated: false,
    })
    if (result.kind !== 'spreadsheet-preview') throw new Error('expected spreadsheet preview')
    expect(result.sheets.map((sheet) => [sheet.name, sheet.hidden])).toEqual([
      ['物料', false],
      ['备注', true],
    ])
    const [sheet] = result.sheets
    expect(sheet.rows.map((row) => row.map((cell) => cell?.text ?? ''))).toEqual([
      ['型号', '', '电阻 10k', ''],
      ['00123', '0.3', '2024-12-01', '12.50%'],
      ['TRUE', '0.6', '内联', ''],
    ])
    expect(sheet.rows[1][1]).toEqual({ text: '0.3', numeric: true })
    expect(sheet.merges).toEqual([{ row: 0, column: 0, rowSpan: 1, columnSpan: 2 }])
    expect(sheet).toMatchObject({ totalRows: 3, totalColumns: 4, truncated: false })
  })

  it.each(['.doc', '.xls', '.xlsx', '.ppt', '.odt', '.ods', '.odp'])(
    'renders office file %s as unsupported until S-level WYSIWYG is designed',
    async (extension) => {
      const service = createFileService()
      const filePath = join(tempDir, `office${extension}`)
      await writeFile(filePath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))

      await expect(service.renderFile(filePath)).resolves.toMatchObject({
        kind: 'unsupported',
        fileName: `office${extension}`,
      })
    },
  )

  it('renders legacy doc files as unsupported instead of text garbage', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'legacy.doc')
    await writeFile(filePath, Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'unsupported',
      fileName: 'legacy.doc',
    })
  })

  it('renders zip files as unsupported preview with extract guidance', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'assets.zip')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'images/',
          content: Buffer.from(''),
        },
        {
          name: 'images/a.png',
          content: Buffer.from([1, 2, 3]),
        },
      ]),
    )

    await expect(service.renderFile(filePath)).resolves.toMatchObject({
      kind: 'unsupported',
      fileName: 'assets.zip',
      reason: expect.stringContaining('右键'),
    })
  })

  it('extracts zip files to a same-name sibling directory', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'assets.zip')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'images/',
          content: Buffer.from(''),
        },
        {
          name: 'images/a.png',
          content: Buffer.from([1, 2, 3]),
        },
      ]),
    )

    await expect(service.extractZip(filePath)).resolves.toEqual({
      targetDir: join(tempDir, 'assets'),
      extracted: 1,
    })
    await expect(readFile(join(tempDir, 'assets/images/a.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
  })

  it('extracts zip files to a numbered directory when the target exists', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'assets.zip')
    await mkdir(join(tempDir, 'assets'))
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: 'a.txt',
          content: Buffer.from('hello', 'utf-8'),
        },
      ]),
    )

    await expect(service.extractZip(filePath)).resolves.toEqual({
      targetDir: join(tempDir, 'assets-1'),
      extracted: 1,
    })
    await expect(readFile(join(tempDir, 'assets-1/a.txt'), 'utf-8')).resolves.toBe('hello')
  })

  it('rejects zip slip entries during extraction', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'evil.zip')
    await writeFile(
      filePath,
      createStoredZip([
        {
          name: '../evil.txt',
          content: Buffer.from('nope', 'utf-8'),
        },
      ]),
    )

    await expect(service.extractZip(filePath)).rejects.toThrow(/非法路径|invalid relative path/)
  })

  it.each(['.pages', '.numbers', '.key', '.tar', '.7z', '.rar'])(
    'renders unsupported recognized file %s without text garbage',
    async (extension) => {
      const service = createFileService()
      const filePath = join(tempDir, `asset${extension}`)
      await writeFile(filePath, Buffer.from([0x00, 0xff, 0x10, 0x20]))

      await expect(service.renderFile(filePath)).resolves.toMatchObject({
        kind: 'unsupported',
        fileName: `asset${extension}`,
      })
    },
  )
})

describe('FileService authorized CAD file handoff', () => {
  it('copies an authorized source into app-private storage and detects later replacement', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'source.step')
    await writeFile(sourcePath, 'first-step')

    const snapshot = await service.createAuthorizedFileSnapshot(sourcePath)
    try {
      expect(snapshot.snapshotPath.startsWith(tempDir)).toBe(false)
      await expect(readFile(snapshot.snapshotPath, 'utf-8')).resolves.toBe('first-step')
      await rename(sourcePath, join(tempDir, 'old-source.step'))
      await writeFile(sourcePath, 'second-step')
      await expect(snapshot.verifyUnchanged()).rejects.toThrow('SOURCE_CHANGED')
    } finally {
      await snapshot.cleanup()
    }
  })

  it('revalidates a swapped output parent and writes no STEP bytes outside the workspace', async () => {
    const workspace = join(tempDir, 'project')
    const outputDirectory = join(workspace, 'outputs')
    const displacedDirectory = join(workspace, 'outputs-old')
    const outside = join(tempDir, 'outside')
    const sourcePath = join(tempDir, 'generated.step')
    const outputPath = join(outputDirectory, 'result.step')
    await Promise.all([mkdir(outputDirectory, { recursive: true }), mkdir(outside)])
    await writeFile(sourcePath, 'generated-step-bytes')
    const service = new FileService({ getActiveWorkspace: () => workspace })
    await service.assertNewWritableTarget(outputPath)

    await rename(outputDirectory, displacedDirectory)
    await symlink(outside, outputDirectory)

    await expect(service.publishAuthorizedFile(sourcePath, outputPath)).rejects.toThrow(
      'OUTSIDE_WORKSPACE',
    )
    await expect(readFile(join(outside, 'result.step'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('publishes exclusively and never overwrites an existing output', async () => {
    const service = createFileService()
    const sourcePath = join(tempDir, 'generated.step')
    const outputPath = join(tempDir, 'existing.step')
    await writeFile(sourcePath, 'generated-step-bytes')
    await writeFile(outputPath, 'existing-step-bytes')

    await expect(service.publishAuthorizedFile(sourcePath, outputPath)).rejects.toMatchObject({
      code: 'EEXIST',
    })
    await expect(readFile(outputPath, 'utf-8')).resolves.toBe('existing-step-bytes')
  })
})

function createStoredZip(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf-8')
    const crc = crc32(entry.content)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(entry.content.length, 18)
    local.writeUInt32LE(entry.content.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, entry.content)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(entry.content.length, 20)
    central.writeUInt32LE(entry.content.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, name)

    offset += local.length + name.length + entry.content.length
  }

  const centralStart = offset
  const centralDirectory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(centralStart, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralDirectory, end])
}

function crc32(input: Buffer): number {
  let crc = 0xffffffff
  for (const byte of input) {
    crc ^= byte
    for (let i = 0; i < 8; i += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

describe('FileService registered project access (ADR 0052)', () => {
  it('reads a registered project that is not active, however long the switch took', async () => {
    const root = await realpath(tempDir)
    const current = join(root, 'air-app')
    const target = join(root, 'diary')
    const outside = join(root, 'unregistered')
    await Promise.all([mkdir(current), mkdir(target), mkdir(outside)])
    await writeFile(join(target, 'note.md'), 'hello')
    let now = 1_000
    const service = new FileService({
      getActiveWorkspace: () => current,
      listRegisteredWorkspaces: () => [current, target],
      now: () => now,
    })
    // The outgoing project once spent more than two minutes saving before the read.
    now += 10 * 60 * 1000
    const read = <T>(operation: () => Promise<T>) =>
      service.withAccess({ rendererId: 7 }, operation)

    await expect(read(() => service.readDir(target))).resolves.toEqual([
      expect.objectContaining({ name: 'note.md' }),
    ])
    expect(service.canActivateWorkspace(7, target)).toBe(true)
    expect(service.consumeWorkspaceActivation(7, target)).toBe(true)
    await expect(read(() => service.readDir(outside))).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(service.canActivateWorkspace(7, outside)).toBe(false)
  })

  it('keeps writes limited to the active project', async () => {
    const root = await realpath(tempDir)
    const current = join(root, 'air-app')
    const target = join(root, 'diary')
    await Promise.all([mkdir(current), mkdir(target)])
    const service = new FileService({
      getActiveWorkspace: () => current,
      listRegisteredWorkspaces: () => [current, target],
    })
    await expect(
      service.withAccess({ rendererId: 7 }, () =>
        service.writeFile(join(target, 'new.md'), 'nope'),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('does not widen access for contexts without a workbench renderer', async () => {
    const root = await realpath(tempDir)
    const current = join(root, 'air-app')
    const target = join(root, 'diary')
    await Promise.all([mkdir(current), mkdir(target)])
    const service = new FileService({
      getActiveWorkspace: () => current,
      listRegisteredWorkspaces: () => [current, target],
    })
    await expect(service.readDir(target)).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      service.withAccess(
        { rendererId: 7, trustedWorkspace: { kind: 'local', rootPath: current } },
        () => service.readDir(target),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })
})

describe('FileService.saveTextDocument concurrency and pre-rename conflict guard', () => {
  it.each(['稿'.repeat(80), 'a'.repeat(230), 'a'.repeat(252)])(
    'saves a long Markdown filename without extending it past the filesystem limit (%#)',
    async (stem) => {
      const service = createFileService()
      const filePath = join(tempDir, stem + '.md')
      await writeFile(filePath, '旧稿')
      const { hash } = await service.readTextDocument(filePath)
      const save = () => service.saveTextDocument({ filePath, content: '新稿', expectedHash: hash })
      expect(await save()).toMatchObject({ status: 'saved', snapshot: { content: '新稿' } })
      expect(await save()).toMatchObject({ status: 'conflict' })
      expect(await readFile(filePath, 'utf8')).toBe('新稿')
      expect(await readdir(tempDir)).toEqual([stem + '.md'])
    },
  )

  it('serializes 8 concurrent saves with the same expectedHash so only 1 saves and 7 conflict', async () => {
    const service = createFileService()
    const filePath = join(tempDir, 'Plan.md')
    const alternateCasePath =
      process.platform === 'darwin' || process.platform === 'win32'
        ? join(tempDir, 'plan.md')
        : filePath
    await writeFile(filePath, '# Plan\ninitial\n', 'utf-8')
    const initial = await service.readTextDocument(filePath)

    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        service.saveTextDocument({
          filePath: index % 2 === 0 ? filePath : alternateCasePath,
          content: `# Plan\nattempt-${index}\n`,
          expectedHash: initial.hash,
        }),
      ),
    )

    const saved = results.filter(
      (result): result is Extract<typeof result, { status: 'saved' }> => result.status === 'saved',
    )
    const conflicts = results.filter(
      (result): result is Extract<typeof result, { status: 'conflict' }> =>
        result.status === 'conflict',
    )

    expect(saved).toHaveLength(1)
    expect(conflicts).toHaveLength(7)
    for (const conflict of conflicts) {
      expect(conflict.current?.content).toBe(saved[0].snapshot.content)
      expect(conflict.current?.hash).toBe(saved[0].snapshot.hash)
    }
    expect(await readFile(filePath, 'utf-8')).toBe(saved[0].snapshot.content)
    expect(
      (service as unknown as { textSaveQueues: Map<string, Promise<void>> }).textSaveQueues.size,
    ).toBe(0)
  })

  it('detects external modification after writing temp file and before rename without deleting any asset', async () => {
    const filePath = join(tempDir, 'Plan.md')
    const legacyDir = join(tempDir, '.assets', 'Plan')
    await mkdir(legacyDir, { recursive: true })
    await writeFile(join(legacyDir, 'diagram.png'), Buffer.from([9, 8, 7]))
    await writeFile(filePath, '# Plan\nv0\n', 'utf-8')

    let injectedExternalEdit = false
    const service = new FileService({
      getActiveWorkspace: () => {
        if (!injectedExternalEdit) {
          const entries = readdirSync(tempDir)
          if (entries.some((name) => name.startsWith('.Plan.md.') && name.endsWith('.tmp'))) {
            injectedExternalEdit = true
            writeFileSync(filePath, '# Plan\nexternal edit before rename\n', 'utf-8')
            // A sync tool can drop an image in at the same moment; a conflict must not remove it.
            mkdirSync(join(tempDir, 'Plan.assets'), { recursive: true })
            writeFileSync(join(tempDir, 'Plan.assets', 'synced.png'), Buffer.from([1, 2, 3]))
          }
        }
        return tempDir
      },
    })

    const initial = await service.readTextDocument(filePath)
    const result = await service.saveTextDocument({
      filePath,
      content: '# Plan\n![diagram](.assets/Plan/diagram.png)\n',
      expectedHash: initial.hash,
    })

    expect(injectedExternalEdit).toBe(true)
    expect(result).toEqual({
      status: 'conflict',
      current: expect.objectContaining({
        content: '# Plan\nexternal edit before rename\n',
      }),
    })
    expect(await readFile(filePath, 'utf-8')).toBe('# Plan\nexternal edit before rename\n')
    expect((await readdir(tempDir)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    await expect(readFile(join(tempDir, 'Plan.assets', 'synced.png'))).resolves.toEqual(
      Buffer.from([1, 2, 3]),
    )
    await expect(readFile(join(legacyDir, 'diagram.png'))).resolves.toEqual(Buffer.from([9, 8, 7]))
    expect(
      (service as unknown as { textSaveQueues: Map<string, Promise<void>> }).textSaveQueues.size,
    ).toBe(0)
  })

  it('does not block saves to different files while another file save is in flight', async () => {
    const service = createFileService()
    const pathA = join(tempDir, 'a.md')
    const pathB = join(tempDir, 'b.md')
    await writeFile(pathA, 'A0\n', 'utf-8')
    await writeFile(pathB, 'B0\n', 'utf-8')
    const [initialA, initialB] = await Promise.all([
      service.readTextDocument(pathA),
      service.readTextDocument(pathB),
    ])

    let releaseA!: () => void
    const gateA = new Promise<void>((resolveGate) => {
      releaseA = resolveGate
    })
    let aEnteredPrepare = false
    let releaseEnteredPrepare!: () => void
    const enteredPrepare = new Promise<void>((resolveEntered) => {
      releaseEnteredPrepare = resolveEntered
    })

    const markdownService = (
      service as unknown as {
        markdownDocuments: {
          prepareSave: (docPath: string, source: string) => Promise<unknown>
        }
      }
    ).markdownDocuments
    const originalPrepareSave = markdownService.prepareSave.bind(markdownService)
    vi.spyOn(markdownService, 'prepareSave').mockImplementation(async (docPath, source) => {
      if (docPath.endsWith('a.md') && !aEnteredPrepare) {
        aEnteredPrepare = true
        releaseEnteredPrepare()
        await gateA
      }
      return originalPrepareSave(docPath, source)
    })

    const saveAPromise = service.saveTextDocument({
      filePath: pathA,
      content: 'A1\n',
      expectedHash: initialA.hash,
    })
    await enteredPrepare

    const resultB = await service.saveTextDocument({
      filePath: pathB,
      content: 'B1\n',
      expectedHash: initialB.hash,
    })
    expect(resultB.status).toBe('saved')
    releaseA()

    const resultA = await saveAPromise
    expect(resultA.status).toBe('saved')
    expect(await readFile(pathA, 'utf-8')).toBe('A1\n')
    expect(await readFile(pathB, 'utf-8')).toBe('B1\n')
  })

  it('continues queued saves after a predecessor fails and preserves each caller AsyncLocalStorage accessContext', async () => {
    const root = await realpath(tempDir)
    const filePath = join(root, 'shared.md')
    await writeFile(filePath, 'v0\n', 'utf-8')

    let activeWorkspace: string | null = root
    let revokedDuringFirstTempWrite = false
    const service = new FileService({
      getActiveWorkspace: () => {
        if (!revokedDuringFirstTempWrite) {
          const entries = readdirSync(root)
          if (entries.some((name) => name.startsWith('.shared.md.') && name.endsWith('.tmp'))) {
            revokedDuringFirstTempWrite = true
            activeWorkspace = null
          }
        }
        return activeWorkspace
      },
    })

    const initial = await service.readTextDocument(filePath)
    const internals = service as unknown as {
      textSaveQueues: Map<string, Promise<void>>
      markdownDocuments: { prepareSave: (path: string, source: string) => Promise<unknown> }
    }
    // Hold the first save inside its turn until the second one is queued behind it.
    let enterFirst!: () => void
    const firstEntered = new Promise<void>((done) => (enterFirst = done))
    let releaseFirst!: () => void
    const firstReleased = new Promise<void>((done) => (releaseFirst = done))
    const prepareSave = internals.markdownDocuments.prepareSave.bind(internals.markdownDocuments)
    vi.spyOn(internals.markdownDocuments, 'prepareSave').mockImplementationOnce(
      async (path, source) => {
        enterFirst()
        await firstReleased
        return prepareSave(path, source)
      },
    )
    const firstSave = service.saveTextDocument({
      filePath,
      content: 'v1-should-fail\n',
      expectedHash: initial.hash,
    })
    await firstEntered
    const firstTurn = [...internals.textSaveQueues.values()][0]
    const secondSave = service.withAccess(
      {
        trustedWorkspace: {
          kind: 'local',
          rootPath: root,
        },
      },
      () =>
        service.saveTextDocument({
          filePath,
          content: 'v2-from-trusted-context\n',
          expectedHash: initial.hash,
        }),
    )

    await vi.waitFor(() => expect([...internals.textSaveQueues.values()][0]).not.toBe(firstTurn))
    releaseFirst()

    await expect(firstSave).rejects.toThrow('OUTSIDE_WORKSPACE')
    const secondResult = await secondSave
    expect(revokedDuringFirstTempWrite).toBe(true)
    expect(secondResult.status).toBe('saved')
    expect(await readFile(filePath, 'utf-8')).toBe('v2-from-trusted-context\n')
    expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    expect(
      (service as unknown as { textSaveQueues: Map<string, Promise<void>> }).textSaveQueues.size,
    ).toBe(0)
  })
})

it.each(['report.markdown', 'sub/linked.md'])(
  'protects shared images used by %s when trashing Markdown',
  async (other) => {
    const service = createFileService()
    const documentPath = join(tempDir, 'report.md')
    const assets = join(tempDir, 'report.assets')
    await mkdir(assets)
    await mkdir(join(tempDir, 'sub'))
    await writeFile(documentPath, '![mine](report.assets/mine.png)')
    await writeFile(join(assets, 'mine.png'), 'mine')
    await writeFile(join(assets, 'other image.png'), 'other')
    await writeFile(
      join(tempDir, other),
      '![other](' +
        (other.startsWith('sub/') ? '../' : '') +
        'report.assets/other%20image.png#preview)',
    )
    const input = { documentPath, workspacePath: tempDir, includeAssets: true }
    await expect(service.trashMarkdownDocument(input)).rejects.toThrow('仅 Markdown')
    expect(electronMock.trashItem).not.toHaveBeenCalled()
    await service.trashMarkdownDocument({ ...input, includeAssets: false })
    expect(electronMock.trashItem.mock.calls).toEqual([[documentPath]])
  },
)

it('leaves both document and assets intact when the reference check exceeds its budget', async () => {
  const service = createFileService()
  const documentPath = join(tempDir, 'notes.md')
  await mkdir(join(tempDir, 'notes.assets'))
  await writeFile(documentPath, 'text')
  const large = join(tempDir, 'large.md')
  await writeFile(large, '')
  await truncate(large, 8 * 1024 * 1024 + 1)
  await expect(
    service.trashMarkdownDocument({ workspacePath: tempDir, documentPath, includeAssets: true }),
  ).rejects.toThrow('无法完整检查')
  expect(electronMock.trashItem).not.toHaveBeenCalled()
})

it.each(['strict', 'auto', 'automaticProject', 'full'] as const)(
  'applies host file grants and protects Studio credentials in a session checkout (%s)',
  async (mode) => {
    const { EditorToolModule } = await import('../mcp/modules/editor')
    const home = await realpath(tempDir)
    const workspaceKey = join(home, 'project'),
      rootPath = join(home, 'tree'),
      userData = join(home, 'userData')
    await Promise.all([workspaceKey, rootPath, userData].map((path) => mkdir(path)))
    await symlink(workspaceKey, join(rootPath, 'linked'))
    await symlink(userData, join(rootPath, 'private'))
    const protectedRoots = [userData]
    const service = new FileService({
      getActiveWorkspace: () => workspaceKey,
      machineBrowse: { protectedRoots },
    })
    const editor = new EditorToolModule({ isDestroyed: () => false } as never, service)
    vi.spyOn(editor, 'querySessionState').mockResolvedValue({
      dirty: false,
      conflict: false,
      open: false,
    })
    const context = {
      conversationId: 'agent-default',
      agentRunId: 'r',
      agentBackend: 'codex' as const,
      permissionMode: mode === 'automaticProject' ? ('auto' as const) : mode,
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath,
        workspaceKey,
        execution: 'session-worktree' as const,
        ...(mode === 'automaticProject'
          ? { machineAccess: { automaticProject: true as const, protectedRoots } }
          : {}),
        ...(mode === 'full' ? { fullLocalAccess: true as const } : {}),
      },
    }
    const write = (filePath: string) =>
      editor.execute('editor_write', { filePath, content: mode }, context)
    await write('relative.md')
    expect(await readFile(join(rootPath, 'relative.md'), 'utf8')).toBe(mode)
    for (const [path, name] of [
      [join(workspaceKey, 'direct.md'), 'direct.md'],
      ['linked/link.md', 'link.md'],
    ]) {
      if (mode === 'full' || mode === 'automaticProject') {
        await write(path)
        expect(await readFile(join(workspaceKey, name), 'utf8')).toBe(mode)
      } else {
        await expect(write(path)).rejects.toThrow(/OUTSIDE_WORKSPACE|工作空间|工作区/)
        expect(await readdir(workspaceKey)).toEqual([])
      }
    }
    for (const path of [join(userData, 'settings.md'), 'private/credentials.md'])
      await expect(write(path)).rejects.toThrow()
    expect(await readdir(userData)).toEqual([])
  },
)

it.each(['strict', 'auto', 'automaticProject', 'full'] as const)(
  'checks real hardware report destinations with the same file grant (%s)',
  async (mode) => {
    const { HardwareService } = await import('../hardware/hardware-service')
    const { HardwareToolModule } = await import('../mcp/modules/hardware')
    const home = await realpath(tempDir)
    electronMock.home = home
    const workspaceKey = join(home, 'project'),
      rootPath = join(home, 'tree'),
      userData = join(home, 'data')
    await Promise.all([workspaceKey, rootPath, userData].map((p) => mkdir(p)))
    const protectedRoots = [userData]
    const files = new FileService({
      getActiveWorkspace: () => workspaceKey,
      machineBrowse: { protectedRoots },
    })
    const hardware = new HardwareService()
    const scan = vi.spyOn(hardware, 'scanWorkspace')
    const module = new HardwareToolModule(hardware, files)
    const report = (workspacePath: string) =>
      module.execute(
        'hardware_write_production_report',
        { workspacePath },
        {
          permissionMode: mode === 'automaticProject' ? 'auto' : mode,
          trustedWorkspace: {
            kind: 'local',
            workspaceKey,
            rootPath,
            execution: 'session-worktree',
            ...(mode === 'full' ? { fullLocalAccess: true as const } : {}),
            ...(mode === 'automaticProject'
              ? { machineAccess: { automaticProject: true as const, protectedRoots } }
              : {}),
          },
        },
      )
    await report(rootPath)
    expect(await readdir(rootPath)).toContain('检查报告.md')
    await symlink(workspaceKey, join(rootPath, 'linked'))
    for (const path of [workspaceKey, join(rootPath, 'linked')]) {
      if (mode === 'automaticProject' || mode === 'full') {
        await report(path)
        expect(await readdir(workspaceKey)).toContain('检查报告.md')
      } else {
        await expect(report(path)).rejects.toThrow()
        expect(await readdir(workspaceKey)).toEqual([])
      }
    }
    const nested = join(rootPath, 'nested')
    await mkdir(nested)
    await symlink(userData, join(nested, '检查报告.md'))
    scan.mockClear()
    for (const path of [nested, userData]) await expect(report(path)).rejects.toThrow()
    expect(scan).not.toHaveBeenCalled()
    expect(await readdir(userData)).toEqual([])
  },
)

it.each(['strict', 'auto', 'full'] as const)(
  'protects Studio data for native edits and patch moves through the host (%s)',
  async (mode) => {
    const { McpToolHost } = await import('../agent-core/tools/tool-host')
    const { codexPatch } = await import('../agent-core/tools/codex-approval')
    const home = await realpath(tempDir)
    const project = join(home, 'project'),
      tree = join(home, 'tree'),
      data = join(home, 'data')
    await Promise.all([project, tree, data].map((p) => mkdir(p)))
    const files = new FileService({
      getActiveWorkspace: () => project,
      machineBrowse: { protectedRoots: [data] },
    })
    const confirmation = vi.fn(async () => true)
    const host = new McpToolHost(
      {
        getMode: () => mode,
        needsConfirmation: () => mode === 'strict',
        requestConfirmation: confirmation,
      },
      undefined,
      files.assertMachineBrowsable,
    )
    const context = {
      conversationId: 'agent-default',
      agentRunId: 'run',
      agentBackend: 'claude-code' as const,
      permissionMode: mode,
      trustedWorkspace: {
        kind: 'local' as const,
        rootPath: tree,
        workspaceKey: project,
        execution: 'session-worktree' as const,
      },
    }
    const link = join(tree, 'alias')
    await symlink(project, link)
    const edit = () =>
      host.authorizeSdkTool({
        context,
        toolName: 'Write',
        params: { file_path: 'alias/a.md' },
        authorizationId: 'same',
      })
    if (mode === 'full') expect((await edit()).behavior).toBe('allow')
    await rm(link)
    await symlink(data, link)
    expect((await edit()).behavior).toBe('deny')
    expect(
      (
        await host.authorizeClassifiedTool({
          ...codexPatch([
            { path: 'file', kind: { type: 'update', move_path: join(data, 'settings') } },
          ]),
          context: { ...context, agentBackend: 'codex' },
        })
      ).behavior,
    ).toBe('deny')
    expect(confirmation).not.toHaveBeenCalled()
  },
)
