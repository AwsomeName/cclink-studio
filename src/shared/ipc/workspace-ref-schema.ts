import { z } from 'zod'
import type { WorkspaceRef } from '../workspace-ref'
import { absolutePathSchema } from './input-schema'

import { anyRemoteWorkspaceRefSchema } from './remote-workspace-ref-schema'
export * from './remote-workspace-ref-schema'

export const workspaceRefSchema: z.ZodType<WorkspaceRef> = z.union([
  z.object({ kind: z.literal('global') }).strict(),
  z.object({ kind: z.literal('local'), path: absolutePathSchema }).strict(),
  anyRemoteWorkspaceRefSchema,
])
