import { z } from 'zod'

export type ReleaseAsset = {
  publisher: string
  repositoryId: number
  release: string
  bytes: number
  name: string
  progress?: (received: number) => void
}
export class AssetUnavailable extends Error {}
const api = 'https://api.github.com/repos/'
const id = z.number().int().positive().safe()
const repo = z.object({ id, full_name: z.string() })
const tag = z.object({
  tag_name: z.string(),
  draft: z.literal(false),
  assets: z.array(z.object({ id, name: z.string(), size: id })).max(100),
})
const reject = () => new AssetUnavailable('请检查 GitHub 仓库和版本附件的读取权限，或稍后重试')
async function bounded(
  response: Response,
  max: number,
  status = 200,
  onBytes?: (delta: number) => void,
) {
  if (
    response.status !== status ||
    !response.body ||
    Number(response.headers.get('content-length')) > max
  ) {
    await response.body?.cancel()
    throw reject()
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.length
      if (size > max) throw reject()
      chunks.push(value)
      onBytes?.(value.length)
    }
  } finally {
    await reader.cancel()
  }
}
// A large package can take several minutes over a slow connection. Bound each
// range independently. Only accept a full-response fallback on the first request.
async function fromCDN(
  location: URL,
  bytes: number,
  signal: AbortSignal,
  progress: ReleaseAsset['progress'],
) {
  const chunk = 2 * 1024 * 1024
  const controller = new AbortController()
  const cancel = AbortSignal.any([signal, controller.signal])
  const options = { redirect: 'manual', credentials: 'omit' } as const
  let received = 0
  const report = (delta: number) => {
    received += delta
    progress?.(received)
  }
  const get = (start: number, end: number) =>
    fetch(location, {
      ...options,
      signal: cancel,
      headers: { Range: 'bytes=' + start + '-' + end },
    })
  const first =
    bytes <= chunk ? await fetch(location, { ...options, signal: cancel }) : await get(0, chunk - 1)
  if (first.status === 200) return bounded(first, bytes, 200, report)
  if (first.status !== 206 || bytes <= chunk) {
    await first.body?.cancel()
    throw reject()
  }
  const data = Buffer.alloc(bytes)
  let next = 0
  async function worker() {
    while (next < bytes) {
      cancel.throwIfAborted()
      const start = next
      next += chunk
      const end = Math.min(bytes, next) - 1
      const response = start === 0 ? first : await get(start, end)
      if (response.headers.get('content-range') !== `bytes ${start}-${end}/${bytes}`) {
        await response.body?.cancel()
        throw reject()
      }
      const part = await bounded(response, end - start + 1, 206, report)
      if (part.length !== end - start + 1) throw reject()
      part.copy(data, start)
    }
  }
  try {
    await Promise.all(Array.from({ length: 6 }, () => worker()))
    return data
  } finally {
    controller.abort()
  }
}
// All routes are derived locally. Never pass an API credential to the asset CDN.
export async function downloadReleaseAsset(
  input: ReleaseAsset,
  token: string | undefined,
  abort: AbortSignal,
) {
  const { publisher, repositoryId, release, bytes, name } = input
  if (
    !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(publisher) ||
    !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(release) ||
    bytes < 1 ||
    bytes > 64 * 1024 * 1024
  )
    throw reject()
  const signal = AbortSignal.any([abort, AbortSignal.timeout(12 * 60 * 1000)])
  const get = (path: string, accept = 'application/vnd.github+json') =>
    fetch(api + publisher + path, {
      redirect: 'manual',
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      headers: { Accept: accept, ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    })
  const json = async (path: string) =>
    JSON.parse((await bounded(await get(path), 512 * 1024)).toString('utf8'))
  try {
    const actual = repo.parse(await json(''))
    if (actual.id !== repositoryId || actual.full_name.toLowerCase() !== publisher.toLowerCase())
      throw reject()
    const version = tag.parse(await json('/releases/tags/' + release))
    const assets = version.assets.filter((a) => a.name === name)
    if (version.tag_name !== release || assets.length !== 1 || assets[0].size !== bytes)
      throw reject()
    const response = await get('/releases/assets/' + assets[0].id, 'application/octet-stream')
    let result: Buffer
    if (response.status === 302) {
      await response.body?.cancel()
      const location = new URL(response.headers.get('location') ?? '')
      if (
        location.origin !== 'https://release-assets.githubusercontent.com' ||
        location.username ||
        location.password
      )
        throw reject()
      result = await fromCDN(location, bytes, signal, input.progress)
    } else {
      let received = 0
      result = await bounded(response, bytes, 200, (n) => {
        received += n
        input.progress?.(received)
      })
    }
    if (result.length !== bytes) throw reject()
    return result
  } catch {
    throw reject()
  }
}
