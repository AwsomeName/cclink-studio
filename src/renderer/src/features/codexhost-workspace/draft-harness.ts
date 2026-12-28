import { NATIVE_CODEX_OPTION, type CodexHostHarnessOption } from '@shared/codexhost-session'
import type { RemoteWorkspaceRef } from '@shared/workspace-ref'

export function hostDraftSelection(
  ref: RemoteWorkspaceRef,
  choice: { path: string; id: string; model?: string; acknowledgedGeneration?: number } | undefined,
  generation: number,
  available?: CodexHostHarnessOption[] | null,
) {
  const options = available?.length ? available : [NATIVE_CODEX_OPTION]
  const draftChoice = choice?.path === ref.path ? choice : undefined
  const harness =
    draftChoice?.id ??
    options.find((o) => o.id === NATIVE_CODEX_OPTION.id && o.ready)?.id ??
    options.find((o) => o.ready && o.verified)?.id ??
    options[0].id
  const acknowledged = draftChoice?.acknowledgedGeneration === generation
  const option = options.find((o) => o.id === harness)
  return {
    draftChoice,
    harness,
    acknowledged,
    options,
    ready: option?.ready && (option.verified || acknowledged),
  }
}
