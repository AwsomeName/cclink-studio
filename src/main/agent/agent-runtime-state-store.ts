import { unwrapRemoteIpcErrorMessage } from '../../shared/agent-error'
import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { z } from 'zod'
import { modelSelectionSchema } from '../../shared/model-connections'
import { PERMISSION_MODES } from '../../shared/settings-constants'
import { rebaseLocalPath } from '../workspace/relocate-project-snapshot'
import type { AgentRuntimeRunRecord, AgentRuntimeRunStatus } from '../../shared/agent-protocol'

const SCHEMA_VERSION = 1
const MAX_RUNS = 500

export interface TrustedAgentSessionRecord {
  branchPoints?: import('./conversation-branch').BranchPoint[]
  boardDesign?: true
  boardPath?: string
  conversationId: string
  sessionId: string
  compatibilityFingerprint: string
  workspaceKey: string | null
  runtimeBindingKey: string
  selection?: import('../../shared/model-connections').ModelSelection
  updatedAt: number
}

interface AgentRuntimeStateSnapshot {
  schemaVersion: 1
  runs: AgentRuntimeRunRecord[]
  sessions: TrustedAgentSessionRecord[]
  worktreeConversations?: string[]
}

function runKey(conversationId: string, runId: string): string {
  return `${conversationId}\0${runId}`
}

function isTerminal(status: AgentRuntimeRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'cancelled'
}

/**
 * Main-process source of truth for recent Agent runs and resumable Runtime sessions.
 * Tests may omit filePath to use the same state machine without touching disk.
 */
export class AgentRuntimeStateStore {
  private readonly runs = new Map<string, AgentRuntimeRunRecord>()
  // Transient predictions participate in cancellation, never in history or its capacity.
  private readonly transient = new Set<string>()
  private readonly sessions = new Map<string, TrustedAgentSessionRecord>()
  private worktreeConversations = new Set<string>()
  private writeQueue: Promise<void> = Promise.resolve()
  private loading?: Promise<void>
  private loaded = false
  private failure?: string
  private warning?: string

  get recoveryWarning(): string | undefined {
    return this.warning
  }

  get recoveryError(): string | undefined {
    return this.failure
  }

  constructor(private readonly filePath?: string) {
    this.loaded = !filePath
  }

  // Both startup phases can wait safely. Only a successful restore is cached.
  load(): Promise<void> {
    if (this.loaded) return Promise.resolve()
    return (this.loading ??= this.restore().finally(() => {
      this.loading = undefined
    }))
  }

  private async restore(): Promise<void> {
    if (!this.filePath) return
    const file = this.filePath
    let phase = '读取失败'
    let backup: string | undefined
    try {
      const candidate = await readSnapshot(file)
      if (candidate) {
        const { snapshot, original, damage } = candidate
        if (damage) {
          phase = '备份失败'
          backup = await backupLedger(file, original)
        }
        // Keep the entire candidate private until orphan repair is durable.
        const now = Date.now()
        let repaired = false
        for (const record of snapshot.runs) {
          if (record.errorMessage)
            record.errorMessage = unwrapRemoteIpcErrorMessage(record.errorMessage)
          if (isTerminal(record.status)) continue
          record.status = 'failed'
          record.updatedAt = now
          record.completedAt = now
          record.errorCode = 'runtime_owner_lost'
          record.errorMessage = 'Studio 上次退出时任务尚未结束，原 Runtime 已失去主进程所有权'
          repaired = true
        }
        if (repaired || backup) {
          phase = '修复写入失败'
          await writePrivateRuntimeJson(file, snapshot, async () => {
            if (backup) await verifyBackup(backup, original)
            if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(original))
              throw new InvalidLedger('原件已变化')
          })
        }
        if (backup) {
          this.warning = 'Agent 运行账本' + damage + '，原件已备份至 ' + backup
          console.warn('[AgentRuntimeStateStore]', this.warning)
        }
        for (const run of snapshot.runs) this.runs.set(runKey(run.conversationId, run.runId), run)
        this.trimRuns()
        for (const session of snapshot.sessions) this.sessions.set(session.conversationId, session)
        this.worktreeConversations = new Set(snapshot.worktreeConversations)
      }
      this.failure = undefined
      this.loaded = true
    } catch (error) {
      // JSON parser messages can contain private fragments of the ledger.
      const code = (error as NodeJS.ErrnoException | null)?.code
      const reason =
        error instanceof InvalidLedger
          ? error.message
          : typeof code === 'string' && /^E[A-Z0-9_]+$/.test(code)
            ? phase + '（' + code + '）'
            : phase
      this.failure =
        'Agent 运行账本' +
        reason +
        '，已暂停本地 Agent。请退出 Studio，备份用户数据目录下的 agent-runtime/state.json，' +
        (error instanceof InvalidLedger && error.recovery
          ? error.recovery
          : '检查原件、备份、文件权限和可用空间后重启。') +
        (backup ? '备份路径为 ' + backup : '')
      console.warn('[AgentRuntimeStateStore]', this.failure)
    }
  }

  async beginRun(
    input: {
      boardDesign?: true
      permissionMode?: AgentRuntimeRunRecord['permissionMode']
      conversationId: string
      runId: string
      workspaceKey: string | null
    },
    transient = false,
  ): Promise<AgentRuntimeRunRecord> {
    this.assertLoaded()
    const key = runKey(input.conversationId, input.runId)
    if (this.runs.has(key)) throw new Error(`Agent runId 已存在: ${input.runId}`)
    const active = this.getActiveRun(input.conversationId)
    if (active) {
      throw new Error(`Agent 当前 Thread 已有活动任务: ${active.runId}`)
    }
    const now = Date.now()
    const record: AgentRuntimeRunRecord = {
      ...input,
      status: 'running',
      startedAt: now,
      updatedAt: now,
      completedAt: null,
    }
    this.runs.set(key, record)
    if (transient) {
      this.transient.add(key)
      return structuredClone(record)
    }
    if (!this.trimRuns()) {
      this.runs.delete(key)
      throw new Error('Agent run 账本已满，请先结束现有任务')
    }
    try {
      await this.persist()
    } catch (error) {
      if (this.runs.get(key) === record) this.runs.delete(key)
      throw error
    }
    return structuredClone(record)
  }

  async markCancelling(
    conversationId: string,
    runId: string,
  ): Promise<AgentRuntimeRunRecord | null> {
    this.assertLoaded()
    const current = this.runs.get(runKey(conversationId, runId))
    if (!current || isTerminal(current.status)) return current ? structuredClone(current) : null
    if (current.status !== 'cancelling') {
      delete current.errorCode
      delete current.errorMessage
      current.status = 'cancelling'
      current.updatedAt = Date.now()
      if (!this.transient.has(runKey(conversationId, runId))) {
        // Cancellation already owns the run. Do not abandon the exit/drain path
        // on a failed intermediate snapshot. finishRun writes the terminal state.
        await this.persist().catch((error) =>
          console.error(
            '[AgentRuntimeStateStore] 写入 cancelling 失败',
            unwrapRemoteIpcErrorMessage(error),
          ),
        )
      }
    }
    return structuredClone(current)
  }

  async resumeAfterFailedAbort(conversationId: string, runId: string, message: string) {
    const key = runKey(conversationId, runId)
    const run = this.runs.get(key)
    if (run?.status !== 'cancelling') return null
    run.status = 'running'
    run.updatedAt = Date.now()
    run.errorCode = 'abort_failed'
    run.errorMessage = message.slice(0, 2000)
    if (!this.transient.has(key))
      await this.persist().catch((error) =>
        console.error(
          '[AgentRuntimeStateStore] 停止失败后写入运行状态失败',
          unwrapRemoteIpcErrorMessage(error),
        ),
      )
    return run.status === 'running' ? structuredClone(run) : null
  }

  async finishRun(
    conversationId: string,
    runId: string,
    status: Extract<AgentRuntimeRunStatus, 'succeeded' | 'failed' | 'cancelled'>,
    failure?: { code?: string; message?: string; startRejected?: boolean },
    branch?: { sessionId: string; nativeId: string },
  ): Promise<AgentRuntimeRunRecord | null> {
    this.assertLoaded()
    const current = this.runs.get(runKey(conversationId, runId))
    if (!current) return null
    // Only the caller that wins the non-terminal -> terminal transition may publish it.
    // Returning null for an existing terminal makes completion/cancellation races idempotent.
    if (isTerminal(current.status)) return null
    const now = Date.now()
    current.status = status
    current.updatedAt = now
    current.completedAt = now
    const key = runKey(conversationId, runId)
    if (this.transient.delete(key)) {
      this.runs.delete(key)
      return structuredClone(current)
    }
    const session = this.sessions.get(conversationId)
    if (
      status === 'succeeded' &&
      session &&
      branch &&
      session.sessionId === branch.sessionId &&
      session.workspaceKey === current.workspaceKey
    ) {
      session.branchPoints = [...(session.branchPoints ?? []), { runId, nativeId: branch.nativeId }]
    }
    delete current.errorCode
    delete current.errorMessage
    if (failure?.code) current.errorCode = failure.code.slice(0, 128)
    if (failure?.message)
      current.errorMessage = unwrapRemoteIpcErrorMessage(failure.message).slice(0, 2_000)
    if (failure?.startRejected) current.startRejected = true
    if (current.contextReset && status === 'cancelled') await this.persistReset()
    else await this.persist()
    return structuredClone(current)
  }

  latestRunId(conversationId: string): string | undefined {
    return Array.from(this.runs.values())
      .reverse()
      .find((run) => run.conversationId === conversationId)?.runId
  }

  // A failed thread start may not have issued a resumable session yet.
  hasBoardDesign(conversationId: string, workspaceKey: string | null): boolean {
    const session = this.getSession(conversationId)
    if (session?.boardDesign && session.workspaceKey === workspaceKey) return true
    const latest = this.latestRunId(conversationId)
    const run = latest ? this.getRun(conversationId, latest) : null
    return !!run?.boardDesign && run.workspaceKey === workspaceKey
  }

  getRun(conversationId: string, runId: string): AgentRuntimeRunRecord | null {
    this.assertLoaded()
    const record = this.runs.get(runKey(conversationId, runId))
    return record ? { ...structuredClone(record), ...this.contextProjection(conversationId) } : null
  }

  hasActiveRuns(conversationId?: string): boolean {
    return [...this.runs.values()].some(
      (record) =>
        (conversationId === undefined || record.conversationId === conversationId) &&
        !isTerminal(record.status),
    )
  }

  activeRuns(): AgentRuntimeRunRecord[] {
    return [...this.runs.values()]
      .filter((run) => !isTerminal(run.status))
      .map((run) => structuredClone(run))
  }

  getActiveRun(conversationId: string): AgentRuntimeRunRecord | null {
    const active = [...this.runs.values()].find(
      (record) => record.conversationId === conversationId && !isTerminal(record.status),
    )
    return active ? structuredClone(active) : null
  }

  rememberSession(record: TrustedAgentSessionRecord): Promise<void> {
    this.assertLoaded()
    const reset = this.latestReset(record.conversationId)
    if (
      reset &&
      !reset.contextEstablished &&
      record.workspaceKey === reset.workspaceKey &&
      this.getActiveRun(record.conversationId)?.workspaceKey === record.workspaceKey
    )
      reset.contextEstablished = true
    this.sessions.set(record.conversationId, structuredClone(record))
    return this.persist()
  }

  getSession(conversationId: string): TrustedAgentSessionRecord | null {
    this.assertLoaded()
    const record = this.sessions.get(conversationId)
    return record ? structuredClone(record) : null
  }

  /** Other local paths still recorded for conversations that belong to the project at `path`. */
  foreignWorkspaces(ids: readonly string[], path: string): Map<string, string[]> {
    this.assertLoaded()
    const wanted = new Set(ids)
    const found = new Map<string, Set<string>>()
    for (const { conversationId: id, workspaceKey: key } of [
      ...this.runs.values(),
      ...this.sessions.values(),
    ]) {
      if (!key || key === path || !isAbsolute(key) || !wanted.has(id)) continue
      // A bound worktree has its own registration. Never fall back to the main directory.
      if (this.worktreeConversations.has(id) || this.getActiveRun(id)) continue
      found.set(id, (found.get(id) ?? new Set()).add(key))
    }
    return new Map([...found].map(([id, keys]) => [id, [...keys]]))
  }

  /** The caller has verified that the project moved from one of `from` to `path`. */
  relocate(
    ids: readonly string[],
    from: ReadonlySet<string>,
    path: string,
  ): { moved: string[]; saved: Promise<void> } {
    const moved = [...this.foreignWorkspaces(ids, path)]
      .filter(([, keys]) => keys.some((key) => from.has(key)))
      .map(([id]) => id)
    if (!moved.length) return { moved, saved: Promise.resolve() }
    const targets = new Set(moved)
    for (const run of this.runs.values())
      if (targets.has(run.conversationId) && run.workspaceKey && from.has(run.workspaceKey))
        run.workspaceKey = path
    for (const id of moved) {
      const session = this.sessions.get(id)
      if (!session?.workspaceKey || !from.has(session.workspaceKey)) continue
      if (session.boardPath)
        session.boardPath = rebaseLocalPath(session.boardPath, session.workspaceKey, path)
      session.workspaceKey = path
    }
    return { moved, saved: this.persist() }
  }

  worktreeIds(): readonly string[] {
    this.assertLoaded()
    return [...this.worktreeConversations]
  }

  hasWorktree(id: string): boolean {
    this.assertLoaded()
    return this.worktreeConversations.has(id)
  }

  // Independent of native sessions, run history and their eviction policies.
  setWorktree(id: string, bound: boolean): Promise<void> {
    this.assertLoaded()
    return this.persist({ id, bound })
  }

  clearSession(conversationId: string): Promise<void> {
    this.assertLoaded()
    const previous = this.sessions.get(conversationId)
    if (!previous) return Promise.resolve()
    this.sessions.delete(conversationId)
    return this.persist().catch((error) => {
      // A failed disk write must remain retryable before another Owner inherits the affair.
      if (!this.sessions.has(conversationId)) this.sessions.set(conversationId, previous)
      throw error
    })
  }

  private latestReset(conversationId: string) {
    return [...this.runs.values()]
      .reverse()
      .find((run) => run.conversationId === conversationId && run.contextReset === true)
  }

  hasContextReset(conversationId: string): boolean {
    const reset = this.latestReset(conversationId)
    return !!reset && !reset.contextEstablished
  }

  // Derived on read, never save an ID on a historical run. Handoff can
  // legitimately remove the trusted session without undoing its establishment.
  contextProjection(conversationId: string): Pick<AgentRuntimeRunRecord, 'contextBoundary'> {
    const reset = this.latestReset(conversationId)
    if (!reset) return {}
    const trusted = this.sessions.get(conversationId)
    const session = trusted?.workspaceKey === reset.workspaceKey ? trusted : null
    return {
      contextBoundary: {
        runId: reset.runId,
        startedAt: reset.startedAt,
        workspaceKey: reset.workspaceKey,
        runtimeBindingKey: session?.runtimeBindingKey,
        sessionId: session?.sessionId ?? null,
        sessionCompatibilityFingerprint: session?.compatibilityFingerprint ?? null,
      },
    }
  }

  async clearConversation(conversationId: string, runId?: string): Promise<void> {
    this.assertLoaded()
    const run = runId ? this.runs.get(runKey(conversationId, runId)) : undefined
    this.sessions.delete(conversationId)
    if (!run) return this.persist()
    run.contextReset = true
    // A stopped preparation has no backend to start. Its immediate finishRun
    // commits the boundary, trust deletion and cancelled status together.
    if (run.status !== 'cancelling') await this.persistReset()
  }

  private persistReset() {
    return this.persist().catch(() => this.persist())
  }

  async flush(): Promise<void> {
    await this.loading
    await this.writeQueue
  }

  assertLoaded(): void {
    if (!this.loaded) throw new Error(this.failure ?? 'Agent 运行账本尚未加载')
  }

  private trimRuns(): boolean {
    let excess = this.runs.size - this.transient.size - MAX_RUNS
    if (excess <= 0) return true
    // Keep one completed boundary per reset chat outside the ordinary history
    // budget. Neither truncation on restart nor a full ledger may undo a reset.
    const boundaries = new Map<string, AgentRuntimeRunRecord>()
    for (const run of this.runs.values())
      if (run.contextReset && isTerminal(run.status)) boundaries.set(run.conversationId, run)
    excess -= boundaries.size
    if (excess <= 0) return true
    const terminal = [...this.runs.entries()]
      .filter(
        ([, record]) =>
          isTerminal(record.status) && boundaries.get(record.conversationId) !== record,
      )
      .sort((left, right) => left[1].updatedAt - right[1].updatedAt)
    for (const [key] of terminal.slice(0, excess)) this.runs.delete(key)
    return terminal.length >= excess
  }

  private persist(marker?: { id: string; bound: boolean }): Promise<void> {
    this.assertLoaded()
    if (!this.filePath && !marker) return Promise.resolve()
    const snapshot: AgentRuntimeStateSnapshot = {
      schemaVersion: SCHEMA_VERSION,
      runs: [...this.runs]
        .filter(([key]) => !this.transient.has(key))
        .map(([, record]) => structuredClone(record)),
      sessions: [...this.sessions.values()].map((record) => structuredClone(record)),
    }
    const operation = this.writeQueue.then(async () => {
      // Apply deltas in commit order. A failed marker update must not leak
      // into a run snapshot that was queued while the write was in flight.
      const ids = new Set(this.worktreeConversations)
      if (marker) {
        if (marker.bound) ids.add(marker.id)
        else ids.delete(marker.id)
      }
      if (ids.size) snapshot.worktreeConversations = [...ids]
      if (this.filePath) await writePrivateRuntimeJson(this.filePath, snapshot)
      this.worktreeConversations = ids
    })
    this.writeQueue = operation.catch(() => undefined)
    return operation
  }
}

// Shared by the run snapshot and per-conversation worktree registrations.
export async function writePrivateRuntimeJson(
  file: string,
  snapshot: unknown,
  beforeReplace?: () => Promise<void>,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  if (!(await lstat(dirname(file))).isDirectory()) throw Error('运行状态目录无效')
  const temporaryPath = `${file}.${process.pid}.${randomUUID()}.tmp`
  const handle = await open(temporaryPath, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(JSON.stringify(snapshot, null, 2), 'utf8')
      await handle.chmod(0o600)
    } finally {
      await handle.close()
    }
    await beforeReplace?.()
    await rename(temporaryPath, file)
  } catch (error) {
    await unlink(temporaryPath).catch(() => {})
    throw error
  }
}

class InvalidLedger extends Error {
  constructor(
    message: string,
    readonly recovery?: string,
  ) {
    super(message)
  }
}

const identifier = z.string().refine((s) => !!s.trim() && !s.includes('\0'))
const timestamp = z.number().int().nonnegative()
const flag = z.literal(true).optional()
// Ignore unknown v1 fields. In particular, contextBoundary is a read-time
// projection and must never supply a persisted native session or reset.
const runSchema = z
  .object({
    conversationId: identifier,
    runId: identifier,
    workspaceKey: identifier.nullable(),
    status: z.enum(['running', 'cancelling', 'succeeded', 'failed', 'cancelled']),
    startedAt: timestamp,
    updatedAt: timestamp,
    completedAt: timestamp.nullable(),
    errorCode: z.string().optional(),
    errorMessage: z.string().optional(),
    boardDesign: flag,
    permissionMode: z.enum(PERMISSION_MODES).optional(),
    contextReset: flag,
    contextEstablished: flag,
    startRejected: flag,
  })
  .refine(
    (run) =>
      isTerminal(run.status) === (run.completedAt !== null) &&
      (!run.contextEstablished || run.contextReset),
  )
const sessionSchema = z.object({
  conversationId: identifier,
  sessionId: identifier,
  compatibilityFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  runtimeBindingKey: identifier,
  workspaceKey: identifier.nullable(),
  updatedAt: timestamp,
  boardDesign: flag,
  boardPath: identifier.optional(),
  selection: modelSelectionSchema.strip().optional(),
  branchPoints: z.array(z.object({ runId: identifier, nativeId: identifier })).optional(),
})

async function readSnapshot(file: string) {
  try {
    if (!(await lstat(dirname(file))).isDirectory() || !(await lstat(file)).isFile())
      throw Error('运行状态路径无效')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const original = await readFile(file)
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(original))
  } catch {
    // Only syntax/encoding errors reach here. I/O errors must never create a fresh ledger.
    value = null
  }
  const snapshot: AgentRuntimeStateSnapshot = {
    schemaVersion: SCHEMA_VERSION,
    runs: [],
    sessions: [],
  }
  if (!value || typeof value !== 'object' || !('schemaVersion' in value))
    return { original, snapshot, damage: '文件损坏，已启用空账本，请新建会话' }
  if (value.schemaVersion !== SCHEMA_VERSION)
    throw new InvalidLedger('版本不兼容', '使用兼容版本重启。')

  const source = value as Partial<AgentRuntimeStateSnapshot>
  let damaged = false
  function rows(input: unknown): unknown[] {
    if (Array.isArray(input)) return input
    damaged = true
    return []
  }

  // A bad run may conceal a reset or workspace change. Withhold that
  // conversation's binding without affecting other verified sessions.
  const untrusted = new Set<string>()
  function reject(row: unknown) {
    damaged = true
    if (
      row &&
      typeof row === 'object' &&
      'conversationId' in row &&
      typeof row.conversationId === 'string'
    )
      untrusted.add(row.conversationId)
  }

  const runs = new Map<string, AgentRuntimeRunRecord>()
  const active = new Map<string, string>()
  const ambiguous = new Set<string>()
  for (const row of rows(source.runs)) {
    const parsed = runSchema.safeParse(row)
    if (!parsed.success) {
      reject(row)
      continue
    }
    const run = parsed.data
    const key = runKey(run.conversationId, run.runId)
    if (runs.has(key)) {
      reject(row)
      ambiguous.add(key)
    }
    if (!isTerminal(run.status)) {
      const previous = active.get(run.conversationId)
      if (previous) {
        reject(row)
        ambiguous.add(previous)
        ambiguous.add(key)
      }
      active.set(run.conversationId, key)
    }
    runs.set(key, run)
  }
  for (const key of ambiguous) runs.delete(key)
  snapshot.runs = [...runs.values()]

  const sessions = new Map<string, TrustedAgentSessionRecord>()
  for (const row of rows(source.sessions)) {
    const parsed = sessionSchema.safeParse(row)
    if (!parsed.success || sessions.has(parsed.data.conversationId)) {
      reject(row)
      continue
    }
    sessions.set(parsed.data.conversationId, parsed.data)
  }
  for (const id of untrusted) sessions.delete(id)
  snapshot.sessions = [...sessions.values()]
  if (source.worktreeConversations !== undefined) {
    const markers = new Set<string>()
    for (const id of rows(source.worktreeConversations)) {
      const parsed = identifier.safeParse(id)
      if (!parsed.success || markers.has(parsed.data)) damaged = true
      else markers.add(parsed.data)
    }
    snapshot.worktreeConversations = [...markers]
  }
  return {
    original,
    snapshot,
    damage: damaged ? '部分记录异常，已跳过异常记录和相关绑定' : undefined,
  }
}

async function verifyBackup(path: string, original: Buffer) {
  const info = await lstat(path)
  if (
    !info.isFile() ||
    info.nlink !== 1 ||
    (process.platform !== 'win32' && (info.mode & 0o077) !== 0) ||
    !(await readFile(path)).equals(original)
  )
    throw new InvalidLedger('备份校验失败')
}

// Publish only complete bytes, never replace another file at the digest path.
// A crash after publication or a failed repair can then reuse the same backup.
async function backupLedger(file: string, original: Buffer) {
  const backup = file + '.corrupt-' + createHash('sha256').update(original).digest('hex')
  const existing = await lstat(backup).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!existing) {
    const tmp = backup + '.' + randomUUID() + '.tmp'
    const handle = await open(tmp, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(original)
        await handle.sync()
      } finally {
        await handle.close()
      }
      await link(tmp, backup).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    } finally {
      await unlink(tmp)
    }
  }
  await verifyBackup(backup, original)
  return backup
}
