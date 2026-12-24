import { inspectHandoff } from './codexhost-handoff'
import { sessionKey, matchesSession } from './codexhost-session-key'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  CODEXHOST_HARNESS_LABEL,
  HARNESS_ID_PATTERN,
  type CodexHostSessionOrigin,
  type CodexHostSessionSummary,
} from '../../shared/codexhost-session'
import { threadPreviewSummary } from '../../shared/pasted-text'
import { CodexHostError, record, text, type CodexHostClient } from './codexhost-client'
import { userRequest } from './codexhost-session-projection'
import { writePrivateJson } from './private-json-file'

/**
 * User Threads of CodexHost workspaces as that computer lists them, whichever client created
 * them (ADR 0058). CodexHost is the source of truth; what is kept here is a cache for offline.
 *
 * A standalone Codex Desktop on that computer writes Threads without CodexHost events, so open
 * workspaces are also polled with a cheap query.
 */

const PAGE_SIZE = 50
const POLL_SIZE = 10
const POLL_MS = 5_000
/** A full read of the first page also finds Threads archived or deleted further down. */
const FULL_SYNC_MS = 60_000
const EVENT_DEBOUNCE_MS = 500
const MAX_CACHED_ROWS = 100
const MAX_CACHED_WORKSPACES = 50

/** Threads a Studio on that computer runs for itself: Bots, scheduled tasks, probes, memory. */
const STUDIO_INTERNAL_PREVIEW =
  /^(?:你是(?:本|这件)事务|你是负责开源项目调研的|你正在执行 CCLink Studio 的受限定时任务|这是连通性测试|为项目主人维护简洁中文项目记忆)/u

/** Notifications after which a Thread may enter, leave or move in the list. */
const LIST_EVENTS = new Set([
  'thread/started',
  'thread/name/updated',
  'thread/name/set',
  'thread/archived',
  'thread/archive',
  'thread/unarchived',
  'thread/unarchive',
  'thread/deleted',
  'thread/fork',
  'turn/start',
  'turn/started',
  'turn/completed',
])

const cachedSessionSchema = z.object({
  pendingCodex: z.literal(true).optional(),
  id: z.string().min(1).max(128),
  title: z.string().max(200),
  harness: z.string().regex(HARNESS_ID_PATTERN),
  harnessName: z.string().max(100).optional(),
  origin: z.enum(['codex-desktop', 'codexhost', 'studio', 'other']).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
})
const cacheSchema = z.object({
  schemaVersion: z.literal(1),
  workspaces: z
    .array(
      z.object({
        machineId: z.string().uuid(),
        path: z.string().min(1).max(4096),
        syncedAt: z.number().int().nonnegative(),
        sessions: z.array(cachedSessionSchema).max(MAX_CACHED_ROWS),
      }),
    )
    .max(MAX_CACHED_WORKSPACES),
})

interface Row {
  inspected?: boolean
  session: CodexHostSessionSummary
  /** Anything here changing means the row must be read again. */
  signature: string
}

interface WorkspaceThreads {
  machineId: string
  path: string
  rows: Map<string, Row>
  /** `undefined`: never read from the Host; `null`: every page was read. */
  cursor?: string | null
  /** Working directories the Host counts as this workspace (path aliases included). */
  cwds: Set<string>
  hostFilters?: boolean
  verifiedListCwd?: string
  syncedAt: number
  fullSyncAt: number
  error?: string
  /** Shown in Studio now; closed workspaces are not polled. */
  open: boolean
  queue: Promise<unknown>
}

export interface CodexHostThreadList {
  sessions: CodexHostSessionSummary[]
  hasMore: boolean
  /** Not confirmed by the Host since Studio started: shown from the cache. */
  cached: boolean
  error?: string
}

export interface CodexHostThreadDirectoryOptions {
  userDataPath?: string
  handoffSignal?: (machineId: string) => AbortSignal | undefined
  client: (machineId: string) => CodexHostClient
  /** False while asking is pointless (offline, invalid token): only the cache is used. */
  reachable: (machineId: string) => boolean
  /** These sessions changed, or joined or left a list. */
  changed: (machineId: string, sessionIds: string[] | 'all') => void
  /** Sessions to look at again on every poll (running in another client). */
  alsoPoll?: (machineId: string) => string[]
  describeError: (error: unknown) => string
  now?: () => number
}

export class CodexHostThreadDirectory {
  private readonly workspaces = new Map<string, WorkspaceThreads>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly refreshes = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly harnesses = new Map<string, string>()
  private readonly cachePath: string | undefined
  private readonly now: () => number

  constructor(private readonly options: CodexHostThreadDirectoryOptions) {
    this.now = options.now ?? Date.now
    this.cachePath = options.userDataPath
      ? join(options.userDataPath, 'codexhost', 'remote-threads.json')
      : undefined
    this.restore()
  }

  /** Current list. Reads the Host only the first time; afterwards events and polling keep it. */
  async list(machineId: string, path: string): Promise<CodexHostThreadList> {
    const entry = this.entry(machineId, path)
    entry.open = true
    if (entry.cursor === undefined && this.options.reachable(machineId)) {
      const reading = this.sync(entry, true).catch(() => {})
      // The last known list shows at once; `changed` follows when the Host has answered.
      if (!entry.rows.size) await reading
    }
    return this.snapshot(entry)
  }

  async refresh(machineId: string, path: string) {
    const entry = this.entry(machineId, path)
    await this.sync(entry, true)
    return this.snapshot(entry)
  }

  /** Merge a verified receipt into the same directory used by polling and pagination. */
  attach(
    target: CodexHostSessionSummary,
    handoff: NonNullable<CodexHostSessionSummary['handoff']>,
  ) {
    const entry = this.entry(target.machineId, target.workspacePath)
    let row = entry.rows.get(target.id)
    if (!row && target.harness === 'codex') {
      // Host 0.55 returns the new native id but does not list it before turn 1.
      // Only a direct read and a matching handoff receipt can create this row.
      row = { session: target, signature: 'unlisted-codex' }
      entry.rows.set(target.id, row)
    }
    if (!row || row.session.harness !== target.harness) return false
    row.inspected = true
    row.session = { ...row.session, handoff }
    if (row.signature === 'unlisted-codex') this.persist()
    this.options.changed(entry.machineId, [target.id])
    return true
  }

  // Inspect a few new rows per poll, without opening/resuming native Threads or
  // delaying the list. Keep the facts only in this live directory, never on disk.
  inspectNext(machineId: string, path: string) {
    const signal = this.options.handoffSignal?.(machineId)
    if (!signal || signal.aborted) return
    const entry = this.entry(machineId, path)
    if (!entry.open || entry.cursor === undefined || entry.error) return
    const rows = [...entry.rows.values()]
      .filter((r) => !r.inspected && Object.hasOwn(CODEXHOST_HARNESS_LABEL, r.session.harness))
      .sort((a, b) => newestFirst(a.session, b.session))
    for (const row of rows.slice(0, 4)) {
      row.inspected = true
      const target = row.session
      void Promise.resolve()
        .then(() => inspectHandoff(this.options.client(machineId), target, signal))
        .then((edge) => {
          if (!signal.aborted && entry.open && entry.rows.get(target.id) === row && edge)
            this.attach(target, edge)
        })
        .catch(() => {
          row.inspected = undefined
        })
    }
  }

  async more(machineId: string, path: string): Promise<CodexHostThreadList> {
    const entry = this.entry(machineId, path)
    await this.enqueue(entry, async () => {
      if (!entry.cursor) return
      let page
      try {
        page = await this.page(entry, { limit: PAGE_SIZE, cursor: entry.cursor })
      } catch (error) {
        if (!(error instanceof CodexHostError) || !/cursor/i.test(error.message)) throw error
        // The Host no longer accepts the position (restarted, or another version): start over.
        entry.cursor = undefined
        await this.readHead(entry, true)
        return
      }
      for (const [id, row] of page.rows) if (!entry.rows.has(id)) entry.rows.set(id, row)
      entry.cursor = page.cursor
      this.persist()
    })
    this.inspectNext(machineId, path)
    return this.snapshot(entry)
  }

  matches(id: string) {
    const matches: CodexHostSessionSummary[] = []
    for (const entry of this.workspaces.values())
      for (const { session } of entry.rows.values())
        if (matchesSession(session, id)) matches.push(session)
    return matches
  }

  get(id: string) {
    const rows = this.matches(id)
    return rows.length === 1 ? rows[0]! : null
  }

  machineOf(id: string): string | null {
    return this.get(id)?.machineId ?? null
  }

  /** Whether a Thread working in `cwd` belongs to the workspace it was listed in. */
  async ownsCwd(machineId: string, path: string, cwd: string): Promise<boolean> {
    const normalized = normalizeCwd(cwd)
    if (normalized === normalizeCwd(path)) return true
    const entry = this.entry(machineId, path)
    // Listed from the cache: other spellings of the folder are only known after a read.
    if (entry.cursor === undefined) await this.sync(entry, true)
    return entry.cwds.has(normalized)
  }

  forget(id: string): void {
    for (const entry of this.workspaces.values())
      for (const [raw, { session }] of entry.rows)
        if (sessionKey(session) === id) entry.rows.delete(raw)
    this.persist()
  }

  /** Drops everything known about a removed machine; returns its Thread ids. */
  forgetMachine(machineId: string): string[] {
    this.pause(machineId)
    const ids: string[] = []
    for (const [key, entry] of this.workspaces) {
      if (entry.machineId !== machineId) continue
      ids.push(...[...entry.rows.values()].map((row) => sessionKey(row.session)))
      this.workspaces.delete(key)
    }
    this.persist()
    return ids
  }

  /** Workspaces still open; the others stop being polled. */
  keepOpen(refs: Array<{ machineId: string; path: string }>): void {
    const wanted = new Set(refs.map((ref) => keyOf(ref.machineId, ref.path)))
    for (const [key, entry] of this.workspaces) if (!wanted.has(key)) entry.open = false
  }

  /** The machine is online: read its lists now and keep them current. */
  resume(machineId: string): void {
    this.pause(machineId)
    let timer: ReturnType<typeof setTimeout>
    const schedule = (delay: number, first: boolean): void => {
      timer = setTimeout(() => void tick(first), delay)
      this.timers.set(machineId, timer)
    }
    const tick = async (first: boolean): Promise<void> => {
      for (const entry of this.openEntries(machineId)) {
        const full = first || this.now() - entry.fullSyncAt >= FULL_SYNC_MS
        // The link reports connection problems; the list simply stays as it was.
        await this.sync(entry, full).catch(() => {})
        this.inspectNext(machineId, entry.path)
      }
      const also = this.options.alsoPoll?.(machineId) ?? []
      if (also.length) this.options.changed(machineId, also)
      // Paused or resumed again meanwhile: that decision stands.
      if (this.timers.get(machineId) === timer) schedule(POLL_MS, false)
    }
    schedule(0, true)
  }

  pause(machineId: string): void {
    clearTimeout(this.timers.get(machineId))
    this.timers.delete(machineId)
    clearTimeout(this.refreshes.get(machineId))
    this.refreshes.delete(machineId)
  }

  /** A CodexHost notification: lists may have to be read again. */
  noteEvent(machineId: string, method: string | undefined): void {
    if (!method || !LIST_EVENTS.has(method) || this.refreshes.has(machineId)) return
    this.refreshes.set(
      machineId,
      setTimeout(() => {
        this.refreshes.delete(machineId)
        for (const entry of this.openEntries(machineId))
          void this.sync(entry, false).catch(() => {})
      }, EVENT_DEBOUNCE_MS),
    )
  }

  dispose(): void {
    for (const id of [...this.timers.keys(), ...this.refreshes.keys()]) this.pause(id)
  }

  private openEntries(machineId: string): WorkspaceThreads[] {
    return [...this.workspaces.values()].filter(
      (entry) => entry.open && entry.machineId === machineId,
    )
  }

  private entry(machineId: string, path: string): WorkspaceThreads {
    const key = keyOf(machineId, path)
    let entry = this.workspaces.get(key)
    if (!entry) {
      entry = {
        machineId,
        path,
        rows: new Map(),
        cwds: new Set(),
        syncedAt: 0,
        fullSyncAt: 0,
        open: false,
        queue: Promise.resolve(),
      }
      this.workspaces.set(key, entry)
    }
    return entry
  }

  private snapshot(entry: WorkspaceThreads): CodexHostThreadList {
    return {
      sessions: [...entry.rows.values()].map((row) => row.session).sort(newestFirst),
      hasMore: Boolean(entry.cursor),
      cached: entry.cursor === undefined,
      ...(entry.error ? { error: entry.error } : {}),
    }
  }

  /** One request at a time per workspace, so an older answer never replaces a newer one. */
  private enqueue<T>(entry: WorkspaceThreads, action: () => Promise<T>): Promise<T> {
    const next = entry.queue.then(action, action)
    entry.queue = next.catch(() => {})
    return next
  }

  private sync(entry: WorkspaceThreads, full: boolean): Promise<void> {
    return this.enqueue(entry, async () => {
      try {
        const complete = full || entry.cursor === undefined
        const gone = await this.readHead(entry, complete)
        // The cheap query misses Threads the state database has not indexed yet: confirm.
        if (gone && !complete) await this.readHead(entry, true)
        if (entry.error) this.options.changed(entry.machineId, 'all')
        entry.error = undefined
      } catch (error) {
        const message = this.options.describeError(error)
        if (entry.error !== message && entry.rows.size) {
          entry.error = message
          this.options.changed(entry.machineId, 'all')
        }
        entry.error = message
        throw error
      }
    })
  }

  /** Returns whether known Threads were missing from a cheap read (nothing is removed then). */
  private async readHead(entry: WorkspaceThreads, full: boolean): Promise<boolean> {
    const first = entry.cursor === undefined
    const page = await this.page(
      entry,
      full ? { limit: PAGE_SIZE } : { limit: POLL_SIZE, useStateDbOnly: true },
    )
    // An empty native Codex handoff isn't in thread/list. On a cold start
    // recheck only cached receipt IDs, never open or resume file-scope Threads.
    for (const [id, row] of entry.rows) {
      if (page.rows.has(id) || row.signature !== 'unlisted-codex') continue
      if (row.session.handoff) {
        page.rows.set(id, row)
        continue
      }
      const client = this.options.client(entry.machineId)
      try {
        const edge = await inspectHandoff(client, row.session)
        if (!edge) continue
        const thread = record(
          record(await client.call('thread/read', { threadId: id, includeTurns: false })).thread,
        )
        if (
          thread.id !== id ||
          !isUserThread(thread, true) ||
          thread.archived === true ||
          thread.modelProvider === 'codexhost' ||
          !text(thread.cwd) ||
          (normalizeCwd(text(thread.cwd)!) !== normalizeCwd(entry.path) &&
            !entry.cwds.has(normalizeCwd(text(thread.cwd)!)))
        )
          continue
        page.rows.set(id, {
          session: { ...row.session, handoff: edge },
          signature: 'unlisted-codex',
          inspected: true,
        })
      } catch {
        /* An unverified entry cannot expose a new thread. */
      }
    }
    const missing = [...entry.rows].filter(
      ([id, row]) =>
        !page.rows.has(id) && (page.cursor === null || row.session.updatedAt > page.floor),
    )
    if (missing.length && !full) return true
    const changed: string[] = []
    for (const [id] of missing) {
      entry.rows.delete(id)
      changed.push(id)
    }
    // Nothing in common with what is shown: a long absence left a gap, start over from here.
    const gap =
      !first &&
      page.cursor !== null &&
      entry.rows.size > 0 &&
      ![...page.rows.keys()].some((id) => entry.rows.has(id))
    if (first || gap || entry.cursor === undefined) {
      for (const id of entry.rows.keys()) if (!page.rows.has(id)) entry.rows.delete(id)
      entry.cursor = page.cursor
    } else if (page.cursor === null) entry.cursor = null
    for (const [id, row] of page.rows) {
      const previous = entry.rows.get(id)
      if (
        previous?.signature === row.signature &&
        previous.session.harness === row.session.harness &&
        previous.session.handoff === row.session.handoff
      )
        continue
      if (previous?.session.handoff && previous.session.harness === row.session.harness) {
        row.session.handoff = previous.session.handoff
        row.inspected = true
      }
      changed.push(id)
      entry.rows.set(id, row)
    }
    entry.syncedAt = this.now()
    if (full) entry.fullSyncAt = entry.syncedAt
    if (changed.length || first) this.persist()
    if (first || gap) this.options.changed(entry.machineId, 'all')
    else if (changed.length) this.options.changed(entry.machineId, changed)
    return false
  }

  private async page(
    entry: WorkspaceThreads,
    options: { limit: number; cursor?: string; useStateDbOnly?: boolean },
  ): Promise<{ rows: Map<string, Row>; cursor: string | null; floor: number }> {
    const client = this.options.client(entry.machineId)
    const list = async (cwd: string) =>
      record(
        await client.call('thread/list', {
          cwd,
          sortKey: 'updated_at',
          sortDirection: 'desc',
          archived: false,
          ...options,
        }),
      )
    const root = normalizeCwd(entry.path)
    let result = await list(entry.verifiedListCwd ?? entry.path)
    if (!Array.isArray(result['data'])) {
      throw new CodexHostError('protocol', 'CodexHost 返回的会话列表无法识别')
    }
    let raw = result['data'].map(record)
    // On darwin Host 0.55 lists a Codex Thread under both spellings but
    // an external handoff only under the canonical one. Never infer ownership
    // from the prefix. Require the same source ID and cwd in both filtered lists.
    if (
      !entry.verifiedListCwd &&
      !options.cursor &&
      !options.useStateDbOnly &&
      /^\/(var|tmp)\//.test(root) &&
      !root.split('/').includes('..') &&
      this.options.handoffSignal?.(entry.machineId) &&
      raw.length
    ) {
      const candidate = '/private' + root
      const shared = new Set(
        raw.filter((t) => t.cwd === entry.path && isUserThread(t) && text(t.id)).map((t) => t.id),
      )
      if (shared.size && (await client.manifest().catch(() => undefined))?.platform === 'darwin') {
        const other = await list(candidate).catch(() => undefined)
        const rows = Array.isArray(other?.data) ? other.data.map(record) : []
        if (
          other &&
          rows.some((t) => shared.has(t.id) && t.cwd === entry.path) &&
          rows.every((t) => t.cwd === entry.path || t.cwd === candidate)
        ) {
          const probe = record(
            await client
              .call('thread/list', { cwd: candidate + '/.cclink-no-such-folder', limit: 1 })
              .catch(() => null),
          )
          if (Array.isArray(probe.data) && !probe.data.length) {
            entry.verifiedListCwd = candidate
            entry.hostFilters = true
            entry.cursor = undefined
            result = other
            raw = rows
          }
        }
      }
    }
    const foreign = raw.some((thread) => normalizeCwd(text(thread['cwd']) ?? '') !== root)
    if (foreign && entry.hostFilters === undefined) {
      // Different spelling of the same folder, or a Host that ignores `cwd`? Ask for a folder
      // that cannot exist: only a Host that filters answers with nothing.
      const probe = record(
        await client.call('thread/list', { cwd: `${root}/.cclink-no-such-folder`, limit: 1 }),
      )
      entry.hostFilters = Array.isArray(probe['data']) && probe['data'].length === 0
    }
    const threads = raw.filter((thread) => {
      const cwd = text(thread['cwd'])
      if (!cwd || !text(thread['id']) || !isUserThread(thread)) return false
      return normalizeCwd(cwd) === root || entry.hostFilters === true
    })
    await this.readHarnesses(entry, client, threads)
    const rows = new Map<string, Row>()
    for (const thread of threads) {
      entry.cwds.add(normalizeCwd(text(thread['cwd'])!))
      const session = this.summary(entry, thread)
      rows.set(session.id, {
        session,
        signature: JSON.stringify([
          session.updatedAt,
          session.title,
          record(thread['status'])['type'],
          session.origin,
          session.createdAt,
          session.harness,
        ]),
      })
    }
    const last = raw.at(-1)
    return {
      rows,
      cursor: text(result['nextCursor']) ?? null,
      floor: last ? milliseconds(last['updatedAt']) : 0,
    }
  }

  /** List rows of external AIs do not say which one runs them. */
  private async readHarnesses(
    entry: WorkspaceThreads,
    client: CodexHostClient,
    threads: Record<string, unknown>[],
  ): Promise<void> {
    const threadIds = threads
      .filter((thread) => thread['modelProvider'] === 'codexhost')
      .map((thread) => text(thread['id'])!)
      .filter(
        (id) =>
          !this.harnesses.has(
            sessionKey({ id, machineId: entry.machineId, workspacePath: entry.path }),
          ),
      )
    if (!threadIds.length) return
    const owners = await client
      .call('codexhost/thread/ownership/list', { threadIds })
      .then((value) => record(value)['threads'])
      .catch(() => [])
    for (const owner of Array.isArray(owners) ? owners.map(record) : []) {
      const id = text(owner['threadId'])
      const harness = text(owner['harnessId'])
      if (id && harness && HARNESS_ID_PATTERN.test(harness))
        this.harnesses.set(
          sessionKey({ id, machineId: entry.machineId, workspacePath: entry.path }),
          harness,
        )
    }
  }

  private summary(
    entry: WorkspaceThreads,
    thread: Record<string, unknown>,
  ): CodexHostSessionSummary {
    const id = text(thread['id'])!
    const external = thread['modelProvider'] === 'codexhost'
    const harness = external
      ? (this.harnesses.get(
          sessionKey({ id, machineId: entry.machineId, workspacePath: entry.path }),
        ) ?? 'external')
      : 'codex'
    const preview = firstLine(threadPreviewSummary(userRequest(text(thread['preview']) ?? '')))
    return {
      id,
      machineId: entry.machineId,
      workspacePath: entry.path,
      title: firstLine(text(thread['name']) ?? '') || preview || '未命名会话',
      harness,
      harnessName: Object.hasOwn(CODEXHOST_HARNESS_LABEL, harness)
        ? CODEXHOST_HARNESS_LABEL[harness]
        : harness === 'external'
          ? '其他 AI'
          : harness,
      origin: originOf(thread, external),
      createdAt: milliseconds(thread['createdAt']),
      updatedAt: milliseconds(thread['updatedAt']),
    }
  }

  private restore(): void {
    if (!this.cachePath || !existsSync(this.cachePath)) return
    try {
      const cache = cacheSchema.parse(JSON.parse(readFileSync(this.cachePath, 'utf8')))
      for (const item of cache.workspaces) {
        const entry = this.entry(item.machineId, item.path)
        entry.syncedAt = item.syncedAt
        for (const { pendingCodex, ...session } of item.sessions)
          entry.rows.set(session.id, {
            session: { ...session, machineId: item.machineId, workspacePath: item.path },
            signature: pendingCodex && session.harness === 'codex' ? 'unlisted-codex' : 'cached',
          })
      }
    } catch {
      try {
        renameSync(this.cachePath, `${this.cachePath}.invalid-${this.now()}`)
      } catch {
        // Only a cache: the Host is asked again.
      }
    }
  }

  private persist(): void {
    if (!this.cachePath) return
    const workspaces = [...this.workspaces.values()]
      .filter((entry) => entry.syncedAt > 0)
      .sort((a, b) => b.syncedAt - a.syncedAt)
      .slice(0, MAX_CACHED_WORKSPACES)
      .map((entry) => ({
        machineId: entry.machineId,
        path: entry.path,
        syncedAt: entry.syncedAt,
        sessions: this.snapshot(entry)
          .sessions.slice(0, MAX_CACHED_ROWS)
          .map((s) =>
            entry.rows.get(s.id)?.signature === 'unlisted-codex' ? { ...s, pendingCodex: true } : s,
          ),
      }))
    try {
      writePrivateJson(this.cachePath, cacheSchema.parse({ schemaVersion: 1, workspaces }))
    } catch {
      // A cache that cannot be written must not break the live list.
    }
  }
}

/** Only conversations a person holds: no sub-agents, helper Threads or file-tree scope Threads. */
export function isUserThread(thread: Record<string, unknown>, verifiedHandoff = false): boolean {
  if (thread['ephemeral'] === true) return false
  if (text(thread['parentThreadId']) || text(thread['agentRole']) || text(thread['agentNickname']))
    return false
  // Codex describes sub-agent sources as an object, user sources as a name.
  if (thread['source'] !== null && typeof thread['source'] === 'object') return false
  const threadSource = text(thread['threadSource'])
  if (threadSource && threadSource !== 'user') return false
  const preview = text(thread['preview'])
  // A Thread nobody has written in: the file tree's scope Thread, if a Host ever lists it.
  if (
    !verifiedHandoff &&
    !preview &&
    !text(thread['name']) &&
    thread['modelProvider'] !== 'codexhost'
  )
    return false
  return !(
    preview &&
    text(thread['originator']) === 'cclink_studio' &&
    STUDIO_INTERNAL_PREVIEW.test(preview)
  )
}

function originOf(thread: Record<string, unknown>, external: boolean): CodexHostSessionOrigin {
  const originator = text(thread['originator']) ?? ''
  if (external || originator.startsWith('codexhost')) return 'codexhost'
  if (/^codex[ _]desktop$/i.test(originator)) return 'codex-desktop'
  return originator === 'cclink_studio' ? 'studio' : 'other'
}

const keyOf = (machineId: string, path: string): string => `${machineId}\n${normalizeCwd(path)}`

function normalizeCwd(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/u, '') || '/' : path
}

function firstLine(value: string): string {
  const line =
    value
      .split('\n')
      .find((part) => part.trim())
      ?.trim() ?? ''
  const characters = [...line]
  return characters.length > 60 ? `${characters.slice(0, 60).join('')}…` : line
}

/** CodexHost reports whole seconds. */
function milliseconds(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value * 1000)
    : 0
}

const newestFirst = (a: CodexHostSessionSummary, b: CodexHostSessionSummary): number =>
  b.updatedAt - a.updatedAt
