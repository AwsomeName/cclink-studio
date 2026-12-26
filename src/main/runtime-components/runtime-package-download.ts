import { createHash } from 'node:crypto'
import { open, rm } from 'node:fs/promises'
import { addAbortSignal, Readable } from 'node:stream'
import { text } from 'node:stream/consumers'
import type { ManagedClaudeInstallProgress } from '../../shared/ipc/runtime-components'
import { RuntimeComponentInstallError } from './runtime-install-error'

const MAX_DOWNLOAD_BYTES = 160 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const METADATA_TIMEOUT_MS = 20_000
const HEADER_TIMEOUT_MS = 15_000
const MAX_REDIRECTS = 3
const OFFICIAL = 'registry.npmjs.org'
const MIRROR = 'registry.npmmirror.com'
const HEADERS = { 'user-agent': 'CCLink-Studio-Runtime-Installer/1' }

type RegistryNet = Pick<Electron.Net, 'fetch' | 'request'>
interface RegistryOptions {
  electron?: { app: Pick<Electron.App, 'isReady'>; net: RegistryNet }
  headerTimeoutMs?: number
  signal?: AbortSignal
}

interface RegistryResponse {
  status: number
  location?: string | null
  length?: string | null
  body: Readable | null
}

function registryUrl(value: string, base?: URL): URL {
  const url = URL.parse(value, base)
  const allowed = base ? [MIRROR, 'cdn.npmmirror.com'] : [OFFICIAL, MIRROR]
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !allowed.includes(url.host)
  ) {
    throw new RuntimeComponentInstallError('DOWNLOAD_FAILED', '下载地址不在允许列表')
  }
  return url
}

async function registryNet(options: RegistryOptions): Promise<RegistryNet | undefined> {
  const electron =
    options.electron ?? (process.type === 'browser' ? await import('electron') : undefined)
  return electron?.app.isReady() ? electron.net : undefined
}

// Electron 43 net.fetch rejects manual redirects without exposing Location. Use
// the same default session's redirect event for mirror hops, never follow implicitly.
function requestMirror(net: RegistryNet, url: URL, signal: AbortSignal): Promise<RegistryResponse> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const request = net.request({
      url: url.href,
      redirect: 'manual',
      credentials: 'omit',
      headers: HEADERS,
    })
    const abort = () => {
      reject(signal.reason)
      request.abort()
    }
    signal.addEventListener('abort', abort, { once: true })
    request.once('close', () => signal.removeEventListener('abort', abort))
    request.on('error', reject)
    request.once('redirect', (status, _method, location) =>
      resolve({ status, location, body: null }),
    )
    request.once('response', (message) => {
      if (!(message instanceof Readable)) {
        reject(new Error('npm 镜像响应流无效'))
        request.abort()
        return
      }
      message.once('close', () => {
        if (!message.readableEnded) request.abort()
      })
      const length = message.headers['content-length']
      resolve({
        status: message.statusCode,
        length: Array.isArray(length) ? length[0] : length,
        body: message,
      })
    })
    request.end()
  })
}

async function requestRegistry(
  url: URL,
  net: RegistryNet | undefined,
  signal: AbortSignal,
): Promise<RegistryResponse> {
  const mirror = url.host !== OFFICIAL
  if (net && mirror) return requestMirror(net, url, signal)
  const init: RequestInit = {
    redirect: mirror ? 'manual' : 'error',
    credentials: 'omit',
    cache: 'no-store',
    headers: HEADERS,
    signal,
  }
  const response = net ? await net.fetch(url.href, init) : await fetch(url.href, init)
  return {
    status: response.status,
    location: response.headers.get('location'),
    length: response.headers.get('content-length'),
    body: response.body
      ? Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
      : null,
  }
}

async function registryBody(
  source: URL,
  net: RegistryNet | undefined,
  signal: AbortSignal,
  headerTimeoutMs: number,
): Promise<{ body: Readable; totalBytes: number | null }> {
  let url = source
  for (let hops = 0; ; hops++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), headerTimeoutMs)
    let response: RegistryResponse
    try {
      response = await requestRegistry(url, net, AbortSignal.any([signal, controller.signal]))
    } catch (error) {
      throw downloadFailure(error)
    } finally {
      clearTimeout(timer)
    }
    const { status, location, body } = response
    if (status >= 200 && status < 300 && body) {
      // The file may still be opening when the socket fails. The async iterator
      // observes the stored stream error once the consumer starts reading.
      body.once('error', () => undefined)
      return {
        body: addAbortSignal(signal, body),
        totalBytes: parseContentLength(response.length ?? null),
      }
    }
    body?.destroy()
    if (source.host === OFFICIAL || ![301, 302, 303, 307, 308].includes(status)) {
      throw new RuntimeComponentInstallError('DOWNLOAD_FAILED', `npm 下载失败：HTTP ${status}`)
    }
    if (!location || hops === MAX_REDIRECTS) {
      throw new RuntimeComponentInstallError('DOWNLOAD_FAILED', 'npm 镜像重定向无效或次数过多')
    }
    url = registryUrl(location, url)
  }
}

function downloadFailure(error: unknown): RuntimeComponentInstallError {
  return error instanceof RuntimeComponentInstallError
    ? error
    : new RuntimeComponentInstallError('DOWNLOAD_FAILED', `npm 下载失败：${describeError(error)}`)
}

async function* checkedChunks(body: Readable): AsyncGenerator<Buffer> {
  let received = 0
  try {
    for await (const chunk of body) {
      received += chunk.length
      if (received > MAX_DOWNLOAD_BYTES) throw tooLarge()
      yield chunk
    }
  } catch (error) {
    throw downloadFailure(error)
  }
}

async function readRegistry<T>(
  url: URL,
  options: RegistryOptions,
  timeoutMs: number,
  consume: (chunks: AsyncIterable<Buffer>, totalBytes: number | null) => Promise<T>,
  onFallback?: () => void,
): Promise<T> {
  const net = await registryNet(options)
  for (;;) {
    if (options.signal?.aborted) {
      throw new RuntimeComponentInstallError('DOWNLOAD_CANCELLED', '下载已取消')
    }
    const signal = options.signal
      ? AbortSignal.any([AbortSignal.timeout(timeoutMs), options.signal])
      : AbortSignal.timeout(timeoutMs)
    try {
      const { body, totalBytes } = await registryBody(
        url,
        net,
        signal,
        options.headerTimeoutMs ?? HEADER_TIMEOUT_MS,
      )
      try {
        if (totalBytes !== null && totalBytes > MAX_DOWNLOAD_BYTES) throw tooLarge()
        return await consume(checkedChunks(body), totalBytes)
      } finally {
        body.destroy()
      }
    } catch (error) {
      if (options.signal?.aborted) {
        throw new RuntimeComponentInstallError('DOWNLOAD_CANCELLED', '下载已取消')
      }
      if (
        url.host !== OFFICIAL ||
        !(error instanceof RuntimeComponentInstallError) ||
        error.code !== 'DOWNLOAD_FAILED'
      ) {
        throw error
      }
      url.hostname = MIRROR
      onFallback?.()
    }
  }
}

export async function fetchNpmRegistryJson(
  url: string,
  options: RegistryOptions = {},
): Promise<unknown> {
  const data = await readRegistry(registryUrl(url), options, METADATA_TIMEOUT_MS, text)
  return JSON.parse(data)
}

export async function downloadPackage(
  urlValue: string,
  destination: string,
  expectedIntegrity: string,
  onProgress: (progress: ManagedClaudeInstallProgress) => void,
  options: RegistryOptions = {},
): Promise<void> {
  const url = registryUrl(urlValue)
  const expectedDigest = parseSha512Integrity(expectedIntegrity)
  await readRegistry(
    url,
    options,
    DOWNLOAD_TIMEOUT_MS,
    async (chunks, totalBytes) => {
      const hash = createHash('sha512')
      let receivedBytes = 0
      const file = await open(destination, 'wx', 0o600).catch((error) => {
        throw new RuntimeComponentInstallError(
          'INSTALL_FAILED',
          `无法创建 npm 包：${describeError(error)}`,
        )
      })
      try {
        for await (const chunk of chunks) {
          await file.writeFile(chunk)
          hash.update(chunk)
          receivedBytes += chunk.length
          onProgress({
            receivedBytes,
            totalBytes,
            percent: totalBytes
              ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
              : null,
          })
        }
        if (!hash.digest().equals(expectedDigest)) {
          throw new RuntimeComponentInstallError(
            'PACKAGE_INTEGRITY_FAILED',
            'npm 包 integrity 校验失败',
          )
        }
      } catch (error) {
        await file.close()
        await rm(destination, { force: true })
        throw error
      }
      await file.close()
    },
    () => onProgress({ receivedBytes: 0, totalBytes: null, percent: null }),
  )
}

function tooLarge(): RuntimeComponentInstallError {
  return new RuntimeComponentInstallError('DOWNLOAD_TOO_LARGE', 'npm 包超过允许大小')
}

function parseContentLength(value: string | null): number | null {
  if (!value) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

function parseSha512Integrity(value: string): Buffer {
  if (!value.startsWith('sha512-')) {
    throw new RuntimeComponentInstallError(
      'PACKAGE_INTEGRITY_FAILED',
      '允许目录缺少 SHA-512 integrity',
    )
  }
  const digest = Buffer.from(value.slice('sha512-'.length), 'base64')
  if (digest.length !== 64) {
    throw new RuntimeComponentInstallError('PACKAGE_INTEGRITY_FAILED', 'SHA-512 integrity 无效')
  }
  return digest
}

function describeError(error: unknown): string {
  return error instanceof Error && error.message.trim() ? error.message : String(error)
}
