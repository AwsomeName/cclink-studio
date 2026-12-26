import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadPackage, fetchNpmRegistryJson } from './runtime-package-download'

const official = 'https://registry.npmjs.org/@scope/pkg/-/pkg.tgz?version=1'
const mirror = official.replace('npmjs.org', 'npmmirror.com')
const cdn = 'https://cdn.npmmirror.com/packages/pkg.tgz'
const payload = Buffer.from('test package')
const integrity = 'sha512-' + createHash('sha512').update(payload).digest('base64')
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })
const success = () =>
  new Response(payload, { headers: { 'content-length': String(payload.length) } })
const fetchMock = vi.fn<typeof fetch>()
const progress = vi.fn()
let root: string
let destination: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'runtime-npm-'))
  destination = join(root, 'package.tgz')
  vi.stubGlobal('fetch', fetchMock.mockReset())
  progress.mockReset()
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

function download(url = official, options?: Parameters<typeof downloadPackage>[4]) {
  return downloadPackage(url, destination, integrity, progress, options)
}

describe('npm package downloads', () => {
  it('uses only the official registry on success', async () => {
    fetchMock.mockResolvedValueOnce(success())
    await download()
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      official,
      expect.objectContaining({ redirect: 'error' }),
    )
    expect(await readFile(destination)).toEqual(payload)
    expect(progress).toHaveBeenLastCalledWith({
      receivedBytes: payload.length,
      totalBytes: payload.length,
      percent: 100,
    })
  })

  it.each(['network', 'HTTP 503', 'header timeout', 'official redirect'])(
    'falls back on %s and follows a mirror CDN redirect',
    async (failure) => {
      fetchMock
        .mockImplementationOnce(async (_url, init) => {
          if (failure === 'network') throw new TypeError('offline')
          if (failure === 'HTTP 503') return new Response(null, { status: 503 })
          if (failure === 'official redirect') return redirect('https://other.invalid/')
          return new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
          })
        })
        .mockResolvedValueOnce(redirect(cdn))
        .mockResolvedValueOnce(success())
      await download(official, { headerTimeoutMs: 10 })
      expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.redirect])).toEqual([
        [official, 'error'],
        [mirror, 'manual'],
        [cdn, 'manual'],
      ])
      expect(await readFile(destination)).toEqual(payload)
    },
  )

  it('clears the header deadline and appends delayed chunks in order', async () => {
    fetchMock.mockImplementationOnce(
      async (_url, init) =>
        new Response(
          new ReadableStream({
            start(controller) {
              init!.signal!.addEventListener('abort', () => controller.error(new Error('aborted')))
              controller.enqueue(payload.subarray(0, 4))
              setTimeout(() => {
                controller.enqueue(payload.subarray(4))
                controller.close()
              }, 25)
            },
          }),
        ),
    )
    await download(official, { headerTimeoutMs: 5 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readFile(destination)).toEqual(payload)
  })

  it('removes the partial file and resets progress before switching sources', async () => {
    let stream!: ReadableStreamDefaultController<Uint8Array>
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            stream = controller
            controller.enqueue(Buffer.from('partial'))
          },
        }),
      ),
    )
    progress.mockImplementationOnce(() => stream.error(new Error('connection reset')))
    fetchMock.mockImplementationOnce(async () => {
      expect(await readdir(root)).toEqual([])
      expect(progress).toHaveBeenLastCalledWith({
        receivedBytes: 0,
        totalBytes: null,
        percent: null,
      })
      return success()
    })
    await download()
    expect(progress.mock.calls.map(([p]) => p.receivedBytes)).toEqual([7, 0, payload.length])
    expect(await readFile(destination)).toEqual(payload)
  })

  it('preserves a preexisting destination', async () => {
    await writeFile(destination, 'keep')
    fetchMock.mockResolvedValueOnce(success())
    await expect(download()).rejects.toMatchObject({ code: 'INSTALL_FAILED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readFile(destination, 'utf8')).toBe('keep')
  })

  it('accepts a mirror URL and up to three redirects including relative paths', async () => {
    fetchMock
      .mockResolvedValueOnce(redirect('/one'))
      .mockResolvedValueOnce(redirect(cdn))
      .mockResolvedValueOnce(redirect('./last'))
      .mockResolvedValueOnce(success())
    await download(mirror)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      mirror,
      'https://registry.npmmirror.com/one',
      cdn,
      'https://cdn.npmmirror.com/packages/last',
    ])
  })

  it.each([
    'https://evil.invalid/pkg',
    'https://registry.npmmirror.com.evil.invalid/',
    'http://cdn.npmmirror.com/pkg',
    official,
    'https://cdn.npmmirror.com:444/',
    'https://user@cdn.npmmirror.com/',
  ])('refuses mirror redirect to %s', async (target) => {
    fetchMock.mockResolvedValueOnce(redirect(target))
    await expect(download(mirror)).rejects.toMatchObject({
      code: 'DOWNLOAD_FAILED',
      message: '下载地址不在允许列表',
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('rejects a fourth redirect', async () => {
    fetchMock.mockImplementation(async () => redirect(cdn))
    await expect(download(mirror)).rejects.toMatchObject({ code: 'DOWNLOAD_FAILED' })
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it.each(['invalid', 'http://registry.npmjs.org/a', 'https://other.invalid/', cdn])(
    'rejects initial URL %s before fetching',
    async (url) => {
      await expect(download(url)).rejects.toMatchObject({
        code: 'DOWNLOAD_FAILED',
        message: '下载地址不在允许列表',
      })
      expect(fetchMock).not.toHaveBeenCalled()
    },
  )

  it.each([official, mirror])('requires the expected SHA-512 from %s', async (url) => {
    fetchMock.mockResolvedValueOnce(new Response('tampered'))
    await expect(download(url)).rejects.toMatchObject({ code: 'PACKAGE_INTEGRITY_FAILED' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readdir(root)).toEqual([])
  })

  it('keeps the original digest when falling back to the mirror CDN', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(redirect(cdn))
      .mockResolvedValueOnce(new Response('tampered'))
    await expect(download()).rejects.toMatchObject({ code: 'PACKAGE_INTEGRITY_FAILED' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(await readdir(root)).toEqual([])
  })

  it('does not retry invalid integrity or oversized packages', async () => {
    await expect(
      downloadPackage(official, destination, 'sha512-invalid', progress),
    ).rejects.toMatchObject({ code: 'PACKAGE_INTEGRITY_FAILED' })
    expect(fetchMock).not.toHaveBeenCalled()
    fetchMock.mockResolvedValueOnce(
      new Response(payload, { headers: { 'content-length': String(160 * 1024 * 1024 + 1) } }),
    )
    await expect(download()).rejects.toMatchObject({ code: 'DOWNLOAD_TOO_LARGE' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readdir(root)).toEqual([])
  })

  it('enforces the actual byte limit without Content-Length', async () => {
    const block = Buffer.alloc(1024 * 1024)
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(block)
          },
        }),
      ),
    )
    await expect(download()).rejects.toMatchObject({ code: 'DOWNLOAD_TOO_LARGE' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await readdir(root)).toEqual([])
  })
})

describe('Studio proxy', () => {
  it.each([false, true])('selects fetch based on Electron readiness (%s)', async (ready) => {
    const net = { fetch: vi.fn().mockResolvedValue(success()), request: vi.fn() }
    fetchMock.mockResolvedValueOnce(success())
    await download(official, { electron: { app: { isReady: () => ready }, net } })
    expect(net.fetch).toHaveBeenCalledTimes(ready ? 1 : 0)
    expect(fetchMock).toHaveBeenCalledTimes(ready ? 0 : 1)
    expect(await readFile(destination)).toEqual(payload)
  })

  it('keeps mirror requests on Electron and validates manual redirect events', async () => {
    const request = vi.fn(({ url }) => {
      const req = Object.assign(new EventEmitter(), {
        end() {
          if (url === mirror) {
            req.emit('redirect', 302, 'GET', cdn, {})
            req.emit('error', new Error('Redirect was cancelled'))
          } else {
            req.emit(
              'response',
              Object.assign(Readable.from([payload]), { statusCode: 200, headers: {} }),
            )
          }
          req.emit('close')
        },
      })
      return req as unknown as Electron.ClientRequest
    })
    const net = { fetch: vi.fn().mockRejectedValue(new Error('offline')), request }
    await download(official, { electron: { app: { isReady: () => true }, net } })
    expect(request.mock.calls.map(([options]) => options)).toMatchObject([
      { url: mirror, redirect: 'manual' },
      { url: cdn, redirect: 'manual' },
    ])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(await readFile(destination)).toEqual(payload)
  })
})

describe('fetchNpmRegistryJson', () => {
  it('does not replace malformed metadata with another source', async () => {
    fetchMock.mockResolvedValueOnce(new Response('not JSON'))
    await expect(fetchNpmRegistryJson(official)).rejects.toBeInstanceOf(SyntaxError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])(
    'uses the mirror only when the official registry is unavailable (available=%s)',
    async (available) => {
      if (!available) fetchMock.mockResolvedValueOnce(new Response(null, { status: 502 }))
      fetchMock.mockResolvedValueOnce(Response.json({ version: '1.0.0' }))
      await expect(fetchNpmRegistryJson(official)).resolves.toEqual({ version: '1.0.0' })
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(
        available ? [official] : [official, mirror],
      )
    },
  )
})
