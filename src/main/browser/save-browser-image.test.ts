import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  truncate,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectImageMime, imageFilename, readImageForClipboard } from './browser-image-file'
import { BrowserDownloadStore } from './browser-download-store'
import { saveBrowserImage } from './save-browser-image'

const paths = vi.hoisted(() => ({ userData: '', downloads: '' }))
vi.mock('electron', () => ({
  app: { getPath: (name: keyof typeof paths) => paths[name] },
  shell: {},
}))
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  link: vi
    .fn()
    .mockRejectedValue(Object.assign(new Error('hard links unavailable'), { code: 'EPERM' })),
}))

let tempDir: string
let store: BrowserDownloadStore
const send = vi.fn()

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'cclink-save-image-'))
  paths.userData = join(tempDir, 'profile')
  paths.downloads = join(tempDir, 'downloads')
  store = new BrowserDownloadStore({ isDestroyed: () => false, webContents: { send } } as never)
})

afterEach(async () => {
  await store.flushPersistence()
  await rm(tempDir, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('user image downloads', () => {
  const request = {
    workspaceKey: '/ws',
    sourceUrl: 'https://example.test/it/u=123?secret=hidden',
    suggestedTitle: '电影/片段',
    destination: 'downloads' as const,
  }
  const webp = Buffer.from('524946460c0000005745425056503820', 'hex')
  function env(response: () => Response) {
    return {
      downloads: paths.downloads,
      fetch: async () => response(),
      choosePath: async () => undefined,
    }
  }
  it('uses original bytes, safe readable names and exclusive numbered destinations', async () => {
    const environment = env(() => new Response(webp, { headers: { 'content-type': 'image/webp' } }))
    const results = await Promise.all(
      [1, 2, 3].map(() => saveBrowserImage(store, request, environment)),
    )
    expect(link).not.toHaveBeenCalled()
    expect(results.every((r) => r.success)).toBe(true)
    const records = store.listDownloads()
    expect(records.map((r) => r.suggestedFilename).sort()).toEqual([
      '电影_片段-1.webp',
      '电影_片段-2.webp',
      '电影_片段.webp',
    ])
    expect(send).toHaveBeenCalledWith(
      'browserDownload:changed',
      expect.objectContaining({ download: expect.objectContaining({ status: 'completed' }) }),
    )
    await expect(readFile(records[0].savedPath!)).resolves.toEqual(webp)
    await expect(readImageForClipboard(records[0])).resolves.toEqual({
      base64: webp.toString('base64'),
      mimeType: 'image/webp',
    })
    await unlink(records[0].savedPath!)
    await expect(readImageForClipboard(store.getDownload(records[0].id))).rejects.toThrow(
      '移动或删除',
    )
  })
  it('leaves an existing destination intact when exclusive creation reports EEXIST', async () => {
    await mkdir(paths.downloads)
    const existing = join(paths.downloads, '电影_片段.webp')
    await writeFile(existing, 'pre-existing')
    const result = await saveBrowserImage(
      store,
      request,
      env(() => new Response(webp)),
    )
    expect(result).toMatchObject({
      success: true,
      download: { savedPath: join(paths.downloads, '电影_片段-1.webp') },
    })
    expect(await readFile(existing, 'utf8')).toBe('pre-existing')
    expect(await readdir(paths.downloads)).toHaveLength(2)
  })
  it.each([
    ['referer_or_auth_blocked', 403, 'text/html', ''],
    ['not_image', 200, 'text/html', ''],
    ['not_image', 200, 'image/png', '<html>login</html>'],
    ['too_large', 200, 'image/webp', ''],
  ])('rejects %s and leaves no output (%s %s)', async (code, status, type, body) => {
    const environment = env(
      () =>
        new Response(String(body), {
          status: Number(status),
          headers: {
            'content-type': String(type),
            'content-length': code === 'too_large' ? '52428801' : '0',
          },
        }),
    )
    expect(await saveBrowserImage(store, request, environment)).toMatchObject({
      success: false,
      errorCode: code,
    })
    expect(store.listDownloads()[0]).toMatchObject({ status: 'failed', imageErrorCode: code })
    expect(await readdir(environment.downloads).catch(() => [])).toEqual([])
  })
  it('handles split signatures and rejects an oversized stream without Content-Length', async () => {
    const chunk = new Uint8Array(1024 * 1024)
    chunk.set(webp.subarray(2))
    let chunks = 0
    const stream = new ReadableStream({
      pull(controller) {
        controller.enqueue(chunks++ === 0 ? webp.subarray(0, 2) : chunk)
        if (chunks > 51) controller.close()
      },
    })
    expect(
      await saveBrowserImage(
        store,
        request,
        env(() => new Response(stream)),
      ),
    ).toMatchObject({ success: false, errorCode: 'too_large' })
    expect(
      await readdir(paths.downloads).catch((error) => {
        if (error.code === 'ENOENT') return []
        throw error
      }),
    ).toEqual([])
  })
  it('keeps the destination untouched if Save As is dismissed', async () => {
    expect(
      await saveBrowserImage(
        store,
        { ...request, destination: 'save-as' },
        env(() => new Response(webp)),
      ),
    ).toMatchObject({ success: false, errorCode: 'cancelled' })
    expect(store.listDownloads()[0].status).toBe('cancelled')
    expect(await readdir(paths.downloads).catch(() => [])).toEqual([])
  })
  it('publishes Save As only to the confirmed file and records its actual filename', async () => {
    const selected = join(tempDir, '自选名称.webp')
    const choosePath = vi.fn(async () => selected)
    const result = await saveBrowserImage(
      store,
      { ...request, destination: 'save-as' },
      {
        ...env(() => new Response(webp)),
        choosePath,
      },
    )
    expect(choosePath).toHaveBeenCalledWith(join(paths.downloads, '电影_片段.webp'))
    expect(result).toMatchObject({
      success: true,
      download: { savedPath: selected, suggestedFilename: '自选名称.webp' },
    })
    expect(await readFile(selected)).toEqual(webp)
  })
  it('routes a cancellation from the download bubble to the active transfer', async () => {
    const fetching = vi.fn(
      (signal: AbortSignal) =>
        new Promise<Response>((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    )
    const pending = saveBrowserImage(store, request, {
      ...env(() => new Response()),
      fetch: fetching,
    })
    await vi.waitFor(() => expect(fetching).toHaveBeenCalledOnce())
    const [active] = store.listDownloads()
    expect(active.cancellable).toBe(true)
    store.cancelDownload(active.id)
    expect(await pending).toMatchObject({ success: false, errorCode: 'cancelled' })
    expect(store.getDownload(active.id)).toMatchObject({ status: 'cancelled', cancellable: false })
  })
  it('rejects clipboard reads for unfinished, oversized, symlink or SVG files', async () => {
    const { targetPath, record } = store.startDownloadNow({
      id: 'd',
      trigger: 'user',
      workspaceKey: null,
      tabId: 't',
      sourceUrl: request.sourceUrl,
      suggestedFilename: 'test.svg',
    })
    await expect(readImageForClipboard(record)).rejects.toThrow()
    await writeFile(targetPath, '<svg xmlns="http://www.w3.org/2000/svg"></svg>')
    const completed = store.completeDownload(record.id, targetPath)
    await expect(readImageForClipboard(completed)).rejects.toThrow()
    await truncate(targetPath, 20 * 1024 * 1024 + 1)
    await expect(readImageForClipboard(completed)).rejects.toThrow('20 MB')
    await unlink(targetPath)
    await symlink('/dev/null', targetPath)
    await expect(readImageForClipboard(completed)).rejects.toThrow()
  })
  it('prefers disposition over URL over title, with extension derived from bytes', () => {
    expect(
      imageFilename(
        'https://example.test/frame.jpeg',
        "attachment; filename*=UTF-8''%E6%88%AA%E5%9B%BE.jpg",
        'alt',
        'image/webp',
      ),
    ).toBe('截图.webp')
    expect(imageFilename('https://example.test/poster.jpg', null, 'alt', 'image/png')).toBe(
      'poster.png',
    )
    expect(imageFilename('https://example.test/12345', null, undefined, 'image/gif')).toMatch(
      /^image-\d+\.gif$/,
    )
    expect(detectImageMime(Buffer.from('RIFF0000WAVE'))).toBeUndefined()
    expect(
      detectImageMime(Buffer.from('00000018667479706d69663100000000617669666d696631', 'hex')),
    ).toBe('image/avif')
    expect(detectImageMime(Buffer.from('GIF89a', 'ascii'))).toBe('image/gif')
    expect(detectImageMime(Buffer.from('89504e470d0a1a0a', 'hex'))).toBe('image/png')
    expect(detectImageMime(Buffer.from('ffd8ffe0', 'hex'))).toBe('image/jpeg')
  })
})
