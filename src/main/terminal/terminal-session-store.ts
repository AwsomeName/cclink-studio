import {
  isTerminalFinalStatus,
  sameTerminalRuntime,
  terminalExecutionLine,
  terminalExecutionPatch,
} from '../../shared/terminal'
import { app } from 'electron'
import { maskTerminalSecrets } from './terminal-output-reader'
import { isAbsolute, join } from 'node:path'
import { TerminalStoreFile } from './terminal-store-file'
import type {
  TerminalSessionCommandRecord,
  TerminalSessionOutputLine,
  TerminalSessionSnapshot,
} from '../../shared/ipc/terminal'
import type {
  TerminalClosePolicy,
  TerminalCommandActor,
  TerminalExecutionEvent,
  TerminalPermissionPolicy,
  TerminalRuntimeRef,
  TerminalStatus,
  TerminalCodeBlockSource,
} from '../../shared/terminal'
import { workspaceRefKey } from '../../shared/workspace-ref'

export interface TerminalSessionRecord extends TerminalSessionSnapshot {
  workspaceKey?: string | null
  attachable: boolean
  outputBuffer: TerminalSessionOutputLine[]
  commandHistory: TerminalSessionCommandRecord[]
}

export interface TerminalSessionStoreState {
  version: 1
  sessions: TerminalSessionRecord[]
  updatedAt: number
}

type TerminalHistoryFields = Pick<
  TerminalSessionSnapshot,
  'resumedFromSessionId' | 'endedByApp' | 'hasInput' | 'lastCwd'
>
export interface UpsertTerminalSessionInput extends TerminalHistoryFields {
  codeBlockSource?: TerminalCodeBlockSource
  sessionId: string
  runtime: TerminalRuntimeRef
  status?: TerminalStatus
  processId?: string | number
  permissionPolicy?: TerminalPermissionPolicy
  closePolicy?: TerminalClosePolicy
  attachable?: boolean
  now?: number
}

export interface PatchTerminalSessionInput extends TerminalHistoryFields {
  sessionId: string
  status?: TerminalStatus
  processId?: string | number
  exitCode?: number
  signal?: string
  exitedAt?: number
  detached?: boolean
  errorMessage?: string
  lastCommand?: string
  attachable?: boolean
  now?: number
}

const EMPTY_STATE: TerminalSessionStoreState = {
  version: 1,
  sessions: [],
  updatedAt: 0,
}

const OUTPUT_FLUSH_MS = 250
const MAX_SESSIONS = 300
const MAX_OUTPUT_BYTES = 32 * 1024 * 1024
const MAX_OUTPUT_LINES_PER_SESSION = 1200
export const MAX_COMMANDS_PER_SESSION = 300

function createId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function isTerminalSessionRecord(value: unknown): value is TerminalSessionRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Partial<TerminalSessionRecord>
  return (
    typeof record.sessionId === 'string' &&
    typeof record.runtime === 'object' &&
    typeof record.status === 'string' &&
    typeof record.createdAt === 'number' &&
    typeof record.updatedAt === 'number'
  )
}

function normalizeLoadedRecord(record: TerminalSessionRecord): TerminalSessionRecord {
  const osc = new OscFilter()
  return {
    ...record,
    attachable: Boolean(record.attachable),
    workspaceKey: record.workspaceKey ?? workspaceRefKey(record.runtime.workspaceRef),
    // 旧版本把原始键盘输入也写入了记录，其中可能包含密码提示下的敏感内容。
    outputBuffer: Array.isArray(record.outputBuffer)
      ? record.outputBuffer
          .filter((line) => typeof line?.text === 'string' && line.kind !== 'input')
          .slice(-MAX_OUTPUT_LINES_PER_SESSION)
          .map((line) => ({ ...line, text: osc.strip(line.text) }))
      : [],
    lastCommand:
      typeof record.lastCommand === 'string' ? sanitizeCommand(record.lastCommand) : undefined,
    commandHistory: Array.isArray(record.commandHistory)
      ? record.commandHistory
          .filter((item) => typeof item?.command === 'string')
          .slice(-MAX_COMMANDS_PER_SESSION)
          .map((item) => ({ ...item, command: sanitizeCommand(item.command) }))
      : [],
  }
}

function byUpdatedAtAsc(a: TerminalSessionRecord, b: TerminalSessionRecord): number {
  return a.updatedAt - b.updatedAt
}

// OSC and its ST terminator can both straddle PTY events. Never buffer payloads.
class OscFilter {
  private inside = false
  private escape = false

  strip(text: string): string {
    if (this.escape) text = '\x1b' + text
    this.escape = text.endsWith('\x1b')
    if (this.escape) text = text.slice(0, -1)
    let result = ''
    let offset = 0
    for (const match of text.matchAll(/\x1b[\]\\]|\x9d|[\x07\x9c\x18\x1a]/g)) {
      const token = match[0]
      const start = token === '\x1b]' || token === '\x9d'
      if (!this.inside && !start) continue
      if (!this.inside) result += text.slice(offset, match.index)
      this.inside = start
      offset = match.index + token.length
    }
    return this.inside ? result : result + text.slice(offset)
  }
}

export function sanitizeCommand(raw: string) {
  return maskTerminalSecrets(new OscFilter().strip(raw)).text.slice(0, 4000)
}

export class TerminalSessionStore {
  private readonly file: TerminalStoreFile
  private state: TerminalSessionStoreState = { ...EMPTY_STATE, sessions: [] }
  private loaded = false
  private readonly osc = new Map<string, OscFilter>()
  private outputTimer?: NodeJS.Timeout
  private loading?: Promise<void>

  constructor(filename = 'terminal-sessions.json') {
    this.file = new TerminalStoreFile(join(app.getPath('userData'), filename), () => this.state)
  }

  load(): Promise<void> {
    return (this.loading ??= this.reload().finally(() => {
      this.loading = undefined
    }))
  }

  private async reload(): Promise<void> {
    await this.flush()
    try {
      const raw = await this.file.read()
      const parsed = JSON.parse(raw) as Partial<TerminalSessionStoreState>
      this.state = {
        version: 1,
        sessions: Array.isArray(parsed.sessions)
          ? parsed.sessions.filter(isTerminalSessionRecord).map(normalizeLoadedRecord)
          : [],
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[TerminalSessionStore] 加载失败:', (error as Error).message)
      }
      this.state = { ...EMPTY_STATE, sessions: [] }
    }
    this.trimOutput()
    await this.save()
    this.loaded = true
  }

  private trimOutput(): void {
    const sizes = this.state.sessions.map((record) => ({
      record,
      bytes: record.outputBuffer.reduce((n, line) => n + Buffer.byteLength(line.text), 0),
    }))
    let total = sizes.reduce((n, item) => n + item.bytes, 0)
    if (total <= MAX_OUTPUT_BYTES) return
    for (const { record, bytes } of sizes.sort((a, b) => byUpdatedAtAsc(a.record, b.record))) {
      if (!isTerminalFinalStatus(record.status)) continue
      record.outputBuffer = []
      total -= bytes
      if (total <= MAX_OUTPUT_BYTES) return
    }
    // Live buffers keep their per-session limit until they become eligible on exit.
  }

  async markInput(sessionId: string): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    const record = this.currentSession(sessionId)
    if (record && !record.hasInput) await this.patchSession({ sessionId, hasInput: true })
  }

  async markEndedByApp(ids: string[]): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    const selected = new Set(ids)
    for (const record of this.state.sessions) {
      if (selected.has(record.sessionId) && !isTerminalFinalStatus(record.status))
        record.endedByApp = true
    }
    await this.save()
  }

  private persist(): Promise<void> {
    clearTimeout(this.outputTimer)
    this.outputTimer = undefined
    this.state.updatedAt = Date.now()
    const sessions = this.state.sessions.sort(byUpdatedAtAsc)
    let excess = sessions.length - MAX_SESSIONS
    if (excess > 0)
      this.state.sessions = sessions.filter((record) => {
        if (excess <= 0 || !isTerminalFinalStatus(record.status)) return true
        excess--
        this.osc.delete(record.sessionId)
        return false
      })
    return this.file.save()
  }

  private async save(): Promise<void> {
    await this.persist().catch((error: Error) => {
      console.warn('[TerminalSessionStore] 保存失败:', error.message)
    })
  }

  flush(): Promise<void> {
    return this.outputTimer ? this.persist() : this.file.flush()
  }

  async upsertSession(input: UpsertTerminalSessionInput): Promise<TerminalSessionRecord> {
    if (!this.loaded || this.loading) await this.load()
    const now = input.now ?? Date.now()
    const existing = this.state.sessions.find((session) => session.sessionId === input.sessionId)
    if (existing && !sameTerminalRuntime(existing.runtime, input.runtime))
      throw Error('Terminal 会话已绑定其他运行环境')
    const next: TerminalSessionRecord = {
      ...(existing ?? {
        sessionId: input.sessionId,
        runtime: input.runtime,
        status: input.status ?? 'idle',
        createdAt: now,
        updatedAt: now,
        attachable: false,
        outputBuffer: [],
        commandHistory: [],
      }),
      runtime: input.runtime,
      status: input.status ?? existing?.status ?? 'idle',
      resumedFromSessionId: input.resumedFromSessionId ?? existing?.resumedFromSessionId,
      endedByApp: input.endedByApp ?? existing?.endedByApp,
      hasInput: input.hasInput ?? (existing ? existing.hasInput : false),
      lastCwd: input.lastCwd ?? existing?.lastCwd,
      codeBlockSource: input.codeBlockSource ?? existing?.codeBlockSource,
      updatedAt: now,
      processId: input.processId ?? existing?.processId,
      workspaceKey: workspaceRefKey(input.runtime.workspaceRef),
      permissionPolicy: input.permissionPolicy ?? existing?.permissionPolicy,
      closePolicy: input.closePolicy ?? existing?.closePolicy,
      attachable: input.attachable ?? existing?.attachable ?? false,
    }
    this.state.sessions = [
      ...this.state.sessions.filter((session) => session.sessionId !== input.sessionId),
      next,
    ]
    if (isTerminalFinalStatus(next.status)) this.trimOutput()
    await this.save()
    return next
  }

  async patchSession(input: PatchTerminalSessionInput): Promise<TerminalSessionRecord | null> {
    if (!this.loaded || this.loading) await this.load()
    const existing = this.state.sessions.find((session) => session.sessionId === input.sessionId)
    if (!existing) return null
    const now = input.now ?? Date.now()
    const next: TerminalSessionRecord = {
      ...existing,
      status: input.status ?? existing.status,
      resumedFromSessionId: input.resumedFromSessionId ?? existing.resumedFromSessionId,
      endedByApp: input.endedByApp ?? existing.endedByApp,
      hasInput: input.hasInput ?? existing.hasInput,
      lastCwd: input.lastCwd ?? existing.lastCwd,
      updatedAt: now,
      processId: input.processId ?? existing.processId,
      exitCode: input.exitCode ?? existing.exitCode,
      signal: input.signal ?? existing.signal,
      exitedAt: input.exitedAt ?? existing.exitedAt,
      detached: input.detached ?? existing.detached,
      errorMessage: input.errorMessage ?? existing.errorMessage,
      lastCommand: input.lastCommand ?? existing.lastCommand,
      attachable: input.attachable ?? existing.attachable,
    }
    this.state.sessions = [
      ...this.state.sessions.filter((session) => session.sessionId !== input.sessionId),
      next,
    ]
    if (isTerminalFinalStatus(next.status)) this.trimOutput()
    await this.save()
    return next
  }

  async appendExecutionEvent(event: TerminalExecutionEvent): Promise<void> {
    if (event.kind === 'shell') {
      if (!this.loaded || this.loading) await this.load()
      const record = this.currentSession(event.sessionId)
      if (
        !record ||
        record.codeBlockSource ||
        record.runtime.location !== 'local' ||
        record.runtime.hostId ||
        isTerminalFinalStatus(record.status)
      )
        return
      const { cwd, command, timestamp } = event
      if (cwd && isAbsolute(cwd) && !cwd.includes('\0') && cwd !== record.lastCwd) {
        record.lastCwd = cwd
        record.updatedAt = timestamp
        this.scheduleSave()
      }
      if (command && !/^\s/u.test(command)) {
        this.recordCommand(record, command, 'user', timestamp)
        this.scheduleSave()
      }
      return
    }
    const line = terminalExecutionLine(event)
    if (line)
      await this.appendOutputLine(
        event.sessionId,
        line,
        terminalExecutionPatch(event),
        event.kind === 'output' && event.reset,
      )
  }

  async appendCommand(
    sessionId: string,
    command: string,
    actor: TerminalCommandActor,
    timestamp = Date.now(),
  ): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    const record = this.state.sessions.find((session) => session.sessionId === sessionId)
    if (!record) return
    this.recordCommand(record, command, actor, timestamp)
    await this.save()
  }

  private recordCommand(
    record: TerminalSessionRecord,
    raw: string,
    actor: TerminalCommandActor,
    timestamp: number,
  ) {
    const command = sanitizeCommand(raw)
    record.updatedAt = timestamp
    record.lastCommand = command
    record.commandHistory = [
      ...record.commandHistory,
      { id: createId('terminal-command'), command, actor, timestamp },
    ].slice(-MAX_COMMANDS_PER_SESSION)
  }

  async appendOutputLine(
    sessionId: string,
    line: Omit<TerminalSessionOutputLine, 'id'>,
    patch?: ReturnType<typeof terminalExecutionPatch>,
    reset = false,
  ): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    const record = this.state.sessions.find((session) => session.sessionId === sessionId)
    if (!record) return
    if (reset || (patch && isTerminalFinalStatus(patch.status))) this.osc.delete(sessionId)
    const stream = line.kind === 'stdout' || line.kind === 'stderr'
    const filter = (stream && this.osc.get(sessionId)) || new OscFilter()
    if (stream) this.osc.set(sessionId, filter)
    const next: TerminalSessionRecord = {
      ...record,
      ...patch,
      updatedAt: line.timestamp,
      outputBuffer: [
        ...(reset ? [] : record.outputBuffer),
        {
          id: createId('terminal-output'),
          kind: line.kind,
          text: filter.strip(line.text).slice(0, 100_000),
          ...(line.text.length > 100_000 ? { truncated: true } : {}),
          timestamp: line.timestamp,
        },
      ].slice(-MAX_OUTPUT_LINES_PER_SESSION),
    }
    this.state.sessions = [
      ...this.state.sessions.filter((session) => session.sessionId !== sessionId),
      next,
    ]
    if (patch && isTerminalFinalStatus(patch.status)) this.trimOutput()
    if (patch || line.kind === 'system' || line.kind === 'error') return this.save()
    this.scheduleSave()
  }

  private scheduleSave() {
    // Bound the delay even for continuous PTY output. Reads already see the new record.
    this.outputTimer ??= setTimeout(() => {
      void this.save()
    }, OUTPUT_FLUSH_MS).unref()
  }

  // A send must not yield between checking a live grant and handing the prompt to the transport.
  currentSession(id: string) {
    return this.state.sessions.find((s) => s.sessionId === id) ?? null
  }

  outputBoundary(id: string) {
    return this.currentSession(id)?.outputBuffer.at(-1)?.id
  }

  async listSessions(): Promise<TerminalSessionRecord[]> {
    if (!this.loaded || this.loading) await this.load()
    return [...this.state.sessions].sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async getSession(sessionId: string): Promise<TerminalSessionRecord | null> {
    if (!this.loaded || this.loading) await this.load()
    return this.currentSession(sessionId)
  }

  async clearSession(sessionId: string): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    this.osc.delete(sessionId)
    this.state.sessions = this.state.sessions.filter((session) => session.sessionId !== sessionId)
    await this.save()
  }

  async clearAll(): Promise<void> {
    if (!this.loaded || this.loading) await this.load()
    this.osc.clear()
    this.state = { ...EMPTY_STATE, sessions: [] }
    await this.save()
  }
}
