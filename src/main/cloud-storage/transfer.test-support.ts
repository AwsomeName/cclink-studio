import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { vi, expect } from 'vitest'
import { workspaceDirectoryIdentity } from '../workspace/workspace-output'
import { fakeDrive, fixture, folder } from './fixture.test-support'
import type { CloudFile, TransferInput } from '../../shared/cloud-storage'
import type { CloudStorageService } from './service'
export function md5(data: Buffer) {
  return createHash('md5').update(data).digest('hex')
}
export function driveServer() {
  const original = fakeDrive()
  const media = vi.fn<(id: string, offset: number) => Response | undefined>()
  const files = new Map<string, CloudFile>()
  const data = new Map<string, Buffer>()
  const sessions = new Map<string, CloudFile>()
  let n = 0
  const put = vi.fn<(range: string, body: Uint8Array) => Response | undefined>()
  const commit = vi.fn<() => Response | Promise<Response> | undefined>()
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url),
      id = u.pathname.split('/').at(-1)!
    if (u.pathname.endsWith('/generateIds')) return Response.json({ ids: ['id' + ++n] })
    if (u.pathname.startsWith('/upload/')) {
      if (init?.method !== 'PUT') {
        const body = JSON.parse(String(init?.body))
        const upload = body.id
          ? {
              ...body,
              mimeType: 'application/octet-stream',
              capabilities: { canEdit: true, canDownload: true, canTrash: true },
            }
          : files.get(id)!
        const location =
          'https://www.googleapis.com' + u.pathname + '?upload_id=sentinel-session-' + ++n
        sessions.set(location, upload)
        return new Response(null, { headers: { location } })
      }
      const f = sessions.get(url)!
      const range = new Headers(init.headers).get('content-range')!
      const body = init.body as Uint8Array
      const injected = put(range, body)
      if (injected) return injected
      const start = Number(range.match(/bytes (\d+)-/)?.[1] ?? 0)
      const buf = Buffer.concat([data.get(f.id)?.subarray(0, start) ?? Buffer.alloc(0), body])
      data.set(f.id, buf)
      if (buf.length < Number(range.split('/')[1]))
        return new Response(null, {
          status: 308,
          headers: buf.length ? { Range: 'bytes=0-' + (buf.length - 1) } : {},
        })
      const saved = {
        ...f,
        version: String(Number(f.version ?? 0) + 1),
        size: String(buf.length),
        md5Checksum: md5(buf),
      }
      files.set(f.id, saved)
      return commit() ?? Response.json(saved, { status: 201 })
    }
    if (init?.method === 'PATCH' && files.has(id)) {
      const item = files.get(id)!
      if (JSON.stringify(JSON.parse(String(init.body))) !== JSON.stringify({ trashed: true }))
        throw Error('unexpected patch')
      files.set(id, { ...item, trashed: true, version: String(Number(item.version) + 1) })
      return Response.json({ id, trashed: true })
    }
    if (id === 'files') {
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body))
        const made = { ...folder('dir' + ++n, body.parents[0]), name: body.name }
        files.set(made.id, made)
        return Response.json(made)
      }
      const q = u.searchParams.get('q') ?? ''
      const response = await original(url, init)
      const page = await response.json()
      page.files.push(
        ...[...files.values()].filter(
          (f) =>
            q.includes("'" + f.parents?.[0] + "' in parents") &&
            (!q.includes(' and name = ') || q.endsWith("'" + f.name + "'")),
        ),
      )
      return Response.json(page)
    }
    if (u.searchParams.get('alt') === 'media') {
      const offset = Number(new Headers(init?.headers).get('range')?.match(/bytes=(\d+)-/)?.[1])
      const bytes = data.get(id)!
      return (
        media(id, offset) ??
        new Response(new Uint8Array(bytes.subarray(offset)), {
          status: 206,
          headers: {
            'Content-Range': 'bytes ' + offset + '-' + (bytes.length - 1) + '/' + bytes.length,
          },
        })
      )
    }
    if (files.has(id)) return Response.json(files.get(id))
    return original(url, init)
  })
  vi.stubGlobal('fetch', request)
  return { files, data, media, put, commit, request, sessions }
}
export async function setup() {
  const f = await fixture()
  const server = driveServer()
  const path = join(f.root, 'film.mp4')
  writeFileSync(path, 'movie')
  const scope = {
    root: f.root,
    directory: workspaceDirectoryIdentity(f.root)!,
    current: () => true,
  }
  const send = (input: TransferInput, s: CloudStorageService = f.service) =>
    s.transfer(s.prepare(input, scope, { rendererId: 1 }, s.revision))
  const start = async (
    policy: 'update' | 'copy' | 'skip' = 'update',
    folderId: string | undefined = 'external',
    requestId = randomUUID(),
  ) => {
    const r = await send({ action: 'upload', filePath: path, requestId, policy, folderId })
    if (!r.ok || !r.taskId) throw Error(JSON.stringify(r))
    return r.taskId
  }
  const wait = async (id: string, state: string, s = f.service) => {
    await vi.waitFor(() => expect(s.queue.lookup(id)).toMatchObject({ state }), {
      timeout: 5000,
      interval: 10,
    })
    return s.queue.lookup(id)
  }
  return { ...f, server, start, wait, path, send, scope }
}
