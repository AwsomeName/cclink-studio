import { create } from 'zustand'
import { clipCodexHostText } from '@shared/codexhost-session'
import type {
  CodexHostLinkState,
  CodexHostSessionView,
  CodexHostWorkspaceSessions,
} from '@shared/codexhost-session'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import { useOpenProjectsStore } from '../../stores/open-projects-store'

/**
 * Renderer view of CodexHost conversations (ADR 0045 §3). The main process owns the session
 * index and CodexHost owns the content; this store only caches what is on screen and re-reads it
 * when the main process says something changed. It is not the agent store.
 */

interface WorkspaceEntry {
  data?: CodexHostWorkspaceSessions
  error?: string
  /** `null`: a new, unsent session (draft). */
  selectedSessionId: string | null
}

interface SyncNotice {
  messageIds: string[]
  closedApproval?: string
}

interface CodexHostSessionState {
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

export const useCodexHostSessionStore = create<CodexHostSessionState>((set, get) => ({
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
                : (result.value.sessions[0]?.id ?? null),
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
    }))
  },
  async loadSession(sessionId) {
    // Reads overlap (notifications, sends, approvals). A reply older than the one on screen is
    // dropped, or it could bring back an approval that was already answered. Newer replies always
    // land, so a steady stream of reads cannot starve the view.
    const ticket = (readsStarted.get(sessionId) ?? 0) + 1
    readsStarted.set(sessionId, ticket)
    const result = await window.cclinkStudio.codexHostWorkspace.readSession({ sessionId })
    if ((readsLanded.get(sessionId) ?? 0) > ticket) return
    readsLanded.set(sessionId, ticket)
    set((state) =>
      result.success
        ? {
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

/** Re-reads a session at most every 150 ms; CodexHost notifications are invalidations only. */
function scheduleSessionRefresh(sessionId: string): void {
  if (pending.has(sessionId)) return
  pending.set(
    sessionId,
    setTimeout(() => {
      pending.delete(sessionId)
      void useCodexHostSessionStore.getState().loadSession(sessionId)
    }, 150),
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
    for (const id of ids) if (shown.has(id) || store.views[id]) scheduleSessionRefresh(id)
    if (event.sessionIds !== 'all' && event.sessionIds.length === 0) return
    for (const [key, ref] of workspaceRefs) {
      if (ref.endpointId === event.machineId && store.workspaces[key]) {
        void window.cclinkStudio.codexHostWorkspace.listSessions({ ref }).then((result) => {
          if (!result.success) return
          useCodexHostSessionStore.setState((state) => ({
            workspaces: {
              ...state.workspaces,
              [key]: { ...state.workspaces[key]!, data: result.value },
            },
          }))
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
