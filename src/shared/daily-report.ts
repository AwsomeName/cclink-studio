import { z } from 'zod'
import { hubRepo } from './project-hub'
import { anyRemoteWorkspaceRefSchema } from './ipc/remote-workspace-ref-schema'
import { absolutePathSchema } from './ipc/input-schema'
import { binding, type DailyUpdate } from './daily-report-update'
export { binding, type Binding, type DailyProgress, type DailyUpdate } from './daily-report-update'

export const dailyRef = z.union([
  z.object({ kind: z.literal('local'), path: absolutePathSchema }).strict(),
  anyRemoteWorkspaceRefSchema,
])
const ref = dailyRef
export type DailyRows = DailyRow[] & { warning?: string }
export const dailyCommand = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  // With ref, match only that open project and prefer the offline hub snapshot.
  z.object({ action: z.literal('match'), repo: hubRepo, ref: ref.optional() }),
  z.object({ action: z.literal('bind'), ref, config: binding }),
  z.object({ action: z.literal('take'), ref, config: binding }),
  z.object({ action: z.enum(['read', 'run', 'preview']), ref }),
])
export type DailyCommand = z.infer<typeof dailyCommand>
export interface DailyRow extends DailyUpdate {
  body?: string
  images?: string[]
  match?: string
}
