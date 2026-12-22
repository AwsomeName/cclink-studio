import { randomUUID } from 'node:crypto'

export const MEDIA_SCHEME = 'studio-remote-media'
export const PREVIEW_CHUNK = 2 * 1024 * 1024

type ReadRange = (range: { offset: number; length: number }) => Promise<Buffer>

export class MediaStreams {
  constructor(private host = 'preview') {}
  private files = new Map<
    string,
    { machine: string; owner: number; bytes: number; mime: string; read: ReadRange }
  >()

  open(machine: string, owner: number, bytes: number, mime: string, read: ReadRange) {
    if (this.files.size >= 64) throw new Error('打开的媒体过多')
    const id = randomUUID()
    this.files.set(id, { machine, owner, bytes, mime, read })
    return { id, url: MEDIA_SCHEME + '://' + this.host + '/' + id }
  }

  close(owner: number, id?: string) {
    for (const [key, file] of this.files)
      if (file.owner === owner && (!id || key === id)) this.files.delete(key)
  }

  reset(machine?: string) {
    for (const [id, file] of this.files)
      if (!machine || file.machine === machine) this.files.delete(id)
  }

  respond(request: Request): Response {
    const prefix = MEDIA_SCHEME + '://' + this.host + '/'
    const id = request.url.slice(prefix.length)
    const file = request.url.startsWith(prefix) && this.files.get(id)
    if (!file) return new Response(null, { status: 404 })
    if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 })
    const range = request.headers.get('Range')
    let start = 0
    let end = file.bytes - 1
    if (range !== null) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(range)
      const first = Number(match?.[1])
      const last = Number(match?.[2])
      if (
        !match ||
        !(match[1] || match[2]) ||
        !Number.isSafeInteger(first) ||
        !Number.isSafeInteger(last)
      )
        return unsatisfiable(file.bytes)
      start = match[1] ? first : Math.max(0, file.bytes - last)
      if (match[1] && match[2]) end = Math.min(end, last)
      if (start > end) return unsatisfiable(file.bytes)
    }
    const headers = new Headers({
      'Accept-Ranges': 'bytes',
      'Content-Type': file.mime,
      'Content-Length': String(end - start + 1),
      'Cache-Control': 'no-store',
    })
    if (range) headers.set('Content-Range', `bytes ${start}-${end}/${file.bytes}`)
    const valid = () => !request.signal.aborted && this.files.get(id) === file
    let cancelled = false
    const body =
      request.method === 'HEAD'
        ? null
        : new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                if (cancelled || !valid()) throw new Error('媒体预览已关闭')
                if (start > end) {
                  controller.close()
                  return
                }
                const length = Math.min(PREVIEW_CHUNK, end - start + 1)
                const chunk = await file.read({ offset: start, length })
                if (cancelled || !valid()) throw new Error('媒体预览已关闭')
                controller.enqueue(new Uint8Array(chunk))
                start += length
                if (start > end) controller.close()
              },
              cancel() {
                cancelled = true
              },
            },
            { highWaterMark: 0 },
          )
    return new Response(body, { status: range ? 206 : 200, headers })
  }
}

function unsatisfiable(size: number) {
  return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
}

export const projectMedia = new MediaStreams('video')
