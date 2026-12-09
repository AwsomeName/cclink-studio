import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { HARNESS_ID_PATTERN, type CodexHostSessionSummary } from '../../shared/codexhost-session'

/**
 * Index of the CodexHost sessions Studio created, and the per-machine chat switch (ADR 0045 §3).
 *
 * Kept apart from `connections.json`, whose strict schema an older Studio would reject. Holds no
 * message text and no token: conversations are re-read from CodexHost.
 */
const MAX_SESSIONS = 500

const sessionSchema = z
  .object({
    id: z.string().min(1).max(128),
    machineId: z.string().uuid(),
    workspacePath: z.string().min(1).max(4096),
    title: z.string().max(200),
    harnessName: z.string().max(100).optional(),
    harness: z.string().regex(HARNESS_ID_PATTERN),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict()

const fileSchema = z
  .object({
    schemaVersion: z.literal(1),
    chatEnabled: z
      .array(z.object({ machineId: z.string().uuid(), enabledAt: z.number().int() }).strict())
      .max(64),
    sessions: z.array(sessionSchema).max(MAX_SESSIONS),
  })
  .strict()

type SessionFile = z.infer<typeof fileSchema>

export class CodexHostSessionStore {
  private readonly directory: string
  private readonly filePath: string
  private cache: SessionFile | null = null

  constructor(userDataPath: string) {
    this.directory = join(userDataPath, 'codexhost')
    this.filePath = join(this.directory, 'sessions.json')
  }

  isChatEnabled(machineId: string): boolean {
    return this.load().chatEnabled.some((entry) => entry.machineId === machineId)
  }

  setChatEnabled(machineId: string, enabled: boolean): void {
    const file = this.load()
    const others = file.chatEnabled.filter((entry) => entry.machineId !== machineId)
    this.save({
      ...file,
      chatEnabled: enabled ? [...others, { machineId, enabledAt: Date.now() }] : others,
    })
  }

  list(machineId: string, workspacePath: string): CodexHostSessionSummary[] {
    return this.load()
      .sessions.filter(
        (session) => session.machineId === machineId && session.workspacePath === workspacePath,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
  }

  get(id: string): CodexHostSessionSummary | null {
    return this.load().sessions.find((session) => session.id === id) ?? null
  }

  machineOf(threadId: string): string | null {
    return this.get(threadId)?.machineId ?? null
  }

  upsert(session: CodexHostSessionSummary): void {
    const file = this.load()
    const others = file.sessions.filter((entry) => entry.id !== session.id)
    // Oldest entries go first when the index is full; their Threads stay on that computer.
    const sessions = [...others, session]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
    this.save({ ...file, sessions })
  }

  forget(id: string): void {
    const file = this.load()
    this.save({ ...file, sessions: file.sessions.filter((session) => session.id !== id) })
  }

  touch(id: string): void {
    const session = this.get(id)
    if (session) this.upsert({ ...session, updatedAt: Date.now() })
  }

  /** After the machine was removed from 设置 → 远程设备与主机: forget its sessions and chat switch. */
  forgetMachine(machineId: string): void {
    const file = this.load()
    this.save({
      ...file,
      chatEnabled: file.chatEnabled.filter((entry) => entry.machineId !== machineId),
      sessions: file.sessions.filter((session) => session.machineId !== machineId),
    })
  }

  private load(): SessionFile {
    if (this.cache) return this.cache
    const empty: SessionFile = { schemaVersion: 1, chatEnabled: [], sessions: [] }
    if (!existsSync(this.filePath)) return (this.cache = empty)
    try {
      this.cache = fileSchema.parse(JSON.parse(readFileSync(this.filePath, 'utf8')))
    } catch {
      try {
        renameSync(this.filePath, `${this.filePath}.invalid-${Date.now()}`)
      } catch {
        // Stays unreadable; Studio continues with an empty index.
      }
      this.cache = empty
    }
    return this.cache
  }

  private save(file: SessionFile): void {
    const parsed = fileSchema.parse(file)
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const temporaryPath = join(this.directory, `.sessions.${process.pid}.${randomUUID()}.tmp`)
    let descriptor: number | null = null
    try {
      descriptor = openSync(temporaryPath, 'wx', 0o600)
      writeFileSync(descriptor, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8')
      fsyncSync(descriptor)
      closeSync(descriptor)
      descriptor = null
      renameSync(temporaryPath, this.filePath)
      chmodSync(this.filePath, 0o600)
      this.cache = parsed
    } catch (error) {
      if (descriptor !== null) closeSync(descriptor)
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
      throw error
    }
  }
}
