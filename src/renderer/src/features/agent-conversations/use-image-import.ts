import { useLayoutEffect, useRef } from 'react'
import type { AgentImageAttachment } from '@shared/ipc/agent'
import {
  cancelImageImport,
  imageImportBlockReason,
  interruptImageImport,
  requestImageSend,
  startImageImport,
  takeImageSend,
  useImageImportJobs,
  type ImageSendIntent,
} from './image-import-jobs'

export interface ImagePreparation {
  scope?: string
  busy: boolean
  blocked?: boolean
  error?: string
  send?: ImageSendIntent
  cancel(): void
}

/** The provider owns the draft. Read it again when each asynchronous batch finishes. */
export interface ImageDraft {
  scope: string
  items: AgentImageAttachment[]
  getImages(): AgentImageAttachment[]
  accept(images: AgentImageAttachment[]): void
  onRemove(id: string): void
  onApprove?(image: AgentImageAttachment): void
  unavailableReason?: string
}

export function useImageImport(draft: ImageDraft | undefined, unavailableReason?: string) {
  const scope = draft?.scope
  const job = useImageImportJobs((state) => (scope ? state.jobs[scope] : undefined))
  const ownedJob = useRef<string | null>(null)
  useLayoutEffect(() => {
    // Keep ownership across a temporary -> permanent key change only for this job.
    if (!scope || useImageImportJobs.getState().jobs[scope]?.id !== ownedJob.current)
      ownedJob.current = null
    return () => {
      if (scope && ownedJob.current) interruptImageImport(scope, ownedJob.current)
    }
  }, [scope, unavailableReason])
  return {
    scope,
    add(files: File[]) {
      if (!draft || unavailableReason || !files.length) return
      void startImageImport(draft.scope, files, draft.getImages, draft.accept)
      ownedJob.current = useImageImportJobs.getState().jobs[draft.scope]?.id ?? null
    },
    busy: Boolean(job?.busy),
    error: job?.error,
    blocked: Boolean(scope && imageImportBlockReason(scope, draft?.items)),
    send: job?.send,
    cancel: () => {
      if (!scope) return
      if (job?.busy) interruptImageImport(scope, job.id, false)
      else if (job) cancelImageImport(scope, job.id)
    },
  }
}

/** Dispatch through the latest provider only after React has committed the prepared draft. */
export function usePreparedImageSend(
  preparation: ImagePreparation,
  images: ImageDraft | undefined,
  draft: () => string,
  canSubmit: boolean,
  submit: () => void | Promise<void>,
) {
  const owner = useRef(Symbol('composer')).current
  const { scope, send } = preparation
  useLayoutEffect(
    () => () => {
      if (scope) takeImageSend(scope, owner)
    },
    [scope, owner],
  )
  useLayoutEffect(() => {
    if (!scope || !images || !send || send.owner !== owner) return
    const matches = (items: AgentImageAttachment[]) =>
      items.length === send.ids.length && send.ids.every((id, index) => items[index].id === id)
    const unchanged = send.draft === draft() && !preparation.error && matches(images.getImages())
    // The job can finish before React commits the provider's new attachment list.
    // Wait only if the live draft still contains exactly the intended images.
    if (unchanged && !matches(images.items)) return
    if (unchanged && canSubmit && preparation.busy) return
    const intent = takeImageSend(scope, owner)
    if (unchanged && canSubmit && intent === send) void submit()
  })
  return () => {
    if (!canSubmit || send) return
    if (scope && images && preparation.busy) {
      requestImageSend(scope, { owner, draft: draft(), ids: images.items.map((image) => image.id) })
    } else if (!scope || !imageImportBlockReason(scope, images?.items)) void submit()
  }
}
