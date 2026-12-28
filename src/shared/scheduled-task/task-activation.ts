import { isAffairClock } from './project-affair-clock'
import type { ScheduledTaskActivation, ScheduledTaskDefinition } from './scheduled-task-types'

export function isActivationRunnable(
  activation: ScheduledTaskActivation | undefined,
  definition: ScheduledTaskDefinition,
): boolean {
  if (!activation?.enabled || activation.suspensionReason !== null) return false
  if (isAffairClock(definition.id)) return false
  if (definition.source === 'local') return true
  // Confirmation binds execution semantics only; title edits or no-op saves on another device bump
  // the revision without changing what runs, so they must not revoke this device's confirmation.
  return activation.confirmedExecutionDigest === definition.executionDigest
}
