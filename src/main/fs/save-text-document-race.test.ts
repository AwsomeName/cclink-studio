import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const profile = vi.hoisted(() => ({ path: '' }))
vi.mock('electron', () => ({ app: { getPath: () => profile.path }, shell: {} }))

// A volume without hard links (exFAT, some network shares) is simulated per test.
const disk = vi.hoisted(() => ({ linkError: '' }))
vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    link: async (from: string, to: string) => {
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
    expect(existsSync(join(root, '.assets'))).toBe(false)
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
