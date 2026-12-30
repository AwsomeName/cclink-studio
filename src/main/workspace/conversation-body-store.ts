import {
  projectBody,
  writeProjectedBody,
  readConversationJson,
  ConversationText,
  bodyChars,
} from './conversation-json-file'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import {
  appendFile,
  open,
  truncate,
  copyFile,
  mkdir,
  readdir,
  stat,
  rename,
  rm,
  unlink,
  writeFile,
} from 'node:fs/promises'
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
  deferText?: boolean
  allowNullProjectId?: boolean
  reuse?: {
    known: Map<string, string>
    versions: [string, string][]
    reused: string[]
  }
}

type RawFileReadResult =
  | { status: 'ok'; value: StoredConversationBodyFile; bytes?: Buffer }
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

// The merge already validated the primary envelope and all its string ranges.
// Bind the proof to that exact read, never to an incoming IPC object or a backup.
const validatedPrimaries = new WeakMap<object, { id: string; version: string }>()

export async function readConversationBody(
  dirPath: string,
  conversationId: string,
  expectedProjectId: string | null,
  options?: ReadConversationOptions,
): Promise<ReadConversationBodyResult> {
  const primaryPath = conversationFilePath(dirPath, conversationId)
  // A legacy read without a project can accept a bound primary that is
  // ineligible for backup. Keep the full write-time check in that case.
  const version =
    options?.deferText &&
    !(expectedProjectId === null && options.allowNullProjectId) &&
    (await fileVersion(primaryPath, expectedProjectId))
  const result = await readConversationFilePair(
    primaryPath,
    expectedProjectId,
    conversationId,
    options,
  )
  if (
    version &&
    result.status === 'ok' &&
    result.source === 'primary' &&
    version === (await fileVersion(primaryPath, expectedProjectId))
  ) {
    validatedPrimaries.set(result.conversation, { id: conversationId, version })
  }
  return result
}

export async function writeConversationBody(
  dirPath: string,
  conversationId: string,
  projectId: string | null,
  conversation: Record<string, unknown>,
  previous?: Record<string, unknown>,
): Promise<void> {
  const primaryPath = conversationFilePath(dirPath, conversationId)
  const backupPath = `${primaryPath}.bak`
  const tempPath = `${primaryPath}.${process.pid}.${randomUUID()}.tmp`
  const payload: StoredConversationBodyFile = {
    version: CONVERSATION_BODY_FILE_VERSION,
    conversationId,
    projectId,
    // Keep older messages ahead of frequently changing metadata. This changes
    // only JSON field order, so older installations still read the same file.
    conversation: { messages: conversation.messages, ...conversation },
  }

  await mkdir(dirPath, { recursive: true })
  const projection = projectBody(payload)
  const stream =
    projection.fields.some((field) => field instanceof ConversationText) ||
    projection.fields.reduce(
      (size, field) => size + (typeof field === 'string' ? field.length : 0),
      0,
    ) >
      1024 * 1024
  const serialized = stream
    ? ''
    : projection.fields.length
      ? JSON.stringify(payload)
      : projection.skeleton
  try {
    // On copy-on-write volumes keep unchanged history blocks in the private
    // clone. Compare bytes of the actual clone, never offsets from a stale read.
    // Darwin libuv rejects FICLONE_FORCE. Request best-effort cloning there;
    // a normal copy still provides an isolated staging file on other volumes.
    const cloned =
      !stream &&
      serialized.length >= 512 * 1024 &&
      (await copyFile(
        primaryPath,
        tempPath,
        (process.platform === 'darwin'
          ? constants.COPYFILE_FICLONE
          : constants.COPYFILE_FICLONE_FORCE) | constants.COPYFILE_EXCL,
      ).then(
        () => true,
        () => false,
      ))
    // Streaming saves need no clone bytes. Recheck path, project, inode, size,
    // mtime and ctime before reusing the merge's backup eligibility decision.
    const proof = stream && previous ? validatedPrimaries.get(previous) : undefined
    const verified =
      proof?.id === conversationId && proof.version === (await fileVersion(primaryPath, projectId))
    const current = verified
      ? undefined
      : await readRawConversationFile(cloned ? tempPath : primaryPath, conversationId, cloned, true)
    if (stream) {
      await writeProjectedBody(tempPath, projection, verified ? primaryPath : undefined)
      if (verified && proof.version !== (await fileVersion(primaryPath, projectId)))
        throw Error('会话文件已变化，请重新读取')
    } else if (cloned && current?.status === 'ok' && current.bytes) {
      const next = Buffer.from(serialized)
      const block = 64 * 1024
      let offset = 0
      const common = Math.min(current.bytes.length, next.length)
      while (
        offset + block <= common &&
        current.bytes.subarray(offset, offset + block).equals(next.subarray(offset, offset + block))
      )
        offset += block
      await truncate(tempPath, offset)
      await appendFile(tempPath, next.subarray(offset))
    } else {
      await writeFile(tempPath, serialized, 'utf-8')
    }
    if (
      verified ||
      (current?.status === 'ok' &&
        (current.value.projectId === projectId || current.value.projectId === null))
    ) {
      await replaceBackup(primaryPath, backupPath)
    } else if (current?.status === 'invalid') {
      // Keep damaged content for manual recovery instead of overwriting it.
      await rename(primaryPath, `${primaryPath}.corrupt-${Date.now()}`)
    } else if (current?.status === 'unavailable') {
      throw current.error
    }
    await rename(tempPath, primaryPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {})
    throw error
  }
}

/** Clone where the volume supports it, and never leave a partly copied backup. */
async function replaceBackup(primaryPath: string, backupPath: string): Promise<void> {
  const staged = `${backupPath}.${process.pid}.${randomUUID()}.tmp`
  try {
    await copyFile(primaryPath, staged, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    await rename(staged, backupPath)
  } catch (error) {
    await rm(staged, { force: true }).catch(() => {})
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

// This is a freshness hint, never a file selector. Only compare regular files
// discovered by readdir inside the already resolved project and owner directory.
async function fileVersion(path: string, projectId: string | null): Promise<string | undefined> {
  const info = await stat(path, { bigint: true }).catch(() => null)
  if (!info?.isFile()) return
  return createHash('sha256')
    .update(
      JSON.stringify([
        path,
        projectId,
        String(info.dev),
        String(info.ino),
        String(info.size),
        String(info.mtimeNs),
        String(info.ctimeNs),
      ]),
    )
    .digest('hex')
}

export const conversationBodyVersion = (dir: string, id: string, projectId: string | null) =>
  fileVersion(conversationFilePath(dir, id), projectId)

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

  const reuse = options?.reuse
  const knownFiles = new Map(
    Array.from(reuse?.known.keys() ?? [], (id) => [conversationFileName(id), id]),
  )
  const readCandidate = async (fileName: string) => {
    const path = join(dirPath, fileName)
    const version = reuse && (await fileVersion(path, expectedProjectId))
    const knownId = knownFiles.get(fileName)
    if (reuse && knownId && version && reuse.known.get(knownId) === version)
      return { fileName, version, knownId }
    const result = await readConversationFilePair(path, expectedProjectId, undefined, options)
    const stable =
      version &&
      result.status === 'ok' &&
      result.source === 'primary' &&
      version === (await fileVersion(path, expectedProjectId))
    return { fileName, result, version: stable ? version : undefined }
  }
  // Only parallelize deferred switch reads. Commit results in filename order:
  // a canonical file must still win over a duplicate regardless of I/O timing.
  const names = Array.from(candidateFiles).sort()
  const width = options?.deferText && reuse ? 4 : 1
  for (let i = 0; i < names.length; i += width) {
    const batch = await Promise.all(names.slice(i, i + width).map(readCandidate))
    for (const { fileName, version, knownId, result } of batch) {
      if (!result) {
        // Preserve index order and active selection. The renderer fills in these
        // entries from the retained immutable references before hydration.
        conversations[knownId] = { id: knownId }
        reuse!.reused.push(knownId)
        reuse!.versions.push([knownId, version])
        continue
      }
      if (result.status === 'ok') {
        const canonicalName = conversationFileName(result.conversationId)
        if (Object.hasOwn(conversations, result.conversationId) && fileName !== canonicalName) {
          continue
        }
        conversations[result.conversationId] = result.conversation
        if (reuse && version && canonicalName === fileName) {
          reuse.versions.push([result.conversationId, version])
        }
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
  }

  return { conversations, recoveredFromBackup, failures, ignoredCount }
}

async function readConversationFilePair(
  primaryPath: string,
  expectedProjectId: string | null,
  expectedConversationId?: string,
  options?: ReadConversationOptions,
): Promise<ReadConversationBodyResult> {
  const primary = await readRawConversationFile(
    primaryPath,
    expectedConversationId,
    false,
    options?.deferText,
  )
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

  const backup = await readRawConversationFile(
    `${primaryPath}.bak`,
    expectedConversationId,
    false,
    options?.deferText,
  )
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

// Retain only a character count for the freshly parsed body. No history is
// retained here, and diagnostics can avoid stringifying large files again.
const bodyLengths = new WeakMap<object, number>()

export function assembledCharacterCount(section: {
  conversations: Record<string, unknown>
}): number {
  let extra = 0
  const entries = Object.entries(section.conversations).map(([id, body]) => {
    const length = body && typeof body === 'object' ? bodyLengths.get(body) : undefined
    if (length === undefined) return [id, body]
    extra += length - 4 // null in the envelope
    return [id, null]
  })
  return bodyChars({ ...section, conversations: Object.fromEntries(entries) }) + extra
}

async function readRawConversationFile(
  filePath: string,
  expectedConversationId?: string,
  keepBytes = false,
  deferText = false,
): Promise<RawFileReadResult> {
  try {
    const handle = await open(filePath, 'r')
    let buffer: Buffer | undefined
    let raw: string | undefined
    let parsed: unknown
    try {
      if ((await handle.stat()).size > 8 * 1024 * 1024) {
        parsed = await readConversationJson(handle, filePath, deferText)
      } else {
        buffer = await handle.readFile()
        raw = buffer.toString('utf-8')
        parsed = JSON.parse(raw)
      }
    } finally {
      await handle.close()
    }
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
    const prefix =
      JSON.stringify({
        version: candidate.version,
        conversationId: candidate.conversationId,
        projectId: candidate.projectId,
      }).slice(0, -1) + ',"conversation":'
    if (raw && raw.startsWith(prefix) && raw.endsWith('}}'))
      bodyLengths.set(candidate.conversation, raw.length - prefix.length - 1)
    return {
      status: 'ok',
      bytes: keepBytes ? buffer : undefined,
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
