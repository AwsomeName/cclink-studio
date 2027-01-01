import { sessionKey, scopedSessionId } from './codexhost-session-key'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { HARNESS_ID_PATTERN, type CodexHostSessionSummary } from '../../shared/codexhost-session'
import { writePrivateJson } from './private-json-file'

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
      // Scoped to machine + project + thread, never to the raw Host ID.
      pendingMessageId: z.string().uuid().optional(),
      participation: z.enum(['sent', 'protected', 'home']).optional(),
      // Written by the removed local relay. Still read so those threads are never handed off.
      relayOwner: z.string().max(128).optional(),
      annotation: z.string().max(200).optional(),
      archivedAt: z.number().int().nonnegative().optional(),
      worktreeFork: z.boolean().optional(),
      branch: z
        .object({
          sourceId: z.string().refine(scopedSessionId),
          turnId: z.string().min(1).max(512),
          boundaryTurnId: z.string().min(1).max(512),
        })
        .optional(),
      studioDelegated: z.literal(true).optional(),
      seenTurnId: z.string().max(512).optional(),
    }),
  ),
})
type SessionNotes = z.infer<typeof notesSchema>['notes']

export class CodexHostSessionStore {
  private readonly filePath: string
  private readonly notesPath: string
  private cache: SessionFile | null = null
  private notesCache: SessionNotes | null = null
  private byKey = new Map<string, CodexHostSessionSummary>()
  private byRawId = new Map<string, CodexHostSessionSummary[]>()

  constructor(userDataPath: string) {
    this.filePath = join(userDataPath, 'codexhost', 'sessions.json')
    this.notesPath = join(userDataPath, 'codexhost', 'session-notes.json')
  }

  private indexSessions(sessions: CodexHostSessionSummary[]): void {
    this.byKey.clear()
    this.byRawId.clear()
    for (const session of sessions) {
      const key = sessionKey(session)
      this.byKey.set(key, session)
      const list = this.byRawId.get(session.id)
      if (list) list.push(session)
      else this.byRawId.set(session.id, [session])
    }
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
    this.load()
    const notes = this.loadNotes()
    const matched: Array<{ key: string; session: CodexHostSessionSummary }> = []
    for (const [key, session] of this.byKey) {
      if (
        session.machineId === machineId &&
        session.workspacePath === workspacePath &&
        notes[key]?.hidden !== true
      ) {
        matched.push({ key, session })
      }
    }
    return matched
      .sort((a, b) => b.session.updatedAt - a.session.updatedAt)
      .map(({ key, session }) => this.withNotes(session, [], key))
  }

  get(id: string): CodexHostSessionSummary | null {
    this.load()
    if (scopedSessionId(id)) {
      const hit = this.byKey.get(id)
      return hit ? this.withNotes(hit, [], id) : null
    }
    const found = this.matches(id)
    return found.length === 1 ? this.withNotes(found[0]!) : null
  }

  matches(id: string) {
    this.load()
    if (scopedSessionId(id)) {
      const hit = this.byKey.get(id)
      return hit ? [hit] : []
    }
    return [...(this.byRawId.get(id) ?? [])]
  }

  private noteKey(id: string) {
    if (scopedSessionId(id)) return id
    const rows = this.matches(id)
    if (rows.length > 1) throw Error('会话编号对应多个项目，请重新选择会话')
    return rows.length ? sessionKey(rows[0]!) : id
  }

  machineOf(threadId: string): string | null {
    return this.get(threadId)?.machineId ?? null
  }

  upsert(session: CodexHostSessionSummary): void {
    const file = this.load()
    this.loadNotes()
    const key = sessionKey(session)
    const others: CodexHostSessionSummary[] = []
    for (const [entryKey, entry] of this.byKey) {
      if (entryKey !== key) others.push(entry)
    }
    // Oldest entries go first when the index is full; their Threads stay on that computer.
    const sessions = [...others, sessionSchema.strip().parse(session)]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SESSIONS)
    this.save({ ...file, sessions })
  }

  /**
   * Notes also cover external Threads, never inferred from the selected machine.
   */
  annotate(id: string, change: SessionNotes[string]): void {
    id = this.noteKey(id)
    const notes = this.loadNotes()
    const current = notes[id]
    if (
      current &&
      Object.entries(change).every(
        ([key, value]) => current[key as keyof SessionNotes[string]] === value,
      )
    )
      return
    this.saveNotes({ ...notes, [id]: { ...current, ...change } })
  }

  /** The Thread itself is gone: drop its index entry and its notes. */
  forget(id: string): void {
    const file = this.load()
    this.loadNotes()
    id = this.noteKey(id)
    const sessions: CodexHostSessionSummary[] = []
    for (const [entryKey, session] of this.byKey) {
      if (entryKey !== id) sessions.push(session)
    }
    this.save({ ...file, sessions })
    this.dropNotes([id])
  }

  touch(id: string): void {
    const session = this.matches(this.noteKey(id))[0]
    if (session) this.upsert({ ...session, updatedAt: Date.now() })
  }

  /** After the machine was removed from 设置 → CodexHost: forget its sessions and chat switch. */
  forgetMachine(machineId: string, remoteIds: string[] = []): void {
    const file = this.load()
    this.loadNotes()
    this.save({
      ...file,
      chatEnabled: file.chatEnabled.filter((entry) => entry.machineId !== machineId),
      sessions: file.sessions.filter((session) => session.machineId !== machineId),
    })
    this.dropNotes([
      ...remoteIds,
      ...file.sessions.filter((session) => session.machineId === machineId).map(sessionKey),
    ])
  }

  hasBranch(key: string) {
    const note = this.loadNotes()[key]
    return !!note?.branch && !note.hidden
  }

  worktreeForks(machineId: string, path: string) {
    this.load()
    const notes = this.loadNotes()
    const ids: string[] = []
    for (const [key, row] of this.byKey) {
      if (
        row.machineId === machineId &&
        row.workspacePath === path &&
        notes[key]?.worktreeFork &&
        this.hasBranch(key)
      )
        ids.push(row.id)
    }
    return ids
  }

  branchCount(sourceId: string, turnId: string) {
    return Object.values(this.loadNotes()).filter(
      (n) => n.branch?.sourceId === sourceId && n.branch.turnId === turnId,
    ).length
  }

  pendingMessageId(key: string) {
    return this.loadNotes()[key]?.pendingMessageId
  }

  participation(key: string) {
    return this.loadNotes()[key]?.participation
  }

  relayOwner(id: string) {
    return this.loadNotes()[this.noteKey(id)]?.relayOwner
  }

  isHidden(id: string): boolean {
    return this.loadNotes()[this.noteKey(id)]?.hidden === true
  }

  /** Studio's own title, note, archive mark and read cursor laid over a session from any source. */
  withNotes(
    session: CodexHostSessionSummary,
    sources: string[] = [],
    key = sessionKey(session),
  ): CodexHostSessionSummary {
    const notes = this.loadNotes()
    const { archivedAt, seenTurnId, branch } = notes[key] ?? {}
    // A handoff continues the conversation, so the name the user gave it carries over.
    const line = [key, ...sources].map((entryKey) => notes[entryKey])
    const title = line.find((note) => note?.title)?.title
    const annotation = line.find((note) => note?.annotation !== undefined)?.annotation
    return {
      ...session,
      ...(session.handoff || session.handoffUnavailable || session.delegation
        ? { branch: undefined }
        : branch && session.branch?.sourceId === branch.sourceId
          ? { branch }
          : {}),
      ...(title ? { title } : {}),
      ...(annotation ? { annotation } : {}),
      ...(archivedAt ? { archivedAt } : {}),
      ...(line.some((note) => note?.studioDelegated) ? { studioDelegated: true as const } : {}),
      ...(seenTurnId !== undefined ? { seenTurnId } : {}),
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
    // Only migrate legacy notes with one indexed owner. Leave unresolved
    // notes intact and invisible rather than attributing them to a later host.
    const notes = { ...this.notesCache }
    let changed = false
    for (const [id, note] of Object.entries(notes)) {
      if (scopedSessionId(id)) continue
      const matches = this.matches(id)
      if (matches.length === 1) {
        const key = sessionKey(matches[0]!)
        notes[key] ??= note
      }
      delete notes[id]
      changed = true
    }
    if (changed) {
      const backup = this.notesPath + '.v1.bak'
      writePrivateJson(existsSync(backup) ? backup + '.' + Date.now() : backup, {
        schemaVersion: 1,
        notes: this.notesCache,
      })
      this.saveNotes(notes)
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
    writePrivateJson(this.notesPath, parsed)
    this.notesCache = parsed.notes
  }

  private load(): SessionFile {
    if (this.cache) return this.cache
    const empty: SessionFile = { schemaVersion: 1, chatEnabled: [], sessions: [] }
    if (!existsSync(this.filePath)) {
      this.indexSessions(empty.sessions)
      return (this.cache = empty)
    }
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
    this.indexSessions(this.cache.sessions)
    return this.cache
  }

  private save(file: SessionFile): void {
    const parsed = fileSchema.parse(file)
    writePrivateJson(this.filePath, parsed)
    this.cache = parsed
    this.indexSessions(parsed.sessions)
  }
}
