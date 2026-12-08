import { parentPort, workerData } from 'node:worker_threads'
import {
  parseAltiumPartIndex,
  type AltiumPartIndexJob,
} from './altium-part-index-parser'
import { parseAltiumPreview, type AltiumPreviewJob } from './altium-preview-parser'

type AltiumWorkerJob = (AltiumPreviewJob & { mode?: 'preview' }) | AltiumPartIndexJob

try {
  const job = workerData as AltiumWorkerJob
  const result =
    job.mode === 'index-parts' ? parseAltiumPartIndex(job) : parseAltiumPreview(job)
  parentPort?.postMessage({ ok: true, result })
} catch (error) {
  parentPort?.postMessage({
    ok: false,
    message: error instanceof Error ? error.message.slice(0, 800) : 'Altium 解析失败',
  })
} finally {
  parentPort?.close()
}
