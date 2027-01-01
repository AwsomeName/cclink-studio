import { isDeepStrictEqual } from 'node:util'
import { inspectHandoff, inspectHandoffDetail } from './codexhost-handoff'
import { sessionKey, scopedSessionId } from './codexhost-session-key'
import { existsSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  CODEXHOST_HARNESS_LABEL,
  HARNESS_ID_PATTERN,
  type CodexHostSessionOrigin,
  type CodexHostSessionSummary,
} from '../../shared/codexhost-session'
import { threadPreviewSummary } from '../../shared/message-parts'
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
/** Delegated Threads in worktrees read one by one per refresh; `thread/list` never has them. */
const MAX_WORKTREE_READS = 30
/** Pages searched for pinned sessions; only sessions that no longer exist take all of them. */
const MAX_PINNED_PAGES = 20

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
  'thread/title/updated',
  'thread/title/set',
  'codexhost/thread/tree/changed',
])
/** Of those, the ones after which a delegation edge may be new or gone. */
const TREE_EVENTS = /^(?:codexhost\/thread\/tree\/|thread\/(?:started|deleted|(?:un)?archived?)$)/u

const threadId = z.string().min(1).max(256)
const treeSchema = z.object({
  parents: z.record(threadId, threadId),
  handoffs: z.record(threadId, z.unknown()).optional(),
})

const cachedSessionSchema = z.object({
  pendingCodex: z.literal(true).optional(), // Legacy native-only cache.
  unlisted: z.literal(true).optional(),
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
  /** Cached `sessionKey(session)` so matching and listing never re-hash every row. */
  key: string
  inspected?: boolean
  inspecting?: { signal: AbortSignal; done: Promise<string | undefined> }
  sourceDeleted?: AbortSignal
  inspectAttempts?: number
  /** Set only for a delegated Thread that works in a managed worktree of this project. */
  worktreeCwd?: string
  /** A second spelling proven by this Thread in both Host-filtered lists. Never persisted. */
  aliasCwd?: string
  session: CodexHostSessionSummary
  active?: boolean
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
  /** Child → parent, and the Threads a handoff created. Unset until the Host has answered. */
  tree?: { parents: ReadonlyMap<string, string>; handoffs: ReadonlyMap<string, string | undefined> }
  treeStale: boolean
  /** Delegated Threads known to work elsewhere: a Thread never changes its folder. */
  outside: Set<string>
  /** Keys of the sessions the user pinned: listed however old they are. */
  pinned: ReadonlySet<string>
  /** Pinned keys already looked for since the list was last started over. */
  searched: Set<string>
  /** Pinned rows kept from before that, until the search has confirmed them. */
  unconfirmed: Set<string>
  restarts: number
  /** Worktree Threads already looked at since the edges were last read. */
  tried: Set<string>
  /** Worktree Threads by when they were last read, longest ago first: refreshes take turns. */
  readOrder: Set<string>
  verifiedListCwd?: string
  syncedAt: number
  fullSyncAt: number
  error?: string
  /** Shown in Studio now; closed workspaces are not polled. */
  open: boolean
  queue: Promise<unknown>
  lifetime: AbortController
  recheck?: Promise<void>
}

/** The Host names an external AI's Thread only once its first turn is over. */
export const UNTITLED_SESSION = '未命名会话'

export interface CodexHostThreadList {
  sessions: CodexHostSessionSummary[]
  hasMore: boolean
  /** Not confirmed by the Host since Studio started: shown from the cache. */
  cached: boolean
  error?: string
}

export interface CodexHostThreadDirectoryOptions {
  userDataPath?: string
  hasBranch?: (key: string) => boolean
  worktreeForks?: (machineId: string, path: string) => string[]
  isHidden?: (key: string) => boolean
  handoffSignal?: (machineId: string, purpose?: 'recheck') => AbortSignal | undefined
  client: (machineId: string) => CodexHostClient
  /** False while asking is pointless (offline, invalid token): only the cache is used. */
  reachable: (machineId: string) => boolean
  /** These sessions changed, or joined or left a list. */
  changed: (machineId: string, sessionIds: string[] | 'all') => void
  /** Live status from thread/list, never restored from disk. */
  onActive?: (session: CodexHostSessionSummary) => void
  /** Sessions to look at again on every poll (running in another client). */
  alsoPoll?: (machineId: string) => string[]
  describeError: (error: unknown) => string
  now?: () => number
}

export class CodexHostThreadDirectory {
  private readonly workspaces = new Map<string, WorkspaceThreads>()
  private readonly byKey = new Map<string, CodexHostSessionSummary>()
  private readonly byRawId = new Map<string, Map<string, CodexHostSessionSummary>>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly refreshes = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly removalChecks = new Set<{ key: string; controller: AbortController }>()
  private readonly harnesses = new Map<string, string>()
  /** Hosts without `thread/tree/read`; asked again after the next reconnect. */
  private readonly treeless = new Set<string>()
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
  async list(
    machineId: string,
    path: string,
    pinned?: readonly string[],
  ): Promise<CodexHostThreadList> {
    const entry = this.entry(machineId, path)
    entry.open = true
    if (pinned) entry.pinned = new Set(pinned)
    if (entry.cursor === undefined && this.options.reachable(machineId)) {
      const reading = this.sync(entry, true).catch(() => {})
      // The last known list shows at once; `changed` follows when the Host has answered.
      if (!entry.rows.size) await reading
    } else if (this.unsearchedPins(entry).length && this.options.reachable(machineId)) {
      void this.enqueue(entry, () => this.findPinned(entry)).catch(() => {})
    }
    return this.snapshot(entry)
  }

  ids(machineId: string, path: string) {
    return this.entry(machineId, path).rows.keys()
  }

  hasError(machineId: string, path: string) {
    return !!this.entry(machineId, path).error
  }

  async refresh(machineId: string, path: string, handoff = false) {
    const entry = this.entry(machineId, path)
    await this.sync(entry, true, handoff)
    // Explicit full refreshes may wait for verification, never hold the list queue for it.
    if (!handoff) await entry.recheck
    return this.snapshot(entry)
  }

  watchRemoval(key: string, controller: AbortController) {
    const check = { key, controller }
    this.removalChecks.add(check)
    return () => this.removalChecks.delete(check)
  }

  private indexRow(row: Row): void {
    // Cached IDs are hints until both the Thread and its edge have been verified.
    if (row.signature === 'unlisted' && !row.session.handoff) return
    this.byKey.set(row.key, row.session)
    let bucket = this.byRawId.get(row.session.id)
    if (!bucket) {
      bucket = new Map()
      this.byRawId.set(row.session.id, bucket)
    }
    bucket.set(row.key, row.session)
  }

  private unindexRow(row: Row): void {
    this.byKey.delete(row.key)
    const bucket = this.byRawId.get(row.session.id)
    if (bucket) {
      bucket.delete(row.key)
      if (!bucket.size) this.byRawId.delete(row.session.id)
    }
  }

  private setRow(entry: WorkspaceThreads, id: string, row: Row): void {
    const previous = entry.rows.get(id)
    if (previous) this.unindexRow(previous)
    entry.rows.set(id, row)
    this.indexRow(row)
  }

  private deleteRow(entry: WorkspaceThreads, id: string): void {
    const previous = entry.rows.get(id)
    if (!previous) return
    entry.rows.delete(id)
    for (const check of this.removalChecks) if (check.key === previous.key) check.controller.abort()
    this.unindexRow(previous)
    this.harnesses.delete(previous.key)
  }

  async confirmHarness(
    client: CodexHostClient,
    target: CodexHostSessionSummary,
    signal?: AbortSignal,
  ) {
    const owners = await this.queryHarnesses(client, [target.id], signal)
    return owners.get(target.id) === target.harness
  }

  rememberFork(target: CodexHostSessionSummary, thread: Record<string, unknown>) {
    const entry = this.entry(target.machineId, target.workspacePath)
    this.harnesses.set(sessionKey(target), target.harness)
    const row = this.row(entry, thread)
    if (target.worktree) {
      row.worktreeCwd = normalizeCwd(text(thread.cwd)!)
      row.session.worktree = target.worktree
    }
    this.setRow(entry, target.id, row)
    this.options.changed(target.machineId, [target.id])
  }

  /** Merge a verified receipt into the same directory used by polling and pagination. */
  attach(
    target: CodexHostSessionSummary,
    handoff: NonNullable<CodexHostSessionSummary['handoff']>,
    verifiedThread?: Record<string, unknown>,
  ) {
    const entry = this.entry(target.machineId, target.workspacePath)
    let row = entry.rows.get(target.id)
    if (!row) {
      if (target.harness !== 'codex') {
        if (verifiedThread?.id !== target.id || verifiedThread.modelProvider !== 'codexhost')
          return false
        this.harnesses.set(sessionKey(target), target.harness)
        row = this.row(entry, verifiedThread)
        row.signature = 'unlisted'
      } else row = { key: sessionKey(target), session: target, signature: 'unlisted' }
      this.setRow(entry, target.id, row)
    }
    if (row.session.harness !== target.harness || row.worktreeCwd) return false
    row.inspecting = undefined
    row.inspected = true
    if (row.session.handoff) return isDeepStrictEqual(row.session.handoff, handoff)
    const { handoffUnavailable: _, ...session } = row.session
    row.session = { ...session, handoff }
    this.indexRow(row)
    if (verifiedThread || row.signature === 'unlisted') this.persist()
    this.options.changed(entry.machineId, [target.id])
    return true
  }

  /** Inspect open workspaces on this machine once handoff capability is confirmed. */
  inspectOpen(machineId: string): void {
    for (const entry of this.openEntries(machineId)) this.inspectNext(machineId, entry.path)
  }

  // Inspect a few new rows per poll, handoff targets the Host named first, without opening/resuming native Threads or
  // delaying the list. Keep the facts only in this live directory, never on disk.
  inspectNext(machineId: string, path: string) {
    const signal = this.options.handoffSignal?.(machineId)
    if (!signal || signal.aborted) return
    const entry = this.entry(machineId, path)
    if (!entry.open || entry.cursor === undefined || entry.error) return
    const rows = [...entry.rows.values()].filter(
      (row) =>
        row.signature !== 'unlisted' &&
        !row.inspected &&
        Object.hasOwn(CODEXHOST_HARNESS_LABEL, row.session.harness),
    )
    const named = (row: Row) => Boolean(entry.tree?.handoffs.has(row.session.id))
    const limit = Math.min(12, Math.max(4, rows.filter(named).length))
    const pending = rows.filter((row) => row.inspecting && !row.inspecting.signal.aborted)
    if (pending.length >= limit) return
    // Count in-flight reads across repeated probes. Failed rows must not starve older threads.
    const next = rows
      .filter((row) => !row.inspecting || row.inspecting.signal.aborted)
      .sort(
        (a, b) =>
          (a.inspectAttempts ?? 0) - (b.inspectAttempts ?? 0) ||
          Number(named(b)) - Number(named(a)) ||
          newestFirst(a.session, b.session),
      )
    for (const row of next.slice(0, limit - pending.length))
      void this.inspectRow(entry, row, signal)
  }

  private inspectRow(entry: WorkspaceThreads, row: Row, signal: AbortSignal) {
    if (row.inspecting && !row.inspecting.signal.aborted) return row.inspecting.done
    row.inspectAttempts = (row.inspectAttempts ?? 0) + 1
    const target = row.session
    const done: Promise<string | undefined> = Promise.resolve()
      .then(() => inspectHandoffDetail(this.options.client(entry.machineId), target, signal))
      .then((detail) => {
        const current = entry.rows.get(target.id)
        if (
          current?.inspecting?.done !== done ||
          signal.aborted ||
          !entry.open ||
          this.workspaces.get(keyOf(entry.machineId, entry.path)) !== entry
        )
          return
        if (detail) {
          const named = entry.tree?.handoffs.get(target.id)
          if (named && named !== detail.sourceThreadId) return
          if (this.attach(current.session, detail.edge)) return detail.sourceThreadId
        } else if (!entry.tree?.handoffs.has(target.id)) current.inspected = true
      })
      .catch(() => undefined)
      .finally(() => {
        const current = entry.rows.get(target.id)
        if (current?.inspecting?.done === done) current.inspecting = undefined
      })
    row.inspecting = { signal, done }
    return done
  }

  sourceDeleted(target: CodexHostSessionSummary): boolean {
    const row = this.workspaces
      .get(keyOf(target.machineId, target.workspacePath))
      ?.rows.get(target.id)
    return !!row?.sourceDeleted && !row.sourceDeleted.aborted
  }

  /** Opening a segment or refreshing its AI menu must not wait for the background scan.
   * Read just the verified predecessor, without advancing the user's list cursor. */
  async inspectSelected(machineId: string, path: string, key: string) {
    const entry = this.workspaces.get(keyOf(machineId, path))
    const scope = this.options.handoffSignal?.(machineId)
    if (!entry?.open || !scope) return
    const signal = AbortSignal.any([scope, entry.lifetime.signal])
    // Wait for a cached first page, but never hold the list queue during an inspect/read.
    if (entry.cursor === undefined) await entry.queue
    const selected = this.byKey.get(key)
    if (
      signal.aborted ||
      !entry.open ||
      entry.cursor === undefined ||
      entry.error ||
      !selected ||
      selected.machineId !== machineId ||
      selected.workspacePath !== path ||
      selected.worktree ||
      this.options.isHidden?.(key)
    )
      return
    const id = selected.id
    const row = entry.rows.get(id)
    if (!row || (!selected.handoff && !selected.handoffUnavailable)) return
    const edge = selected.handoff
    if (
      edge &&
      (this.options.isHidden?.(edge.sourceId) ||
        this.byKey.get(edge.sourceId)?.harness === edge.sourceHarness)
    )
      return
    const current = () =>
      !signal.aborted && entry.open && !entry.error && !this.options.isHidden?.(key)
    const client = this.options.client(machineId)
    if (selected.harness === 'external') {
      await this.resolveOwner(client, entry, row, signal)
      if (!current() || entry.rows.get(id) !== row) return
    }
    if (!Object.hasOwn(CODEXHOST_HARNESS_LABEL, row.session.harness)) return
    const sourceId = await this.inspectRow(entry, row, signal)
    // A streaming list update may replace the row while retaining the same inspection.
    const verified = entry.rows.get(id)?.session.handoff
    if (!sourceId || !verified || !current() || this.options.isHidden?.(verified.sourceId)) return
    const source = entry.rows.get(sourceId)
    if (source) {
      if (source.session.harness === 'external')
        await this.resolveOwner(client, entry, source, signal)
      return
    }

    const valid = () =>
      current() &&
      entry.rows.get(id)?.session.handoff === verified &&
      !entry.rows.has(sourceId) &&
      !this.options.isHidden?.(verified.sourceId)
    const markDeleted = (deleted: boolean) => {
      if (!valid() || this.sourceDeleted(selected) === deleted) return
      entry.rows.get(id)!.sourceDeleted = deleted ? signal : undefined
      this.options.changed(machineId, [id])
    }
    let thread: Record<string, unknown>
    try {
      thread = record(
        record(
          await client.call('thread/read', { threadId: sourceId, includeTurns: false }, { signal }),
        ).thread,
      )
    } catch (error) {
      markDeleted(threadDeleted(error))
      return
    }
    if (!valid()) return
    markDeleted(false)
    const cwd = text(thread.cwd)
    const external = verified.sourceHarness !== 'codex'
    if (
      thread.id !== sourceId ||
      !cwd ||
      thread.archived === true ||
      !isUserThread(thread, false, entry.tree?.parents.get(sourceId)) ||
      (normalizeCwd(cwd) !== normalizeCwd(path) && !entry.cwds.has(normalizeCwd(cwd))) ||
      (thread.modelProvider === 'codexhost') !== external
    )
      return
    if (external) {
      const owner = (await this.queryHarnesses(client, [sourceId], signal)).get(sourceId)
      if (owner !== verified.sourceHarness || !valid()) return
      this.harnesses.set(verified.sourceId, owner)
    }
    this.mergeListed(entry, sourceId, this.row(entry, thread))
    this.relate(entry)
    this.persist()
    this.options.changed(machineId, [sourceId, id])
  }

  private async resolveOwner(
    client: CodexHostClient,
    entry: WorkspaceThreads,
    row: Row,
    signal: AbortSignal,
  ) {
    const id = row.session.id
    const harness = (await this.queryHarnesses(client, [id], signal)).get(id)
    if (
      !harness ||
      signal.aborted ||
      !entry.open ||
      entry.rows.get(id) !== row ||
      this.options.isHidden?.(row.key)
    )
      return
    this.harnesses.set(row.key, harness)
    row.session = {
      ...row.session,
      harness,
      harnessName: Object.hasOwn(CODEXHOST_HARNESS_LABEL, harness)
        ? CODEXHOST_HARNESS_LABEL[harness]
        : harness,
    }
    this.indexRow(row)
    this.options.changed(entry.machineId, [id])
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
      for (const [id, row] of page.rows) {
        const previous = entry.rows.get(id)
        if (previous && previous.signature !== 'unlisted') continue
        this.mergeListed(entry, id, row)
      }
      entry.cursor = page.cursor
      for (const [id, row] of await this.worktreeRows(entry, entry.rows, false))
        this.setRow(entry, id, row)
      this.relate(entry)
      this.persist()
    })
    this.inspectNext(machineId, path)
    return this.snapshot(entry)
  }

  matches(id: string) {
    if (scopedSessionId(id)) {
      const hit = this.byKey.get(id)
      return hit ? [hit] : []
    }
    return [...(this.byRawId.get(id)?.values() ?? [])]
  }

  get(id: string) {
    const rows = this.matches(id)
    return rows.length === 1 ? rows[0]! : null
  }

  machineOf(id: string): string | null {
    return this.get(id)?.machineId ?? null
  }

  /** Whether a Thread working in `cwd` belongs to the workspace it was listed in. */
  async ownsCwd(machineId: string, path: string, cwd: string, id?: string): Promise<boolean> {
    const normalized = normalizeCwd(cwd)
    if (normalized === normalizeCwd(path)) return true
    const entry = this.entry(machineId, path)
    // Listed from the cache: other spellings of the folder are only known after a read.
    if (entry.cursor === undefined || (id && !entry.rows.has(id) && !entry.cwds.has(normalized)))
      await this.sync(entry, true)
    if (entry.cwds.has(normalized)) return true
    if (!id) return false
    // Serialize proof with directory refreshes. A turn update may replace the
    // row while either of the two Host lookups is in flight.
    return this.enqueue(entry, async () => {
      const row = entry.rows.get(id)
      if (!row) return false
      if (row.worktreeCwd) return row.worktreeCwd === normalized
      if (row.aliasCwd) return row.aliasCwd === normalized
      // A new Codex Thread may be listed under its submitted cwd while read/snapshot
      // reports the physical path. Verify on that Host, never via the Studio filesystem.
      if (row.signature === 'cached' || row.signature === 'unlisted') return false
      const match = await verifiedAliasList(
        this.options.client(machineId),
        path,
        normalized,
        new Set([id]),
        { limit: PAGE_SIZE },
      )
      if (!match || entry.rows.get(id) !== row) return false
      row.aliasCwd = normalized
      return true
    })
  }

  forget(id: string): void {
    for (const entry of this.workspaces.values())
      for (const [raw, row] of entry.rows) if (row.key === id) this.deleteRow(entry, raw)
    this.persist()
  }

  /** Drops everything known about a removed machine; returns its Thread ids. */
  forgetMachine(machineId: string): string[] {
    this.pause(machineId)
    const ids: string[] = []
    for (const [key, entry] of this.workspaces) {
      if (entry.machineId !== machineId) continue
      for (const row of entry.rows.values()) {
        ids.push(row.key)
        this.unindexRow(row)
      }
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
    this.treeless.delete(machineId)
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
    for (const entry of this.workspaces.values()) {
      if (entry.machineId !== machineId) continue
      entry.lifetime.abort()
      entry.lifetime = new AbortController()
    }
    clearTimeout(this.timers.get(machineId))
    this.timers.delete(machineId)
    clearTimeout(this.refreshes.get(machineId))
    this.refreshes.delete(machineId)
  }

  /** A CodexHost notification: lists may have to be read again. */
  noteEvent(machineId: string, method: string | undefined): void {
    if (method && TREE_EVENTS.test(method))
      for (const entry of this.openEntries(machineId)) entry.treeStale = true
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
    for (const entry of this.workspaces.values()) entry.lifetime.abort()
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
        pinned: new Set(),
        searched: new Set(),
        unconfirmed: new Set(),
        restarts: 0,
        treeStale: true,
        outside: new Set(),
        tried: new Set(),
        readOrder: new Set(),
        syncedAt: 0,
        fullSyncAt: 0,
        open: false,
        queue: Promise.resolve(),
        lifetime: new AbortController(),
      }
      this.workspaces.set(key, entry)
    }
    return entry
  }

  private snapshot(entry: WorkspaceThreads): CodexHostThreadList {
    return {
      sessions: [...entry.rows.values()]
        .filter((row) => this.byKey.has(row.key))
        .map((row) => row.session)
        .sort(newestFirst),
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

  private sync(entry: WorkspaceThreads, full: boolean, handoff = false): Promise<void> {
    return this.enqueue(entry, async () => {
      try {
        const complete = full || entry.cursor === undefined
        const gone = await this.readHead(entry, complete, handoff)
        // The cheap query misses Threads the state database has not indexed yet: confirm.
        if (gone && !complete) await this.readHead(entry, true)
        // Never fails the list; the next refresh searches again.
        if (!handoff) await this.findPinned(entry).catch(() => {})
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
  private async readHead(
    entry: WorkspaceThreads,
    full: boolean,
    handoff = false,
  ): Promise<boolean> {
    // A handoff needs the list, not an audit of every other empty target. Leave
    // fullSyncAt alone so the regular background poll still performs that audit.
    const lifetime = entry.lifetime.signal
    const scope = this.options.handoffSignal?.(entry.machineId, 'recheck')
    const pending =
      full && !handoff && !entry.recheck && this.options.reachable(entry.machineId)
        ? [...entry.rows].filter(([, row]) => row.signature === 'unlisted')
        : []
    const first = entry.cursor === undefined
    if (full) entry.treeStale = true
    const refreshTree = entry.treeStale
    const page = await this.page(
      entry,
      full ? { limit: PAGE_SIZE } : { limit: POLL_SIZE, useStateDbOnly: true },
    )
    const changed: string[] = []
    // A gap starts a new list. Only parents retained in that list can prove a worktree.
    const gap =
      !first &&
      page.cursor !== null &&
      entry.rows.size > 0 &&
      ![...page.rows.keys()].some((id) => entry.rows.has(id))
    const reset = first || gap || entry.cursor === undefined
    const covered = (row: Row) =>
      page.cursor === null || !!row.worktreeCwd || row.session.updatedAt > page.floor
    const known = new Map(page.rows)
    for (const [id, row] of entry.rows) {
      if (known.has(id) || row.signature === 'unlisted') continue
      if (row.worktreeCwd || (!reset && !covered(row))) known.set(id, row)
    }
    for (const [id, row] of await this.worktreeRows(entry, known, refreshTree))
      page.rows.set(id, row)
    if (this.workspaces.get(keyOf(entry.machineId, entry.path)) !== entry) return false
    // A list can predate an attachment. Absence isn't deletion until the Host
    // has actually listed the target once, including on a later page.
    for (const [id, row] of entry.rows)
      if (row.signature === 'unlisted' && !page.rows.has(id)) page.rows.set(id, row)
    const missing = [...entry.rows].filter(([id, row]) => !page.rows.has(id) && covered(row))
    if (missing.length && !full) return true
    for (const [id] of missing) {
      this.deleteRow(entry, id)
      changed.push(id)
    }
    if (reset) {
      entry.restarts += 1
      entry.searched.clear()
      entry.unconfirmed.clear()
      for (const [id, row] of [...entry.rows]) {
        if (page.rows.has(id)) continue
        // Older than this page is not gone: a pinned session stays while it is looked for.
        if (entry.pinned.has(row.key) && !covered(row)) entry.unconfirmed.add(id)
        else this.deleteRow(entry, id)
      }
      entry.cursor = page.cursor
    } else if (page.cursor === null) entry.cursor = null
    for (const [id, row] of page.rows) {
      entry.unconfirmed.delete(id)
      if (this.mergeListed(entry, id, row)) changed.push(id)
    }
    for (const id of this.relate(entry)) if (!changed.includes(id)) changed.push(id)
    // A reconnect reads a full page. Cheap lag resyncs only need newly changed rows.
    if (!handoff && !lifetime.aborted)
      for (const [id, row] of page.rows)
        if (row.active && (full || changed.includes(id)))
          this.options.onActive?.(entry.rows.get(id)!.session)
    entry.syncedAt = this.now()
    if (full && !handoff) entry.fullSyncAt = entry.syncedAt
    if (changed.length || first) this.persist()
    if (first || gap) this.options.changed(entry.machineId, 'all')
    else if (changed.length) this.options.changed(entry.machineId, changed)
    if (pending.length && !lifetime.aborted && !entry.recheck) {
      const signal = scope ? AbortSignal.any([scope, lifetime]) : lifetime
      entry.recheck = this.recheckUnlisted(entry, pending, signal).finally(() => {
        entry.recheck = undefined
      })
    }
    return false
  }

  private unsearchedPins(entry: WorkspaceThreads): string[] {
    return [...entry.pinned].filter(
      (key) =>
        !entry.searched.has(key) &&
        !this.options.isHidden?.(key) &&
        (!this.byKey.has(key) || entry.unconfirmed.size > 0),
    )
  }

  /**
   * The Host lists by last activity, so a pinned session drops off the first page once enough
   * others are newer. Studio only knows its opaque key: go through the older pages and take just
   * the pinned ones, without moving the position「加载更早的会话」continues from.
   */
  private async findPinned(entry: WorkspaceThreads): Promise<void> {
    const wanted = this.unsearchedPins(entry)
    if (!wanted.length || entry.cursor === undefined) return
    const open = new Set(
      wanted.filter((key) => {
        const row = this.byKey.get(key)
        return !row || entry.unconfirmed.has(row.id)
      }),
    )
    const pinned = (id: string): boolean => {
      const seen = new Set<string>()
      for (
        let at: string | undefined = id;
        at && !seen.has(at);
        at = entry.tree?.handoffs.get(at)
      ) {
        seen.add(at)
        const target = { machineId: entry.machineId, workspacePath: entry.path, id: at }
        if (entry.pinned.has(sessionKey(target))) return true
      }
      return false
    }
    const changed: string[] = []
    // From the top: a stored position may be refused after the Host restarted.
    let cursor: string | null | undefined
    for (let i = 0; i < MAX_PINNED_PAGES && cursor !== null && open.size; i += 1) {
      const page = await this.page(entry, { limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) })
      if (this.workspaces.get(keyOf(entry.machineId, entry.path)) !== entry) return
      for (const [id, row] of page.rows) {
        open.delete(row.key)
        // The pinned part may be an earlier segment: the conversation goes on in this one.
        if (!pinned(id)) continue
        entry.unconfirmed.delete(id)
        if (this.mergeListed(entry, id, row)) changed.push(id)
      }
      cursor = page.cursor
    }
    for (const id of entry.unconfirmed) {
      this.deleteRow(entry, id)
      changed.push(id)
    }
    entry.unconfirmed.clear()
    for (const key of wanted) entry.searched.add(key)
    if (!changed.length) return
    // Tasks of a pinned session that work in a worktree hang below it again.
    for (const [id, row] of await this.worktreeRows(entry, entry.rows, false))
      this.setRow(entry, id, row)
    this.relate(entry)
    this.persist()
    this.options.changed(entry.machineId, 'all')
  }

  /** Counts only, for the diagnostics log: no ids, titles or paths. */
  diagnostics(machineId: string) {
    const entries = this.openEntries(machineId)
    const sum = (count: (entry: WorkspaceThreads) => number) =>
      entries.reduce((total, entry) => total + count(entry), 0)
    return {
      rows: sum((entry) => entry.rows.size),
      more: sum((entry) => Number(Boolean(entry.cursor))),
      pinned: sum((entry) => entry.pinned.size),
      pinnedMissing: sum((entry) => [...entry.pinned].filter((key) => !this.byKey.has(key)).length),
      restarts: sum((entry) => entry.restarts),
    }
  }

  private async recheckUnlisted(
    entry: WorkspaceThreads,
    pending: [string, Row][],
    signal: AbortSignal,
  ) {
    const changed: string[] = []
    const recheck = async ([id, row]: [string, Row]) => {
      const session = row.session
      const current = () =>
        !signal.aborted &&
        entry.rows.get(id) === row &&
        row.session === session &&
        !this.options.isHidden?.(row.key)
      const remove = () => {
        if (!current()) return
        this.deleteRow(entry, id)
        changed.push(id)
      }
      if (!current()) return
      try {
        const client = this.options.client(entry.machineId)
        const thread = record(
          record(
            await client.call('thread/read', { threadId: id, includeTurns: false }, { signal }),
          ).thread,
        )
        if (!current() || thread.id !== id) return
        const cwd = text(thread.cwd)
        const external = session.harness !== 'codex'
        if (
          thread.archived === true ||
          !isUserThread(thread, true) ||
          (text(thread.modelProvider) && (thread.modelProvider === 'codexhost') !== external)
        )
          return remove()
        if (!cwd || (external && !text(thread.modelProvider))) return
        if (normalizeCwd(cwd) !== normalizeCwd(entry.path) && !entry.cwds.has(normalizeCwd(cwd))) {
          // Another page may still prove this spelling. Keep only an invisible cache hint.
          if (session.handoff) {
            const { handoff: _, ...hint } = session
            this.setRow(entry, id, { key: row.key, session: hint, signature: 'unlisted' })
            changed.push(id)
          }
          return
        }
        if (external) {
          const owner = (await this.queryHarnesses(client, [id], signal)).get(id)
          if (!owner || !current()) return
          if (owner !== session.harness) return remove()
          this.harnesses.set(row.key, owner)
        }
        if (session.handoff) return
        const edge = await inspectHandoff(client, session, signal)
        if (edge && current()) {
          const { handoffUnavailable: _, ...confirmed } = session
          row.session = { ...confirmed, handoff: edge }
          row.inspected = true
          this.indexRow(row)
          changed.push(id)
        }
      } catch (error) {
        if (threadDeleted(error)) remove()
      }
    }
    for (let i = 0; i < pending.length && !signal.aborted; i += 4) {
      await Promise.all(pending.slice(i, i + 4).map(recheck))
      if (changed.length && !signal.aborted) {
        this.persist()
        this.options.changed(entry.machineId, changed.splice(0))
      }
    }
  }

  private mergeListed(entry: WorkspaceThreads, id: string, row: Row) {
    const previous = entry.rows.get(id)
    if (previous?.session.harness === row.session.harness) {
      row.sourceDeleted = previous.sourceDeleted
      row.inspectAttempts = previous.inspectAttempts
      row.inspecting = previous.inspecting
      row.inspected = previous.inspected
    }
    if (
      !row.session.handoff &&
      previous?.session.handoff &&
      previous.session.harness === row.session.harness
    ) {
      row.session.handoff = previous.session.handoff
      row.inspected = true
    }
    if (
      previous?.signature === row.signature &&
      previous.session.harness === row.session.harness &&
      previous.session.branch?.sourceId === row.session.branch?.sourceId &&
      previous.session.handoff === row.session.handoff
    )
      return false
    this.setRow(entry, id, row)
    return true
  }

  private async page(
    entry: WorkspaceThreads,
    options: ListOptions,
  ): Promise<{ rows: Map<string, Row>; cursor: string | null; floor: number }> {
    const client = this.options.client(entry.machineId)
    const tree = this.readTree(entry, client)
    const root = normalizeCwd(entry.path)
    let result = await listThreads(client, entry.verifiedListCwd ?? entry.path, options)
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
        raw
          .filter((t) => t.cwd === entry.path && isUserThread(t) && text(t.id))
          .map((t) => text(t.id)!),
      )
      if (shared.size && (await client.manifest().catch(() => undefined))?.platform === 'darwin') {
        const other = await verifiedAliasList(client, entry.path, candidate, shared, options).catch(
          () => undefined,
        )
        if (other) {
          entry.verifiedListCwd = candidate
          entry.hostFilters = true
          entry.cursor = undefined
          result = other.result
          raw = other.rows
        }
      }
    }
    const foreign = raw.some((thread) => normalizeCwd(text(thread['cwd']) ?? '') !== root)
    if (foreign && entry.hostFilters === undefined) {
      // Different spelling of the same folder, or a Host that ignores `cwd`? Ask for a folder
      // that cannot exist: only a Host that filters answers with nothing.
      entry.hostFilters = await filtersByCwd(client, root)
    }
    await tree
    const threads = raw.filter((thread) => {
      const cwd = text(thread['cwd'])
      const id = text(thread['id'])
      if (
        !cwd ||
        !id ||
        thread.archived === true ||
        !isUserThread(thread, false, entry.tree?.parents.get(id))
      )
        return false
      return normalizeCwd(cwd) === root || entry.hostFilters === true
    })
    await this.readHarnesses(entry, client, threads)
    const rows = new Map<string, Row>()
    const listed = await Promise.all(
      threads.map(async (thread) => {
        entry.cwds.add(normalizeCwd(text(thread['cwd'])!))
        const row = this.row(entry, thread)
        const id = row.session.id
        // Native Codex can return forkedFromId:null even on a full list. A local
        // anchor only justifies a metadata read, never a resume or a guessed edge.
        if (
          !row.session.branch &&
          !thread.attachedToThreadId &&
          this.options.hasBranch?.(row.key)
        ) {
          const previous = entry.rows.get(id)?.session.branch
          if (previous) row.session.branch = previous
          else {
            try {
              const detail = record(
                record(await client.call('thread/read', { threadId: id, includeTurns: false }))
                  .thread,
              )
              if (detail.id === id && detail.cwd === thread.cwd && detail.archived !== true)
                row.session.branch = this.summary(entry, detail).branch
            } catch {
              // A missing proof disables navigation without hiding the session.
            }
          }
        }
        return row
      }),
    )
    for (const row of listed) rows.set(row.session.id, row)
    const last = raw.at(-1)
    return {
      rows,
      cursor: text(result['nextCursor']) ?? null,
      floor: last ? milliseconds(last['updatedAt']) : 0,
    }
  }

  private row(entry: WorkspaceThreads, thread: Record<string, unknown>): Row {
    const session = this.summary(entry, thread)
    return {
      key: sessionKey(session),
      session,
      active: ['active', 'running'].includes(String(record(thread.status).type)),
      signature: JSON.stringify([
        session.updatedAt,
        session.title,
        record(thread['status'])['type'],
        session.origin,
        session.createdAt,
        session.harness,
      ]),
    }
  }

  /**
   * Who delegated what (ADR 0058, 2026-12-25). CodexHost 0.55.0 reports it only here: neither
   * `thread/list`, `thread/read`, ownership nor inspect carry the parent. Never fails the list.
   */
  private async readTree(entry: WorkspaceThreads, client: CodexHostClient): Promise<void> {
    if (!entry.treeStale || this.treeless.has(entry.machineId)) return
    entry.treeStale = false
    const code = (error: unknown) =>
      error instanceof CodexHostError ? error.detail.rpcCode : undefined
    const read = (params: Record<string, unknown>) =>
      client.call('codexhost/thread/tree/read', params)
    try {
      const tree = treeSchema.parse(
        await read({ includeHandoffs: true }).catch((error: unknown) => {
          if (code(error) !== -32602) throw error
          return read({})
        }),
      )
      entry.tree = {
        parents: new Map(Object.entries(tree.parents)),
        handoffs: new Map(
          Object.entries(tree.handoffs ?? {}).map(([id, edge]) => [
            id,
            text(record(edge).sourceThreadId),
          ]),
        ),
      }
    } catch (error) {
      // Without edges every session simply stays in the list on its own.
      if (error instanceof CodexHostError && error.code === 'incompatible')
        this.treeless.add(entry.machineId)
      else if (error instanceof CodexHostError) entry.treeStale = true
    }
  }

  /**
   * Delegated Threads in a managed worktree have another `cwd`, so the Host never lists them
   * here. Only a recorded edge up to a listed session leads to one, and it is read by id.
   */
  private async worktreeRows(
    entry: WorkspaceThreads,
    known: ReadonlyMap<string, Row>,
    refresh: boolean,
  ): Promise<Map<string, Row>> {
    const rows = new Map<string, Row>()
    const parents = entry.tree?.parents
    if (!parents) return rows
    if (refresh) entry.tried.clear()
    const wanted: string[] = []
    for (const id of parents.keys()) {
      const row = known.get(id)
      if ((row && !row.worktreeCwd) || entry.outside.has(id)) continue
      const seen = new Set([id])
      let ancestor = parents.get(id)
      while (ancestor && !seen.has(ancestor)) {
        const found = known.get(ancestor)
        // A receipt absent from the Host list cannot prove a worktree's parent.
        if (found && !found.worktreeCwd && found.signature !== 'unlisted') break
        seen.add(ancestor)
        ancestor = parents.get(ancestor)
      }
      if (!ancestor || seen.has(ancestor)) continue
      if (row && !refresh) rows.set(id, row)
      else if (!entry.tried.has(id)) wanted.push(id)
    }
    // A fork inside a delegated worktree has no delegation record of its own.
    // Local receipts are lookup hints only. Prove every edge and cwd below.
    const forks = this.options.worktreeForks?.(entry.machineId, entry.path) ?? []
    for (const id of forks) {
      if (parents.has(id) || (known.get(id) && !known.get(id)?.worktreeCwd)) continue
      const row = known.get(id)
      if (row && !refresh) rows.set(id, row)
      else if (!entry.tried.has(id)) wanted.push(id)
    }
    if (!wanted.length && !forks.length) return rows
    const client = this.options.client(entry.machineId)
    const threads: Record<string, unknown>[] = []
    const queued = new Set(wanted)
    const due = [
      ...wanted.filter((id) => !entry.readOrder.has(id)),
      ...[...entry.readOrder].filter((id) => queued.has(id)),
    ]
    // Not read this time is not gone: dropping these folds and reopens their groups each refresh.
    for (const id of due.slice(MAX_WORKTREE_READS)) {
      const previous = known.get(id)
      if (previous) rows.set(id, previous)
    }
    await Promise.all(
      due.slice(0, MAX_WORKTREE_READS).map(async (id) => {
        entry.tried.add(id)
        entry.readOrder.delete(id)
        entry.readOrder.add(id)
        let thread: Record<string, unknown>
        try {
          thread = record(
            record(await client.call('thread/read', { threadId: id, includeTurns: false })).thread,
          )
        } catch (error) {
          const previous = known.get(id)
          // Unreachable or not loaded is not gone.
          if (previous && !threadDeleted(error)) rows.set(id, previous)
          return
        }
        const cwd = text(thread['cwd'])
        if (thread['id'] !== id || !cwd) return
        if (!managedWorktree(cwd, entry.path)) entry.outside.add(id)
        else if (thread['archived'] !== true && isUserThread(thread, false, parents.get(id)))
          threads.push(thread)
      }),
    )
    await this.readHarnesses(entry, client, threads)
    for (const thread of threads) {
      const cwd = normalizeCwd(text(thread['cwd'])!)
      const row = this.row(entry, thread)
      row.worktreeCwd = cwd
      row.session.worktree = managedWorktree(cwd, entry.path)
      rows.set(row.session.id, row)
    }
    const byKey = new Map([...rows.values()].map((row) => [row.key, row]))
    for (const id of forks) {
      let child = rows.get(id)
      const seen = new Set<string>()
      while (child && !parents.has(child.session.id) && !seen.has(child.session.id)) {
        seen.add(child.session.id)
        const source = child.session.branch?.sourceId
        const parent: Row | undefined = source ? byKey.get(source) : undefined
        child = parent?.worktreeCwd === child.worktreeCwd ? parent : undefined
      }
      if (!child || !parents.has(child.session.id)) rows.delete(id)
    }
    return rows
  }

  /** Lays the Host's delegation edges over the rows; returns the Threads whose edge changed. */
  private relate(entry: WorkspaceThreads): string[] {
    if (!entry.tree) return []
    const changed: string[] = []
    for (const [id, row] of entry.rows) {
      const parent = entry.tree.parents.get(id)
      const client = parent?.match(/^client:([\w.-]{1,64})$/u)?.[1]
      const parentId =
        parent && parent !== id && !parent.startsWith('client:')
          ? sessionKey({ ...row.session, id: parent })
          : undefined
      if (row.sourceDeleted && row.session.handoff && this.byKey.has(row.session.handoff.sourceId))
        row.sourceDeleted = undefined
      const previous = row.session.delegation
      // The tree already rules out a standalone thread, even before inspect verifies its source.
      const unavailable = !row.session.handoff && entry.tree.handoffs.has(id)
      if (
        previous?.parentId === parentId &&
        previous?.client === client &&
        !!row.session.handoffUnavailable === unavailable
      )
        continue
      const { delegation: _, handoffUnavailable: _unavailable, ...session } = row.session
      if (unavailable) {
        row.inspected = undefined
      }
      row.session = {
        ...session,
        ...(unavailable ? { handoffUnavailable: true } : {}),
        ...(parentId || client ? { delegation: parentId ? { parentId } : { client } } : {}),
      }
      this.indexRow(row)
      changed.push(id)
    }
    return changed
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
    const owners = await this.queryHarnesses(client, threadIds).catch(
      () => new Map<string, string>(),
    )
    for (const [id, harness] of owners)
      this.harnesses.set(
        sessionKey({ id, machineId: entry.machineId, workspacePath: entry.path }),
        harness,
      )
  }

  private async queryHarnesses(client: CodexHostClient, threadIds: string[], signal?: AbortSignal) {
    const owners = record(
      await client.call('codexhost/thread/ownership/list', { threadIds }, { signal }),
    ).threads
    const result = new Map<string, string>()
    for (const owner of Array.isArray(owners) ? owners.map(record) : []) {
      const id = text(owner['threadId'])
      const harness = text(owner['harnessId'])
      if (id && harness && HARNESS_ID_PATTERN.test(harness)) {
        if (result.has(id) && result.get(id) !== harness)
          throw new CodexHostError('protocol', '远端会话归属冲突')
        result.set(id, harness)
      }
    }
    return result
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
      ...(text(thread.forkedFromId) && thread.forkedFromId !== id && !thread.attachedToThreadId
        ? {
            branch: {
              sourceId: sessionKey({
                machineId: entry.machineId,
                workspacePath: entry.path,
                id: text(thread.forkedFromId)!,
              }),
            },
          }
        : {}),
      title: firstLine(text(thread['name']) ?? '') || preview || UNTITLED_SESSION,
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
        for (const { pendingCodex, unlisted, ...session } of item.sessions) {
          const full = { ...session, machineId: item.machineId, workspacePath: item.path }
          this.setRow(entry, session.id, {
            key: sessionKey(full),
            session: full,
            signature:
              unlisted || (pendingCodex && session.harness === 'codex') ? 'unlisted' : 'cached',
          })
        }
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
        sessions: [...entry.rows.values()]
          // Without its live edge a worktree Thread would look like one of the project's own.
          .filter(
            (row) =>
              !row.session.worktree &&
              (row.signature !== 'unlisted' || !this.options.isHidden?.(row.key)),
          )
          .sort(
            (a, b) =>
              Number(b.signature === 'unlisted') - Number(a.signature === 'unlisted') ||
              newestFirst(a.session, b.session),
          )
          .slice(0, MAX_CACHED_ROWS)
          .map((row) =>
            row.signature === 'unlisted' ? { ...row.session, unlisted: true } : row.session,
          ),
      }))
    try {
      writePrivateJson(this.cachePath, cacheSchema.parse({ schemaVersion: 1, workspaces }))
    } catch {
      // A cache that cannot be written must not break the live list.
    }
  }
}

/** An unloaded Thread or an unreachable Host is not evidence of deletion. */
export function threadDeleted(error: unknown): boolean {
  return (
    error instanceof CodexHostError &&
    error.code === 'remote-error' &&
    /\b(?:thread|rollout|conversation)\b[^\n]{0,80}\bnot found\b|\bunknown thread\b|\bthread[^\n]{0,40}\bdoes not exist\b/i.test(
      error.message,
    )
  )
}

/** Only conversations a person holds: no sub-agents, helper Threads or file-tree scope Threads. */
export function isUserThread(
  thread: Record<string, unknown>,
  verifiedHandoff = false,
  /** Parent in the Host's delegation records: that child is a session of its own. */
  delegatedBy?: string,
): boolean {
  if (thread['ephemeral'] === true) return false
  const parent = text(thread['parentThreadId'])
  if (
    (parent && parent !== delegatedBy) ||
    text(thread['agentRole']) ||
    text(thread['agentNickname'])
  )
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

type ListOptions = { limit: number; cursor?: string; useStateDbOnly?: boolean }

async function listThreads(client: CodexHostClient, cwd: string, options: ListOptions) {
  return record(
    await client.call('thread/list', {
      cwd,
      sortKey: 'updated_at',
      sortDirection: 'desc',
      archived: false,
      ...options,
    }),
  )
}

async function verifiedAliasList(
  client: CodexHostClient,
  path: string,
  candidate: string,
  shared: ReadonlySet<string>,
  options: ListOptions,
) {
  if (!candidate.startsWith('/') || candidate.split('/').includes('..')) return
  const result = await listThreads(client, candidate, options)
  const rows = Array.isArray(result.data) ? result.data.map(record) : []
  if (
    !rows.some((t) => t.cwd === path && shared.has(text(t.id) ?? '')) ||
    !rows.every((t) => t.cwd === path || t.cwd === candidate)
  )
    return
  if (await filtersByCwd(client, candidate)) return { result, rows }
}

async function filtersByCwd(client: CodexHostClient, root: string) {
  const probe = record(
    await client.call('thread/list', { cwd: root + '/.cclink-no-such-folder', limit: 1 }),
  )
  return Array.isArray(probe.data) && !probe.data.length
}

const keyOf = (machineId: string, path: string): string => `${machineId}\n${normalizeCwd(path)}`

function normalizeCwd(path: string): string {
  return path.length > 1 ? path.replace(/[\\/]+$/u, '') || '/' : path
}

/**
 * Name of the worktree when `cwd` lies in one that `codexhost delegate --worktree` made for this
 * project's repository: `<root>/<repo>-<hash>/<branch>`. Any other folder is another project.
 */
export function managedWorktree(cwd: string, projectPath: string): string | undefined {
  const parts = cwd.split(/[\\/]/u)
  if (parts.includes('..')) return undefined
  const at = parts.findIndex(
    (part, index) =>
      part === '.codexhost-worktrees' ||
      (part === 'worktrees' && parts[index - 1] === '.codexhost'),
  )
  const repo = at < 0 ? undefined : parts[at + 1]?.match(/^(.+)-[0-9a-f]{12}$/u)?.[1]
  const branch = parts[at + 2]
  if (!repo || !branch) return undefined
  const plain = (value: string) =>
    value
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .toLowerCase()
      .slice(0, 48)
  return projectPath.split(/[\\/]/u).some((part) => part && plain(part) === plain(repo))
    ? branch.slice(0, 128)
    : undefined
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
