import { describe, it, expect, vi } from 'vitest'
import { projectRemoteText } from './text-preview'
import { collectDocument } from './document-assets'
import { inlineGltfAssets } from './gltf-assets'
import { remoteDocumentReference } from '../../shared/remote-file-path'
import type { RemoteProvider } from '../../shared/remote-protocol'
const ref = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'd',
  workspaceId: 'w',
  path: '/repo',
} as const
const path = '/repo/docs/index.html'
function setup(html: string, files: Record<string, string> = {}) {
  const assets: Record<string, string> = { [path]: html, ...files }
  const read = vi.fn(async (_ref: unknown, target: string) => Buffer.from(assets[target]!))
  const provider = { readDocumentAsset: read } as unknown as RemoteProvider
  return {
    read,
    load: (content = html) => collectDocument(provider, ref, path, content, () => true),
  }
}
describe('remote document snapshots', () => {
  it('tracks nested references at their own base, deduplicates and stops cycles', async () => {
    const { read, load } = setup(
      '<link rel="stylesheet" href="../theme/main.css"><script type="module">import "./main.js"</script><img src="a%20b.png?x=1">',
      {
        '/repo/theme/main.css': '@import "main.css";a{background:url(../docs/a%20b.png)}',
        '/repo/docs/a b.png': 'image',
        '/repo/docs/main.js': 'import "./module.js"',
        '/repo/docs/module.js': 'export default 42',
      },
    )
    const snapshot = await load()
    expect(snapshot.missing).toEqual([])
    expect(snapshot.assets.size).toBe(4)
    expect(snapshot.assets.has('/docs/a%20b.png')).toBe(true)
    expect(read).toHaveBeenCalledTimes(5)
  })
  it('does not ask the provider for absolute, encoded escape or unauthorized resource paths', async () => {
    const { read, load } = setup(
      [
        'file:///a.js',
        '/root.css',
        'https://example.org/a',
        '//host/a',
        '%2e%2e/../x.js',
        '..%5c..%5ca.js',
        '../.env',
        'a%00.js',
      ]
        .map((src) => '<script src="' + src + '"></script>')
        .join(''),
    )
    expect((await load()).missing.length).toBeGreaterThan(0)
    expect(read).toHaveBeenCalledTimes(1)
    await expect(load('stale')).rejects.toThrow('文件已变化')
  })
  it('limits total requests and refuses to execute incomplete text', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => ['/repo/docs/' + i + '.js', 'void 0']),
    )
    const { read, load } = setup(
      Object.keys(files)
        .map((x) => '<script src="' + x.slice(11) + '"></script>')
        .join(''),
      files,
    )
    expect((await load()).assets.size).toBe(64)
    expect(read).toHaveBeenCalledTimes(65)
    const text = '<html>partial</html>'
    await expect(
      collectDocument(
        {
          readFile: async () => ({ success: true, file: { content: text, complete: false } }),
        } as unknown as RemoteProvider,
        ref,
        path,
        text,
        () => true,
      ),
    ).rejects.toThrow('文件未读完')
  })
  it('keeps Windows UNC references in the same share and project', () => {
    const windows = { ...ref, path: '\\\\server\\share\\repo' }
    const doc = windows.path + '\\docs\\index.html'
    expect(remoteDocumentReference(windows, doc, '../app.js')).toBe(windows.path + '\\app.js')
    expect(remoteDocumentReference(windows, doc, '../../app.js')).toBeNull()
  })
  it('embeds glTF buffers and textures and refuses network or oversized dependencies', async () => {
    const model = (uri: string) =>
      Buffer.from(JSON.stringify({ buffers: [{ uri }], images: [{ uri: 'texture.png' }] }))
    const read = vi.fn(async () => Buffer.from('data'))
    const data = JSON.parse((await inlineGltfAssets(ref, path, model('../m.bin'), read)).toString())
    expect(data.buffers[0].uri).toMatch(/^data:application\/octet-stream/)
    expect(data.images[0].uri).toMatch(/^data:image\/png/)
    await expect(
      inlineGltfAssets(ref, path, model('https://example.org/m.bin'), read),
    ).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(2)
    await expect(
      inlineGltfAssets(ref, path, model('m.bin'), async () => Buffer.alloc(25 * 1024 * 1024)),
    ).rejects.toThrow()
  })
})

it('reports a malformed script separately and still loads the stylesheet', async () => {
  const html = '<link rel="stylesheet" href="ok.css"><script src="broken.js"></script>'
  const provider = {
    readDocumentAsset: async (_ref: unknown, name: string) =>
      name.endsWith('.js') ? Buffer.from([255]) : Buffer.from(name === path ? html : 'body{}'),
  } as unknown as RemoteProvider
  const snapshot = await collectDocument(provider, ref, path, html, () => true)
  expect(snapshot.missing).toEqual(['broken.js'])
  expect([...snapshot.assets.keys()]).toEqual(['/docs/ok.css'])
})

it('keeps spaces in quoted CSS imports and URLs and skips encoded path separators', async () => {
  const { load, read } = setup(
    '<style>@import "main style.css";</style><img src="other%2Ffile.png">',
    {
      '/repo/docs/main style.css': 'body{background:url("img folder/a b.png")}',
      '/repo/docs/img folder/a b.png': 'image',
    },
  )
  const snapshot = await load()
  expect(read.mock.calls.map(([, target]) => target)).toEqual([
    path,
    '/repo/docs/main style.css',
    '/repo/docs/img folder/a b.png',
  ])
  expect(snapshot.assets.size).toBe(2)
  expect(snapshot.missing).toEqual(['已阻止外部或越界引用'])
})

it('accepts only self-contained, bounded text projections', async () => {
  const project = (ext: string, text: string) => projectRemoteText(ref, '/repo/file.' + ext, text)
  expect(await project('svg', '<svg xmlns="http://www.w3.org/2000/svg"/>')).toMatchObject({
    kind: 'image',
    mimeType: 'image/svg+xml',
  })
  expect(await project('svg', '<html>not svg</html>')).toBeUndefined()
  expect(
    await project('gbr', '%FSLAX24Y24*%%MOMM*%X000000Y000000D02*X010000Y020000D01*M02*'),
  ).toMatchObject({ kind: 'gerber', geometry: { segments: [expect.anything()] } })
  expect(await project('stl', 'solid test\nendsolid test')).toMatchObject({
    kind: 'model',
    extension: '.stl',
  })
  expect(await project('stl', 'solid\0')).toBeUndefined()
  expect(await project('gltf', '{"asset":{"version":"2.0"}}')).toMatchObject({
    kind: 'model',
    extension: '.gltf',
  })
  await expect(project('gltf', '{"buffers":[{"uri":"external.bin"}]}')).rejects.toThrow()
  expect(await project('svg', '<svg>' + 'a'.repeat(2 * 1024 * 1024) + '</svg>')).toBeUndefined()
})
