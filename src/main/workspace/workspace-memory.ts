import { app, type WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile, rename, mkdir, realpath, unlink } from 'node:fs/promises'
import { join, relative, resolve, isAbsolute } from 'node:path'
import {
  memorySchema,
  type Memory,
  type MemoryRequest,
  type MemoryView,
} from '../../shared/workspace-memory'
import { gather, parseMemory, promptFor, type Evidence } from './workspace-memory-evidence'
import type { FileService } from '../fs/file-service'

const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const empty = (): Memory => ({
  version: 1,
  revision: 0,
  digest: '',
  updated: 0,
  items: [],
  locked: [],
})
export class WorkspaceMemory {
  private queue = Promise.resolve()
  private jobs = new Map<string, AbortController>()
  private retry = new Map<string, number>()
  private serial<T>(fn: () => Promise<T>) {
    const task = this.queue.then(fn)
    this.queue = task.then(
      () => {},
      () => {},
    )
    return task
  }
  async request(
    root: string,
    request: MemoryRequest,
    sender: WebContents,
    files: FileService,
    active: () => boolean,
    extra: () => Promise<Evidence>,
    generate: (prompt: string, signal: AbortSignal) => Promise<string>,
  ): Promise<MemoryView> {
    if (request.action === 'stop') {
      this.jobs.get(root)?.abort()
      return { ...empty(), paths: {} }
    }
    const dir = join(app.getPath('userData'), 'workspace-memory')
    const file = join(dir, hash(root) + '.json')
    async function read() {
      try {
        return memorySchema.parse(JSON.parse(await readFile(file, 'utf8')))
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return empty()
        throw Error('项目记忆读取失败，原文件已保留')
      }
    }
    async function save(value: Memory) {
      if (!active()) throw Error('项目已切换')
      const data = memorySchema.parse({ ...value, revision: value.revision + 1 })
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const tmp = file + '.' + randomUUID()
      try {
        await writeFile(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
        await rename(tmp, file)
      } finally {
        await unlink(tmp).catch(() => undefined)
      }
      return data
    }
    let state = await this.serial(async () => {
      const current = await read()
      if (request.action === 'enable' && !request.enabled) this.jobs.get(root)?.abort()
      if (request.action === 'enable') return save({ ...current, enabled: request.enabled })
      if (request.action === 'edit') {
        if (current.revision !== request.revision) throw Error('记忆已更新，请重新打开编辑器')
        const { area, text, locked } = request
        const before = current.items.filter((i) => i.area === area)
        if (before.map((i) => i.text).join('\n') !== text) {
          current.items = current.items.filter((i) => i.area !== area)
          if (text) current.items.push({ area, text, source: '手动编辑' })
        }
        current.locked = current.locked.filter((k) => k !== area)
        if (locked) current.locked.push(area)
        else current.digest = ''
        return save(current)
      }
      return current
    })
    let error: string | undefined
    const auto = request.action === 'check'
    if (
      ((request.action === 'refresh' && state.enabled !== undefined) ||
        (auto &&
          state.enabled &&
          Date.now() >= Math.max(state.updated + 60000, this.retry.get(root) ?? 0))) &&
      !this.jobs.has(root) &&
      state.locked.length < 5
    ) {
      const controller = new AbortController()
      const abort = () => controller.abort()
      this.jobs.set(root, controller)
      sender.once('destroyed', abort)
      let phase = '读取依据失败'
      try {
        const rows = await gather(root, await extra())
        const digest = hash(JSON.stringify(rows))
        if (
          (!auto || digest !== state.digest) &&
          rows.length &&
          active() &&
          !controller.signal.aborted
        ) {
          phase = 'Agent 不可用或超时'
          const raw = await generate(
            promptFor(
              rows,
              rows.flatMap((row, index) =>
                state.fingerprints?.includes(hash(JSON.stringify(row))) ? [] : [index],
              ),
            ),
            controller.signal,
          )
          phase = '生成内容缺少可核验依据或格式有误'
          const items = parseMemory(raw, rows)
          phase = '本地保存失败'
          state = await this.serial(async () => {
            const latest = await read()
            if (controller.signal.aborted || !active() || (auto && !latest.enabled)) return latest
            const fresh = items.filter((i) => !latest.locked.includes(i.area))
            if (!fresh.length) {
              error = '只有已保护区域有依据，保留原内容'
              this.retry.set(root, Date.now() + 300000)
              return latest
            }
            latest.items = [...latest.items.filter((i) => latest.locked.includes(i.area)), ...fresh]
            return save({
              ...latest,
              updated: Date.now(),
              digest,
              fingerprints: rows.map((row) => hash(JSON.stringify(row))),
            })
          })
          if (!error) this.retry.delete(root)
        } else if (!rows.length) error = '暂无可用依据'
      } catch {
        if (!controller.signal.aborted) {
          error = phase + '，未覆盖上次内容'
          this.retry.set(root, Date.now() + 300000)
        }
      } finally {
        sender.removeListener('destroyed', abort)
        this.jobs.delete(root)
      }
    }
    const paths: MemoryView['paths'] = Object.create(null)
    if (active())
      await files.withAccess({ rendererId: sender.id }, async () => {
        for (const line of state.items
          .filter((i) => i.area === 'resources')
          .flatMap((i) => i.text.split('\n'))
          .slice(0, 30)) {
          const part = line.split('|').at(-1)!.trim()
          if (
            !part ||
            isAbsolute(part) ||
            /^(?:\w+:|\$ )/.test(part) ||
            part.split(/[\\/]/).includes('..')
          )
            continue
          const target = resolve(root, part)
          if (!relative(root, target) || (await realpath(target).catch(() => null)) !== target)
            continue
          const stat = await files.stat(target).catch(() => null)
          if (stat?.type === 'directory' || stat?.type === 'file')
            paths[part] = stat.type === 'directory' ? 'dir' : 'file'
        }
      })
    return { ...state, paths, error }
  }
}
