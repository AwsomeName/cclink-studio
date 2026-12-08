import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import type {
  AltiumPartIndexJob,
  ParsedAltiumPartIndex,
} from './altium-part-index-parser'
import type { AltiumPreviewJob, ParsedAltiumPreview } from './altium-preview-parser'

// Only in-flight resources are owned here. No document, workspace or persistent cache owner.
let activeJobs = 0
let activeLowPriorityJobs = 0
let pendingBytes = 0
let lowPendingBytes = 0
const waiting: Array<() => void> = []
const lowPriorityWaiting: Array<() => void> = []

type ParserPriority = 'normal' | 'low'

function pumpParserQueues(): void {
  while (activeJobs < 2 && waiting.length > 0) {
    waiting.shift()?.()
  }
  // Low-priority background indexing runs at most 1 job at a time so at least 1 of the 2 parser
  // slots stays open for user-triggered drawing previews.
  while (activeJobs < 2 && activeLowPriorityJobs < 1 && lowPriorityWaiting.length > 0) {
    lowPriorityWaiting.shift()?.()
  }
}

async function acquireParser(
  byteLength: number,
  priority: ParserPriority = 'normal',
): Promise<() => void> {
  if (priority === 'normal') {
    if (waiting.length >= 8 || pendingBytes + byteLength > 64 * 1024 * 1024) {
      throw new Error('Altium 预览忙，请等待当前图纸加载后重试')
    }
    pendingBytes += byteLength
    try {
      await new Promise<void>((resolve, reject) => {
        if (activeJobs < 2) {
          activeJobs++
          resolve()
          return
        }
        const ready = (): void => {
          clearTimeout(timer)
          activeJobs++
          resolve()
        }
        const timer = setTimeout(() => {
          const index = waiting.indexOf(ready)
          if (index >= 0) waiting.splice(index, 1)
          reject(new Error('Altium 预览排队超过 15 秒，请重试'))
        }, 15_000)
        waiting.push(ready)
      })
    } catch (error) {
      pendingBytes -= byteLength
      throw error
    }
    return () => {
      activeJobs--
      pendingBytes -= byteLength
      pumpParserQueues()
    }
  }

  if (lowPriorityWaiting.length >= 24 || lowPendingBytes + byteLength > 96 * 1024 * 1024) {
    throw new Error('Altium 后台索引队列已满，稍后重试')
  }
  lowPendingBytes += byteLength
  try {
    await new Promise<void>((resolve, reject) => {
      if (activeJobs < 2 && activeLowPriorityJobs < 1 && waiting.length === 0) {
        activeJobs++
        activeLowPriorityJobs++
        resolve()
        return
      }
      const ready = (): void => {
        clearTimeout(timer)
        activeJobs++
        activeLowPriorityJobs++
        resolve()
      }
      const timer = setTimeout(() => {
        const index = lowPriorityWaiting.indexOf(ready)
        if (index >= 0) lowPriorityWaiting.splice(index, 1)
        reject(new Error('Altium 轻量索引排队超过 15 秒'))
      }, 15_000)
      lowPriorityWaiting.push(ready)
    })
  } catch (error) {
    lowPendingBytes -= byteLength
    throw error
  }
  return () => {
    activeJobs--
    activeLowPriorityJobs--
    lowPendingBytes -= byteLength
    pumpParserQueues()
  }
}

async function runAltiumWorker<TResult>(
  workerData: AltiumPreviewJob | AltiumPartIndexJob,
  priority: ParserPriority,
): Promise<TResult> {
  const release = await acquireParser(workerData.bytes.byteLength, priority)
  try {
    return await new Promise<TResult>((resolve, reject) => {
      const worker = new Worker(join(__dirname, 'altium-preview-worker.js'), {
        workerData,
        resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 8 },
      })
      worker.unref()
      let settled = false
      const finish = (error?: Error, result?: TResult): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        void worker.terminate().then(
          () => {
            if (error) reject(error)
            else resolve(result!)
          },
          () => reject(error ?? new Error('Altium 解析进程无法释放')),
        )
      }
      const timer = setTimeout(() => finish(new Error('Altium 预览超过 15 秒，已停止解析')), 15_000)
      worker.once(
        'message',
        (message: { ok: boolean; result?: TResult; message?: string }) => {
          if (message.ok && message.result) finish(undefined, message.result)
          else finish(new Error(message.message ?? 'Altium 解析失败'))
        },
      )
      worker.once('error', () => finish(new Error('Altium 解析进程失败或超出内存限制')))
      worker.once('exit', () => finish(new Error('Altium 解析进程意外结束')))
    })
  } finally {
    release()
  }
}

export async function renderAltiumPreview(job: AltiumPreviewJob): Promise<ParsedAltiumPreview> {
  return runAltiumWorker<ParsedAltiumPreview>(job, 'normal')
}

export async function indexAltiumPartsInWorker(
  job: Omit<AltiumPartIndexJob, 'mode'>,
): Promise<ParsedAltiumPartIndex> {
  return runAltiumWorker<ParsedAltiumPartIndex>({ ...job, mode: 'index-parts' }, 'low')
}
