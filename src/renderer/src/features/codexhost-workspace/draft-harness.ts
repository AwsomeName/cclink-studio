import { NATIVE_CODEX_OPTION, type CodexHostHarnessOption } from '@shared/codexhost-session'
import type { RuntimeOrders } from '@shared/runtime-order'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { hostRuntimeDefault, type HostProbe } from './host-runtime-default'

/** The one rule for which AI a new session on this host starts with: a manual pick, else its order. */
export function hostDraftSelection(
  ref: RemoteWorkspaceRef,
  choice: { path: string; id: string; model?: string; acknowledgedGeneration?: number } | undefined,
  generation: number,
  available: CodexHostHarnessOption[] | null | undefined,
  { orders, connected, probe }: { orders: RuntimeOrders; connected: boolean; probe: HostProbe },
) {
  const options = available?.length ? available : [NATIVE_CODEX_OPTION]
  const draftChoice = choice?.path === ref.path ? choice : undefined
  const defaults = hostRuntimeDefault(orders, ref.endpointId, options, connected, probe)
  const harness = draftChoice?.id ?? defaults.harness
  const acknowledged = draftChoice?.acknowledgedGeneration === generation
  const option = options.find((o) => o.id === harness)
  return {
    draftChoice,
    harness,
    acknowledged,
    options,
    defaults,
    ready: option?.ready && (option.verified || acknowledged),
  }
}
