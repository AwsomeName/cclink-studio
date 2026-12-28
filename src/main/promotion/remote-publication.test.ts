import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { remoteWorkspaceRef } from '../../shared/workspace-ref'
import { inspectManuscript } from '../article-publishing/manuscript'
import {
  collectPublication,
  freezePublication,
  verifyFrozenPublication,
  publicationsDir,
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
    const data = await collectPublication(api, ref, 'draft/正文.md', check)
    const folder = await freezePublication(root, data, check)
    const result = await inspectManuscript(root, 'id', folder, 'zhihu')
    expect(await verifyFrozenPublication(root, result.ref.markdownPath)).toEqual({
      source: data.source,
      version: data.version,
    })
    expect(result.files.map((f) => f.name)).toEqual(['正文.md', '图.png'])
    expect(await readFile(join(folder, '图.png'), 'utf8')).toBe('one')
    expect(await freezePublication(root, data, check)).toBe(folder)
    api.readDocumentAsset.mockResolvedValue(Buffer.from('two'))
    const next = await collectPublication(api, ref, 'draft/正文.md', check)
    expect(next.version).not.toBe(data.version)
    expect(await freezePublication(root, next, check)).not.toBe(folder)
    const image = join(folder, '图.png')
    await chmod(image, 0o600)
    await writeFile(image, 'two')
    await expect(verifyFrozenPublication(root, result.ref.markdownPath)).rejects.toThrow('变化')
    await rm(image)
    await symlink(join(folder, '正文.md'), image)
    await expect(freezePublication(root, data, check)).rejects.toThrow('链接')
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
  expect(result.files.get('post.md')?.toString()).toBe('# 文本')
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
