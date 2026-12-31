import { mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { sanitizeDiagnosticText } from '../../shared/diagnostics'
import type { BackendLine, LocalBackendConfig } from '../../shared/local-backends'
import { secretValues } from './runtimes/node'

const streams = ['out', 'err'] as const
const mb = 1024 * 1024
export function redact(line: string, secrets: string[]) {
  for (const value of secrets) if (value.length >= 6) line = line.replaceAll(value, '[REDACTED]')
  return sanitizeDiagnosticText(
    line
      .replace(/\bBearer\s+[^\s"']+/gi, '[REDACTED]')
      .replace(/\b(?:set-cookie|cookie|authorization)\s*:[^\r\n]+/gi, '[REDACTED]'),
    32768,
  )
}
export class BackendLogs {
  private live = new Map<
    string,
    { id: string; offset: number[]; lines: BackendLine[]; secrets: string[] }
  >()
  constructor(private dir: string) {}
  private folder(id: string) {
    return join(this.dir, 'local-backend-logs', id)
  }
  private path(id: string, run: string, stream: string) {
    return join(this.folder(id), run + '.' + stream + '.log')
  }
  private async history(id: string) {
    return (await readdir(this.folder(id)).catch(() => [] as string[]))
      .filter((p) => /^\d+-[\da-f-]{36}\.out\.log$/.test(p))
      .sort()
      .reverse()
      .map((p) => p.slice(0, -8))
  }
  async create(item: LocalBackendConfig, runId: string) {
    const { id } = item
    await mkdir(this.folder(id), { recursive: true, mode: 0o700 })
    for (const old of (await this.history(id)).slice(4))
      for (const stream of streams) await rm(this.path(id, old, stream), { force: true })
    const run = Date.now() + '-' + runId
    this.live.set(id, {
      id: run,
      offset: [0, 0],
      lines: [],
      secrets: await secretValues(item.project.path, item.envFiles),
    })
    return { stdoutPath: this.path(id, run, 'out'), stderrPath: this.path(id, run, 'err') }
  }
  /** Lines are read whole, so chunks never split a character or a secret. */
  async collect(id: string, ended = false) {
    const live = this.live.get(id)
    if (!live) return
    for (const [i, stream] of streams.entries()) {
      const handle = await open(this.path(id, live.id, stream), 'r+').catch(() => null)
      if (!handle) continue
      try {
        let { size } = await handle.stat()
        if (size > 20 * mb) {
          const tail = Buffer.alloc(5 * mb)
          await handle.read(tail, 0, tail.length, size - tail.length)
          await handle.truncate(0)
          const kept = Buffer.concat([
            Buffer.from('较早日志已清理\n'),
            tail.subarray(tail.indexOf(10) + 1),
          ])
          await handle.writeFile(kept)
          // Keep the read position, or lines already shown would appear twice.
          live.offset[i] = Math.max(0, kept.length - (size - live.offset[i]))
          size = (await handle.stat()).size
        }
        const begin = Math.max(live.offset[i], size - 262144)
        if (size <= begin) continue
        const data = Buffer.alloc(size - begin)
        await handle.read(data, 0, data.length, begin)
        let end = data.lastIndexOf(10) + 1
        if (ended || (!end && data.length === 262144)) end = data.length
        if (!end) continue
        const parts = data.toString('utf8', 0, end).split('\n')
        if (!parts.at(-1)) parts.pop()
        if (begin > live.offset[i]) parts.shift()
        live.offset[i] = begin + end
        for (const text of parts.slice(-500))
          live.lines.push({ stream, text: redact(text, live.secrets), at: Date.now() })
        live.lines = live.lines.slice(-1000)
      } finally {
        await handle.close()
      }
    }
  }
  async read(
    item: LocalBackendConfig,
    input: { runId?: string; stream?: string; query?: string; lines?: number },
    agent = false,
  ) {
    const { id } = item
    const history = await this.history(id)
    const runs = history.map((p) => ({
      id: p.slice(p.indexOf('-') + 1),
      at: Number(p.split('-')[0]),
    }))
    const run = history.find((p) => !input.runId || p.endsWith(input.runId))
    const live = this.live.get(id)
    const lines: BackendLine[] = []
    if (run && live?.id === run) lines.push(...live.lines)
    else if (run) {
      const secrets = await secretValues(item.project.path, item.envFiles)
      for (const stream of streams) {
        const file = await open(this.path(id, run, stream), 'r')
        try {
          const { size } = await file.stat()
          const data = Buffer.alloc(Math.min(262144, size))
          await file.read(data, 0, data.length, size - data.length)
          for (const text of data
            .toString()
            .split('\n')
            .slice(size > data.length ? 1 : 0))
            if (text) lines.push({ text: redact(text, secrets), stream })
        } finally {
          await file.close()
        }
      }
    }
    const logs: BackendLine[] = []
    let bytes = 0
    for (const line of lines.reverse()) {
      if (
        (input.stream && input.stream !== 'all' && line.stream !== input.stream) ||
        (input.query && !line.text.includes(input.query))
      )
        continue
      bytes += Buffer.byteLength(JSON.stringify(line)) + 1
      if (
        bytes > (agent ? 32768 : 262144) ||
        logs.length >= Math.min(input.lines ?? 500, agent ? 200 : 500)
      )
        break
      logs.unshift(line)
    }
    return { runs, logs }
  }
  async remove(id: string) {
    this.live.delete(id)
    await rm(this.folder(id), { recursive: true, force: true })
  }
}
