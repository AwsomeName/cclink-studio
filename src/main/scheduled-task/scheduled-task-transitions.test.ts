import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import type {
  ScheduledTaskActivation,
  ScheduledTaskDefinition,
} from '../../shared/scheduled-task/scheduled-task-types'
import { computeScheduledTaskExecutionDigest as digest } from './scheduled-task-definition-digest'
import { canAdoptInlineConfirmation, occurrenceEligibility } from './scheduled-task-transitions'
const id = randomUUID()
const workspaceRef = { kind: 'local' as const, path: '/workspace' }
const definition: ScheduledTaskDefinition = {
  schemaVersion: 2,
  workspaceRef,
  source: 'shared',
  executionDigest: 'b'.repeat(64),
  id,
  revision: 1,
  title: 'test',
  instruction: 'text',
  instructionFile: '定时任务/test.md',
  schedule: { kind: 'daily', time: '09:00', timezone: 'UTC' },
  resources: [{ kind: 'workspace' }],
  outputPolicy: { directory: 'docs', fileNameTemplate: 'out.md', mode: 'create-only' },
  createdAt: 1,
  updatedAt: 1,
}
const activation: ScheduledTaskActivation = {
  taskId: id,
  workspaceId: 'w',
  workspaceRef,
  enabled: true,
  suspensionReason: null,
  lastEvaluatedAt: null,
  nextRunAt: 10,
  confirmedTaskRevision: 1,
  confirmedExecutionDigest: digest(definition),
  catchUpPolicy: { mode: 'latest-within-window', windowMinutes: 30 },
}
it('requires an exact enabled inline equivalent at the same path', () => {
  expect(canAdoptInlineConfirmation(activation, definition)).toBe(true)
  for (const change of [
    { instruction: 'changed' },
    { instructionProblem: 'missing' },
    { instructionFile: undefined },
    { workspaceRef: { ...workspaceRef, path: '/other' } },
    { source: 'local' as const },
    { id: randomUUID() },
  ]) {
    expect(canAdoptInlineConfirmation(activation, { ...definition, ...change })).toBe(false)
  }
  expect(canAdoptInlineConfirmation({ ...activation, enabled: false }, definition)).toBe(false)
  expect(
    canAdoptInlineConfirmation(
      { ...activation, suspensionReason: 'definition-changed' },
      definition,
    ),
  ).toBe(false)
})
it('checks confirmation before occurrence conflicts', () => {
  expect(occurrenceEligibility(activation, definition, true)).toBe('definition-changed')
  const confirmed = { ...activation, confirmedExecutionDigest: definition.executionDigest }
  expect(occurrenceEligibility(confirmed, definition, true)).toBe('definition-conflict')
  expect(occurrenceEligibility(confirmed, definition, false)).toBe('runnable')
})
