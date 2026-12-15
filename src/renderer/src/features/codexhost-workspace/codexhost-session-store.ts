import { create } from 'zustand'
import { clipCodexHostText } from '@shared/codexhost-session'
import type {
  CodexHostLinkState,
  CodexHostSessionSummary,
  CodexHostSessionView,
  CodexHostTurnState,
  CodexHostWorkspaceSessions,
} from '@shared/codexhost-session'
import type { CodexHostSessionUpdate } from '@shared/ipc/codexhost-workspace'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'

/**
 * Renderer view of CodexHost conversations (ADR 0045 §3). The main process owns the session
 * index and CodexHost owns the content; this store only caches what is on screen and re-reads it
 * when the main process says something changed. It is not the agent store.
 */

export interface WorkspaceEntry {
  data?: CodexHostWorkspaceSessions
  error?: string
  /** `null`: a new, unsent session (draft). */
  selectedSessionId: string | null
}

interface SyncNotice {
  messageIds: string[]
  closedApproval?: string
}

/** Last known state of one session, for list rows. In memory only; CodexHost owns the facts. */
export interface CodexHostSessionActivity {
  turnId?: string
  state?: CodexHostTurnState
  waiting: boolean
  preview: string
  removed?: boolean
}

interface CodexHostSessionState {
  activities: Record<string, CodexHostSessionActivity>
  /** Latest turn the user has seen per session; a completed turn beyond it is「新完成」. */
  seenTurns: Record<string, string>
  markSeen(sessionId: string): void
  refreshActivity(sessionId: string): Promise<void>
  refreshActivities(ref: RemoteWorkspaceRef, force?: boolean): Promise<void>
  updateSession(input: CodexHostSessionUpdate): Promise<void>
  removeSession(sessionId: string): Promise<void>
  workspaces: Record<string, WorkspaceEntry>
  syncNotices: Record<string, SyncNotice>
  views: Record<string, CodexHostSessionView>
  viewErrors: Record<string, string>
  links: Record<string, CodexHostLinkState>
  loadWorkspace(ref: RemoteWorkspaceRef): Promise<void>
  select(ref: RemoteWorkspaceRef, sessionId: string | null): void
  trackLocalSend(sessionId: string, text: string): () => void
  forgetView(sessionId: string): void
  loadSession(sessionId: string): Promise<void>
}

const workspaceRefs = new Map<string, RemoteWorkspaceRef>()
const readsStarted = new Map<string, number>()
const readsLanded = new Map<string, number>()

type LocalSend = { text: string; cancel: () => void }
const localSends = new Map<string, Set<LocalSend>>()

function clearLocalSends(sessionId: string) {
  for (const entry of localSends.get(sessionId) ?? []) entry.cancel()
}

const ACTIVITY_LIMIT = 50
let activityReads = 0
const activityLanded = new Map<string, number>()
const activityRunning = new Set<string>()

function activityOf(view: CodexHostSessionView): CodexHostSessionActivity {
  const last = view.turns.at(-1)
  const message = view.turns
    .flatMap((turn) => turn.items)
    .filter((item) => item.kind === 'user' || item.kind === 'assistant')
    .filter((item) => item.text.trim())
    .at(-1)
  return {
    turnId: last?.id,
    state: last?.state ?? (view.activeTurnId ? 'running' : undefined),
    waiting: view.interactions.length > 0,
    preview: message?.text.replace(/\s+/g, ' ').trim().slice(0, 72) ?? '',
    removed: view.removed,
  }
}

const isRunning = (state?: CodexHostTurnState) =>
  state !== undefined &&
  ['running', 'waiting-question', 'waiting-approval', 'stopping'].includes(state)

/** Same three labels as local sessions; nothing is claimed while the computer is unreachable. */
export function codexHostActivityBadge(
  activity: CodexHostSessionActivity | undefined,
  seenTurn: string | undefined,
  link: CodexHostLinkState,
): '待确认' | '运行中' | '新完成' | null {
  if (!activity || activity.removed) return null
  if (link === 'online') {
    if (
      activity.waiting ||
      activity.state === 'waiting-approval' ||
      activity.state === 'waiting-question'
    )
      return '待确认'
    if (isRunning(activity.state)) return '运行中'
  }
  return activity.state === 'completed' && activity.turnId !== seenTurn ? '新完成' : null
}

/** Reads overlap: a reply older than the one already shown is dropped. */
function landActivity(
  state: CodexHostSessionState,
  ticket: number,
  view: CodexHostSessionView,
): Partial<CodexHostSessionState> {
  const id = view.session.id
  if ((activityLanded.get(id) ?? 0) > ticket) return {}
  activityLanded.set(id, ticket)
  const activity = activityOf(view)
  // What had already ended when Studio first looked is not news.
  const seen = !state.activities[id] && activity.turnId && !isRunning(activity.state)
  return {
    activities: { ...state.activities, [id]: activity },
    ...(seen ? { seenTurns: { ...state.seenTurns, [id]: activity.turnId! } } : {}),
  }
}

function mapSessions(
  state: CodexHostSessionState,
  change: (sessions: CodexHostSessionSummary[]) => CodexHostSessionSummary[],
) {
  return Object.fromEntries(
    Object.entries(state.workspaces).map(([key, entry]) => [
      key,
      entry.data
        ? { ...entry, data: { ...entry.data, sessions: change(entry.data.sessions) } }
        : entry,
    ]),
  )
}

/** A session left the current list: show the next one there, or a blank draft. */
function leaveSession(sessionId: string): void {
  const { workspaces, select } = useCodexHostSessionStore.getState()
  for (const [key, entry] of Object.entries(workspaces)) {
    const ref = workspaceRefs.get(key)
    if (entry.selectedSessionId !== sessionId || !ref) continue
    select(
      ref,
      entry.data?.sessions.find((item) => item.id !== sessionId && !item.archivedAt)?.id ?? null,
    )
  }
}

export const useCodexHostSessionStore = create<CodexHostSessionState>((set, get) => ({
  activities: {},
  seenTurns: {},
  markSeen(sessionId) {
    const { turnId, state: turnState } = get().activities[sessionId] ?? {}
    // A turn still running is not seen yet: it may finish after the user moved on.
    if (turnId && !isRunning(turnState) && get().seenTurns[sessionId] !== turnId)
      set((state) => ({ seenTurns: { ...state.seenTurns, [sessionId]: turnId } }))
  },
  async refreshActivity(sessionId) {
    // The read under way may predate this change: look once more afterwards.
    if (activityRunning.has(sessionId)) return scheduleSessionRefresh(sessionId)
    activityRunning.add(sessionId)
    const ticket = ++activityReads
    try {
      const result = await window.cclinkStudio.codexHostWorkspace.readSession({
        sessionId,
        recent: true,
      })
      if (result.success) set((state) => landActivity(state, ticket, result.value))
    } finally {
      activityRunning.delete(sessionId)
    }
  },
  async refreshActivities(ref, force = false) {
    const key = workspaceRefKey(ref)!
    const sessions = get().workspaces[key]?.data?.sessions ?? []
    // One at a time: a long list must not flood that computer.
    for (const { id } of sessions.filter((item) => !item.archivedAt).slice(0, ACTIVITY_LIMIT)) {
      if (get().workspaces[key]?.selectedSessionId === id) continue
      if (force || !get().activities[id]) await get().refreshActivity(id)
    }
  },
  async updateSession(input) {
    const result = await window.cclinkStudio.codexHostWorkspace.updateSession(input)
    if (!result.success) throw new Error(result.error.message)
    set((state) => ({
      workspaces: mapSessions(state, (sessions) =>
        sessions.map((item) => (item.id === input.sessionId ? result.value : item)),
      ),
    }))
    if (input.archived) leaveSession(input.sessionId)
  },
  async removeSession(sessionId) {
    const result = await window.cclinkStudio.codexHostWorkspace.removeSession({ sessionId })
    if (!result.success) throw new Error(result.error.message)
    leaveSession(sessionId)
    get().forgetView(sessionId)
    set((state) => ({
      workspaces: mapSessions(state, (sessions) =>
        sessions.filter((item) => item.id !== sessionId),
      ),
    }))
  },
  workspaces: {},
  syncNotices: {},
  views: {},
  viewErrors: {},
  links: {},
  async loadWorkspace(ref) {
    const key = workspaceRefKey(ref)!
    workspaceRefs.set(key, ref)
    const result = await window.cclinkStudio.codexHostWorkspace.listSessions({ ref })
    set((state) => {
      const previous = state.workspaces[key]
      const entry: WorkspaceEntry = result.success
        ? {
            data: result.value,
            selectedSessionId:
              previous?.selectedSessionId !== undefined
                ? previous.selectedSessionId
                : (result.value.sessions.find((item) => !item.archivedAt)?.id ?? null),
          }
        : {
            ...previous,
            error: result.error.message,
            selectedSessionId: previous?.selectedSessionId ?? null,
          }
      return {
        workspaces: { ...state.workspaces, [key]: entry },
        // Change notifications own the link state; this answer may be older than the last one,
        // so it only fills in a machine no notification has reported yet.
        links:
          result.success && state.links[ref.endpointId] === undefined
            ? { ...state.links, [ref.endpointId]: result.value.link }
            : state.links,
      }
    })
    const selected = get().workspaces[key]?.selectedSessionId
    if (result.success) void get().refreshActivities(ref)
    if (selected) await get().loadSession(selected)
  },
  select(ref, sessionId) {
    const key = workspaceRefKey(ref)!
    set((state) => ({
      workspaces: {
        ...state.workspaces,
        [key]: { ...state.workspaces[key], selectedSessionId: sessionId },
      },
    }))
    if (sessionId) void get().loadSession(sessionId)
  },
  trackLocalSend(sessionId, text) {
    const queue = localSends.get(sessionId) ?? new Set<LocalSend>()
    const entry = {
      text: clipCodexHostText(text),
      cancel() {
        clearTimeout(timer)
        queue.delete(entry)
        if (!queue.size && localSends.get(sessionId) === queue) localSends.delete(sessionId)
      },
    }
    const timer = setTimeout(entry.cancel, 60_000)
    queue.add(entry)
    localSends.set(sessionId, queue)
    return entry.cancel
  },
  forgetView(sessionId) {
    clearLocalSends(sessionId)
    clearTimeout(pending.get(sessionId))
    pending.delete(sessionId)
    const ticket = (readsStarted.get(sessionId) ?? 0) + 1
    readsStarted.set(sessionId, ticket)
    readsLanded.set(sessionId, ticket)
    set((state) => ({
      views: omit(state.views, sessionId),
      viewErrors: omit(state.viewErrors, sessionId),
      syncNotices: omit(state.syncNotices, sessionId),
      activities: omit(state.activities, sessionId),
      seenTurns: omit(state.seenTurns, sessionId),
    }))
  },
  async loadSession(sessionId) {
    // Reads overlap (notifications, sends, approvals). A reply older than the one on screen is
    // dropped, or it could bring back an approval that was already answered. Newer replies always
    // land, so a steady stream of reads cannot starve the view.
    const ticket = (readsStarted.get(sessionId) ?? 0) + 1
    readsStarted.set(sessionId, ticket)
    const activityTicket = ++activityReads
    const result = await window.cclinkStudio.codexHostWorkspace.readSession({ sessionId })
    if ((readsLanded.get(sessionId) ?? 0) > ticket) return
    readsLanded.set(sessionId, ticket)
    set((state) =>
      result.success
        ? {
            ...landActivity(state, activityTicket, result.value),
            syncNotices: {
              ...state.syncNotices,
              [sessionId]: syncNotice(
                state.views[sessionId],
                result.value,
                state.syncNotices[sessionId],
              ),
            },
            views: { ...state.views, [sessionId]: result.value },
            viewErrors: omit(state.viewErrors, sessionId),
          }
        : { viewErrors: { ...state.viewErrors, [sessionId]: result.error.message } },
    )
  },
}))

function syncNotice(
  previous: CodexHostSessionView | undefined,
  next: CodexHostSessionView,
  old?: SyncNotice,
) {
  const sessionId = next.session.id
  if (next.removed) clearLocalSends(sessionId)
  const sameEpoch = Boolean(previous && next.epoch && next.epoch === previous.epoch)
  const messages = (view?: CodexHostSessionView) =>
    view?.turns.flatMap((t) => t.items.filter((i) => i.kind === 'user')) ?? []
  const known = new Set(messages(sameEpoch ? previous : undefined).map((i) => i.id))
  const appended = new Set<string>()
  for (const item of messages(next)) {
    if (known.has(item.id)) continue
    const local = [...(localSends.get(sessionId) ?? [])].find((entry) => entry.text === item.text)
    if (local) local.cancel()
    else appended.add(item.id)
  }
  if (!previous || !sameEpoch || next.removed) return { messageIds: [] }
  const marked = new Set(old?.messageIds)
  const closed = previous.interactions.find(
    (i) => !i.questions && !next.interactions.some((n) => n.requestId === i.requestId),
  )
  return {
    messageIds: messages(next)
      .map((i) => i.id)
      .filter((id) => marked.has(id) || appended.has(id)),
    closedApproval: closed?.title ?? (next.interactions.length ? undefined : old?.closedApproval),
  }
}

function omit<T>(record: Record<string, T>, key: string): Record<string, T> {
  const next = { ...record }
  delete next[key]
  return next
}

let started = false
const pending = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * Re-reads an opened session at most every 150 ms, and one only listed at most every second;
 * CodexHost notifications are invalidations only.
 */
function scheduleSessionRefresh(sessionId: string): void {
  if (pending.has(sessionId)) return
  const opened = (): boolean => {
    const { views, workspaces } = useCodexHostSessionStore.getState()
    return (
      Boolean(views[sessionId]) ||
      Object.values(workspaces).some((entry) => entry.selectedSessionId === sessionId)
    )
  }
  pending.set(
    sessionId,
    setTimeout(
      () => {
        pending.delete(sessionId)
        const store = useCodexHostSessionStore.getState()
        void (opened() ? store.loadSession(sessionId) : store.refreshActivity(sessionId))
      },
      opened() ? 150 : 1000,
    ),
  )
}

/**
 * Starts listening once: follows main-process change notifications and keeps one CodexHost
 * notification stream per machine that has an open CodexHost workspace (ADR 0045 §7).
 */
export function startCodexHostSessionSync(): void {
  if (started) return
  started = true
  window.cclinkStudio.codexHostWorkspace.onSessionChanged((event) => {
    const store = useCodexHostSessionStore.getState()
    useCodexHostSessionStore.setState((state) => ({
      links: { ...state.links, [event.machineId]: event.link },
    }))
    const shown = new Set(
      Object.values(store.workspaces)
        .map((entry) => entry.selectedSessionId)
        .filter((id): id is string => Boolean(id)),
    )
    const selectedOnMachine = [...workspaceRefs.entries()].flatMap(([key, ref]) => {
      const id = store.workspaces[key]?.selectedSessionId
      return ref.endpointId === event.machineId && id ? [id] : []
    })
    const ids =
      event.sessionIds === 'all'
        ? new Set([
            ...selectedOnMachine,
            ...Object.values(store.views)
              .filter((view) => view.session.machineId === event.machineId)
              .map((view) => view.session.id),
          ])
        : event.sessionIds
    const listed = new Set(
      Object.values(store.workspaces).flatMap(
        (entry) => entry.data?.sessions.filter((s) => !s.archivedAt).map((s) => s.id) ?? [],
      ),
    )
    for (const id of ids)
      if (shown.has(id) || store.views[id] || listed.has(id)) scheduleSessionRefresh(id)
    if (event.sessionIds !== 'all' && event.sessionIds.length === 0) return
    for (const [key, ref] of workspaceRefs) {
      if (ref.endpointId === event.machineId && store.workspaces[key]) {
        void window.cclinkStudio.codexHostWorkspace.listSessions({ ref }).then((result) => {
          if (!result.success) return
          useCodexHostSessionStore.setState((state) => ({
            workspaces: {
              ...state.workspaces,
              [key]: { ...state.workspaces[key]!, data: result.value, error: undefined },
            },
          }))
          if (event.sessionIds === 'all' && event.link === 'online')
            void useCodexHostSessionStore.getState().refreshActivities(ref, true)
        })
      }
    }
  })
  const syncWatch = (refs: RemoteWorkspaceRef[]): void => {
    const machineIds = [
      ...new Set(refs.filter((ref) => ref.transport === 'codexhost').map((ref) => ref.endpointId)),
    ]
    void window.cclinkStudio.codexHostWorkspace.watch({ machineIds })
  }
  syncWatch(useOpenProjectsStore.getState().openRemoteWorkspaceRefs)
  useOpenProjectsStore.subscribe((state, previous) => {
    if (state.openRemoteWorkspaceRefs !== previous.openRemoteWorkspaceRefs) {
      syncWatch(state.openRemoteWorkspaceRefs)
    }
  })
}
