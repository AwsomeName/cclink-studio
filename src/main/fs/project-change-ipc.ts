import { frontendFile } from '../../shared/ipc/project-frontends'
import { z } from 'zod'
import { projectChangeIpc } from '../../shared/ipc/project-change'
import { bindIpcParser } from '../../shared/ipc/contract'
import { anyRemoteWorkspaceRefSchema } from '../../shared/ipc/remote-workspace-ref-schema'
import { capabilityAction } from '../../shared/ipc/custom-capability-contract'
import { boundedIdentifierSchema } from '../../shared/ipc/bounded-text-schema'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import { digestSchema, changeFile, type ProjectChangeSet } from './project-change-set'
import { studioHomeFile } from '../../shared/studio-home'
import { isPromotionFile } from '../promotion/change-proof'

const scope = z.enum(['promotion', 'home', 'frontend', 'capability'])
const marker = z.uuid()
const plan = z.discriminatedUnion('scope', [
  z.strictObject({
    scope: z.literal('frontend'),
    marker,
    files: z
      .array(
        z.strictObject({
          path: z.literal(frontendFile),
          original: digestSchema.nullable(),
          hash: digestSchema,
        }),
      )
      .length(1),
  }),
  z.strictObject({ scope: z.literal('capability'), action: capabilityAction }),
  z.strictObject({
    scope: z.literal('home'),
    marker,
    files: z
      .array(
        z.strictObject({
          path: z.literal(studioHomeFile),
          original: digestSchema,
          hash: digestSchema,
        }),
      )
      .length(1),
  }),
  z.strictObject({
    scope: z.literal('promotion'),
    marker,
    files: z.array(changeFile.refine(isPromotionFile)).min(1).max(4),
  }),
])
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('prepare'), plan }),
  z.strictObject({
    op: z.literal('migrate'),
    key: z.string().max(32768),
    raw: z.string().max(65536),
  }),
  z.strictObject({ op: z.literal('pending'), scope }),
  z.strictObject({ op: z.enum(['verify', 'end']), scope, marker }),
  z.strictObject({
    op: z.literal('report'),
    scope,
    marker,
    state: z.enum(['sent', 'completed', 'unknown', 'failed']),
    session: boundedIdentifierSchema().optional(),
    turn: boundedIdentifierSchema().optional(),
    failure: z.string().max(2048).optional(),
  }),
])
export const projectChangeIpcContracts = {
  apply: bindIpcParser(projectChangeIpc.apply, (args) =>
    z.tuple([z.strictObject({ workspaceRef: anyRemoteWorkspaceRefSchema, request })]).parse(args),
  ),
}
export function registerProjectChanges(
  guard: TrustedRendererGuard,
  changes: ProjectChangeSet,
  capabilities: import('../custom-capability/custom-capability-service').CustomCapabilityService,
) {
  registerTrustedIpcContract(projectChangeIpcContracts.apply, guard, (_, input) =>
    changes.apply(input, capabilities),
  )
}
