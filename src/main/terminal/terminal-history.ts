import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { TerminalHistory, TerminalSessionSummary } from '../../shared/ipc/terminal'
import {
  isTerminalFinalStatus,
  sameTerminalRuntime,
  type TerminalRuntimeRef,
} from '../../shared/terminal'
import { workspaceRefKey } from '../../shared/workspace-ref'
import { MAX_COMMANDS_PER_SESSION, type TerminalSessionRecord } from './terminal-session-store'

const MAX_HISTORY_SESSIONS = 50
const MAX_HISTORY_BYTES = 2 * 1024 * 1024

type Lookup = (id: string) => TerminalSessionRecord | null

// Source compression makes consecutive untouched shells siblings. Only the newest
// one should appear after the tab is closed. Keep real branches with their own input.
export function sessionSummaries(records: TerminalSessionRecord[]) {
  const latest = new Map<string, number>()
  for (const { resumedFromSessionId, createdAt } of records) {
    if (resumedFromSessionId)
      latest.set(resumedFromSessionId, Math.max(latest.get(resumedFromSessionId) ?? 0, createdAt))
  }
  return records
    .filter(
      (record) =>
        !record.resumedFromSessionId ||
        record.hasInput !== false ||
        !isTerminalFinalStatus(record.status) ||
        latest.get(record.resumedFromSessionId) === record.createdAt,
    )
    .map(sessionSummary)
}

function sessionSummary(record: TerminalSessionRecord): TerminalSessionSummary {
  const {
    sessionId,
    runtime,
    status,
    attachable,
    createdAt,
    updatedAt,
    exitCode,
    errorMessage,
    lastCommand,
    lastCwd,
    resumedFromSessionId,
    endedByApp,
  } = record
  return {
    sessionId,
    runtime,
    status,
    attachable,
    createdAt,
    updatedAt,
    exitCode,
    errorMessage,
    lastCommand,
    lastCwd,
    resumedFromSessionId,
    endedByApp,
    fromCodeBlock: !!record.codeBlockSource,
  }
}

function checkSource(record: TerminalSessionRecord, runtime: TerminalRuntimeRef) {
  if (
    !sameTerminalRuntime(record.runtime, runtime) ||
    (record.workspaceKey != null && record.workspaceKey !== workspaceRefKey(runtime.workspaceRef))
  )
    throw Error('终端历史与当前工作空间或运行环境不匹配')
  if (!isTerminalFinalStatus(record.status)) throw Error('来源终端尚未结束')
}

export function resolveResumeSource(
  lookup: Lookup,
  id: string,
  source: string,
  runtime: TerminalRuntimeRef,
) {
  let resolved: string | undefined
  const visited = new Set([id])
  let cursor: string | undefined = source
  while (cursor && visited.size <= MAX_HISTORY_SESSIONS) {
    if (visited.has(cursor)) throw Error('终端续接来源无效')
    visited.add(cursor)
    const record = lookup(cursor)
    if (!record) return resolved
    checkSource(record, runtime)
    if (record.hasInput !== false || !record.resumedFromSessionId) resolved ??= cursor
    // Keep checking ancestors even on shells without L2. Compression is not validation.
    cursor = record.resumedFromSessionId
  }
  if (cursor && (visited.has(cursor) || !resolved)) throw Error('终端续接来源无效')
  return resolved
}

function historyChain(root: TerminalSessionRecord, lookup: Lookup) {
  const records: TerminalSessionRecord[] = []
  const visited = new Set<string>()
  let current: TerminalSessionRecord | null = root
  while (current && records.length < MAX_HISTORY_SESSIONS && !visited.has(current.sessionId)) {
    checkSource(current, root.runtime)
    visited.add(current.sessionId)
    records.push(current)
    if (!current.resumedFromSessionId) return { records, truncated: false }
    current = lookup(current.resumedFromSessionId)
  }
  return { records, truncated: true }
}

async function lastDirectory(records: TerminalSessionRecord[]) {
  const lastCwd = records.find(
    ({ runtime, codeBlockSource, lastCwd }) =>
      runtime.location === 'local' &&
      !runtime.hostId &&
      !codeBlockSource &&
      typeof lastCwd === 'string' &&
      isAbsolute(lastCwd) &&
      !lastCwd.includes('\0'),
  )?.lastCwd
  if (!lastCwd) return {}
  const lastCwdExists = await stat(lastCwd).then(
    (info) => info.isDirectory(),
    () => false,
  )
  return { lastCwd, lastCwdExists }
}

export async function resumeDirectory(root: TerminalSessionRecord, lookup: Lookup) {
  return lastDirectory(historyChain(root, lookup).records)
}

// A renderer-only projection. Never fold earlier chunks into any session's outputBuffer.
export async function readTerminalHistory(
  root: TerminalSessionRecord,
  lookup: Lookup,
): Promise<TerminalHistory> {
  const segments: TerminalHistory['segments'] = []
  const chain = historyChain(root, lookup)
  const commandHistory: NonNullable<TerminalHistory['commandHistory']> = []
  let truncated = chain.truncated
  let remaining = MAX_HISTORY_BYTES
  for (const current of chain.records) {
    const { sessionId, status, exitedAt, updatedAt, outputBuffer } = current
    if (commandHistory.length < MAX_COMMANDS_PER_SESSION)
      commandHistory.unshift(
        ...current.commandHistory.slice(commandHistory.length - MAX_COMMANDS_PER_SESSION),
      )
    if (!remaining) {
      truncated = true
      continue
    }
    // A single explicit lookup still shows an untouched shell's own output.
    if (current.hasInput !== false || current === root) {
      const chunks: string[] = []
      for (let i = outputBuffer.length - 1; i >= 0; i--) {
        const line = outputBuffer[i]
        if (!['stdout', 'stderr', 'error'].includes(line.kind)) continue
        if (line.truncated) truncated = true
        const bytes = Buffer.byteLength(line.text)
        if (bytes > remaining) {
          const data = Buffer.from(line.text)
          let offset = bytes - remaining
          while (offset < bytes && (data[offset] & 0xc0) === 0x80) offset++
          chunks.push(data.toString('utf8', offset))
          truncated = true
          remaining = 0
          break
        }
        remaining -= bytes
        chunks.push(line.text)
      }
      segments.push({
        sessionId,
        status,
        endedAt: exitedAt ?? updatedAt,
        output: chunks.reverse().join(''),
      })
    }
  }
  return {
    segments: segments.reverse(),
    truncated,
    commandHistory,
    ...(await lastDirectory(chain.records)),
  }
}
