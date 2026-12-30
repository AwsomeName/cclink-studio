import {
  chmod,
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
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  ASSET_LIBRARY,
  ASSET_METADATA,
  FEATURE_DOCUMENT,
  assetKind,
  type PromotionAssetsInput,
} from '../../shared/promotion-assets'
import { fsIpcContracts } from '../../shared/ipc/fs-contract'
import { FileService } from './file-service'
import { runPromotionAssets, readPromotionAssetSummaries } from './promotion-assets'

const trashItem = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({ shell: { trashItem } }))

const folder = '01-远程协作'
let temp: string, root: string, dir: string, files: FileService
const confirmTrash = vi.fn(async (_relativePath: string) => false)
const current = vi.fn()
beforeEach(async () => {
  temp = await realpath(await mkdtemp(join(tmpdir(), 'studio-promotion-')))
  root = join(temp, '项目')
  dir = join(root, ASSET_LIBRARY, folder)
  await mkdir(root)
  files = new FileService({ getActiveWorkspace: () => root })
  trashItem.mockReset().mockImplementation((path) => rename(path, join(temp, 'trash')))
  confirmTrash.mockClear()
  current.mockReset()
})
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

function run(command: PromotionAssetsInput['command'], workspacePath = root) {
  return files.withAccess({ rendererId: 7 }, () =>
    runPromotionAssets(files, { workspacePath, command }, confirmTrash, current),
  )
}
async function scan() {
  const result = await run({ action: 'scan' })
  if (!result.success || !result.library) throw Error(JSON.stringify(result))
  return result.library
}
const create = () => run({ action: 'create', folder })

it('does not write on scan, initializes once and preserves exact Markdown with conflict detection', async () => {
  expect(await scan()).toEqual({ folders: [], selected: null })
  await expect(readFile(join(dir, FEATURE_DOCUMENT))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await create()).toMatchObject({ success: true })
  const doc = (await scan()).selected!.document!
  expect(doc.content).toMatch(/核心卖点[\s\S]+宣发红线/)
  const save = { action: 'save', folder, content: '# 用户说明\n', expectedHash: doc.hash } as const
  expect(await run(save)).toMatchObject({ success: true })
  expect(await run({ ...save, content: '旧稿' })).toMatchObject({ success: false })
  expect(await create()).toMatchObject({ success: false })
  expect(await readFile(join(dir, FEATURE_DOCUMENT), 'utf8')).toBe(save.content)
  expect((await scan()).selected?.document?.content).toBe(save.content)
})

it.each([FEATURE_DOCUMENT, ASSET_METADATA])(
  'rejects replacing read-only %s and preserves private permissions on save',
  async (name) => {
    await create()
    const path = join(dir, name)
    await writeFile(join(dir, 'demo.png'), 'image')
    await writeFile(join(dir, ASSET_METADATA), '{"version":1,"outdated":[]}')
    const { document, assets } = (await scan()).selected!
    const command: PromotionAssetsInput['command'] =
      name === FEATURE_DOCUMENT
        ? { action: 'save', folder, content: 'updated', expectedHash: document!.hash }
        : { action: 'mark', folder, name: 'demo.png', revision: assets[0].revision, outdated: true }
    const original = await readFile(path, 'utf8')
    await chmod(path, 0o444)
    expect(await run(command)).toMatchObject({ success: false, error: { code: 'EACCES' } })
    expect(await readFile(path, 'utf8')).toBe(original)
    expect((await stat(path)).mode & 0o777).toBe(0o444)
    expect((await readdir(dir)).filter((entry) => entry.endsWith('.tmp'))).toEqual([])

    await chmod(path, 0o600)
    expect(await run(command)).toMatchObject({ success: true })
    expect(await readFile(path, 'utf8')).not.toBe(original)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
  },
)

it('rejects other workspaces, traversal, internal and external symlinks at every level', async () => {
  expect(await run({ action: 'scan' }, temp)).toMatchObject({ success: false })
  for (const name of ['..', '../escape', 'a/b', 'a\\b', '/tmp', 'C:escape', '.hidden']) {
    const command = { action: 'create' as const, folder: name }
    expect(() =>
      fsIpcContracts.promotionAssets.parseArgs([{ workspacePath: root, command }]),
    ).toThrow()
    expect(await run(command)).toMatchObject({ success: false })
  }
  const library = join(root, ASSET_LIBRARY)
  await symlink(temp, library)
  expect(await create()).toMatchObject({ success: false })
  expect(await run({ action: 'scan' })).toMatchObject({ success: false })
  await rm(library)
  await mkdir(library)
  await symlink(root, dir)
  const save = { action: 'save', folder, expectedHash: null, content: 'new' } as const
  expect(await run(save)).toMatchObject({ success: false })
  await rm(dir)
  await mkdir(dir)
  const original = join(temp, 'secret')
  await writeFile(original, 'private')
  for (const name of [FEATURE_DOCUMENT, 'cover.png', ASSET_METADATA])
    await symlink(original, join(dir, name))
  expect(await run(save)).toMatchObject({ success: false })
  expect((await scan()).selected).toMatchObject({
    assets: [],
    document: null,
    documentError: expect.any(String),
    metadataError: expect.any(String),
  })
  expect(await readFile(original, 'utf8')).toBe('private')
})

it('copies only native selections, keeps duplicate sources intact and recognizes all supported types', async () => {
  await create()
  const names = [
    '图.PNG',
    'a.jpg',
    'b.jpeg',
    'c.svg',
    'd.webp',
    '动.GIF',
    'a.mp4',
    'b.WEBM',
    'c.mov',
  ]
  const paths = names.map((name) => join(temp, name))
  await Promise.all(paths.map((path) => writeFile(path, 'source')))
  const input = { action: 'import', folder, paths } as const
  expect(await run(input)).toMatchObject({ success: false })
  files.registerPickerSelection(7, paths, 'file-read')
  expect(await run({ ...input, paths: [join(temp, 'other.txt')] })).toMatchObject({
    success: false,
  })
  expect(await run(input)).toEqual({
    success: true,
    warnings: [],
    importedPaths: names.map((name) => join(dir, name)),
  })
  expect((await scan()).folders).toEqual([{ name: folder, counts: { image: 5, gif: 1, video: 3 } }])
  await writeFile(paths[0], 'updated')
  expect(await run({ ...input, paths: [paths[0]] })).toEqual({
    success: true,
    warnings: [],
    importedPaths: [join(dir, '图 副本.PNG')],
  })
  expect(await readFile(join(dir, names[0]), 'utf8')).toBe('source')
  expect(await readFile(join(dir, '图 副本.PNG'), 'utf8')).toBe('updated')
  expect(await readFile(paths[0], 'utf8')).toBe('updated')
  expect(assetKind('asset.png.txt')).toBeUndefined()
})

it('recovers a missing document and degrades safely on corrupt metadata without overwriting it', async () => {
  await mkdir(dir, { recursive: true })
  expect((await scan()).selected).toEqual({ folder, document: null, assets: [] })
  expect(
    await run({ action: 'save', folder, expectedHash: null, content: '补写说明' }),
  ).toMatchObject({ success: true })
  await writeFile(join(dir, 'a.png'), 'image')
  for (const bad of ['', '{"version":1}', '{ broken', '{"version": 2, "outdated": []}']) {
    await writeFile(join(dir, ASSET_METADATA), bad)
    const detail = (await scan()).selected!
    expect(detail.metadataError).toBeTruthy()
    expect(detail.document?.content).toBe('补写说明')
    const { name, revision } = detail.assets[0]
    expect(await run({ action: 'mark', folder, name, revision, outdated: true })).toMatchObject({
      success: false,
    })
    expect(await readFile(join(dir, ASSET_METADATA), 'utf8')).toBe(bad)
  }
})

it('serializes flags, survives reopening and never alters original media', async () => {
  await create()
  for (const name of ['a.gif', 'b.mp4']) await writeFile(join(dir, name), 'media')
  const mark = (await scan()).selected!.assets.map(({ name, revision }) => ({
    action: 'mark' as const,
    name,
    revision,
    folder,
    outdated: true,
  }))
  await Promise.all(mark.map((cmd) => run(cmd)))
  files = new FileService({ getActiveWorkspace: () => root })
  const reopened = await scan()
  expect(reopened.selected!.assets.map((a) => a.outdated)).toEqual([true, true])
  expect(reopened.folders[0].outdatedCount).toBe(2)
  await run({ ...mark[0], outdated: false })
  expect((await scan()).selected!.assets.map((a) => a.outdated)).toEqual([false, true])
  expect(await readFile(join(dir, 'a.gif'), 'utf8')).toBe('media')
  await run({ action: 'create', folder: '00-other' })
  const other = await scan()
  expect(other.selected!.folder).toBe('00-other')
  expect(other.folders.find((item) => item.name === folder)?.outdatedCount).toBe(1)
  await writeFile(join(dir, 'b.mp4'), 'new capture')
  expect((await scan()).folders.some((item) => item.outdatedCount)).toBe(false)
  const refreshed = await run({ action: 'scan', folder })
  expect(refreshed).toMatchObject({
    success: true,
    library: { selected: { assets: [{ outdated: false }, { outdated: false }] } },
  })
})

it('reads and updates a case-renamed metadata file but refuses a link at the same name', async () => {
  await create()
  const name = 'demo.png'
  await writeFile(join(dir, name), 'media')
  const revision = (await scan()).selected!.assets[0].revision
  const mark = { action: 'mark', folder, name, revision, outdated: true } as const
  expect(await run(mark)).toMatchObject({ success: true })
  const upper = join(dir, '.assets-meta.JSON')
  await rename(join(dir, ASSET_METADATA), upper)
  expect(await scan()).toMatchObject({
    folders: [{ name: folder, outdatedCount: 1 }],
    selected: { assets: [{ name, outdated: true }] },
  })
  expect(await run({ ...mark, outdated: false })).toMatchObject({ success: true })
  expect(JSON.parse(await readFile(upper, 'utf8')).outdated).toEqual([])
  expect((await readdir(dir)).filter((n) => n.toLowerCase() === ASSET_METADATA)).toHaveLength(1)
  const outside = join(temp, 'external.json')
  await rename(upper, outside)
  await symlink(outside, upper)
  expect((await scan()).selected?.metadataError).toBeTruthy()
  expect(await run(mark)).toMatchObject({ success: false })
  expect(JSON.parse(await readFile(outside, 'utf8')).outdated).toEqual([])
})

it('requires confirmation, rechecks the displayed file and uses system trash', async () => {
  await create()
  const name = 'demo.mp4'
  const path = join(dir, name)
  await writeFile(path, 'before')
  const cmd = {
    action: 'trash',
    name,
    folder,
    revision: (await scan()).selected!.assets[0].revision,
  } as const
  expect(await run(cmd)).toMatchObject({ success: true, trashed: false })
  expect(confirmTrash).toHaveBeenCalledWith([ASSET_LIBRARY, folder, name].join('/'))
  expect(trashItem).not.toHaveBeenCalled()
  confirmTrash.mockImplementationOnce(async () => {
    await writeFile(path, 'replaced')
    return true
  })
  expect(await run(cmd)).toMatchObject({ success: false })
  expect(trashItem).not.toHaveBeenCalled()
  confirmTrash.mockResolvedValueOnce(true)
  expect(
    await run({ ...cmd, revision: (await scan()).selected!.assets[0].revision }),
  ).toMatchObject({ success: true, trashed: true })
  expect(trashItem).toHaveBeenCalledWith(path)
  expect((await scan()).selected!.assets).toHaveLength(0)
})

async function browse() {
  const result = await run({ action: 'scan', includeFiles: true })
  if (!result.success || !result.library?.files) throw Error(JSON.stringify(result))
  return result.library.files
}

it('requires a native grant before initializing the root and guards every root mutation', async () => {
  const library = join(root, ASSET_LIBRARY)
  expect(await browse()).toEqual([])
  const source = join(temp, '笔记.md')
  await writeFile(source, 'before')
  const command = { action: 'import' as const, folder: '', paths: [source] }
  expect((await run(command)).success).toBe(false)
  await expect(stat(library)).rejects.toMatchObject({ code: 'ENOENT' })
  files.registerPickerSelection(7, [source], 'file-read')
  expect((await run(command)).success).toBe(true)
  const [file] = await browse()
  expect(file).toMatchObject({ name: '笔记.md', folder: '', kind: 'markdown', size: 6 })
  const target = { name: file.name, folder: '', revision: file.revision }
  await run({ action: 'mark', ...target, outdated: true })
  expect((await browse())[0].outdated).toBe(true)
  const save = {
    action: 'save',
    folder: '',
    name: file.name,
    expectedHash: (await files.readTextDocument(file.path)).hash,
    content: 'after',
  } as const
  const saved = await run(save)
  expect(saved).toMatchObject({
    success: true,
    savedHash: (await files.readTextDocument(file.path)).hash,
  })
  expect((await run(save)).success).toBe(false)
  expect((await browse())[0].outdated).toBe(false)
  expect((await run({ action: 'trash', ...target })).success).toBe(false)
  await run({ action: 'trash', ...target, revision: (await browse())[0].revision })
  expect(confirmTrash).toHaveBeenCalledWith(ASSET_LIBRARY + '/笔记.md')
  expect(trashItem).not.toHaveBeenCalled()
  for (const name of ['../escape.md', '.hidden.md', 'a/b.md', 'x.txt'])
    expect((await run({ ...save, name })).success).toBe(false)
  await symlink(source, join(library, 'link.md'))
  expect((await run({ ...save, name: 'link.md' })).success).toBe(false)
  expect((await run({ action: 'mark', ...target, name: 'link.md', outdated: true })).success).toBe(
    false,
  )
  expect(await browse()).toHaveLength(1)
})

it('keeps v1 marks and media-only summaries separate from the flat file list', async () => {
  await create()
  const names = [
    'image.png',
    'movie.mov',
    'demo.gif',
    'voice.mp3',
    'doc.pdf',
    'text.txt',
    'LICENSE',
    '.private',
  ]
  for (const name of names) await writeFile(join(dir, name), 'file')
  await mkdir(join(dir, 'deep'))
  await writeFile(join(dir, 'deep', 'hidden.png'), 'x')
  const media = (await scan()).selected!.assets
  const { name, revision } = media[0]
  await writeFile(
    join(dir, ASSET_METADATA),
    JSON.stringify({ version: 1, outdated: [{ name, revision }] }),
  )
  const all = await browse()
  expect(all.map((f) => f.kind).sort()).toEqual([
    'audio',
    'gif',
    'image',
    'markdown',
    'other',
    'pdf',
    'text',
    'video',
  ])
  expect(all.find((f) => f.name === name)?.outdated).toBe(true)
  const audio = all.find((f) => f.kind === 'audio')!
  await run({ action: 'mark', folder, name: audio.name, revision: audio.revision, outdated: true })
  const result = await run({ action: 'scan', includeFiles: true })
  expect(result).toMatchObject({
    library: {
      nestedFolders: [folder],
      folders: [{ counts: { image: 1, video: 1, gif: 1 }, outdatedCount: 1 }],
    },
  })
  expect((await scan()).selected!.assets).toHaveLength(3)
  expect((await browse()).filter((f) => f.outdated)).toHaveLength(2)
  const { summaries } = await readPromotionAssetSummaries(files, root, current)
  expect(summaries).toHaveLength(1)
  expect(summaries[0].outdatedCount).toBe(1)
  expect(Object.values(summaries[0].available).reduce((n, value) => n + value, 0)).toBe(2)
})
