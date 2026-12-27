import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  open,
  readdir,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

// Volumes without hard links (exFAT, network shares) and cleanup races are simulated per test.
const disk = vi.hoisted(() => ({
  linkError: '',
  beforeRename: undefined as ((from: string, to: string) => Promise<void> | void) | undefined,
  beforeLink: undefined as ((from: string, to: string) => Promise<void> | void) | undefined,
  beforeCopy: undefined as ((from: string, to: string) => Promise<void> | void) | undefined,
}))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      await disk.beforeRename?.(from, to)
      return actual.rename(from, to)
    },
    copyFile: async (from: string, to: string, mode?: number) => {
      await disk.beforeCopy?.(from, to)
      return actual.copyFile(from, to, mode)
    },
    link: async (from: string, to: string) => {
      await disk.beforeLink?.(from, to)
      if (disk.linkError) {
        throw Object.assign(new Error(disk.linkError), { code: disk.linkError })
      }
      return actual.link(from, to)
    },
  }
})

import { FileService } from './file-service'
import { MarkdownDocumentService } from './markdown-document-service'

interface PrepareSaveOwner {
  prepareSave: (documentPath: string, source: string) => Promise<unknown>
}

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cclink-studio-save-race-'))
  profile.path = root
  disk.linkError = ''
  disk.beforeRename = undefined
  disk.beforeLink = undefined
  disk.beforeCopy = undefined
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const leftovers = async () => (await readdir(root)).filter((name) => name.endsWith('.tmp'))

describe('legacy Markdown asset cleanup', () => {
  let service: FileService
  let documentPath: string
  let legacyDir: string
  let assetDir: string
  const source = '![a](.assets/notes/a.png)\n![b](.assets/notes/sub/b.png)\n'

  beforeEach(async () => {
    service = new FileService({ getActiveWorkspace: () => root })
    documentPath = join(root, 'notes.md')
    legacyDir = join(root, '.assets', 'notes')
    assetDir = join(root, 'notes.assets')
    await mkdir(join(legacyDir, 'sub'), { recursive: true })
    await writeFile(join(legacyDir, 'a.png'), 'a1')
    await writeFile(join(legacyDir, 'sub', 'b.png'), 'b1')
    await writeFile(documentPath, source)
  })

  /** Runs `change` after the assets were copied and before the document is published. */
  function afterMigration(change: () => Promise<void>): void {
    const owner = (service as unknown as { markdownDocuments: PrepareSaveOwner }).markdownDocuments
    const original = owner.prepareSave.bind(owner)
    vi.spyOn(owner, 'prepareSave').mockImplementationOnce(async (path, content) => {
      const prepared = await original(path, content)
      await change()
      return prepared
    })
  }

  const save = (content = source) =>
    service.saveTextDocument({ filePath: documentPath, content, force: true })

  it('rechecks write permissions before replacing a file even during a forced save', async () => {
    afterMigration(() => chmod(documentPath, 0o444))
    await expect(save('changed')).rejects.toMatchObject({ code: 'EACCES' })
    expect(await readFile(documentPath, 'utf8')).toBe(source)
    expect((await stat(documentPath)).mode & 0o777).toBe(0o444)
    expect(await leftovers()).toEqual([])
  })

  it('preserves group and execute permissions across an atomic replacement', async () => {
    await chmod(documentPath, 0o760)
    expect((await save('changed')).status).toBe('saved')
    expect((await stat(documentPath)).mode & 0o777).toBe(0o760)
  })

  /** The migrated originals saving put away, by file name. */
  async function retired(): Promise<Record<string, string>> {
    const directory = join(root, '.assets', '.cclink-migrated')
    const entries = await readdir(directory, { recursive: true, withFileTypes: true })
    const files = entries.filter((entry) => entry.isFile())
    return Object.fromEntries(
      await Promise.all(
        files.map(async (entry) => [
          entry.name,
          await readFile(join(entry.parentPath, entry.name), 'utf8'),
        ]),
      ),
    )
  }

  it('keeps files added or changed after the copy and migrates them on the next save', async () => {
    afterMigration(async () => {
      await writeFile(join(legacyDir, 'late.png'), 'late')
      await writeFile(join(legacyDir, 'sub', 'b.png'), 'b2')
    })
    const first = await save()
    expect(first.status).toBe('saved')

    expect(await readFile(join(legacyDir, 'late.png'), 'utf8')).toBe('late')
    expect(await readFile(join(legacyDir, 'sub', 'b.png'), 'utf8')).toBe('b2')
    expect(existsSync(join(legacyDir, 'a.png'))).toBe(false)
    expect(await readFile(join(assetDir, 'a.png'), 'utf8')).toBe('a1')
    expect(await readFile(join(assetDir, 'sub', 'b.png'), 'utf8')).toBe('b1')

    if (first.status !== 'saved') throw new Error('unreachable')
    await save(first.snapshot.content)
    expect(await readFile(join(assetDir, 'late.png'), 'utf8')).toBe('late')
    expect(await readFile(join(assetDir, 'sub', 'b-1.png'), 'utf8')).toBe('b2')
    expect(existsSync(legacyDir)).toBe(false)
  })

  it('keeps the original when its migrated copy is gone or no longer matches', async () => {
    afterMigration(async () => {
      await unlink(join(assetDir, 'a.png'))
      await writeFile(join(assetDir, 'sub', 'b.png'), 'other')
    })
    await save()
    expect(await readFile(join(legacyDir, 'a.png'), 'utf8')).toBe('a1')
    expect(await readFile(join(legacyDir, 'sub', 'b.png'), 'utf8')).toBe('b1')
  })

  it('removes an unchanged Studio manifest but keeps a foreign manifest.json', async () => {
    const managed = { format: 'cclink-markdown-resources', version: 1, document: 'x', assets: [] }
    await writeFile(join(legacyDir, 'manifest.json'), JSON.stringify(managed))
    await writeFile(join(legacyDir, 'sub', 'manifest.json'), '{"mine":true}')
    await save()
    expect(existsSync(join(legacyDir, 'manifest.json'))).toBe(false)
    expect(await readFile(join(legacyDir, 'sub', 'manifest.json'), 'utf8')).toBe('{"mine":true}')
  })

  it('does not create an empty asset directory when nothing can be migrated', async () => {
    await rm(legacyDir, { recursive: true })
    await mkdir(legacyDir)
    await writeFile(join(legacyDir, 'manifest.json'), '{"mine":true}')
    await save('# Notes\n')
    expect(existsSync(assetDir)).toBe(false)
    expect(await readFile(join(legacyDir, 'manifest.json'), 'utf8')).toBe('{"mine":true}')
  })

  it('still reports a save when the legacy directory disappears during cleanup', async () => {
    const documents = new MarkdownDocumentService()
    const prepared = await documents.prepareSave(documentPath, source)
    const cleanup = documents.finalizeSave(prepared)
    await rm(legacyDir, { recursive: true, force: true })
    await expect(cleanup).resolves.toBeUndefined()
    expect(await readFile(join(assetDir, 'a.png'), 'utf8')).toBe('a1')
  })

  it('leaves another document’s legacy assets alone', async () => {
    await mkdir(join(root, '.assets', 'other'))
    await writeFile(join(root, '.assets', 'other', 'c.png'), 'c1')
    await save()
    expect(existsSync(legacyDir)).toBe(false)
    expect(await readFile(join(root, '.assets', 'other', 'c.png'), 'utf8')).toBe('c1')
  })

  it('cleans the legacy directory after a rename and keeps a late file', async () => {
    afterMigration(() => writeFile(join(legacyDir, 'late.png'), 'late'))
    const targetPath = join(root, 'renamed.md')
    await service.relocateMarkdownDocument({ sourcePath: documentPath, targetPath })
    expect(await readFile(join(root, 'renamed.assets', 'a.png'), 'utf8')).toBe('a1')
    expect(await readFile(join(legacyDir, 'late.png'), 'utf8')).toBe('late')
    expect(await readdir(legacyDir)).toEqual(['late.png'])
  })

  it.each(['', 'ENOTSUP'])(
    'restores a file replaced between the precheck and rename (link error: "%s")',
    async (linkError) => {
      disk.linkError = linkError
      const target = join(legacyDir, 'a.png')
      disk.beforeRename = async (from) => {
        if (from === target) await writeFile(target, 'a2')
      }

      const result = await save()
      expect(result.status).toBe('saved')
      expect(await readFile(target, 'utf8')).toBe('a2')
      expect(await readdir(legacyDir)).toEqual(['a.png'])
      expect(await readFile(join(assetDir, 'a.png'), 'utf8')).toBe('a1')
      expect(await readFile(join(assetDir, 'sub', 'b.png'), 'utf8')).toBe('b1')
    },
  )

  it.each(['', 'ENOTSUP'])(
    'keeps both files when a third version appears before restore (link error: "%s")',
    async (linkError) => {
      disk.linkError = linkError
      const target = join(legacyDir, 'a.png')
      disk.beforeRename = async (from) => {
        if (from === target) await writeFile(target, 'a2')
      }
      disk.beforeLink = async (_from, to) => {
        if (to === target) await writeFile(target, 'a3')
      }

      const first = await save()
      expect(first.status).toBe('saved')
      expect(await readFile(target, 'utf8')).toBe('a3')
      const remaining = await readdir(legacyDir)
      expect(remaining.sort()).toEqual(['a-1.png', 'a.png'])
      expect(await readFile(join(legacyDir, 'a-1.png'), 'utf8')).toBe('a2')
      expect(await readFile(join(assetDir, 'a.png'), 'utf8')).toBe('a1')

      disk.beforeRename = undefined
      disk.beforeLink = undefined
      if (first.status !== 'saved') throw new Error('unreachable')
      await save(first.snapshot.content)
      const migrated = (await readdir(assetDir)).filter((name) => name.startsWith('a'))
      const contents = migrated.map((name) => readFile(join(assetDir, name), 'utf8'))
      expect((await Promise.all(contents)).sort()).toEqual(['a1', 'a2', 'a3'])
      expect(existsSync(legacyDir)).toBe(false)
    },
  )

  it('keeps what a program writes to an image it had open while the image was put away', async () => {
    const handle = await open(join(legacyDir, 'a.png'), 'r+')
    await save()
    await handle.write('a2', 0)
    await handle.close()
    expect(existsSync(legacyDir)).toBe(false)
    expect((await retired())['a.png']).toBe('a2')
  })

  it('migrates an image whose name is almost as long as the disk allows', async () => {
    const name = `${'n'.repeat(250)}.png`
    await writeFile(join(legacyDir, name), 'long')
    expect((await save()).status).toBe('saved')
    expect(await readFile(join(assetDir, name), 'utf8')).toBe('long')
    expect(existsSync(legacyDir)).toBe(false)
  })

  it('reports the save as done when the originals cannot be put away', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    disk.beforeRename = (from) => {
      if (from.startsWith(legacyDir)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    }
    const result = await save()
    expect(result.status).toBe('saved')
    expect(await readFile(documentPath, 'utf8')).toContain('notes.assets/a.png')
    expect(await readFile(join(legacyDir, 'a.png'), 'utf8')).toBe('a1')
    expect(warn).toHaveBeenCalledOnce()
  })

  it('reuses the copy it already made when the originals cannot be put away', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mkdir(assetDir)
    await writeFile(join(assetDir, 'a.png'), 'other')
    disk.beforeRename = (from) => {
      if (from.startsWith(legacyDir)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    }
    let content = source
    for (let round = 0; round < 3; round += 1) {
      const result = await save(content)
      if (result.status !== 'saved') throw new Error('unreachable')
      content = result.snapshot.content
    }
    disk.beforeRename = undefined
    await save(content)
    expect(content).toContain('notes.assets/a-1.png')
    const images = (await readdir(assetDir)).filter((name) => name.endsWith('.png'))
    expect(images.sort()).toEqual(['a-1.png', 'a.png'])
    expect(await readFile(join(assetDir, 'a-1.png'), 'utf8')).toBe('a1')
  })

  it('never overwrites an image that takes the chosen name just before the copy', async () => {
    await mkdir(assetDir)
    await writeFile(join(assetDir, 'a.png'), 'other')
    disk.beforeCopy = async (_from, to) => {
      if (to === join(assetDir, 'a-1.png')) await writeFile(to, 'late')
    }
    const result = await save()
    expect(result.status).toBe('saved')
    expect(await readFile(join(assetDir, 'a-1.png'), 'utf8')).toBe('late')
    expect(await readFile(join(assetDir, 'a-2.png'), 'utf8')).toBe('a1')
    expect(await readFile(documentPath, 'utf8')).toContain('notes.assets/a-2.png')
  })

  it('does not copy the same image again on a second Save As', async () => {
    await mkdir(assetDir)
    await writeFile(join(assetDir, 'a.png'), 'other')
    for (const name of ['one', 'two']) {
      await service.saveMarkdownDocumentAs({
        sourcePath: documentPath,
        targetPath: join(root, `${name}.md`),
        content: source,
      })
      const copied = (await readdir(join(root, `${name}.assets`))).filter((f) => f.endsWith('.png'))
      expect(copied.sort()).toEqual(['a-1.png', 'a.png'])
      expect(await readFile(join(root, `${name}.md`), 'utf8')).toContain(`${name}.assets/a-1.png`)
    }
    await save()
    const images = (await readdir(assetDir)).filter((name) => name.endsWith('.png'))
    expect(images.sort()).toEqual(['a-1.png', 'a.png'])
  })

  it('puts the originals away instead of deleting them after a clean migration', async () => {
    const result = await save()
    expect(result.status).toBe('saved')
    expect(await readFile(join(assetDir, 'a.png'), 'utf8')).toBe('a1')
    expect(await readFile(join(assetDir, 'sub', 'b.png'), 'utf8')).toBe('b1')
    expect(existsSync(legacyDir)).toBe(false)
    expect(await retired()).toEqual({ 'a.png': 'a1', 'b.png': 'b1' })
  })
})

describe('saveTextDocument expecting no file', () => {
  /** A FileService during whose save another program creates `filePath` just before publishing. */
  function withLateFile(filePath: string): FileService {
    return new FileService({
      getActiveWorkspace: () => {
        if (!existsSync(filePath) && readdirSync(root).some((name) => name.endsWith('.tmp')))
          writeFileSync(filePath, 'external')
        return root
      },
    })
  }

  it('creates an absent file and refuses one that already exists', async () => {
    const service = new FileService({ getActiveWorkspace: () => root })
    const filePath = join(root, 'new.md')
    const first = await service.saveTextDocument({ filePath, content: 'one', expectedHash: null })
    expect(first.status).toBe('saved')
    const second = await service.saveTextDocument({ filePath, content: 'two', expectedHash: null })
    expect(second).toMatchObject({ status: 'conflict', current: { content: 'one' } })
    expect(await readFile(filePath, 'utf8')).toBe('one')
    expect(await leftovers()).toEqual([])
  })

  it.each(['', 'ENOTSUP'])(
    'does not replace a file created right before publishing (link error: "%s")',
    async (linkError) => {
      disk.linkError = linkError
      const filePath = join(root, 'new.txt')
      const result = await withLateFile(filePath).saveTextDocument({
        filePath,
        content: 'mine',
        expectedHash: null,
      })
      expect(result).toMatchObject({ status: 'conflict', current: { content: 'external' } })
      expect(await readFile(filePath, 'utf8')).toBe('external')
      expect(await leftovers()).toEqual([])
    },
  )

  it('creates the file on a volume without hard links', async () => {
    disk.linkError = 'ENOTSUP'
    const service = new FileService({ getActiveWorkspace: () => root })
    const filePath = join(root, 'new.txt')
    const result = await service.saveTextDocument({ filePath, content: 'mine', expectedHash: null })
    expect(result.status).toBe('saved')
    expect(await readFile(filePath, 'utf8')).toBe('mine')
    expect(await leftovers()).toEqual([])
  })

  it('still overwrites without a condition or with force', async () => {
    const service = new FileService({ getActiveWorkspace: () => root })
    const filePath = join(root, 'old.txt')
    await writeFile(filePath, 'old')
    await service.saveTextDocument({ filePath, content: 'plain' })
    expect(await readFile(filePath, 'utf8')).toBe('plain')
    await service.saveTextDocument({
      filePath,
      content: 'forced',
      expectedHash: null,
      force: true,
    })
    expect(await readFile(filePath, 'utf8')).toBe('forced')
  })

  it('treats a deleted file as a conflict when a version was expected', async () => {
    const service = new FileService({ getActiveWorkspace: () => root })
    const filePath = join(root, 'gone.txt')
    await writeFile(filePath, 'x')
    const { hash } = await service.readTextDocument(filePath)
    await unlink(filePath)
    expect(await service.saveTextDocument({ filePath, content: 'y', expectedHash: hash })).toEqual({
      status: 'conflict',
      current: null,
    })
  })

  it.each(['t.work.md', 't.longterm.md'])('writes %s verbatim', async (name) => {
    const service = new FileService({ getActiveWorkspace: () => root })
    const content = '---\ntitle: t\n---\n![a](t.assets/a.png)\n'
    await service.saveTextDocument({ filePath: join(root, name), content, expectedHash: null })
    expect(await readFile(join(root, name), 'utf8')).toBe(content)
    expect(await readdir(root)).toEqual([name])
  })
})
