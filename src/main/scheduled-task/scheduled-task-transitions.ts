import { isActivationRunnable } from '../../shared/scheduled-task/task-activation'
import type {
  ScheduledTaskActivation,
  ScheduledTaskDefinition,
} from '../../shared/scheduled-task/scheduled-task-types'
import { computeScheduledTaskExecutionDigest } from './scheduled-task-definition-digest'
import { inlineInstructionEquivalents } from '../../shared/scheduled-task/task-instruction-file'

/** A device confirmation follows an inline-to-file move only for equivalent instructions. */
export function canAdoptInlineConfirmation(
  activation: ScheduledTaskActivation,
  definition: ScheduledTaskDefinition,
): boolean {
  return (
    definition.source === 'shared' &&
    !!definition.instructionFile &&
    !definition.instructionProblem &&
    activation.taskId === definition.id &&
    activation.workspaceRef.path === definition.workspaceRef.path &&
    activation.enabled &&
    activation.suspensionReason === null &&
    activation.confirmedExecutionDigest !== definition.executionDigest &&
    inlineInstructionEquivalents(definition).some(
      (instruction) =>
        computeScheduledTaskExecutionDigest({ ...definition, instruction }) ===
        activation.confirmedExecutionDigest,
    )
  )
}
export function occurrenceEligibility(
  activation: ScheduledTaskActivation,
  definition: ScheduledTaskDefinition,
  conflict: boolean,
) {
  if (!isActivationRunnable(activation, definition)) return 'definition-changed'
  return conflict ? 'definition-conflict' : 'runnable'
}
