import { z } from 'zod'
import { defineIpcCall } from './contract'

const account = z.string().regex(/^[a-f0-9]{32}$/)
const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u)
const name = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/)
const id = z.string().uuid()
const sha = z.string().regex(/^[a-f0-9]{40}$/)
export const repositorySchema = z.string().regex(/^[a-zA-Z0-9-]{1,39}\/[\w-][.\w-]{0,99}$/)
export const resourceSchema = z.strictObject({
  account,
  kind: z.enum(['Worker', 'Pages', 'D1']),
  key: name,
  name: label,
})
export const pipelineSchema = z.strictObject({
  repository: repositorySchema,
  workflow: z.string().regex(/^[\w-]{1,160}\.ya?ml$/),
  health: z
    .string()
    .max(256)
    .regex(/^https:\/\/[a-z0-9.-]+\/[\w./-]*$/),
})
const draft = resourceSchema.extend({
  alias: label,
  environment: z.enum(['staging', 'production']),
  pipeline: pipelineSchema.optional(),
})
export const bindingSchema = draft.extend({ id })
const readCheck = z.enum(['readable', 'denied', 'unknown'])
export const cloudChecks = z.strictObject({
  account,
  checkedAt: z.number().int().positive(),
  AISearch: readCheck,
  Worker: readCheck,
  Pages: readCheck,
  D1: readCheck,
  accessOrg: readCheck,
  accessApps: readCheck,
})
export type CloudChecks = z.infer<typeof cloudChecks>
export const cloudSettingsInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({
    action: z.literal('save'),
    account,
    alias: label,
    token: z
      .string()
      .trim()
      .regex(/^[\w.-]{8,512}$/)
      .optional(),
    verify: z.boolean(),
  }),
  z.strictObject({ action: z.literal('disconnect'), account }),
  z.strictObject({ action: z.literal('openTokenPage') }),
])
export const cloudWorkspaceInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('discover'), account }),
  z.strictObject({ action: z.literal('pipeline'), target: draft }),
  z.strictObject({ action: z.literal('bind'), target: draft }),
  z.strictObject({ action: z.literal('review'), id, rollback: id.optional() }),
  z.strictObject({
    action: z.literal('proposal'),
    conversation: z.string().min(1).max(256),
    run: z.string().min(1).max(256),
  }),
  z.strictObject({ action: z.literal('cancel'), ticket: id }),
  ...(['status', 'unbind', 'usage', 'logs', 'versions'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), id }),
  ),
  z.strictObject({ action: z.literal('deploy'), ticket: id }),
])
export const deploymentSchema = z.strictObject({
  operation: id,
  rollback: id.optional(),
  sha,
  started: z.number(),
  run: z.number().int().positive().optional(),
  phase: z.enum([
    'unknown',
    'queued',
    'waiting',
    'running',
    'failed',
    'checking',
    'verified',
    'superseded',
    'abnormal',
  ]),
  result: z.string().max(80).optional(),
  version: name.optional(),
})
export type Deployment = z.infer<typeof deploymentSchema>
export function pending(op?: Deployment) {
  return op && !['failed', 'verified', 'superseded', 'abnormal'].includes(op.phase)
}
export type CloudResource = z.infer<typeof resourceSchema>
export type CloudBinding = z.infer<typeof bindingSchema>
export type CloudDraft = z.infer<typeof draft>
export type Pipeline = z.infer<typeof pipelineSchema>
export type CloudSettingsInput = z.infer<typeof cloudSettingsInput>
export type CloudWorkspaceInput = z.infer<typeof cloudWorkspaceInput>
export type CloudAccount = {
  account: string
  alias: string
  projects: number
  verified?: string
  configured: boolean
  access: string[]
}
export const observationSchema = z.strictObject({
  checked: z.number(),
  pagesEnvironment: z.enum(['preview', 'production']).optional(),
  summary: z.string().max(256),
  version: z.string().max(256).optional(),
  traffic: z.number().optional(),
  updated: z.string().max(64).optional(),
  bytes: z.number().optional(),
})
export type Observation = z.infer<typeof observationSchema>
export type CloudItem = CloudBinding & {
  platform?: import('../backend-hosting').BackendPlatform
  last?: Observation
  history: Deployment[]
}
export type CloudLog = { at: number; level: 'INFO' | 'WARN' | 'ERROR'; text: string }
export type CloudMetrics = {
  source: string
  checked: number
  logs?: CloudLog[]
  series?: { time: string; values: number[] }[]
  labels?: string[]
}
export type HistoricalVersion = { version: string; at: string }
export type Review = {
  rollback?: string
  proposedBy?: string
  proposedRun?: string
  ticket: string
  sha: string
  version: string
  binding: CloudBinding
}
export type CloudSnapshot = {
  checks?: CloudChecks
  accounts: CloudAccount[]
  items: CloudItem[]
  resources?: CloudResource[]
  warnings?: string[]
  pipeline?: Pipeline
  review?: Review
  metrics?: CloudMetrics
  versions?: HistoricalVersion[]
}
export type CloudResult =
  | { ok: true; value: CloudSnapshot }
  | { ok: false; code: string; error: string; checks?: CloudChecks }
export const cloudServicesIpc = {
  settings: defineIpcCall<[CloudSettingsInput], CloudResult>('cloud-services:settings'),
  workspace: defineIpcCall<[string, CloudWorkspaceInput], CloudResult>(
    'cloud-services:workspace',
    'local-root',
  ),
}
export const cloudServicesIpcEvents = { changed: 'cloud-services:changed' } as const
export interface CloudServicesApi {
  onChanged(callback: (root: string) => void): () => void
  settings(input: CloudSettingsInput): Promise<CloudResult>
  workspace(root: string, input: CloudWorkspaceInput): Promise<CloudResult>
}
