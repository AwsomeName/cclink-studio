import { z } from 'zod'
import { defineIpcCall } from './contract'
import {
  backendDraft,
  revision,
  fingerprint,
  type BackendItem,
  type BackendDetection,
  type BackendLine,
} from '../local-backends'
const id = z.string().uuid()
const actions = [
  z.strictObject({ action: z.literal('list') }),
  z.strictObject({ action: z.literal('detect') }),
  ...(['status', 'stop', 'remove'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), id }),
  ),
  ...(['start', 'restart'] as const).map((action) =>
    z.strictObject({ action: z.literal(action), id, acceptFingerprint: fingerprint.optional() }),
  ),
  z.strictObject({
    action: z.literal('logs'),
    id,
    stream: z.enum(['out', 'err', 'all']).optional(),
    query: z.string().max(200).optional(),
    lines: z.number().int().min(1).max(500).optional(),
    runId: id.optional(),
  }),
] as const
const configure = z.strictObject({
  action: z.literal('configure'),
  draft: backendDraft,
  id: id.optional(),
  revision: revision.optional(),
})
export const localToolInput = z.discriminatedUnion('action', [...actions, configure])
export const localWorkspaceInput = z.discriminatedUnion('action', [
  ...actions,
  configure.extend({ preview: z.boolean().optional(), acceptFingerprint: fingerprint.optional() }),
  z.strictObject({ action: z.literal('open'), id }),
])
export type LocalInput = z.infer<typeof localWorkspaceInput>
export type LocalSnapshot = {
  items: BackendItem[]
  drafts?: BackendDetection[]
  notice?: string
  url?: string
  logs?: BackendLine[]
  runs?: { id: string; at: number }[]
  preview?: { command: string; fingerprint: string }
}
export type LocalResult =
  | { ok: true; value: LocalSnapshot }
  | { ok: false; code: string; error: string; command?: string; fingerprint?: string }
export const localChange = z.strictObject({
  root: z.string().min(1).max(4096),
  notice: z.string().max(1024).optional(),
})
export type LocalChange = z.infer<typeof localChange>
export const localBackendsIpc = {
  workspace: defineIpcCall<[string, LocalInput], LocalResult>(
    'local-backends:workspace',
    'local-root',
  ),
}
export const localBackendsIpcEvents = { changed: 'local-backends:changed' } as const
export interface LocalBackendsApi {
  workspace(root: string, input: LocalInput): Promise<LocalResult>
  onChanged(callback: (change: LocalChange) => void): () => void
}
