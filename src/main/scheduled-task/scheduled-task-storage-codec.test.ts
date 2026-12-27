import { it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { ScheduledTaskDefinition } from '../../shared/scheduled-task/scheduled-task-types'
import {
  computeScheduledTaskExecutionDigest as digest,
  scheduledSearchDigest,
} from './scheduled-task-definition-digest'
import {
  parseActivationFile,
  serializeTaskJson,
  toPortableStoredDefinition,
  toStoredDefinition,
  hashContents,
} from './scheduled-task-storage-codec'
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
it('upgrades v1 without inventing confirmation or retaining workspace identity', () => {
  const record = {
    taskId: id,
    workspaceId: 'w',
    workspaceRef,
    enabled: true,
    lastEvaluatedAt: null,
    nextRunAt: 10,
    catchUpPolicy: { mode: 'latest-within-window', windowMinutes: 30 },
  }
  const key = 'w:' + id
  expect(parseActivationFile({ schemaVersion: 1, activations: { [key]: record } })).toEqual({
    migrated: true,
    file: {
      schemaVersion: 2,
      activations: {
        [key]: {
          ...record,
          confirmedTaskRevision: null,
          confirmedExecutionDigest: null,
          suspensionReason: null,
        },
      },
    },
  })
  const v1 = { ...toStoredDefinition(definition), workspaceRef, schemaVersion: 1 as const }
  expect(toPortableStoredDefinition(v1)).toEqual(toStoredDefinition(definition))
})
it('distinguishes execution, search and raw migration digests', () => {
  const stored = toStoredDefinition(definition)
  const bytes = serializeTaskJson(stored)
  expect(bytes).toBe(JSON.stringify(stored, null, 2) + '\n')
  expect(hashContents(bytes)).not.toBe(hashContents(bytes.trim()))
  expect(digest(JSON.parse(bytes))).toBe(digest(JSON.parse(JSON.stringify(stored))))
  for (const edit of [
    { instruction: 'edit' },
    { source: 'local' as const },
    { executionDigest: 'c'.repeat(64) },
  ]) {
    const next = { ...definition, ...edit }
    expect(digest(toStoredDefinition(next))).toBe(digest(stored))
    expect(scheduledSearchDigest(next)).not.toBe(scheduledSearchDigest(definition))
  }
})
