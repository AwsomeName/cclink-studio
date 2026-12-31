import { constants, type Stats } from 'node:fs'
import { mkdir, open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { sanitizeDiagnosticText } from '../../shared/diagnostics'
import {
  backendDraft,
  type BackendLine,
  type LocalBackendConfig,
} from '../../shared/local-backends'
import { secretValues } from './runtimes/node'

const streams = ['out', 'err'] as const
const mb = 1024 * 1024
const maxSnapshot = 2 * mb
const snapshot = z.strictObject({
  version: z.literal(1),
  run: z.string(),
  failedFile: backendDraft.shape.envFiles.element.optional(),
  out: z.string().nullable(),
  err: z.string().nullable(),
  lines: z
    .array(z.strictObject({ stream: z.enum(streams), text: z.string(), at: z.number() }))
    .max(1000),
})
type Snapshot = z.infer<typeof snapshot>
type Live = {
  copy: Snapshot
  secrets?: string[]
  offset: Record<BackendLine['stream'], number>
  dirty: boolean
}

// Only mark a stream complete when the entire file (including the last line) was processed.
// Size alone cannot detect a truncation and rewrite of the same length.
function stamp(info: Stats) {
  return [info.ino, info.size, info.mtimeMs].join(':')
}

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
  private live = new Map<string, Live>()
  constructor(private dir: string) {}
  private folder(id: string) {
    return join(this.dir, 'local-backend-logs', id)
  }
  private path(id: string, run: string, stream: string) {
    return join(this.folder(id), run + '.' + stream + '.log')
  }
  private copyPath(id: string, run: string) {
    return join(this.folder(id), run + '.redacted.json')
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
    for (const old of (await this.history(id)).slice(4)) {
      const copy = this.copyPath(id, old)
      for (const path of [
        copy,
        copy + '.tmp',
        this.path(id, old, 'err'),
        this.path(id, old, 'out'),
      ])
        await rm(path, { force: true })
    }
    const run = Date.now() + '-' + runId
    const { secrets, failedFile } = await secretValues(item.project.path, item.envFiles)
    this.live.set(id, {
      copy: { version: 1, run, failedFile, out: null, err: null, lines: [] },
      offset: { out: 0, err: 0 },
      dirty: true,
      secrets,
    })
    return { stdoutPath: this.path(id, run, 'out'), stderrPath: this.path(id, run, 'err') }
  }
  private async save(id: string, copy: Snapshot) {
    const path = this.copyPath(id, copy.run)
    // Bound the persisted window even for a burst of very long lines.
    let bytes = 1024
    for (let i = copy.lines.length - 1; i >= 0; i--) {
      bytes += Buffer.byteLength(JSON.stringify(copy.lines[i])) + 1
      if (bytes > maxSnapshot) {
        copy.lines.splice(0, i + 1)
        break
      }
    }
    const temp = path + '.tmp'
    try {
      await writeFile(temp, JSON.stringify(copy), { flag: 'wx', mode: 0o600 })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true }).catch(() => {})
    }
  }
  private async load(id: string, run: string) {
    try {
      const file = await open(
        this.copyPath(id, run),
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      )
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > maxSnapshot || info.nlink !== 1 || info.mode & 0o077)
          return
        const copy = snapshot.parse(JSON.parse(await file.readFile('utf8')))
        if (copy.run === run) return copy
      } finally {
        await file.close()
      }
    } catch {
      // Old, damaged or inaccessible copies must never fall back to raw output.
      return
    }
  }
  async collect(id: string, ended = false) {
    const live = this.live.get(id)
    if (!live) return
    try {
      for (const stream of streams) {
        const previous = live.copy[stream]
        const mark = await this.collectStream(id, live, stream, ended).catch(() => null)
        if (mark !== previous) {
          live.copy[stream] = mark
          live.dirty = true
        }
      }
      if (live.dirty) {
        // A failed write leaves the previous complete snapshot readable. Retry on the next poll.
        try {
          await this.save(id, live.copy)
          live.dirty = false
        } catch {
          return
        }
      }
    } finally {
      if (ended) this.live.delete(id)
    }
  }
  private async collectStream(
    id: string,
    live: Live,
    stream: BackendLine['stream'],
    ended: boolean,
  ) {
    const { copy, secrets, offset } = live
    const handle = await open(this.path(id, copy.run, stream), 'r+')
    try {
      let info = await handle.stat()
      if (
        info.size < offset[stream] ||
        (info.size === offset[stream] && copy[stream] && stamp(info) !== copy[stream])
      ) {
        offset[stream] = 0
      }
      if (info.size > 20 * mb) {
        // Keep the inode: the running process appends to it and lsof verifies fd 1 by path.
        const tail = Buffer.alloc(5 * mb)
        const { bytesRead } = await handle.read(tail, 0, tail.length, info.size - tail.length)
        if (bytesRead !== tail.length) return null
        const kept = Buffer.concat([
          Buffer.from('较早日志已清理\n'),
          tail.subarray(tail.indexOf(10) + 1),
        ])
        await handle.truncate(0)
        await handle.writeFile(kept)
        offset[stream] = Math.max(0, kept.length - (info.size - offset[stream]))
        info = await handle.stat()
      }
      if (!secrets) return null
      const { size } = info
      if (size === offset[stream]) return stamp(info)
      const begin = Math.max(offset[stream], size - 262144)
      const data = Buffer.alloc(size - begin)
      const { bytesRead } = await handle.read(data, 0, data.length, begin)
      if (bytesRead !== data.length) return null
      // Never publish a partial secret, even when an unfinished line fills the window.
      const end = ended ? data.length : data.lastIndexOf(10) + 1
      if (!end) return null
      const parts = data.toString('utf8', 0, end).split('\n')
      if (!parts.at(-1)) parts.pop()
      if (begin > offset[stream]) parts.shift()
      for (const text of parts.slice(-500))
        copy.lines.push({ stream, text: redact(text, secrets), at: Date.now() })
      copy.lines = copy.lines.slice(-1000)
      live.dirty = true
      offset[stream] = begin + end
      return offset[stream] === size ? stamp(info) : null
    } finally {
      await handle.close()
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
    let warning: BackendLine | undefined
    if (run) {
      const current = live?.copy.run === run
      const copy = current ? live.copy : await this.load(id, run)
      const stream = input.stream === 'err' ? 'err' : 'out'
      if (copy?.failedFile) {
        warning = {
          stream,
          text: '启动时无法读取环境文件「' + copy.failedFile + '」，日志不可安全展示',
        }
      } else if (!copy) {
        warning = { stream, text: '缺少可信脱敏副本，日志不可安全展示' }
      } else {
        lines.push(...copy.lines)
        if (!current) {
          for (const source of streams) {
            if (input.stream && input.stream !== 'all' && input.stream !== source) continue
            const mark = await stat(this.path(id, run, source)).then(stamp, () => null)
            if (!mark || mark !== copy[source]) {
              warning = { stream: source, text: '日志尾部未完成脱敏或无法核实，不可安全展示' }
              break
            }
          }
        }
      }
    }
    // Keep warnings visible even when a query matches only withheld text.
    if (warning) lines.push(warning)
    const logs: BackendLine[] = []
    let bytes = 0
    for (const line of lines.reverse()) {
      if (
        (input.stream && input.stream !== 'all' && line.stream !== input.stream) ||
        (line !== warning && input.query && !line.text.includes(input.query))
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
