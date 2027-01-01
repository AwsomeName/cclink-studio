import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { check } from '../../shared/project-remote-read'
import type { CodexHostStepConversion } from '../codexhost/codexhost-remote-provider'
import { fileHash, projectScratch } from '../fs/project-file-source'
import type { CadConversionService } from './cad-conversion-service'

export const stepLimit = 64 * 1024 * 1024

type Projection<T> = { value: T; size: number }
type Conversion<T> = {
  controller: AbortController
  result: Promise<Projection<T>>
  readers: number
}

// The ordinary file viewer needs one STL, the assembly worker needs ordered
// solids. Keep the two projections separate, with identical isolation/eviction.
export class StepProjections<T> {
  private entries = new Map<string, Projection<T>>()
  private pending = new Map<string, Conversion<T>>()
  private bytes = 0
  constructor(
    private limit = stepLimit,
    private count = 32,
  ) {}

  private join(
    key: string,
    build: (key: string, signal: AbortSignal) => Promise<Projection<T>>,
    signal?: AbortSignal,
  ) {
    let task = this.pending.get(key)
    if (!task) {
      const controller = new AbortController()
      task = { controller, result: build(key, controller.signal), readers: 0 }
      this.pending.set(key, task)
    }
    task.readers++
    let left = false
    const leave = () => {
      if (left) return
      left = true
      signal?.removeEventListener('abort', cancel)
      if (--task.readers === 0) {
        this.pending.delete(key)
        if (signal?.aborted) task.controller.abort()
      }
    }
    // Detach synchronously so a retry in this same turn cannot join a
    // cancelled worker. Other readers retain their own wait and verification.
    let cancel: () => void
    const result = new Promise<Projection<T>>((resolve, reject) => {
      cancel = () => {
        leave()
        reject(Error('读取已取消'))
      }
      task.result.then(resolve, reject)
      if (signal?.aborted) cancel()
      else signal?.addEventListener('abort', cancel, { once: true })
    })
    return { result, leave }
  }

  async convert(
    project: string,
    path: string,
    hash: string,
    build: (key: string, signal: AbortSignal) => Promise<Projection<T>>,
    verify: () => Promise<void>,
    signal?: AbortSignal,
  ) {
    if (signal) check(signal)
    const key = fileHash(JSON.stringify([project, path, hash]))
    const hit = this.entries.get(key)
    const reader = hit ? undefined : this.join(key, build, signal)
    try {
      const item = hit ?? (await reader!.result)
      if (signal) check(signal)
      await verify()
      if (signal) check(signal)
      this.store(key, item)
      return { value: item.value, cached: !!hit }
    } finally {
      reader?.leave()
    }
  }

  private store(key: string, item: Projection<T>) {
    const prior = this.entries.get(key)
    if (prior) {
      this.entries.delete(key)
      this.bytes -= prior.size
    }
    if (item.size <= this.limit) {
      this.entries.set(key, item)
      this.bytes += item.size
      while (this.bytes > this.limit || this.entries.size > this.count) {
        const oldest = this.entries.keys().next().value!
        this.bytes -= this.entries.get(oldest)!.size
        this.entries.delete(oldest)
      }
    }
  }
}

const whole = new StepProjections<Buffer>()
export async function convertRemoteStep(
  service: CadConversionService | null,
  bytes: Buffer,
  fileName: string,
  root?: string,
  identity?: { project: string; path: string; verify: () => Promise<void> },
): Promise<CodexHostStepConversion> {
  if (!service) return { ok: false, message: 'CAD 转换未加载' }
  if (bytes.length > stepLimit) return { ok: false, message: '模型超过 64 MiB' }
  try {
    const cache = identity ? whole : new StepProjections<Buffer>()
    let backendHit = false
    const result = await cache.convert(
      identity?.project ?? '',
      identity?.path ?? fileName,
      fileHash(bytes),
      async (key) => {
        const dir = await projectScratch(key, root)
        try {
          const extension = /\.stp$/iu.test(fileName) ? '.stp' : '.step'
          const inputPath = join(dir, 'source' + extension)
          await writeFile(inputPath, bytes, { flag: 'wx', mode: 0o400 })
          const output = await service.convertModel({ inputPath, targetFormat: 'stl' }, dir)
          if (!output.success || !output.previewPath)
            throw Error(output.error?.message ?? 'STEP 转换失败')
          backendHit = !!output.cached
          if ((await stat(output.previewPath)).size > stepLimit)
            throw Error('STEP 转换后的网格超过 64 MiB')
          const value = await readFile(output.previewPath)
          return { value, size: value.length }
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      },
      identity?.verify ?? (async () => {}),
    )
    return { ok: true, stl: result.value, cached: result.cached || backendHit }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
