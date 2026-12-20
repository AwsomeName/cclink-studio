import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { FileService } from '../../src/main/fs/file-service'
import { stripCclinkMarkdownMetadata } from '../../src/shared/markdown-document'
const shell = vi.hoisted(() => ({ trashItem: vi.fn() }))
vi.mock('electron', () => ({ app: { getPath: () => root }, shell }))
let root: string, doc: string, service: FileService
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'md-matrix-'))
  doc = join(root, 'note.md')
  service = new FileService({ getActiveWorkspace: () => root })
  shell.trashItem.mockReset().mockImplementation((p: string) => rename(p, p + '.trashed'))
  await mkdir(join(root, 'sub'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
const body = async (p: string) => stripCclinkMarkdownMetadata(await readFile(p, 'utf8'))
it('D01 ZIP export must not overwrite a newer external version', async () => {
  await writeFile(doc, 'before')
  const original = service.readTextDocument.bind(service)
  vi.spyOn(service, 'readTextDocument').mockImplementationOnce(async (p) => {
    const result = await original(p)
    await writeFile(doc, 'external edit')
    return result
  })
  await service
    .exportMarkdownDocumentZip({ documentPath: doc, targetPath: join(root, 'copy.zip') })
    .catch(() => {})
  expect(await body(doc)).toBe('external edit')
})
it('D02 ZIP refusal for a missing image must leave non-UTF8 bytes intact', async () => {
  const initial = Buffer.concat([
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
    Buffer.from('\n\n![x](missing.png)'),
  ])
  await writeFile(doc, initial)
  await expect(
    service.exportMarkdownDocumentZip({ documentPath: doc, targetPath: join(root, 'copy.zip') }),
  ).rejects.toThrow()
  expect(await readFile(doc)).toEqual(initial)
})
it('D03 delete blocks when another document uses a resource', async () => {
  await mkdir(join(root, 'note.assets'))
  await writeFile(join(root, 'note.assets', 'shared.png'), 'shared')
  await writeFile(doc, '![one](note.assets/shared.png)')
  await writeFile(join(root, 'sub', 'other.md'), '![two](../note.assets/shared.png)')
  await expect(
    service.trashMarkdownDocument({ workspacePath: root, documentPath: doc, includeAssets: true }),
  ).rejects.toThrow()
  expect(shell.trashItem).not.toHaveBeenCalled()
})
it.each(['rename', 'move'])(
  'D04 %s keeps other documents using a shared image intact or refuses',
  async (op) => {
    await mkdir(join(root, 'note.assets'))
    await writeFile(join(root, 'note.assets', 'shared.png'), 'shared')
    await writeFile(doc, '![one](note.assets/shared.png)')
    const other = join(root, 'other.md')
    await writeFile(other, '![two](note.assets/shared.png)')
    expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
    const targetPath = join(root, op === 'rename' ? 'next.md' : 'sub/note.md')
    await service.relocateMarkdownDocument({ sourcePath: doc, targetPath }).catch(() => {})
    expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
  },
)
it('D05 legacy migration preserves links from a second Markdown document', async () => {
  await mkdir(join(root, '.assets', 'note'), { recursive: true })
  await writeFile(join(root, '.assets', 'note', 'shared.png'), 'shared')
  const content = '![ref](.assets/note/shared.png)'
  await writeFile(doc, content)
  const other = join(root, 'other.md')
  await writeFile(other, content)
  expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
  await service.saveTextDocument({ filePath: doc, content: content + '\n\nedit', force: true })
  expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
})
it('D06 closing the gap between picking a Save As target and writing it must preserve later changes', async () => {
  const targetPath = join(root, 'copy.md')
  await writeFile(doc, 'source')
  await writeFile(targetPath, 'confirmed version')
  const save = service.saveTextDocument.bind(service)
  vi.spyOn(service, 'saveTextDocument').mockImplementationOnce(async (input) => {
    await writeFile(targetPath, 'later edit')
    return save(input)
  })
  await service
    .saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content: 'new copy' })
    .catch(() => {})
  expect(await body(targetPath)).toBe('later edit')
})
it('D07 change after rename but before relocation writes references cannot be discarded', async () => {
  await writeFile(doc, 'before')
  const targetPath = join(root, 'sub', 'note.md')
  const save = service.saveTextDocument.bind(service)
  vi.spyOn(service, 'saveTextDocument').mockImplementationOnce(async (input) => {
    await writeFile(targetPath, 'later edit')
    return save(input)
  })
  await service.relocateMarkdownDocument({ sourcePath: doc, targetPath }).catch(() => {})
  const remaining = await Promise.all([doc, targetPath].map((p) => body(p).catch(() => null)))
  expect(remaining).toContain('later edit')
})
for (const [kind, ref, filename] of [
  ['plain', 'a.png', 'a.png'],
  ['space', 'a%20b.png', 'a b.png'],
  ['unicode', '图.png', '图.png'],
  ['hash', 'a%23b.png', 'a#b.png'],
  ['question', 'a%3Fb.png', 'a?b.png'],
  ['percent', 'a%25b.png', 'a%b.png'],
  ['paren', '<a(b).png>', 'a(b).png'],
  ['query', 'a.png?v=1#t', 'a.png'],
]) {
  it.each(['saveAs', 'move'])(
    'D08 ' + kind + ' reference after %s resolves to original bytes',
    async (op) => {
      const content = '![ref](' + ref + ')'
      await writeFile(doc, content)
      await writeFile(join(root, filename), 'correct')
      await writeFile(join(root, 'sub', filename), 'wrong')
      const targetPath = join(root, 'sub', 'note.md')
      if (op === 'saveAs')
        await service.saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content })
      else await service.relocateMarkdownDocument({ sourcePath: doc, targetPath })
      const actual = (await body(targetPath)).slice(7, -1).replace(/^<|>$/g, '')
      const path = decodeURIComponent(actual.split(/[?#]/, 1)[0])
      expect(await readFile(join(root, 'sub', path), 'utf8').catch(() => actual)).toBe('correct')
      if (kind === 'query') expect(actual.endsWith('?v=1#t')).toBe(true)
      if (op === 'saveAs') expect(await body(doc)).toBe(content)
    },
  )
}
it('D09 inspection distinguishes an unreferenced sidecar image from a used one', async () => {
  await mkdir(join(root, 'note.assets'))
  await writeFile(join(root, 'note.assets', 'one.png'), 'one')
  await writeFile(join(root, 'note.assets', 'two.png'), 'two')
  await writeFile(doc, '![one](note.assets/one.png)')
  const result = await service.inspectMarkdownDocument(doc)
  expect(result.orphanAssets.some((p) => p.endsWith('two.png'))).toBe(true)
})
it('D10 an exclusive save against a file created by another process must not overwrite it', async () => {
  await writeFile(doc, 'winning writer')
  expect(
    (await service.saveTextDocument({ filePath: doc, content: 'loser', expectedHash: null }))
      .status,
  ).toBe('conflict')
  expect(await body(doc)).toBe('winning writer')
})
it('D11 after external parent deletion a refused save must not recreate the directory', async () => {
  const p = join(root, 'sub', 'note.md')
  await writeFile(p, 'old')
  const { hash } = await service.readTextDocument(p)
  await rename(join(root, 'sub'), join(root, 'moved'))
  expect(
    (await service.saveTextDocument({ filePath: p, content: 'loser', expectedHash: hash })).status,
  ).toBe('conflict')
  expect(
    await stat(join(root, 'sub')).then(
      () => true,
      () => false,
    ),
  ).toBe(false)
})
it('D12 a rejected export must not modify an ordinary UTF8 source with a missing managed resource', async () => {
  const content = '# 方案\n\n![gone](note.assets/gone.png)\n'
  await writeFile(doc, content)
  await expect(
    service.exportMarkdownDocumentZip({ documentPath: doc, targetPath: join(root, 'copy.zip') }),
  ).rejects.toThrow('缺少')
  expect(await readFile(doc, 'utf8')).toBe(content)
})
it('D13 a shared sidecar cannot be silently relocated away from the same basename', async () => {
  await mkdir(join(root, 'note.assets'))
  await writeFile(join(root, 'note.assets', 'two.png'), 'shared')
  await writeFile(doc, 'one')
  const other = join(root, 'note.markdown')
  await writeFile(other, '![two](note.assets/two.png)')
  expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
  await service
    .relocateMarkdownDocument({ sourcePath: doc, targetPath: join(root, 'renamed.md') })
    .catch(() => {})
  expect((await service.inspectMarkdownDocument(other)).missingAssets).toEqual([])
})
it('D14 three moves do not compound escaping of a literal hash', async () => {
  await writeFile(join(root, 'x#1.png'), 'correct')
  await writeFile(doc, '![photo](x%231.png)')
  let sourcePath = doc
  for (const name of ['sub/b.md', 'c.md', 'sub/final.md']) {
    const targetPath = join(root, name)
    await service.relocateMarkdownDocument({ sourcePath, targetPath })
    sourcePath = targetPath
  }
  expect(await body(sourcePath)).toBe('![photo](../x%231.png)')
})
it('D15 saving after a manifest migration must use the actual collision-resolved asset name', async () => {
  await mkdir(join(root, '.assets', 'note'), { recursive: true })
  await mkdir(join(root, 'note.assets'))
  await writeFile(join(root, '.assets', 'note', 'old.png'), 'original')
  await writeFile(join(root, 'note.assets', 'old.png'), 'other')
  const content = '![one](.assets/note/old.png)'
  await writeFile(doc, content)
  const first = await service.saveTextDocument({ filePath: doc, content, force: true })
  if (first.status !== 'saved') throw Error('unexpected conflict')
  const current = await body(doc)
  const link = current.match(/!\[one\]\((.*?)\)/)?.[1]
  expect(link).toBeTruthy()
  expect(await readFile(join(root, link!), 'utf8')).toBe('original')
  await service.saveTextDocument({
    filePath: doc,
    content: current + '\n\nnext edit',
    expectedHash: first.snapshot.hash,
  })
  expect((await service.inspectMarkdownDocument(doc)).missingAssets).toEqual([])
})
it('D16 Save As to an absent path must not replace a file created during the copy', async () => {
  const targetPath = join(root, 'new.md')
  await writeFile(doc, 'source')
  await expect(stat(targetPath)).rejects.toMatchObject({ code: 'ENOENT' })
  const save = service.saveTextDocument.bind(service)
  vi.spyOn(service, 'saveTextDocument').mockImplementationOnce(async (input) => {
    await writeFile(targetPath, 'another writer', { flag: 'wx' })
    return save(input)
  })
  await service
    .saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content: 'copy' })
    .catch(() => {})
  expect(await body(targetPath)).toBe('another writer')
})
it.each(['alone', 'concurrent'])(
  'D17 Save As rollback removes only assets created by the operation: %s',
  async (mode) => {
    const targetPath = join(root, 'copy.md')
    const assets = join(root, 'copy.assets')
    const content = '![photo](note.assets/pic.png)'
    await mkdir(join(root, 'note.assets'))
    const original = join(root, 'note.assets', 'pic.png')
    await writeFile(original, 'original')
    await writeFile(doc, content)
    vi.spyOn(service, 'saveTextDocument').mockImplementationOnce(async () => {
      expect(await readFile(join(assets, 'pic.png'), 'utf8')).toBe('original')
      if (mode === 'concurrent')
        await writeFile(join(assets, 'other.png'), 'other writer', { flag: 'wx' })
      throw new Error('injected write failure')
    })
    await expect(
      service.saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content }),
    ).rejects.toThrow('injected write failure')
    expect(await readFile(doc, 'utf8')).toBe(content)
    expect(await readFile(original, 'utf8')).toBe('original')
    await expect(stat(targetPath)).rejects.toMatchObject({ code: 'ENOENT' })
    if (mode === 'concurrent')
      expect(await readFile(join(assets, 'other.png'), 'utf8').catch(() => null)).toBe(
        'other writer',
      )
    else await expect(stat(assets)).rejects.toMatchObject({ code: 'ENOENT' })
  },
)
it.each(['doc', 'asset'])(
  'D18 trash partial failure at %s reports what remains',
  async (failure) => {
    const assets = join(root, 'note.assets')
    await mkdir(assets)
    await writeFile(join(assets, 'pic.png'), 'original')
    await writeFile(doc, '![photo](note.assets/pic.png)')
    shell.trashItem.mockImplementation(async (p: string) => {
      if (p === (failure === 'doc' ? doc : assets)) throw new Error('injected trash failure')
      await rename(p, p + '.trashed')
    })
    const op = service.trashMarkdownDocument({
      workspacePath: root,
      documentPath: doc,
      includeAssets: true,
    })
    if (failure === 'doc') {
      await expect(op).rejects.toThrow('injected trash failure')
      expect(shell.trashItem).toHaveBeenCalledTimes(1)
      expect(await body(doc)).toContain('pic.png')
    } else {
      expect(await op).toEqual({ trashedPaths: [doc], failedPaths: [assets] })
      expect(await body(doc + '.trashed')).toContain('pic.png')
    }
    expect(await readFile(join(assets, 'pic.png'), 'utf8')).toBe('original')
  },
)
it.each(['exclusive', 'shared'])(
  'D19 agent batch keeps %s assets available to all readers',
  async (mode) => {
    const workspace = join(root, 'workspace')
    const fs = new FileService({
      getActiveWorkspace: () => null,
      relocationJournalPath: join(root, 'journal.json'),
    })
    await mkdir(join(workspace, 'note.assets'), { recursive: true })
    const reader = join(workspace, 'other.md')
    const content = '![image](note.assets/a.png)'
    await writeFile(join(workspace, 'note.assets', 'a.png'), 'original')
    await writeFile(join(workspace, 'note.md'), content)
    if (mode === 'shared') await writeFile(reader, content)
    const moved = await fs
      .withAccess({ trustedWorkspace: { kind: 'local', rootPath: workspace } }, () =>
        fs.relocateEntries(
          { moves: [{ sourcePath: 'note.md', targetPath: 'sub/new.md' }], createParents: true },
          { prepare: async () => {} },
        ),
      )
      .then(
        () => true,
        (error) => {
          if (mode === 'shared' && /共享|引用|使用/.test(String(error))) return false
          throw error
        },
      )
    const assertImage = async (p: string) => {
      const match = (await body(p)).match(/!\[image\]\(([^)]+)\)/)
      expect(match).toBeTruthy()
      expect(await readFile(join(dirname(p), match![1]), 'utf8').catch(() => null)).toBe('original')
    }
    await assertImage(join(workspace, moved ? 'sub/new.md' : 'note.md'))
    if (mode === 'shared') await assertImage(reader)
  },
)

it.each(['created', 'modified', 'deleted', 'same'])(
  'D20 target %s after picker returns but before Save As starts',
  async (mode) => {
    const targetPath = join(root, 'copy.md')
    if (mode !== 'created') await writeFile(targetPath, 'confirmed')
    const expectedHash = await service.captureMarkdownSaveTarget(7, targetPath)
    expect(expectedHash === null).toBe(mode === 'created')
    if (mode === 'deleted') await rename(targetPath, join(root, 'removed.md'))
    else if (mode !== 'same') await writeFile(targetPath, 'late')
    const save = service.saveMarkdownDocumentAs({ targetPath, expectedHash, content: 'mine' })
    if (mode === 'same')
      await expect(save).resolves.toMatchObject({ snapshot: { content: 'mine' } })
    else await expect(save).rejects.toThrow('目标已变化')
    expect(await body(targetPath).catch(() => null)).toBe(
      mode === 'deleted' ? null : mode === 'same' ? 'mine' : 'late',
    )
  },
)

it('D21 legacy ZIP has valid assets and does not migrate or write a source manifest', async () => {
  const legacy = join(root, '.assets', 'note')
  await mkdir(legacy, { recursive: true })
  await writeFile(join(legacy, 'x.png'), 'image')
  const content = '![x](.assets/note/x.png)'
  await writeFile(doc, content)
  const targetPath = join(root, 'copy.zip')
  await service.exportMarkdownDocumentZip({ documentPath: doc, targetPath })
  const { targetDir } = await service.extractZip(targetPath)
  expect(await body(join(targetDir, 'note', 'note.md'))).toContain('note.assets/x.png')
  expect(await readFile(join(targetDir, 'note', 'note.assets', 'x.png'), 'utf8')).toBe('image')
  expect(await readFile(doc, 'utf8')).toBe(content)
  expect(await readFile(join(legacy, 'x.png'), 'utf8')).toBe('image')
  await expect(stat(join(root, 'note.assets'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('D22 rollback retains an externally rewritten image even under the original name', async () => {
  const targetPath = join(root, 'copy.md')
  await mkdir(join(root, 'note.assets'))
  await writeFile(join(root, 'note.assets', 'x.png'), 'first')
  const content = '![x](note.assets/x.png)'
  await writeFile(doc, content)
  const other = join(root, 'copy.assets', 'x.png')
  vi.spyOn(service, 'saveTextDocument').mockImplementationOnce(async () => {
    await writeFile(other, 'later')
    throw Error('injected failure')
  })
  await expect(
    service.saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content }),
  ).rejects.toThrow('injected failure')
  expect(await readFile(other, 'utf8')).toBe('later')
})
it('D23 literal percent sequences survive rebasing without turning into path delimiters', async () => {
  const content = '![x](a%2523b.png?style=x#y)'
  await writeFile(doc, content)
  await writeFile(join(root, 'a%23b.png'), 'one')
  const targetPath = join(root, 'sub', 'clone.md')
  await service.saveMarkdownDocumentAs({ sourcePath: doc, targetPath, content })
  expect(await body(targetPath)).toBe('![x](../a%2523b.png?style=x#y)')
})
