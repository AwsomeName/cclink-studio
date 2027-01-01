import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({ home: '', showItemInFolder: vi.fn() }))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.home },
  shell: { trashItem: vi.fn(async () => {}), showItemInFolder: electronMock.showItemInFolder },
}))

import { FileService, MACHINE_BROWSE_PROTECTED } from './file-service'

let root = ''
let workspace = ''
let outside = ''
let studioData = ''

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-machine-browse-')))
  electronMock.home = root
  electronMock.showItemInFolder.mockClear()
  workspace = join(root, 'workspace')
  outside = join(root, 'outside')
  studioData = join(root, 'studio-data')
  await Promise.all([mkdir(workspace), mkdir(join(outside, 'nested'), { recursive: true })])
  await mkdir(studioData)
  await writeFile(join(outside, 'note.md'), '# note')
  await writeFile(join(outside, '.hidden'), 'h')
  await writeFile(join(studioData, 'session.json'), '{"refresh":"secret"}')
})

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

function service(confirm?: () => Promise<'once' | 'session' | false>) {
  return new FileService({
    getActiveWorkspace: () => workspace,
    machineBrowse: { protectedRoots: [studioData] },
    confirmExternalWrite: confirm,
  })
}

describe('Finder paste', () => {
  it('keeps every copy when pastes race for the same file name', async () => {
    const files = service()
    const target = { targetWorkspacePath: workspace, targetDirectory: workspace }
    const source = join(outside, 'note.md')
    const paste = () =>
      files.withAccess({ rendererId: 7 }, () => files.pasteFiles(target, { paths: [source] }))
    const results = await Promise.all([paste(), paste(), paste()])
    expect(results.flatMap((result) => result.errors)).toEqual([])
    const paths = results.flatMap((result) => result.copied.map((entry) => entry.destinationPath))
    expect(new Set(paths)).toEqual(
      new Set(['note.md', 'note 副本.md', 'note 副本 2.md'].map((name) => join(workspace, name))),
    )
    for (const path of paths) expect(await readFile(path, 'utf8')).toBe('# note')
  })
  it.each(['file', 'screenshot', 'write and close failure', 'close failure'])(
    'removes only the incomplete copy after a write error (%s)',
    async (kind) => {
      const files = service()
      const target = { targetWorkspacePath: workspace, targetDirectory: workspace }
      const source =
        kind === 'screenshot'
          ? { png: Buffer.from('sample') }
          : { paths: [join(outside, 'note.md')] }
      const paste = () =>
        files.withAccess({ rendererId: 7 }, () => files.pasteFiles(target, source))
      const existing = join(workspace, 'note.md')
      await writeFile(existing, 'keep')
      const handle = await open(existing, 'r')
      const prototype = Object.getPrototypeOf(handle) as typeof handle
      await handle.close()
      const fault = vi.spyOn(prototype, 'writeFile').mockImplementationOnce(async function (
        this: typeof handle,
      ) {
        await this.write(Buffer.from('ab'))
        if (kind === 'write and close failure' || kind === 'close failure') {
          const close = this.close.bind(this)
          this.close = async () => {
            await close()
            throw Object.assign(Error('close failed'), { code: 'EIO' })
          }
        }
        if (kind === 'close failure') return
        throw Object.assign(Error('disk full'), { code: 'ENOSPC' })
      })
      try {
        if (kind !== 'screenshot') expect((await paste()).errors).toHaveLength(1)
        else await expect(paste()).rejects.toMatchObject({ code: 'ENOSPC' })
        expect(fault).toHaveBeenCalledOnce()
      } finally {
        fault.mockRestore()
      }
      expect(await readdir(workspace)).toEqual(['note.md'])
      expect(await readFile(existing, 'utf8')).toBe('keep')
      const retry = await paste()
      expect(retry.copied).toHaveLength(1)
      expect(await readFile(retry.copied[0].destinationPath, 'utf8')).toBe(
        kind === 'screenshot' ? 'sample' : '# note',
      )
    },
  )
  it('copies only ordinary files with exclusive names, rejects protected sources and outside writes', async () => {
    const files = service()
    const paste = (targetDirectory = workspace) =>
      files.withAccess({ rendererId: 7 }, () =>
        files.pasteFiles(
          { targetWorkspacePath: workspace, targetDirectory },
          {
            paths: [
              join(outside, 'note.md'),
              join(outside, 'nested'),
              join(studioData, 'session.json'),
              join(outside, 'missing'),
            ],
          },
        ),
      )
    await symlink(join(outside, 'note.md'), join(outside, 'linked'))
    await expect(
      files.withAccess({ rendererId: 7 }, () =>
        files.inspectLocalFile(join(outside, 'linked'), 'attachment'),
      ),
    ).rejects.toThrow('链接')
    await mkdir(join(outside, 'note.assets'))
    const first = await paste()
    expect(first.copied).toHaveLength(1)
    expect(first.errors).toHaveLength(3)
    expect(await readdir(workspace)).toEqual(['note.md'])
    await writeFile(join(workspace, 'note.md'), 'keep')
    const second = await paste()
    expect(await readFile(second.copied[0].destinationPath, 'utf8')).toBe('# note')
    expect(second.copied[0].destinationPath).toBe(join(workspace, 'note 副本.md'))
    expect(await readFile(join(workspace, 'note.md'), 'utf8')).toBe('keep')
    await expect(paste(outside)).rejects.toThrow()
  })
  it('saves clipboard PNG bytes and checks activation before writing', async () => {
    const files = service()
    const target = { targetWorkspacePath: workspace, targetDirectory: workspace }
    const image = { png: Buffer.from([137, 80, 78, 71]) }
    const result = await files.withAccess({ rendererId: 7 }, () => files.pasteFiles(target, image))
    expect(result.copied[0].destinationPath).toMatch(/截图 .*png$/)
    expect(await readFile(result.copied[0].destinationPath)).toEqual(image.png)
    await expect(
      files.withAccess(
        {
          rendererId: 7,
          assertCurrent: () => {
            throw Error('switched')
          },
        },
        () => files.pasteFiles(target, image),
      ),
    ).rejects.toThrow('switched')
    expect(await readdir(workspace)).toHaveLength(1)
  })
})

describe('ADR 0082 machine browsing', () => {
  it('lets the workbench renderer list and read outside every project', async () => {
    const files = service()
    const listed = await files.withAccess({ rendererId: 7 }, () =>
      files.browseDirectory(outside, { showHidden: false }),
    )
    expect(listed.entries.map((entry) => entry.name)).toEqual(['nested', 'note.md'])
    expect(listed.parent).toBe(root)
    expect(listed.entries[1]).toMatchObject({ type: 'file', size: 6 })
    const hidden = await files.withAccess({ rendererId: 7 }, () =>
      files.browseDirectory(outside, { showHidden: true }),
    )
    expect(hidden.entries.map((entry) => entry.name)).toContain('.hidden')
    await expect(
      files.withAccess({ rendererId: 7 }, () => files.readFile(join(outside, 'note.md'))),
    ).resolves.toMatchObject({ content: '# note' })
  })

  it('resolves file links for the folder tab, never entering a package or its alias', async () => {
    const fs = service()
    const alias = join(outside, 'alias.ts')
    const path = join(outside, 'binary.ts')
    await writeFile(path, Buffer.from([1, 0, 3]))
    await symlink(path, alias)
    const list = (directory: string) =>
      fs.withAccess({ rendererId: 7 }, () => fs.browseDirectory(directory, { showHidden: true }))
    const entry = (await list(outside)).entries.find((entry) => entry.path === alias)
    expect(entry?.symbolicLink).toEqual({ target: path })
    const identity = await fs.withAccess({ rendererId: 7 }, () =>
      fs.inspectLocalFile(alias, 'identity'),
    )
    expect(identity).toEqual({ path, size: 3, workspacePath: null })
    expect(await fs.withAccess({ rendererId: 7 }, () => fs.inspectLocalFile(alias))).toMatchObject({
      path,
      reason: expect.stringContaining('二进制'),
    })
    for (const extension of ['app', 'PKG', 'bundle', 'framework']) {
      const pkg = join(outside, 'Demo.' + extension)
      const link = join(outside, 'link-' + extension)
      await mkdir(pkg)
      await symlink(pkg, link)
      await expect(list(pkg)).rejects.toThrow('应用程序包')
      await expect(list(link)).rejects.toThrow('应用程序包')
    }
    const installer = join(outside, 'install.pkg')
    await writeFile(installer, 'installer')
    await expect(
      fs.withAccess({ rendererId: 7 }, () => fs.inspectLocalFile(installer)),
    ).rejects.toThrow('应用程序包')
  })

  it('never treats a browsable directory as a write destination', async () => {
    const files = service()
    const note = join(outside, 'note.md')
    await expect(
      files.withAccess({ rendererId: 7 }, () =>
        files.trashMarkdownDocument({
          workspacePath: outside,
          documentPath: note,
          includeAssets: false,
        }),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      files.withAccess({ rendererId: 7 }, () =>
        files.copyEntry({
          sourceWorkspacePath: outside,
          sourcePath: note,
          targetWorkspacePath: outside,
          targetDirectory: outside,
        }),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('keeps the old boundary when machine browsing is not configured', async () => {
    const files = new FileService({ getActiveWorkspace: () => workspace })
    await expect(
      files.withAccess({ rendererId: 7 }, () => files.readFile(join(outside, 'note.md'))),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it('does not widen Agent, Bot or main-process contexts', async () => {
    const files = service()
    const note = join(outside, 'note.md')
    await expect(files.readFile(note)).rejects.toThrow('OUTSIDE_WORKSPACE')
    await expect(
      files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: workspace } }, () =>
        files.readFile(note),
      ),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
  })

  it("never lists or reads Studio's own data, also through a symbolic link", async () => {
    const files = service()
    const link = join(outside, 'data-link')
    await symlink(studioData, link)
    files.registerPickerSelection(7, [studioData], 'workspace')
    files.registerPickerSelection(7, [join(studioData, 'session.json')], 'file-read')
    files.registerKnownWorkspaces(7, [root])
    for (const path of [studioData, join(studioData, 'session.json'), join(link, 'session.json')]) {
      await expect(files.withAccess({ rendererId: 7 }, () => files.readFile(path))).rejects.toThrow(
        MACHINE_BROWSE_PROTECTED,
      )
    }
    await expect(
      files.withAccess({ rendererId: 7 }, () => files.browseDirectory(link, { showHidden: true })),
    ).rejects.toThrow(MACHINE_BROWSE_PROTECTED)
    await files.withAccess({ rendererId: 7 }, () => files.revealLocalPath(studioData))
    expect(electronMock.showItemInFolder).toHaveBeenCalledWith(studioData)
  })

  it('asks before a save outside projects and remembers a session answer per file', async () => {
    const note = join(outside, 'note.md')
    const confirm = vi.fn(async () => 'session' as const)
    const files = service(confirm)
    await expect(
      files.withAccess({ rendererId: 7 }, () => files.writeFile(note, 'plain write')),
    ).rejects.toThrow('OUTSIDE_WORKSPACE')
    expect(confirm).not.toHaveBeenCalled()

    const save = (content: string, externalSave = 'activation-1/tab-1') =>
      files.withAccess({ rendererId: 7, externalSave }, () =>
        files.saveTextDocument({ filePath: note, content, force: true }),
      )
    await save('# first')
    await save('# second')
    expect(confirm).toHaveBeenCalledTimes(1)
    await expect(readFile(note, 'utf-8')).resolves.toBe('# second')

    files.releaseExternalWrite(7, note)
    await save('# third')
    expect(confirm).toHaveBeenCalledTimes(2)
    await save('# different tab', 'activation-1/tab-2')
    await save('# switched', 'activation-2/tab-2')
    expect(confirm).toHaveBeenCalledTimes(4)
  })

  it('writes nothing when the user cancels, and never writes Studio data', async () => {
    const note = join(outside, 'note.md')
    const files = service(async () => false)
    await expect(
      files.withAccess({ rendererId: 7, externalSave: 'activation-1/tab-1' }, () =>
        files.saveTextDocument({ filePath: note, content: 'x', force: true }),
      ),
    ).rejects.toThrow('USER_CANCELLED')
    await expect(readFile(note, 'utf-8')).resolves.toBe('# note')

    const allowAll = service(async () => 'session')
    await expect(
      allowAll.withAccess({ rendererId: 7, externalSave: 'activation-1/tab-1' }, () =>
        allowAll.saveTextDocument({
          filePath: join(studioData, 'session.json'),
          content: '{}',
          force: true,
        }),
      ),
    ).rejects.toThrow(MACHINE_BROWSE_PROTECTED)
  })

  it.each(['outside', 'nested'])('rechecks once (%s)', async (kind) => {
    const child = join(workspace, 'child')
    await mkdir(child)
    const note = join(kind === 'outside' ? outside : child, 'note.md')
    await writeFile(note, 'original')
    let now = 1_000
    const confirm = vi.fn(async () => 'once' as const)
    const files = new FileService({
      getActiveWorkspace: () => workspace,
      machineBrowse: { protectedRoots: [studioData] },
      confirmExternalWrite: confirm,
      listRegisteredWorkspaces: () => [workspace, child],
      now: () => now,
    })
    const save = () =>
      files.withAccess({ rendererId: 7, externalSave: 'activation-1/tab-1' }, () =>
        files.saveTextDocument({ filePath: note, content: 'y', force: true }),
      )
    await save()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(confirm).toHaveBeenCalledWith(7, note)
    now += 1
    await save()
    expect(confirm).toHaveBeenCalledTimes(2)
  })
})

it('isolates picker writes from ordinary saves, including cancellation and a fresh tab', async () => {
  const confirm = vi.fn(async () => false as const)
  const fs = service(confirm)
  const filePath = join(outside, 'note.md')
  const alias = join(root, 'shortcut')
  await symlink(outside, alias)
  const selected = await fs.captureEditorSaveTarget(7, join(alias, 'note.md'))
  expect(selected.filePath).toBe(filePath)
  const save = (externalSave: string) =>
    fs.withAccess({ rendererId: 7, externalSave }, () =>
      fs.saveTextDocument({ filePath, content: 'ordinary' }),
    )
  await expect(save('first')).rejects.toThrow('USER_CANCELLED')
  await expect(
    fs.withAccess({ rendererId: 7 }, () => fs.writeFile(filePath, 'wrong')),
  ).rejects.toThrow('OUTSIDE_WORKSPACE')
  expect(await readFile(filePath, 'utf8')).toBe('# note')
  const copy = (rendererId: number) =>
    fs.withAccess({ rendererId }, () =>
      fs.saveMarkdownDocumentAs({
        saveAsId: selected.saveAsId,
        targetPath: filePath,
        content: 'copy',
        expectedHash: selected.markdownTargetHash,
      }),
    )
  await expect(copy(9)).rejects.toThrow('授权')
  await copy(7)
  await expect(copy(7)).rejects.toThrow('授权')
  fs.releaseExternalWrite(7, filePath)
  fs.registerPickerSelection(7, [filePath], 'file-write')
  await expect(save('next')).rejects.toThrow('USER_CANCELLED')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(await readFile(filePath, 'utf8')).toBe('copy')
  expect((await fs.captureEditorSaveTarget(7, join(alias, 'new.md'))).filePath).toBe(
    join(outside, 'new.md'),
  )
  await expect(fs.captureEditorSaveTarget(7, join(studioData, 'new.md'))).rejects.toThrow(
    MACHINE_BROWSE_PROTECTED,
  )
})

it('opens a file through a linked directory without granting access to the directory', async () => {
  const link = join(workspace, '研发日记')
  const requested = join(link, 'nested', '图解.html')
  const actual = join(outside, 'nested', '图解.html')
  await symlink(outside, link)
  await writeFile(actual, '<p>hello</p>')
  const files = new FileService({
    getActiveWorkspace: () => workspace,
    listRegisteredWorkspaces: () => [workspace, outside],
    machineBrowse: { protectedRoots: [studioData] },
  })
  const ui = <T>(run: () => Promise<T>) => files.withAccess({ rendererId: 7 }, run)
  for (const mode of ['identity', undefined, 'availability'] as const) {
    await expect(ui(() => files.inspectLocalFile(requested, mode))).resolves.toMatchObject({
      path: actual,
      workspacePath: outside,
    })
  }
  await expect(ui(() => files.resolveLocalFile(actual))).resolves.toBe(actual)
  await expect(ui(() => files.readDir(link))).rejects.toThrow('LINK_AUTH_REQUIRED')
  await expect(ui(() => files.writeFile(requested, 'changed'))).rejects.toThrow('OUTSIDE_WORKSPACE')
  await expect(ui(() => files.inspectLocalFile(requested, 'attachment'))).rejects.toThrow(
    'OUTSIDE_WORKSPACE',
  )
  await expect(
    files.withAccess({ trustedWorkspace: { kind: 'local', rootPath: workspace } }, () =>
      files.readFile(requested),
    ),
  ).rejects.toThrow('OUTSIDE_WORKSPACE')
  expect(await readFile(actual, 'utf8')).toBe('<p>hello</p>')

  await symlink(actual, join(workspace, 'shortcut.html'))
  await expect(ui(() => files.inspectLocalFile(join(workspace, 'shortcut.html')))).rejects.toThrow()
  await symlink(studioData, join(outside, 'private'))
  await expect(
    ui(() => files.inspectLocalFile(join(link, 'private', 'session.json'))),
  ).rejects.toThrow(MACHINE_BROWSE_PROTECTED)
})

it('only lets the local workbench follow file aliases in the same project from its tree', async () => {
  const nested = join(workspace, 'child')
  await mkdir(nested)
  const fs = new FileService({
    getActiveWorkspace: () => workspace,
    listRegisteredWorkspaces: () => [workspace, nested],
    machineBrowse: { protectedRoots: [studioData] },
  })
  for (const [name, dir] of [
    ['internal', workspace],
    ['other', outside],
    ['nested', nested],
  ] as const) {
    const target = join(dir, 'source.md')
    await writeFile(target, 'doc')
    await symlink(target, join(workspace, name))
  }
  const entries = await fs.withAccess({ rendererId: 7 }, () => fs.readDir(workspace))
  const link = (name: string) => entries.find((entry) => entry.name === name)?.symbolicLink
  expect(link('internal')).toEqual({ target: join(workspace, 'source.md') })
  expect(link('other')?.error).toBeTruthy()
  expect(link('nested')?.error).toBeTruthy()
  const agent = await fs.withAccess(
    { trustedWorkspace: { kind: 'local', rootPath: workspace } },
    () => fs.readDir(workspace),
  )
  expect(agent.find((entry) => entry.name === 'internal')?.symbolicLink?.error).toBeTruthy()
})

it('revokes file selections even on a return to the same project, keeping directory grants', async () => {
  const fs = service()
  const source = join(outside, 'note.md')
  fs.registerPickerSelection(7, [source], 'file-read')
  fs.registerPickerSelection(7, [outside], 'workspace')
  fs.invalidateFilePickerGrants()
  expect(fs.canActivateWorkspace(7, outside)).toBe(true)
  await expect(
    fs.withAccess({ rendererId: 7 }, () => fs.importPickedFiles(workspace, workspace, [source])),
  ).rejects.toThrow('重新选择')
})

it('rejects a changed canonical picker target and an expired workspace selection', async () => {
  const fs = service()
  const path = join(outside, 'planned.md')
  const { saveAsId } = await fs.captureEditorSaveTarget(7, path)
  const save = () =>
    fs.withAccess({ rendererId: 7 }, () =>
      fs.saveTextDocument({ saveAsId, filePath: path, content: 'unexpected' }),
    )
  await symlink(join(outside, 'note.md'), path)
  await expect(save()).rejects.toThrow('LINK_CHANGED')
  expect(await readFile(path, 'utf8')).toBe('# note')
  const other = await fs.captureEditorSaveTarget(7, join(outside, 'other.md'))
  fs.invalidateFilePickerGrants()
  await expect(
    fs.withAccess({ rendererId: 7 }, () =>
      fs.saveTextDocument({
        saveAsId: other.saveAsId,
        filePath: other.filePath,
        content: 'unexpected',
      }),
    ),
  ).rejects.toThrow('授权')
})

it.each(['note.md', 'missing.md'])(
  'rejects a picker leaf linking to %s before resolving it',
  async (name) => {
    const fs = service()
    const link = join(workspace, 'picked.md')
    await symlink(join(outside, name), link)
    await expect(fs.captureEditorSaveTarget(7, link)).rejects.toThrow('LINK_NOT_FILE')
    expect(await readFile(join(outside, 'note.md'), 'utf8')).toBe('# note')
    await expect(readFile(join(outside, 'missing.md'))).rejects.toMatchObject({ code: 'ENOENT' })
  },
)

it('rechecks the original picker parent before writing a canonical destination', async () => {
  const fs = service()
  const parent = join(root, 'alias')
  await symlink(outside, parent)
  const { filePath, saveAsId } = await fs.captureEditorSaveTarget(7, join(parent, 'note.md'))
  await rm(parent)
  await symlink(workspace, parent)
  await expect(
    fs.withAccess({ rendererId: 7 }, () =>
      fs.saveTextDocument({ filePath, saveAsId, content: 'wrong' }),
    ),
  ).rejects.toThrow('LINK_CHANGED')
  expect(await readFile(filePath, 'utf8')).toBe('# note')
  await expect(readFile(join(workspace, 'note.md'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it.each([true, false])(
  'leaves the source manifest and legacy layout untouched when copying Markdown (with images %s)',
  async (images) => {
    const fs = service()
    const sourcePath = join(outside, 'note.md')
    const assets = join(outside, 'note.assets')
    const legacy = join(outside, '.assets', 'note')
    await mkdir(assets)
    await writeFile(join(assets, 'manifest.json'), 'private original')
    if (images) {
      await mkdir(legacy, { recursive: true })
      await writeFile(join(assets, 'new.png'), 'new')
      await writeFile(join(legacy, 'old.png'), 'old')
    }
    const content = images ? '![new](note.assets/new.png) ![old](.assets/note/old.png)' : 'plain'
    const copy = (targetPath: string) =>
      fs.withAccess({ rendererId: 7 }, () =>
        fs.saveMarkdownDocumentAs({ sourcePath, targetPath, content }),
      )
    const checkSource = async () => {
      expect(await readFile(sourcePath, 'utf8')).toBe('# note')
      expect(await readFile(join(assets, 'manifest.json'), 'utf8')).toBe('private original')
      expect((await readdir(assets)).sort()).toEqual(
        images ? ['manifest.json', 'new.png'] : ['manifest.json'],
      )
      if (images) {
        expect(await readFile(join(assets, 'new.png'), 'utf8')).toBe('new')
        expect(await readFile(join(legacy, 'old.png'), 'utf8')).toBe('old')
      }
    }
    const failure = vi
      .spyOn(fs, 'saveTextDocument')
      .mockRejectedValueOnce(new Error('destination failed'))
    await expect(copy(join(workspace, 'failed.md'))).rejects.toThrow('destination failed')
    failure.mockRestore()
    await expect(readdir(join(workspace, 'failed.assets'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
    await checkSource()
    const target = join(workspace, 'copy.md')
    await copy(target)
    await checkSource()
    if (images) {
      for (const name of ['old', 'new']) {
        expect(await readFile(join(workspace, 'copy.assets', name + '.png'), 'utf8')).toBe(name)
        expect(await readFile(target, 'utf8')).toContain('copy.assets/' + name + '.png')
      }
    }
  },
)

it.each(['txt', 'html', 'md'])(
  'pins the chosen %s version including a missing destination',
  async (ext) => {
    const fs = service()
    for (const present of [true, false]) {
      const filePath = join(outside, (present ? 'old.' : 'new.') + ext)
      if (present) await writeFile(filePath, 'OLD')
      const { saveAsId, markdownTargetHash } = await fs.captureEditorSaveTarget(7, filePath)
      if (present) expect(markdownTargetHash).toBeTruthy()
      else expect(markdownTargetHash).toBeNull()
      await writeFile(filePath, 'NEWER')
      const save = () =>
        fs.withAccess({ rendererId: 7 }, () =>
          fs.saveTextDocument({ saveAsId, filePath, content: 'COPY', force: true }),
        )
      await expect(save()).resolves.toMatchObject({ status: 'conflict' })
      await expect(save()).rejects.toThrow('授权')
      expect(await readFile(filePath, 'utf8')).toBe('NEWER')
    }
  },
)

it('rechecks a parked draft when the picker grant is redeemed', async () => {
  const hasInactiveEditorDraft = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
  const fs = new FileService({
    getActiveWorkspace: () => workspace,
    machineBrowse: { protectedRoots: [studioData] },
    hasInactiveEditorDraft,
  })
  const filePath = join(outside, 'note.md')
  const { saveAsId } = await fs.captureEditorSaveTarget(7, filePath)
  await expect(
    fs.withAccess({ rendererId: 7 }, () =>
      fs.saveMarkdownDocumentAs({ targetPath: filePath, content: 'COPY', saveAsId }),
    ),
  ).rejects.toThrow('未保存')
  expect(await readFile(filePath, 'utf8')).toBe('# note')
})

it('allows exactly one selected destination in a registered child without granting normal access', async () => {
  const child = join(workspace, 'nested')
  await mkdir(child)
  const fs = new FileService({
    getActiveWorkspace: () => workspace,
    listRegisteredWorkspaces: () => [workspace, child],
    machineBrowse: { protectedRoots: [studioData] },
  })
  const targetPath = join(child, 'new.md')
  const { saveAsId } = await fs.captureEditorSaveTarget(7, targetPath)
  await fs.withAccess({ rendererId: 7 }, () =>
    fs.saveMarkdownDocumentAs({ targetPath, saveAsId, content: 'copy' }),
  )
  await expect(
    fs.withAccess({ rendererId: 7 }, () => fs.writeFile(targetPath, 'ordinary')),
  ).rejects.toThrow('OUTSIDE_WORKSPACE')
  expect(await readFile(targetPath, 'utf8')).toBe('copy')
})

it.each(['note.assets', '.assets/note'])(
  'copies a nested manifest.json in %s as an ordinary attachment',
  async (dir) => {
    const files = service()
    const path = join(outside, dir, 'data')
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'manifest.json'), 'user data')
    const targetPath = join(workspace, 'clone.md')
    await files.withAccess({ rendererId: 7 }, () =>
      files.saveMarkdownDocumentAs({
        sourcePath: join(outside, 'note.md'),
        targetPath,
        content: '[data](' + dir + '/data/manifest.json)',
      }),
    )
    expect(await readFile(targetPath, 'utf8')).toContain('clone.assets/data/manifest.json')
    expect(await readFile(join(workspace, 'clone.assets', 'data', 'manifest.json'), 'utf8')).toBe(
      'user data',
    )
    expect(await readFile(join(path, 'manifest.json'), 'utf8')).toBe('user data')
  },
)
