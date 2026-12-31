import { create } from 'zustand'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import { importAgentImageFiles, MAX_AGENT_IMAGES } from './image-attachments'

export interface ImageSendIntent {
  owner: symbol
  draft: string
  ids: string[]
}

interface ImportTarget {
  scope: string
  getImages(): AgentImageAttachment[]
  accept(images: AgentImageAttachment[]): void
}

interface ImageImportJob {
  target: ImportTarget
  id: string
  busy: boolean
  error?: string
  controller: AbortController
  tail: Promise<number>
  pending: number
  send?: ImageSendIntent
}

/** Only transient preparation and its outcome. The conversation owns accepted attachments. */
export const useImageImportJobs = create<{ jobs: Record<string, ImageImportJob> }>(() => ({
  jobs: {},
}))

function put(scope: string, job?: ImageImportJob) {
  useImageImportJobs.setState(({ jobs }) => {
    const next = { ...jobs }
    if (job) next[scope] = job
    else delete next[scope]
    return { jobs: next }
  })
}

export function cancelImageImport(scope: string, id?: string): void {
  const job = useImageImportJobs.getState().jobs[scope]
  if (!job || (id && job.id !== id)) return
  put(scope)
  job.controller.abort()
}

/** Leaving a composer cancels its work, but is never an acknowledgement of missing images. */
export function interruptImageImport(scope: string, id: string, leaving = true): void {
  const job = useImageImportJobs.getState().jobs[scope]
  if (!job?.busy || job.id !== id) return
  const error = joinErrors(
    job.error,
    leaving ? '图片处理已中断，请重新添加未完成的图片' : undefined,
  )
  put(
    scope,
    error
      ? {
          ...job,
          busy: false,
          pending: 0,
          send: undefined,
          tail: Promise.resolve(0),
          error,
        }
      : undefined,
  )
  job.controller.abort()
}

// A new remote conversation gets a permanent key while later batches may still
// be decoding. All queued batches share this destination, including the active one.
export function moveImageImport(from: string, target: ImportTarget): void {
  const { jobs } = useImageImportJobs.getState()
  const job = jobs[from]
  if (!job || from === target.scope) return
  const existing = jobs[target.scope]
  if (existing) {
    cancelImageImport(from)
    put(target.scope, {
      ...existing,
      send: undefined,
      error: joinErrors(existing.error, job.error, '会话草稿已变化，请检查并重新添加未完成的图片'),
    })
    return
  }
  Object.assign(job.target, target)
  const next = { ...jobs, [target.scope]: job }
  delete next[from]
  useImageImportJobs.setState({ jobs: next })
}

export function imageImportBlockReason(scope: string): string | null {
  const job = useImageImportJobs.getState().jobs[scope]
  if (job?.busy) return '图片正在处理，请等待完成或取消'
  if (job?.error) return '部分图片未添加，请处理提示后再发送'
  return null
}

export function requestImageSend(scope: string, send: ImageSendIntent): void {
  const job = useImageImportJobs.getState().jobs[scope]
  if (job?.busy && !job.error && !job.send) put(scope, { ...job, send })
}

/** Atomically consume at most once, including when the same session has two views. */
export function takeImageSend(scope: string, owner: symbol): ImageSendIntent | undefined {
  const job = useImageImportJobs.getState().jobs[scope]
  if (job?.send?.owner !== owner) return
  put(scope, job.busy || job.error ? { ...job, send: undefined } : undefined)
  return job.send
}

export type ImageAcquisition = (signal: AbortSignal) => Promise<File>

/** Serialize batches per draft. Each caller receives only its own committed count. */
export function startImageImport(
  scope: string,
  source: File[] | ImageAcquisition,
  getImages: () => AgentImageAttachment[],
  accept: (images: AgentImageAttachment[]) => void,
  importer = importAgentImageFiles,
): Promise<number> {
  const previous = useImageImportJobs.getState().jobs[scope]
  const active = previous?.busy ? previous : undefined
  const pending = active?.pending ?? 0
  const capacity = Math.max(0, MAX_AGENT_IMAGES - pending - getImages().length)
  const batch = Array.isArray(source) ? source.slice(0, capacity) : []
  const overflow =
    (Array.isArray(source) ? source.length : 1) > capacity || pending >= MAX_AGENT_IMAGES
  const error = joinErrors(
    previous?.error,
    overflow ? `每次最多发送 ${MAX_AGENT_IMAGES} 张图片` : undefined,
  )
  if (active && overflow && !batch.length) {
    put(scope, { ...active, error, send: undefined })
    return Promise.resolve(0)
  }
  const id = active?.id ?? crypto.randomUUID()
  const controller = active?.controller ?? new AbortController()
  const { signal } = controller
  const reserved = Math.max(1, batch.length)
  const target = active?.target ?? { scope, getImages, accept }
  const current = () => useImageImportJobs.getState().jobs[target.scope]
  let acquisition: Promise<File> | undefined
  const tail = (active?.tail ?? Promise.resolve(0)).then(async (): Promise<number> => {
    if (signal.aborted) return 0
    const errors: string[] = []
    let added: AgentImageAttachment[] = []
    try {
      if (acquisition) batch.push(await acquisition)
      if (signal.aborted) return 0
      const result = await importer(
        batch,
        Math.max(0, MAX_AGENT_IMAGES - target.getImages().length),
        {
          signal,
        },
      )
      if (signal.aborted || current()?.id !== id) return 0
      const available = Math.max(0, MAX_AGENT_IMAGES - target.getImages().length)
      errors.push(...result.errors)
      const duplicates: AgentImageAttachment[] = []
      const unique = result.attachments.filter((image) => {
        const existing = target
          .getImages()
          .find((i) => i.name === image.name && i.data === image.data)
        if (existing) duplicates.push(existing)
        return !existing
      })
      const ready = unique.slice(0, available)
      errors.push(
        ...unique
          .slice(available)
          .map((image) => `${image.name}：当前附件已满（最多 ${MAX_AGENT_IMAGES} 张），请重新添加`),
      )
      // Local batches can come from different Markdown references or an explicit
      // user import. Attribute shared images to this batch, never the queue head.
      if (scope.startsWith('local:') && target.scope === scope && duplicates.length)
        accept(duplicates)
      if (ready.length) {
        if (scope.startsWith('local:') && target.scope === scope) accept(ready)
        else target.accept(ready)
        const saved = target.getImages()
        added = ready.filter((image) => saved.some((item) => image.id === item.id))
        if (added.length !== ready.length) errors.push('草稿已变化，部分图片未添加')
      }
    } catch (cause) {
      errors.push(cause instanceof Error ? cause.message : '图片处理失败，请重试')
    }
    const job = current()
    if (signal.aborted || job?.id !== id) return 0
    const error = joinErrors(job.error, ...errors)
    const busy = job.tail !== tail
    const send =
      !error && job.send && added.length
        ? { ...job.send, ids: [...job.send.ids, ...added.map((image) => image.id)] }
        : undefined
    put(
      target.scope,
      busy || error || send
        ? { ...job, busy, error, send, pending: job.pending - reserved }
        : undefined,
    )
    return added.length
  })
  put(scope, { id, target, busy: true, error, controller, pending: pending + reserved, tail })
  if (typeof source === 'function' && capacity && !signal.aborted) {
    // Start inside the click gesture. Observe rejection now even if an earlier batch
    // delays the await above, or the user cancels the job before it gets there.
    acquisition = (async () => source(signal))()
    void acquisition.catch(() => undefined)
  }
  return tail
}

function joinErrors(...errors: (string | undefined)[]): string | undefined {
  return (
    [...new Set(errors.flatMap((error) => (error ? error.split('\n') : [])))].join('\n') ||
    undefined
  )
}
