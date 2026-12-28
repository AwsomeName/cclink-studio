import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { inspectManuscript } from '../article-publishing/manuscript'
import {
  collectPublication,
  freezePublication,
  recheckPublication,
  verifyFrozenPublication,
  publicationsDir,
  sha,
} from './remote-publication'
const ref = remoteWorkspaceRef({ workspaceId: 'p', endpointId: 'e', path: '/project' }, 'codexhost')
const check = () => {}
function provider(text: string) {
  return {
    listFileTree: vi.fn(),
    readFile: vi.fn(async ({ path }: { path: string }) => ({
      success: true,
      file: { content: text, path, complete: true, totalLines: 1 },
    })),
    readDocumentAsset: vi.fn(async () => Buffer.from('one')),
  }
}
it('pins remote body and referenced bytes together, reuses the reviewed identity and rejects a changed local copy', async () => {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'promotion-')))
  try {
    const root = join(temp, publicationsDir, 'a'.repeat(64))
    await mkdir(root, { recursive: true })
    const api = provider('# 标题\n![示例](./%E5%9B%BE.png)\n<img src="../parent.jpg">')
    const freeze = () => freezePublication(root, api, ref, 'draft/正文.md', check)
    const data = await freeze()
    const folder = data.target
    const result = await inspectManuscript(root, 'id', data.target, 'zhihu')
    expect(await verifyFrozenPublication(root, result.ref.markdownPath)).toMatchObject({
      source: data.source,
      version: data.version,
    })
    expect(result.files.map((f) => f.name)).toEqual(['正文.md', '图.png'])
    expect(await readFile(join(folder, '图.png'), 'utf8')).toBe('one')
    expect((await freeze()).target).toBe(data.target)
    api.readDocumentAsset.mockResolvedValue(Buffer.from('two'))
    const next = await freeze()
    expect(next.version).not.toBe(data.version)
    expect(next.target).not.toBe(data.target)
    api.readDocumentAsset.mockResolvedValue(Buffer.from('one'))
    const image = join(folder, '图.png')
    await chmod(image, 0o600)
    await writeFile(image, 'two')
    await expect(verifyFrozenPublication(root, result.ref.markdownPath)).rejects.toThrow('变化')
    await rm(image)
    await symlink(join(folder, '正文.md'), image)
    await expect(freeze()).rejects.toThrow('链接')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
it.each([
  '../../outside.png',
  '%2e%2e/%2e%2e/x.png',
  'file:///tmp/image.png',
  '/etc/x.png',
  'https://foreign/x.png',
  '..%5c..%5cx.png',
])('rejects unsafe image %s before a provider read', async (dest) => {
  const api = provider('![图](' + dest + ')')
  await expect(collectPublication(api, ref, 'folder/post.md', check)).rejects.toThrow()
  expect(api.readDocumentAsset).not.toHaveBeenCalled()
})
it('rejects escapes, missing capabilities, incomplete reads and changes while collecting', async () => {
  const api = provider('![图](image.png)')
  await expect(collectPublication(api, ref, '/project2/post.md', check)).rejects.toThrow()
  expect(api.readFile).not.toHaveBeenCalled()
  await expect(
    collectPublication({ ...api, readDocumentAsset: undefined }, ref, 'post.md', check),
  ).rejects.toThrow('二进制')
  await expect(
    collectPublication({ ...api, readDocumentAsset: async () => null }, ref, 'post.md', check),
  ).rejects.toThrow('缺失')
  api.readDocumentAsset.mockRejectedValueOnce(Error('断线'))
  await expect(collectPublication(api, ref, 'post.md', check)).rejects.toThrow('断线')
  api.readDocumentAsset.mockResolvedValueOnce(Buffer.alloc(20 * 1024 * 1024 + 1))
  await expect(collectPublication(api, ref, 'post.md', check)).rejects.toThrow('上限')
  api.readDocumentAsset.mockResolvedValueOnce(Buffer.from('old'))
  await expect(collectPublication(api, ref, 'post.md', check)).rejects.toThrow('更新')
  api.readFile.mockResolvedValueOnce({
    success: true,
    file: { content: 'partial', path: '/project/post.md', complete: false, totalLines: 9 },
  })
  await expect(collectPublication(api, ref, 'post.md', check)).rejects.toThrow('未读完')
})
it('can freeze text-only CCLink manuscripts, checks activation after every read', async () => {
  const link = { ...ref, transport: 'cclink' as const }
  const api = provider('# 文本')
  const result = await collectPublication(
    { ...api, readDocumentAsset: undefined },
    link,
    'post.md',
    check,
  )
  expect(result.source).toBe('post.md')
  let current = true
  api.readFile.mockImplementationOnce(async ({ path }) => {
    current = false
    return { success: true, file: { path, content: 'ok', complete: true, totalLines: 1 } }
  })
  await expect(
    collectPublication(api, ref, 'post.md', () => {
      if (!current) throw Error('切换')
    }),
  ).rejects.toThrow('切换')
})

async function withRoot(run: (root: string) => Promise<void>) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'promotion-media-')))
  try {
    const root = join(temp, publicationsDir, 'a'.repeat(64))
    await mkdir(root, { recursive: true })
    await run(root)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}

function folderProvider() {
  const files = new Map([
    ['draft/正文.md', '![cover](cover.png)\n![extra](../outside.jpg)'],
    ['draft/cover.png', 'png'],
    ['outside.jpg', 'jpg'],
    ['draft/unused.webp', 'webp'],
    ['draft/media/demo.gif', 'gif'],
    ['draft/media/demo.mp4', 'mp4'],
    ['draft/media/notes.md', 'notes'],
    ['draft/大纲.md', 'outline'],
    ['draft/.hidden', 'private'],
  ])
  const content = (path: string) => files.get(path.slice('/project/'.length))!
  const api = {
    ...provider(files.get('draft/正文.md')!),
    listFileTree: vi.fn(async ({ path }: { path?: string }) => {
      const dir = path!
      const names = new Set(
        [...files.keys()]
          .map((name) => '/project/' + name)
          .filter((name) => name.startsWith(dir + '/'))
          .map((name) => name.slice(dir.length + 1).split('/')[0]),
      )
      const children = [...names].map((name) => {
        const path = dir + '/' + name
        const data = content(path)
        return {
          id: path,
          name,
          path,
          modifiedByAgent: false,
          type: data === undefined ? ('directory' as const) : ('file' as const),
          size: data === undefined ? undefined : Buffer.byteLength(data),
        }
      })
      return {
        success: true,
        tree: {
          id: dir,
          name: 'draft',
          path: dir,
          type: 'directory' as const,
          modifiedByAgent: false,
          children,
        },
      }
    }),
    readDocumentAsset: vi.fn(async (_ref: typeof ref, path: string) => {
      const data = content(path)
      return data === undefined ? null : Buffer.from(data)
    }),
  }
  return { api, files }
}

it('freezes the visible CodexHost folder and external images, checks all bytes and preserves single-file scope', async () => {
  await withRoot(async (root) => {
    const { api, files } = folderProvider()
    const freeze = () => freezePublication(root, api, ref, 'draft', check)
    const result = await freeze()
    const manuscript = await inspectManuscript(root, 'id', result.target, 'xiaohongshu')
    expect(manuscript.files.map((file) => file.kind).sort()).toEqual([
      'file',
      'file',
      'gif',
      'image',
      'image',
      'markdown',
      'video',
    ])
    expect(await readFile(join(result.target, '../outside.jpg'), 'utf8')).toBe('jpg')
    expect(await readFile(join(result.target, 'media/demo.mp4'), 'utf8')).toBe('mp4')
    expect(api.readDocumentAsset).toHaveBeenCalledTimes(14)
    expect(await verifyFrozenPublication(root, manuscript.ref.markdownPath)).toEqual({
      source: 'draft/正文.md',
      version: result.version,
    })
    const single = await freezePublication(root, api, ref, result.source, check)
    expect(single.version).not.toBe(result.version)
    expect(await readdir(single.target)).toEqual(expect.arrayContaining(['正文.md', 'cover.png']))
    expect(await readdir(single.target)).toHaveLength(2)
    const recheck = () => recheckPublication(root, api, ref, result.source, result.version, check)
    await expect(recheck()).resolves.toEqual(result)
    files.set('draft/media/demo.mp4', 'new')
    await expect(recheck()).rejects.toThrow('draft/media/demo.mp4')
    expect((await freeze()).version).not.toBe(result.version)
    await expect(
      recheckPublication(root, api, ref, single.source, single.version, check),
    ).resolves.toEqual(single)
    files.set('draft/media/demo.mp4', 'mp4')
    files.delete('draft/unused.webp')
    await expect(recheck()).rejects.toThrow('draft/unused.webp')
    files.set('draft/unused.webp', 'webp')
    await expect(recheck()).resolves.toEqual(result)
    files.set('draft/new.mov', 'mov')
    await expect(recheck()).rejects.toThrow('draft/new.mov')
    files.delete('draft/new.mov')
    files.set('outside.jpg', 'xxx')
    await expect(recheck()).rejects.toThrow('outside.jpg')
    files.delete('outside.jpg')
    await expect(freeze()).rejects.toThrow('outside.jpg')
    await writeFile(join(result.target, 'unexpected.png'), 'new')
    const verify = () => verifyFrozenPublication(root, manuscript.ref.markdownPath)
    await expect(verify()).rejects.toThrow('unexpected.png')
    await rm(join(result.target, 'unexpected.png'))
    const video = join(result.target, 'media/demo.mp4')
    await chmod(video, 0o600)
    await writeFile(video, 'new')
    await expect(verify()).rejects.toThrow('demo.mp4')
    await rm(video)
    await expect(verify()).rejects.toThrow('demo.mp4')
    await symlink(join(result.target, 'cover.png'), video)
    await expect(verify()).rejects.toThrow('链接')
  })
})

it('rejects changes between passes, oversized, incomplete and unsafe folders before committing a snapshot', async () => {
  await withRoot(async (root) => {
    const { api, files } = folderProvider()
    const freeze = () => freezePublication(root, api, ref, 'draft', check)
    const list = api.listFileTree.getMockImplementation()!
    api.listFileTree.mockImplementationOnce(async (input) => {
      const result = await list(input)
      result.tree.children.find((e) => e.name === 'unused.webp')!.size = 50 * 1024 * 1024
      return result
    })
    await expect(freeze()).rejects.toThrow(/unused.webp.*50 MB/)
    api.readDocumentAsset.mockRejectedValueOnce(Error('断线'))
    await expect(freeze()).rejects.toThrow(/cover.png.*断线/)
    api.readDocumentAsset.mockResolvedValueOnce(Buffer.from('old'))
    await expect(freeze()).rejects.toThrow('cover.png')
    api.listFileTree.mockImplementationOnce(async (input) => {
      const result = await list(input)
      files.set('draft/added.jpg', 'new')
      return result
    })
    await expect(freeze()).rejects.toThrow('added.jpg')
    files.set('draft/bad:name', 'invalid')
    await expect(freeze()).rejects.toThrow('bad:name')
    files.delete('draft/bad:name')
    files.set('draft/' + 'd/'.repeat(9) + 'too-deep.png', 'x')
    await expect(freeze()).rejects.toThrow('8 层')
    files.delete('draft/' + 'd/'.repeat(9) + 'too-deep.png')
    files.set('draft/other.md', 'second')
    await expect(freeze()).rejects.toThrow('一篇')
    files.delete('draft/other.md')
    for (let i = 0; i < 501; i++) files.set('draft/.hidden' + i, 'x')
    await expect(freeze()).rejects.toThrow('500')
    expect(await readdir(root)).toEqual([])
  })
})

it('keeps CCLink text-only and stops on unreferenced media', async () => {
  const { api } = folderProvider()
  await expect(
    collectPublication(
      { ...api, readDocumentAsset: undefined },
      { ...ref, transport: 'cclink' },
      'draft',
      check,
    ),
  ).rejects.toThrow('纯文字')
  expect(api.readDocumentAsset).not.toHaveBeenCalled()
})

it('opens a legacy snapshot with the original reference order and path identity', async () => {
  await withRoot(async (root) => {
    const source = 'post/body.md'
    const text = '![z](z.jpg) ![a](a.png)'
    const version = sha(
      JSON.stringify([
        [source, sha(text)],
        ['post/z.jpg', sha('one')],
        ['post/a.png', sha('one')],
      ]),
    )
    const dir = join(root, '快照-' + version, 'post')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'body.md'), text)
    for (const name of ['z.jpg', 'a.png']) await writeFile(join(dir, name), 'one')
    expect(await verifyFrozenPublication(root, join(dir, 'body.md'))).toEqual({ version, source })
    const api = provider(text)
    await expect(recheckPublication(root, api, ref, source, version, check)).resolves.toEqual({
      source,
      version,
      target: dir,
    })
    expect(api.listFileTree).not.toHaveBeenCalled()
  })
})
