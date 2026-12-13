import { z } from 'zod'
import { planVersion, type PlanVersion } from '../owner/affair'
import { defineIpcInvoke, defineNoArgsIpc } from './contract'
import type { OwnerWorkSnapshot } from '../owner/research-work-core'

// Commands to the Owner runtime in the main process (ADR 0039). The renderer only shows affairs
// and sends these; the main process advances them.
export const OWNER_CONVERSE_MAX_LENGTH = 1500
const id = z.string().uuid()
const one = (args: unknown[]) => z.tuple([id]).parse(args)
const versioned = (args: unknown[]) => z.tuple([id, planVersion.optional()]).parse(args)
const two = (args: unknown[]) => z.tuple([id, z.string().min(1).max(200)]).parse(args)
export const ownerRuntimeIpc = {
  snapshot: defineNoArgsIpc<OwnerWorkSnapshot>('owner-runtime:snapshot'),
  converse: defineIpcInvoke<[string, string, string | null], void>(
    'owner-runtime:converse',
    (args) =>
      z
        .tuple([
          id,
          z.string().min(1).max(OWNER_CONVERSE_MAX_LENGTH),
          z.string().max(200).nullable(),
        ])
        .parse(args),
  ),
  research: defineIpcInvoke<[string, boolean, boolean], void>('owner-runtime:research', (args) =>
    z.tuple([id, z.boolean(), z.boolean()]).parse(args),
  ),
  confirmResearch: defineIpcInvoke<[string, PlanVersion?], void>(
    'owner-runtime:confirm-research',
    versioned,
  ),
  grantSkip: defineIpcInvoke<[string, string], void>('owner-runtime:grant-skip', two),
  declineSkip: defineIpcInvoke<[string, string], void>('owner-runtime:decline-skip', two),
  proposeSources: defineIpcInvoke<[string], void>('owner-runtime:propose-sources', one),
  withdrawProposal: defineIpcInvoke<[string, PlanVersion?], void>(
    'owner-runtime:withdraw-proposal',
    versioned,
  ),
  confirmAmendment: defineIpcInvoke<[string, PlanVersion?], void>(
    'owner-runtime:confirm-amendment',
    versioned,
  ),
  deliverPartial: defineIpcInvoke<[string], void>('owner-runtime:deliver-partial', one),
  continueSameSources: defineIpcInvoke<[string], void>('owner-runtime:continue-same-sources', one),
  withdrawStep: defineIpcInvoke<[string], void>('owner-runtime:withdraw-step', (args) =>
    z.tuple([z.string().min(1).max(200)]).parse(args),
  ),
  dispatchNow: defineIpcInvoke<[string], void>('owner-runtime:dispatch-now', (args) =>
    z.tuple([z.string().min(1).max(200)]).parse(args),
  ),
}

/** Main → renderer: the runtime's snapshot changed. */
export const ownerRuntimeIpcEvents = {
  state: 'owner-runtime:state',
} as const

export function parseOwnerRuntimeState(value: unknown): OwnerWorkSnapshot | null {
  const parsed = z
    .object({
      busy: z.array(z.string().max(64)).max(500),
      queued: z.array(z.string().max(64)).max(500),
      holds: z.array(z.string().max(200)).max(500),
      answering: z.record(
        z.string().max(64),
        z.object({ questionId: z.string().max(200), queued: z.boolean().optional() }),
      ),
    })
    .safeParse(value)
  return parsed.success ? parsed.data : null
}
