import { createHash } from 'node:crypto'
import {
  parseStoredScheduledTaskDefinition,
  parseScheduledTaskId,
  parseWorkspacePath,
} from '../../shared/scheduled-task/scheduled-task-schema'
import type {
  ScheduledTaskActivation,
  ScheduledTaskDefinition,
  ScheduledTaskDefinitionSource,
  ScheduledTaskErrorCode,
  StoredScheduledTaskDefinitionV2,
} from '../../shared/scheduled-task/scheduled-task-types'
import { taskInstructionPointer } from '../../shared/scheduled-task/task-instruction-file'

export interface ActivationFile {
  schemaVersion: 2
  activations: Record<string, ScheduledTaskActivation>
}

export interface DefinitionMigrationJournal {
  schemaVersion: 1
  operationId: string
  workspaceId: string
  taskId: string
  from: ScheduledTaskDefinitionSource
  to: ScheduledTaskDefinitionSource
  sourceRelativePath: string
  sourceBackupRelativePath: string
  targetRelativePath: string
  sourceRevision: number
  sourceFileSha256: string
  targetRevision: number
  targetFileSha256: string
  phase: 'prepared' | 'target-written' | 'source-removed'
  createdAt: number
}

export class ScheduledTaskServiceError extends Error {
  constructor(
    readonly code: ScheduledTaskErrorCode,
    message: string,
    readonly recovery?: string,
  ) {
    super(message)
    this.name = 'ScheduledTaskServiceError'
  }
}

export function definitionRelativePath(
  source: ScheduledTaskDefinitionSource,
  fileName: string,
): string {
  return source === 'local'
    ? `.cclink-studio/scheduled-tasks/${fileName}`
    : `.cclink-studio/shared/scheduled-tasks/${fileName}`
}

export function activationKey(workspaceId: string, taskId: string): string {
  return `${workspaceId}:${taskId}`
}

export function parseActivationFile(value: unknown): { file: ActivationFile; migrated: boolean } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('本机启用状态不是对象')
  }
  const input = value as { schemaVersion?: unknown; activations?: unknown }
  assertExactKeys(input as Record<string, unknown>, ['schemaVersion', 'activations'])
  if (
    (input.schemaVersion !== 1 && input.schemaVersion !== 2) ||
    !input.activations ||
    typeof input.activations !== 'object' ||
    Array.isArray(input.activations)
  ) {
    throw new Error('本机启用状态版本无效')
  }
  const migrated = input.schemaVersion === 1
  const activations: Record<string, ScheduledTaskActivation> = {}
  for (const [key, raw] of Object.entries(input.activations as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('本机启用记录无效')
    }
    const rawActivation = raw as Record<string, unknown>
    assertExactKeys(rawActivation, [
      'taskId',
      'workspaceId',
      'workspaceRef',
      'enabled',
      ...(migrated
        ? []
        : [
            'confirmedTaskRevision',
            'confirmedExecutionDigest',
            'suspensionReason',
            'webSearchDigest',
          ]),
      'catchUpPolicy',
      'lastEvaluatedAt',
      'nextRunAt',
    ])
    const activation = {
      ...rawActivation,
      confirmedTaskRevision: migrated ? null : rawActivation.confirmedTaskRevision,
      confirmedExecutionDigest: migrated ? null : rawActivation.confirmedExecutionDigest,
      suspensionReason: migrated ? null : rawActivation.suspensionReason,
    } as unknown as ScheduledTaskActivation
    const workspaceRef = activation.workspaceRef as unknown as Record<string, unknown>
    const catchUpPolicy = activation.catchUpPolicy as unknown as Record<string, unknown>
    assertExactKeys(workspaceRef, ['kind', 'path'])
    assertExactKeys(catchUpPolicy, ['mode', 'windowMinutes'])
    if (
      typeof activation.workspaceId !== 'string' ||
      activation.workspaceRef?.kind !== 'local' ||
      typeof activation.workspaceRef.path !== 'string' ||
      typeof activation.enabled !== 'boolean' ||
      (activation.webSearchDigest !== undefined &&
        (typeof activation.webSearchDigest !== 'string' ||
          !/^[0-9a-f]{64}$/.test(activation.webSearchDigest))) ||
      (activation.confirmedTaskRevision !== null &&
        (typeof activation.confirmedTaskRevision !== 'number' ||
          !Number.isSafeInteger(activation.confirmedTaskRevision))) ||
      (activation.confirmedExecutionDigest !== null &&
        (typeof activation.confirmedExecutionDigest !== 'string' ||
          !/^[0-9a-f]{64}$/i.test(activation.confirmedExecutionDigest))) ||
      (activation.suspensionReason !== null &&
        activation.suspensionReason !== 'definition-changed' &&
        activation.suspensionReason !== 'definition-removed' &&
        activation.suspensionReason !== 'definition-conflict' &&
        activation.suspensionReason !== 'migration-conflict') ||
      activation.catchUpPolicy?.mode !== 'latest-within-window' ||
      activation.catchUpPolicy.windowMinutes !== 30 ||
      (activation.lastEvaluatedAt !== null &&
        (typeof activation.lastEvaluatedAt !== 'number' ||
          !Number.isSafeInteger(activation.lastEvaluatedAt))) ||
      (activation.nextRunAt !== null &&
        (typeof activation.nextRunAt !== 'number' || !Number.isSafeInteger(activation.nextRunAt)))
    ) {
      throw new Error('本机启用记录无效')
    }
    parseScheduledTaskId(activation.taskId)
    parseWorkspacePath(activation.workspaceRef.path)
    if (key !== activationKey(activation.workspaceId, activation.taskId)) {
      throw new Error('本机启用记录键无效')
    }
    activations[key] = activation
  }
  return { file: { schemaVersion: 2, activations }, migrated }
}

export function shortId(id: string): string {
  return id.slice(0, 8)
}

export function toStoredDefinition(
  definition: ScheduledTaskDefinition,
): StoredScheduledTaskDefinitionV2 {
  return {
    schemaVersion: 2,
    id: definition.id,
    revision: definition.revision,
    title: definition.title,
    instruction: definition.instructionFile
      ? taskInstructionPointer(definition.instructionFile)
      : definition.instruction,
    schedule: definition.schedule,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
    createdAt: definition.createdAt,
    updatedAt: definition.updatedAt,
  }
}

/** Self-contained form for moving a task to another project: the text travels inside it. */
export function toBundledDefinition(
  definition: ScheduledTaskDefinition,
): StoredScheduledTaskDefinitionV2 {
  return { ...toStoredDefinition(definition), instruction: definition.instruction }
}

export const normalizeInstruction = (text: string): string =>
  text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .trim()

export function toPortableStoredDefinition(
  definition: ReturnType<typeof parseStoredScheduledTaskDefinition>,
): StoredScheduledTaskDefinitionV2 {
  return {
    schemaVersion: 2,
    id: definition.id,
    revision: definition.revision,
    title: definition.title,
    instruction: definition.instruction,
    schedule: definition.schedule,
    resources: definition.resources,
    outputPolicy: definition.outputPolicy,
    createdAt: definition.createdAt,
    updatedAt: definition.updatedAt,
  }
}

export function hashContents(contents: string): string {
  return createHash('sha256').update(contents, 'utf8').digest('hex')
}

export function parseDefinitionMigrationJournal(value: unknown): DefinitionMigrationJournal {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('任务转换日志不是对象')
  }
  const journal = value as DefinitionMigrationJournal
  assertExactKeys(journal as unknown as Record<string, unknown>, [
    'schemaVersion',
    'operationId',
    'workspaceId',
    'taskId',
    'from',
    'to',
    'sourceRelativePath',
    'sourceBackupRelativePath',
    'targetRelativePath',
    'sourceRevision',
    'sourceFileSha256',
    'targetRevision',
    'targetFileSha256',
    'phase',
    'createdAt',
  ])
  parseScheduledTaskId(journal.taskId)
  const expectedSource = definitionRelativePath(journal.from, `${journal.taskId}.json`)
  const expectedTarget = definitionRelativePath(journal.to, `${journal.taskId}.json`)
  const expectedBackup = `.cclink-studio/scheduled-task-migrations/${journal.taskId}.source.bak`
  if (
    journal.schemaVersion !== 1 ||
    typeof journal.operationId !== 'string' ||
    typeof journal.workspaceId !== 'string' ||
    (journal.from !== 'local' && journal.from !== 'shared') ||
    (journal.to !== 'local' && journal.to !== 'shared') ||
    journal.from === journal.to ||
    journal.sourceRelativePath !== expectedSource ||
    journal.targetRelativePath !== expectedTarget ||
    journal.sourceBackupRelativePath !== expectedBackup ||
    typeof journal.sourceFileSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(journal.sourceFileSha256) ||
    typeof journal.targetFileSha256 !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(journal.targetFileSha256) ||
    !Number.isSafeInteger(journal.sourceRevision) ||
    !Number.isSafeInteger(journal.targetRevision) ||
    !Number.isSafeInteger(journal.createdAt) ||
    (journal.phase !== 'prepared' &&
      journal.phase !== 'target-written' &&
      journal.phase !== 'source-removed')
  ) {
    throw new Error('任务转换日志字段无效')
  }
  return journal
}

function assertExactKeys(value: Record<string, unknown>, keys: string[]): void {
  const allowed = new Set(keys)
  if (Object.keys(value).some((key) => !allowed.has(key))) {
    throw new Error('持久化记录包含未知字段')
  }
}

export function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

export function serializeTaskJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n'
}
