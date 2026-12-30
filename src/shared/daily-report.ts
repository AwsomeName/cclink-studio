import { z } from 'zod'
import { hubRepo } from './project-hub'
import type { ProjectRef } from './workspace-ref'
import { anyRemoteWorkspaceRefSchema } from './ipc/remote-workspace-ref-schema'
import { absolutePathSchema } from './ipc/input-schema'
const ref = z.union([
  z.object({ kind: z.literal('local'), path: absolutePathSchema }).strict(),
  anyRemoteWorkspaceRefSchema,
])
export const binding = z
  .object({
    version: z.literal(1),
    repo: hubRepo,
    projectId: z.string().regex(/^[a-z][a-z0-9-]{0,99}$/),
    enabled: z.boolean(),
  })
  .strict()
export type Binding = z.infer<typeof binding>
export const dailyCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  // With ref, match only that open project and prefer the offline hub snapshot.
  z.object({ action: z.literal('match'), repo: hubRepo, ref: ref.optional() }),
  z.object({ action: z.literal('bind'), ref, config: binding }),
  z.object({ action: z.literal('take'), ref, config: binding }),
  z.object({ action: z.enum(['read', 'run', 'preview']), ref }),
])
export type DailyCommand = z.infer<typeof dailyCommand>
export interface DailyRow {
  ref: ProjectRef
  config?: Binding
  owned?: boolean
  sessionId?: string
  notice?: string
  status?: string
  error?: string
  reportedAt?: string
  body?: string
  images?: string[]
  match?: string
}
