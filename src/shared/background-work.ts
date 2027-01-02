import { platformReviewLabel } from './article-publishing/submission'
import { z } from 'zod'
import type { WebAffair } from './web-affairs/web-affair-types'
import type { ScheduledTaskSnapshot } from './scheduled-task/scheduled-task-types'

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((s) => !s.includes('\0'))
const scope = z.object({
  path: z
    .string()
    .min(1)
    .max(4096)
    .refine((s) => !s.includes('\0')),
  workspaceId: id,
  closed: z.boolean(),
})
export const backgroundWorkRequest = z.discriminatedUnion('action', [
  scope
    .pick({ path: true })
    .extend({ action: z.literal('summary') })
    .strict(),
  scope.extend({ action: z.literal('inspect') }).strict(),
  scope.extend({ action: z.literal('check') }).strict(),
  scope.extend({ action: z.literal('archive'), id, updatedAt: id }).strict(),
  scope
    .extend({
      action: z.literal('stop-task'),
      id,
      revision: z.number().int().nonnegative(),
      digest: id,
      enabled: z.boolean(),
      runId: id.nullable(),
      status: id.nullable(),
      clearFailure: z.boolean(),
    })
    .strict(),
])
export type BackgroundWorkRequest = z.infer<typeof backgroundWorkRequest>
export type StopTaskRequest = Extract<BackgroundWorkRequest, { action: 'stop-task' }>
export type WebWork = Pick<
  WebAffair,
  'id' | 'kind' | 'status' | 'title' | 'updatedAt' | 'archivedAt'
> & {
  reviewLabel?: string
  live?: boolean
  started?: boolean
  blocked?: string
  evidence?: string
}
export type BackgroundWorkResult =
  | { success: false; error: string }
  | { success: true; affairs?: WebWork[] }

export function taskNeedsCleanup(task: ScheduledTaskSnapshot) {
  const run = task.latestRun
  return (
    task.activation.enabled ||
    (run && !run.handledAt && ['failed', 'interrupted', 'queued', 'running'].includes(run.status))
  )
}
export function webNeedsCleanup(web: WebWork) {
  return (
    !web.archivedAt &&
    ['active', 'needs-attention', 'waiting-external', 'paused', 'failed'].includes(web.status)
  )
}
export function projectWebWork(affair: WebAffair): WebWork {
  const {
    id,
    title,
    kind,
    status,
    updatedAt,
    archivedAt,
    articlePublishing: pub,
    attempts,
  } = affair
  const live =
    attempts?.some((a) =>
      ['preparing', 'running-ai', 'checking-runtime', 'verifying'].includes(a.status),
    ) ||
    affair.imageResearch?.status === 'searching' ||
    (!!pub && ['preparing', 'running', 'checking-runtime'].includes(pub.execution.status))
  const unknown =
    pub &&
    (pub.publication.status !== 'not-started' ||
      pub.execution.status === 'result-unknown' ||
      pub.sideEffects.some((e) => ['reserved', 'dispatched', 'result-unknown'].includes(e.status)))
  const blocked = unknown
    ? '外部操作结果需核验，请在原事务中处理'
    : live
      ? '正在执行，请先在原事务中停止并确认结果'
      : status === 'needs-attention' ||
          status === 'waiting-external' ||
          pub?.execution.status === 'waiting-human' ||
          attempts?.some((a) => ['waiting-human', 'waiting-external'].includes(a.status))
        ? '请先处理人工确认或外部结果'
        : undefined
  return {
    id,
    title,
    kind,
    status,
    updatedAt,
    archivedAt,
    live,
    reviewLabel: platformReviewLabel(pub),
    blocked,
    started: !!attempts?.length,
    evidence: archivedAt ? affair.events.at(-1)?.summary : undefined,
  }
}
