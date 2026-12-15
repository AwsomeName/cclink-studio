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

/**
 * How the user organised the list in Studio. A separate file: an older Studio parses
 * `sessions.json` strictly and would set the whole index aside over an unknown field.
 */
const notesSchema = z.object({
  schemaVersion: z.literal(1),
  notes: z.record(
    z.string().min(1).max(128),
    z.object({
      title: z.string().min(1).max(200).optional(),
      hidden: z.boolean().optional(),
      annotation: z.string().max(200).optional(),
      archivedAt: z.number().int().nonnegative().optional(),
    }),
  ),
})
type SessionNotes = z.infer<typeof notesSchema>['notes']

export class CodexHostSessionStore {
  private readonly directory: string
  private readonly filePath: string
  private readonly notesPath: string
  private cache: SessionFile | null = null
  private notesCache: SessionNotes | null = null

  constructor(userDataPath: string) {
    this.directory = join(userDataPath, 'codexhost')
    this.filePath = join(this.directory, 'sessions.json')
    this.notesPath = join(this.directory, 'session-notes.json')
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
        (session) =>
          session.machineId === machineId &&
          session.workspacePath === workspacePath &&
          !this.loadNotes()[session.id]?.hidden,
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((session) => this.withNotes(session))
  }

  get(id: string): CodexHostSessionSummary | null {
    const session = this.load().sessions.find((item) => item.id === id)
    return session ? this.withNotes(session) : null
  }

  machineOf(threadId: string): string | null {
    return this.get(threadId)?.machineId ?? null
  }

  upsert(session: CodexHostSessionSummary): void {
    const file = this.load()
    const others = file.sessions.filter((entry) => entry.id !== session.id)
    // Oldest entries go first when the index is full; their Threads stay on that computer.
    const sessions = [...others, sessionSchema.strip().parse(session)]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
    this.save({ ...file, sessions })
  }

  /**
   * How the user organised one Thread in Studio. Keyed by Thread id alone, so it does not matter
   * whether the Thread is in the index; `hidden` keeps it out of the list.
   */
  annotate(id: string, change: SessionNotes[string]): void {
    const notes = this.loadNotes()
    this.saveNotes({ ...notes, [id]: { ...notes[id], ...change } })
  }

  /** The Thread itself is gone: drop its index entry and its notes. */
  forget(id: string): void {
    const file = this.load()
    this.save({ ...file, sessions: file.sessions.filter((session) => session.id !== id) })
    this.dropNotes([id])
  }

  touch(id: string): void {
    const session = this.load().sessions.find((item) => item.id === id)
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
    this.dropNotes(
      file.sessions
        .filter((session) => session.machineId === machineId)
        .map((session) => session.id),
    )
  }

  private withNotes(session: CodexHostSessionSummary): CodexHostSessionSummary {
    const { title, annotation, archivedAt } = this.loadNotes()[session.id] ?? {}
    return {
      ...session,
      ...(title ? { title } : {}),
      ...(annotation ? { annotation } : {}),
      ...(archivedAt ? { archivedAt } : {}),
    }
  }

  private loadNotes(): SessionNotes {
    if (this.notesCache) return this.notesCache
    if (!existsSync(this.notesPath)) return (this.notesCache = {})
    try {
      this.notesCache = notesSchema.parse(JSON.parse(readFileSync(this.notesPath, 'utf8'))).notes
    } catch {
      try {
        renameSync(this.notesPath, `${this.notesPath}.invalid-${Date.now()}`)
      } catch {
        // Stays unreadable; the sessions themselves are unaffected.
      }
      this.notesCache = {}
    }
    return this.notesCache
  }

  private dropNotes(ids: string[]): void {
    const notes = this.loadNotes()
    if (!ids.some((id) => notes[id])) return
    this.saveNotes(Object.fromEntries(Object.entries(notes).filter(([id]) => !ids.includes(id))))
  }

  private saveNotes(notes: SessionNotes): void {
    const parsed = notesSchema.parse({ schemaVersion: 1, notes })
    this.write(this.notesPath, parsed)
    this.notesCache = parsed.notes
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
    this.write(this.filePath, parsed)
    this.cache = parsed
  }

  private write(path: string, value: unknown): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const temporaryPath = join(this.directory, `.sessions.${process.pid}.${randomUUID()}.tmp`)
    let descriptor: number | null = null
    try {
      descriptor = openSync(temporaryPath, 'wx', 0o600)
      writeFileSync(descriptor, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
      fsyncSync(descriptor)
      closeSync(descriptor)
      descriptor = null
      renameSync(temporaryPath, path)
      chmodSync(path, 0o600)
    } catch (error) {
      if (descriptor !== null) closeSync(descriptor)
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
      throw error
    }
  }
}
