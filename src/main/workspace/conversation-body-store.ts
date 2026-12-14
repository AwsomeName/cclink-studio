import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CONVERSATION_BODY_FILE_VERSION = 1 as const

export type ConversationFileStatus = 'ok' | 'missing' | 'invalid' | 'unavailable'

export interface StoredConversationBodyFile {
  version: typeof CONVERSATION_BODY_FILE_VERSION
  conversationId: string
  projectId: string | null
  conversation: Record<string, unknown>
}

export type ReadConversationBodyResult =
  | {
      status: 'ok'
      source: 'primary' | 'backup'
      conversationId: string
      conversation: Record<string, unknown>
      primaryStatus: ConversationFileStatus
      backupStatus: ConversationFileStatus | null
    }
  | { status: 'missing' }
  | { status: 'ignored' }
  | {
      status: 'failed'
      primaryStatus: Exclude<ConversationFileStatus, 'ok'>
      backupStatus: Exclude<ConversationFileStatus, 'ok'>
      error: unknown
    }

export interface ConversationBodyReadFailure {
  fileName: string
  primaryStatus: Exclude<ConversationFileStatus, 'ok'>
  backupStatus: Exclude<ConversationFileStatus, 'ok'>
  error: unknown
}

export interface ConversationBodyBackupRecovery {
  fileName: string
  conversationId: string
  primaryStatus: Exclude<ConversationFileStatus, 'ok'>
}

export interface ReadAllConversationsResult {
  conversations: Record<string, Record<string, unknown>>
  recoveredFromBackup: ConversationBodyBackupRecovery[]
  failures: ConversationBodyReadFailure[]
  ignoredCount: number
}

export interface ReadConversationOptions {
  allowNullProjectId?: boolean
}

type RawFileReadResult =
  | { status: 'ok'; value: StoredConversationBodyFile }
  | { status: 'missing' }
  | { status: 'invalid'; error: unknown }
  | { status: 'unavailable'; error: unknown }

export function conversationFileHash(conversationId: string): string {
  return createHash('sha256').update(conversationId).digest('hex').slice(0, 32)
}

export function conversationFileName(conversationId: string): string {
  return `${conversationFileHash(conversationId)}.json`
}

export function conversationFilePath(dirPath: string, conversationId: string): string {
  return join(dirPath, conversationFileName(conversationId))
}

export async function readConversationBody(
  dirPath: string,
  conversationId: string,
  expectedProjectId: string | null,
  options?: ReadConversationOptions,
): Promise<ReadConversationBodyResult> {
  const primaryPath = conversationFilePath(dirPath, conversationId)
  return readConversationFilePair(primaryPath, expectedProjectId, conversationId, options)
}

export async function writeConversationBody(
  dirPath: string,
  conversationId: string,
  projectId: string | null,
  conversation: Record<string, unknown>,
): Promise<void> {
  const primaryPath = conversationFilePath(dirPath, conversationId)
  const backupPath = `${primaryPath}.bak`
  const tempPath = `${primaryPath}.${process.pid}.${randomUUID()}.tmp`
  const payload: StoredConversationBodyFile = {
    version: CONVERSATION_BODY_FILE_VERSION,
    conversationId,
    projectId,
    conversation,
  }

  await mkdir(dirPath, { recursive: true })
  await writeFile(tempPath, JSON.stringify(payload), 'utf-8')
  try {
    const current = await readRawConversationFile(primaryPath, conversationId)
    if (
      current.status === 'ok' &&
      (current.value.projectId === projectId || current.value.projectId === null)
    ) {
      await copyFile(primaryPath, backupPath)
    } else if (current.status === 'invalid') {
      // Keep damaged content for manual recovery instead of overwriting it.
      await rename(primaryPath, `${primaryPath}.corrupt-${Date.now()}`)
    } else if (current.status === 'unavailable') {
      throw current.error
    }
    await rename(tempPath, primaryPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

export async function deleteConversationBody(
  dirPath: string,
  conversationId: string,
): Promise<boolean> {
  const primaryPath = conversationFilePath(dirPath, conversationId)
  const hadBackup = await unlinkIfExists(`${primaryPath}.bak`)
  const hadPrimary = await unlinkIfExists(primaryPath)
  return hadBackup || hadPrimary
}

export async function readAllConversations(
  dirPath: string,
  expectedProjectId: string | null,
  options?: ReadConversationOptions,
): Promise<ReadAllConversationsResult> {
  let entries
  try {
    entries = await readdir(dirPath, { withFileTypes: true })
  } catch (error: unknown) {
    if (isMissingError(error)) {
      return { conversations: {}, recoveredFromBackup: [], failures: [], ignoredCount: 0 }
    }
    throw error
  }

  const candidateFiles = new Set<string>()
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.') || entry.name.endsWith('.tmp')) continue
    if (entry.name.endsWith('.json.bak')) {
      candidateFiles.add(entry.name.slice(0, -4))
    } else if (entry.name.endsWith('.json')) {
      candidateFiles.add(entry.name)
    }
  }

  const conversations: Record<string, Record<string, unknown>> = {}
  const recoveredFromBackup: ConversationBodyBackupRecovery[] = []
  const failures: ConversationBodyReadFailure[] = []
  let ignoredCount = 0

  for (const fileName of Array.from(candidateFiles).sort()) {
    const result = await readConversationFilePair(
      join(dirPath, fileName),
      expectedProjectId,
      undefined,
      options,
    )
    if (result.status === 'ok') {
      const canonicalName = conversationFileName(result.conversationId)
      if (Object.hasOwn(conversations, result.conversationId) && fileName !== canonicalName) {
        continue
      }
      conversations[result.conversationId] = result.conversation
      if (result.source === 'backup' && result.primaryStatus !== 'ok') {
        recoveredFromBackup.push({
          fileName,
          conversationId: result.conversationId,
          primaryStatus: result.primaryStatus,
        })
      }
    } else if (result.status === 'ignored') {
      ignoredCount += 1
    } else if (result.status === 'failed') {
      failures.push({
        fileName,
        primaryStatus: result.primaryStatus,
        backupStatus: result.backupStatus,
        error: result.error,
      })
    }
  }

  return { conversations, recoveredFromBackup, failures, ignoredCount }
}

async function readConversationFilePair(
  primaryPath: string,
  expectedProjectId: string | null,
  expectedConversationId?: string,
  options?: ReadConversationOptions,
): Promise<ReadConversationBodyResult> {
  const primary = await readRawConversationFile(primaryPath, expectedConversationId)
  if (primary.status === 'ok') {
    if (!matchesProjectId(primary.value.projectId, expectedProjectId, options)) {
      return { status: 'ignored' }
    }
    return {
      status: 'ok',
      source: 'primary',
      conversationId: primary.value.conversationId,
      conversation: primary.value.conversation,
      primaryStatus: 'ok',
      backupStatus: null,
    }
  }

  const backup = await readRawConversationFile(`${primaryPath}.bak`, expectedConversationId)
  if (backup.status === 'ok') {
    if (!matchesProjectId(backup.value.projectId, expectedProjectId, options)) {
      return { status: 'ignored' }
    }
    return {
      status: 'ok',
      source: 'backup',
      conversationId: backup.value.conversationId,
      conversation: backup.value.conversation,
      primaryStatus: primary.status,
      backupStatus: 'ok',
    }
  }

  if (primary.status === 'missing' && backup.status === 'missing') {
    return { status: 'missing' }
  }

  return {
    status: 'failed',
    primaryStatus: primary.status,
    backupStatus: backup.status,
    error:
      primary.status !== 'missing'
        ? primary.error
        : backup.status !== 'missing'
          ? backup.error
          : undefined,
  }
}

async function readRawConversationFile(
  filePath: string,
  expectedConversationId?: string,
): Promise<RawFileReadResult> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf-8')) as unknown
    if (!isPlainObject(parsed)) {
      return { status: 'invalid', error: new Error('会话文件格式无效') }
    }
    const candidate = parsed as Partial<StoredConversationBodyFile>
    if (
      candidate.version !== CONVERSATION_BODY_FILE_VERSION ||
      typeof candidate.conversationId !== 'string' ||
      candidate.conversationId.length === 0 ||
      (expectedConversationId !== undefined &&
        candidate.conversationId !== expectedConversationId) ||
      (candidate.projectId !== null && typeof candidate.projectId !== 'string') ||
      !isPlainObject(candidate.conversation)
    ) {
      return { status: 'invalid', error: new Error('会话文件字段无效') }
    }
    return {
      status: 'ok',
      value: {
        version: CONVERSATION_BODY_FILE_VERSION,
        conversationId: candidate.conversationId,
        projectId: candidate.projectId,
        conversation: candidate.conversation,
      },
    }
  } catch (error: unknown) {
    if (isMissingError(error)) return { status: 'missing' }
    if (error instanceof SyntaxError) return { status: 'invalid', error }
    return { status: 'unavailable', error }
  }
}

function matchesProjectId(
  actual: string | null,
  expected: string | null,
  options?: ReadConversationOptions,
): boolean {
  if (actual === expected) return true
  // The central store is keyed by path, so an identity that is unknown on either side still matches.
  return Boolean(options?.allowNullProjectId && (actual === null || expected === null))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function isMissingError(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code === 'ENOENT'
  )
}

async function unlinkIfExists(filePath: string): Promise<boolean> {
  try {
    await unlink(filePath)
    return true
  } catch (error: unknown) {
    if (isMissingError(error)) return false
    throw error
  }
}
