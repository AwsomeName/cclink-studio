import { checkpointRemoteDrafts } from '../features/agent-conversations/remote-draft-flush'
import type { MissingAttachments } from '../features/agent-conversations/remote-draft-recovery'
import { leaveRemoteBinding } from '../features/agent-conversations/bound-tab-context'
import {
  captureBindingDeletion,
  ordinaryRemoteFilter,
} from '../features/remote-session/project-session-bindings'
import { INTERRUPTED_DELIVERY } from '../features/agent-conversations/conversation-queue'
import type { CapabilityBinding } from '@shared/custom-capability/capability-prompt'
import { remoteSessionRef, sessionMatchesRemoteWorkspace } from '@shared/cclink-runtime'
import {
  cancelImageImport,
  useImageImportJobs,
} from '../features/agent-conversations/image-import-jobs'
import { MAX_AGENT_IMAGES } from '@shared/agent-image-limits'
import { create } from 'zustand'
import type { CclinkRemoteMessage, CclinkRemoteSession, CclinkServer } from '@shared/cclink'
import type { AuthServiceStatus, AuthSession } from '@shared/ipc/auth'
import type { CclinkRealtimeEvent, CclinkRealtimeStatus } from '@shared/ipc/cclink'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { registerPromptSuggestionTurn } from '../features/agent-composer/use-prompt-suggestion'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from './workspace-store'
import type { TransientImageAttachment } from '@shared/image-attachment'
import {
  TRACKING_STOPPED,
  createRemoteMessageQueueSlice,
  deviceAvailable,
  projectRemoteQueueEvent,
  remoteAgentComposerKey,
  type RemoteMessageQueueSlice,
} from '../features/cclink-remote/remote-message-queue-state'
import {
  createRemoteQuestionSlice,
  type RemoteQuestionSlice,
} from '../features/cclink-remote/remote-question-state'
import {
  createRemoteControlSlice,
  type RemoteControlSlice,
} from '../features/cclink-remote/remote-control-state'

export { remoteHostPresence } from '../features/cclink-remote/remote-message-queue-state'

export interface CclinkState
  extends RemoteMessageQueueSlice, RemoteQuestionSlice, RemoteControlSlice {
  service: AuthServiceStatus | null
  session: AuthSession
  realtime: CclinkRealtimeStatus
  servers: CclinkServer[]
  serversCheckedAt: number | null
  serversStale: boolean
  sessions: CclinkRemoteSession[]
  messages: Record<string, CclinkRemoteMessage[]>
  remoteMissingAttachments: Record<string, MissingAttachments>
  remoteAgentDrafts: Record<string, string>
  remoteAgentImages: Record<string, TransientImageAttachment[]>
  sessionsStale?: boolean
  emptySelection?: boolean
  selectedSessionId: string | null
  activeSessionsRef: RemoteWorkspaceRef | null
  initialized: boolean
  loading: boolean
  error: string | null
  initialize(retry?: boolean): Promise<void>
  connectRealtime(consent?: 'register-device'): Promise<boolean>
  smsRetryAt: number
  sendingCode: boolean
  sendCode(phone: string): Promise<{ success: boolean; error?: string }>
  login(
    phone: string,
    code: string,
    mode?: 'account',
    options?: { ensureRealtimeComponent?: () => Promise<boolean> },
  ): Promise<boolean>
  logout(): Promise<void>
  refreshServers(background?: boolean): Promise<CclinkServer[] | null>
  loadSessions(ref: RemoteWorkspaceRef, verify?: boolean): Promise<void>
  createSession(
    ref: RemoteWorkspaceRef,
    name?: string,
    options?: { select?: boolean; capability?: CapabilityBinding },
  ): Promise<CclinkRemoteSession>
  setSessionArchived(sessionId: string, archived: boolean): Promise<boolean>
  selectSession(sessionId: string | null, bound?: boolean): void
  loadMessages(sessionId: string, ref?: RemoteWorkspaceRef, verify?: boolean): Promise<void>
  deleteSession(ref: RemoteWorkspaceRef, sessionId: string): Promise<boolean>
  stopTrackingAgentRun(ref: RemoteWorkspaceRef, sessionId: string): Promise<boolean>
  setRemoteAgentDraft(workspaceKey: string, content: string): void
  clearRemoteAgentDraft(workspaceKey: string, submittedContent?: string): void
  addRemoteAgentImages(workspaceKey: string, images: TransientImageAttachment[]): void
  removeRemoteAgentImage(workspaceKey: string, imageId: string): void
  clearRemoteAgentImages(workspaceKey: string, submittedImageIds?: string[]): void
  handleRealtimeEvent(event: CclinkRealtimeEvent): void
}

let initializePromise: Promise<void> | null = null
let eventsInstalled = false
let sessionsRequestGeneration = 0
let sessionSelectionGeneration = 0
let sessionRequestGeneration = 0
let serverListRequest = 0
let refreshingServers = false
const messageReads = new Map<string, { next?: Promise<void> }>()
let listRead:
  | {
      ref: RemoteWorkspaceRef
      session: AuthSession
      generation: number
      result: Promise<void>
    }
  | undefined
const creatingUnselected = new Set<{ ref: RemoteWorkspaceRef; account?: string }>()

// A late response may arrive while a different account or project is on screen.
function sessionMutationScope(state: CclinkState, sessionId: string, ref?: RemoteWorkspaceRef) {
  const original = state.sessions.find(
    (item) => item.id === sessionId && (!ref || sessionMatchesRemoteWorkspace(item, ref)),
  )
  if (!original) return null
  const matches = (item: CclinkRemoteSession) =>
    item.id === sessionId &&
    item.serverId === original.serverId &&
    item.workspaceId === original.workspaceId &&
    item.workspacePath === original.workspacePath
  const account = state.session
  const sameAccount = () => {
    const { session } = useCclinkStore.getState()
    return session.user?.id === account.user?.id && session.loggedIn === account.loggedIn
  }
  return { original, matches, sameAccount }
}

function creatingIn(ref: RemoteWorkspaceRef, account?: string) {
  return [...creatingUnselected].some(
    (job) => job.account === account && sameWorkspaceIdentity(job.ref, ref),
  )
}

// External actions that reveal the side panel must target exactly the draft it displays.
export function selectRemoteComposerSession(
  state: Pick<
    CclinkState,
    'sessions' | 'selectedSessionId' | 'remoteMessageQueues' | 'emptySelection'
  >,
  ref: RemoteWorkspaceRef,
  pinnedId?: string | null,
): CclinkRemoteSession | null {
  const selected = pinnedId === undefined ? state.selectedSessionId : pinnedId
  if (!selected && state.emptySelection) return null
  let first: CclinkRemoteSession | null = null
  for (const session of state.sessions) {
    if (session.status === 'archived' || !sessionMatchesRemoteWorkspace(session, ref)) continue
    if (session.id === selected) return session
    first ??= session
  }
  if (
    pinnedId !== undefined ||
    state.remoteMessageQueues[remoteAgentComposerKey(ref, null)]?.dispatchId
  )
    return null
  if (!first) return null
  const account = useCclinkStore.getState().session.user?.id
  if (creatingIn(ref, account)) return null
  const ordinary = ordinaryRemoteFilter(ref, account)
  return (
    state.sessions.find(
      (row) =>
        row.status !== 'archived' && sessionMatchesRemoteWorkspace(row, ref) && ordinary(row.id),
    ) ?? null
  )
}

// Session creation pushes a list before returning the final ID. Keep the temporary
// composer selected until its draft, queued messages and image jobs move together.
function projectSessionList(
  state: CclinkState,
  ref: RemoteWorkspaceRef,
  sessions: CclinkRemoteSession[],
) {
  sessions = sessions.filter((item) => sessionMatchesRemoteWorkspace(item, ref))
  const pending = creatingIn(ref, state.session.user?.id)
  const selectedSessionId = pending
    ? state.selectedSessionId
    : (selectRemoteComposerSession({ ...state, sessions }, ref)?.id ?? null)
  let queues = state.remoteMessageQueues
  if (deviceAvailable(state, ref)) {
    for (const session of sessions) {
      if (
        session.serverId !== ref.endpointId ||
        session.workspaceId !== ref.workspaceId ||
        session.statusUnconfirmed === true ||
        session.status === 'archived'
      )
        continue
      const key = remoteAgentComposerKey(ref, session.id)
      const queue = queues[key]
      if (!queue?.needsReconcile || queue.dispatchId) continue
      if (session.statusUnconfirmed === 'unsupported') {
        if (queue.pauseReason && queue.pauseReason !== INTERRUPTED_DELIVERY) continue
        if (queues === state.remoteMessageQueues) queues = { ...queues }
        queues[key] = { ...queue, pauseReason: '远端未提供任务状态，请核对后继续' }
        continue
      }
      if (session.status !== 'idle') continue
      if (queues === state.remoteMessageQueues) queues = { ...queues }
      // An idle snapshot releases only the stale run. Only the user can resume a paused queue.
      queues[key] = {
        ...queue,
        acceptedSubmission: undefined,
        awaitingCompletion: false,
        needsReconcile: false,
      }
    }
  }
  return {
    sessions,
    selectedSessionId,
    remoteMessageQueues: queues,
    ...(pending && !selectedSessionId && { emptySelection: true }),
  }
}

function resetRemoteSessions() {
  for (const scope of Object.keys(useImageImportJobs.getState().jobs))
    if (scope.startsWith('remote:')) cancelImageImport(scope)
  messageReads.clear()
  ++sessionsRequestGeneration
  ++sessionRequestGeneration
  ++sessionSelectionGeneration
  return {
    servers: [],
    serversCheckedAt: null,
    serversStale: false,
    sessions: [],
    messages: {},
    remoteTerminalMounts: {},
    remoteAgentDrafts: {},
    remoteMissingAttachments: {},
    remoteAgentImages: {},
    remoteMessageQueues: {},
    remoteQuestionControls: {},
    remoteControls: {},
    selectedSessionId: null,
    emptySelection: false,
    activeSessionsRef: null,
    pendingPermissions: [],
    loading: false,
    error: null,
  }
}

// A pinned tab, the sidebar and an approval receipt can all request the same
// history. Preserve individual live updates without discarding the rest of the snapshot.
function mergeHistory(
  snapshot: CclinkRemoteMessage[],
  before: CclinkRemoteMessage[] | undefined,
  live: CclinkRemoteMessage[] | undefined,
) {
  if (!live || live === before) return snapshot
  const previous = new Set(before)
  const changes = new Map(live.filter((item) => !previous.has(item)).map((item) => [item.id, item]))
  const merged = snapshot.map((item) => {
    const update = changes.get(item.id)
    changes.delete(item.id)
    return update ?? item
  })
  return [...merged, ...changes.values()]
}

export const useCclinkStore = create<CclinkState>((set, get, api) => ({
  ...createRemoteControlSlice(set, get, api),
  ...createRemoteMessageQueueSlice(set, get, api),
  ...createRemoteQuestionSlice(set, get, api),
  service: null,
  session: { loggedIn: false, user: null },
  realtime: { state: 'idle' },
  servers: [],
  serversCheckedAt: null,
  serversStale: false,
  sessions: [],
  messages: {},
  remoteAgentDrafts: {},
  remoteMissingAttachments: {},
  remoteAgentImages: {},
  selectedSessionId: null,
  activeSessionsRef: null,
  initialized: false,
  loading: false,
  error: null,

  initialize: async (retry) => {
    if (get().initialized && !retry) return
    if (initializePromise) return initializePromise
    if (!eventsInstalled) {
      eventsInstalled = true
      window.cclinkStudio.auth.onSessionChanged((session) => {
        const changed = get().session.user?.id !== session.user?.id || !session.loggedIn
        set(changed ? { ...resetRemoteSessions(), session } : { session })
      })
      window.cclinkStudio.cclink.onRealtimeStatus((realtime) => {
        if (realtime.state === 'online') return set({ realtime })
        // A list requested before the disconnect must not be written as a fresh one.
        ++serverListRequest
        refreshingServers = false
        set({ realtime, ...(get().serversCheckedAt !== null && { serversStale: true }) })
      })
      window.cclinkStudio.cclink.onRealtimeEvent((event) => get().handleRealtimeEvent(event))
    }
    initializePromise = (async () => {
      set({ loading: true, error: null })
      try {
        const service = await window.cclinkStudio.auth.getServiceStatus()
        if (!service.configured) {
          set({ service, initialized: true, loading: false })
          return
        }
        const session = await window.cclinkStudio.auth.checkSession()
        set({
          ...(get().session.user?.id !== session.user?.id && resetRemoteSessions()),
          service,
          session,
        })
        // 恢复登录状态本身不启动腾讯 IM；显式远程入口和已打开远程项目由生命周期控制器决定连接。
        set({ initialized: true })
      } catch (error) {
        set({ error: message(error), initialized: true })
      } finally {
        set({ loading: false })
      }
    })()
    try {
      await initializePromise
    } finally {
      initializePromise = null
    }
  },

  connectRealtime: async (consent) => {
    await get().initialize()
    const state = get()
    if (!state.service?.configured || !state.session.loggedIn || state.session.offline) return false
    if (state.session.accountOnly && !consent) return false
    if (state.realtime.state === 'online') return true
    set({ loading: true, error: null })
    try {
      const realtime = await (consent
        ? window.cclinkStudio.cclink.connectRealtime(consent)
        : window.cclinkStudio.cclink.connectRealtime())
      if (get().session.user?.id !== state.session.user?.id) return false
      set({ realtime })
      if (realtime.state !== 'online') {
        set({ error: realtime.error || '远程连接失败' })
        return false
      }
      await get().refreshServers()
      return true
    } catch (error) {
      set({ error: message(error) })
      return false
    } finally {
      set({ loading: false })
    }
  },

  smsRetryAt: 0,
  sendingCode: false,
  sendCode: async (phone) => {
    if (get().sendingCode || get().smsRetryAt > Date.now())
      return { success: false, error: '请稍后再试' }
    set({ sendingCode: true })
    try {
      const result = await window.cclinkStudio.auth.phoneSendCode(phone)
      if (result.success) set({ smsRetryAt: Date.now() + 60000 })
      return result
    } catch {
      return { success: false, error: '验证码发送失败，请稍后重试' }
    } finally {
      set({ sendingCode: false })
    }
  },

  login: async (phone, code, mode, options) => {
    set({ loading: true, error: null })
    try {
      const result = await (mode
        ? window.cclinkStudio.auth.phoneLogin(phone, code, mode)
        : window.cclinkStudio.auth.phoneLogin(phone, code))
      if (!result.success || !result.user) {
        set({ error: result.error || '登录失败' })
        return false
      }
      set({
        ...(get().session.user?.id !== result.user.id && resetRemoteSessions()),
        session: { loggedIn: true, user: result.user, accountOnly: mode === 'account' },
      })
      if (mode === 'account') return true
      if (options?.ensureRealtimeComponent) {
        const ready = await options.ensureRealtimeComponent()
        if (!ready) return false
      }
      return await get().connectRealtime()
    } catch (error) {
      set({ error: message(error) })
      return false
    } finally {
      set({ loading: false })
    }
  },

  logout: async () => {
    const account = get().session.user?.id
    try {
      await checkpointRemoteDrafts('cclink')
    } catch (error) {
      if (get().session.user?.id !== account) return
      const { response } = await window.cclinkStudio.dialog.showMessageBox({
        type: 'warning',
        title: '退出 CCLink 登录',
        message: '远程草稿和队列未全部保存，仍然退出登录？',
        detail:
          (error instanceof Error ? error.message.slice(0, 200) + '。' : '') +
          '仍然退出会丢失未保存的更改。下次登录请核对远端记录，避免重复发送。',
        buttons: ['取消', '仍然退出'],
        defaultId: 0,
        cancelId: 0,
      })
      if (response !== 1) return
    }
    if (get().session.user?.id !== account) return
    await window.cclinkStudio.auth.logout()
    set({
      ...resetRemoteSessions(),
      session: { loggedIn: false, user: null },
      realtime: { state: 'offline' },
    })
  },

  refreshServers: async (background = false) => {
    if (background && refreshingServers) return null
    refreshingServers = true
    const request = ++serverListRequest
    const session = get().session
    const current = () => request === serverListRequest && get().session === session
    try {
      const servers = await window.cclinkStudio.cclink.listServers()
      if (!current()) return null
      set({
        servers,
        serversCheckedAt: Date.now(),
        serversStale: false,
        ...(!background ? { error: null } : {}),
      })
      return servers
    } catch {
      if (current()) set({ serversStale: true })
      return null
    } finally {
      if (request === serverListRequest) refreshingServers = false
    }
  },

  loadSessions: async (ref, verify) => {
    const { session } = get()
    if (
      listRead &&
      session.user?.id === listRead.session.user?.id &&
      listRead.generation === sessionsRequestGeneration &&
      sameWorkspaceIdentity(ref, listRead.ref)
    ) {
      if (verify) return listRead.result
      return listRead.result.catch(() => {})
    }
    const request = ++sessionRequestGeneration
    const generation = ++sessionsRequestGeneration
    const previous = get().activeSessionsRef
    const changed = previous && !sameWorkspaceIdentity(previous, ref)
    if (changed) {
      messageReads.clear()
      ++sessionSelectionGeneration
    }
    set({
      activeSessionsRef: ref,
      loading: true,
      error: null,
      ...(changed && {
        sessions: [],
        selectedSessionId: null,
        emptySelection: false,
        sessionsStale: true,
      }),
    })
    const result = (async () => {
      const sessions = await window.cclinkStudio.cclink.listSessions(ref)
      if (generation !== sessionsRequestGeneration || session.user?.id !== get().session.user?.id)
        throw Error('会话同步已失效，请重试')
      const projection = projectSessionList(get(), ref, sessions)
      set({ ...projection, sessionsStale: !deviceAvailable(get(), ref) })
      const { selectedSessionId } = projection
      if (selectedSessionId) await get().loadMessages(selectedSessionId)
    })()
    listRead = { ref, session, generation, result }
    try {
      await result
    } catch (error) {
      if (request === sessionRequestGeneration) set({ error: message(error) })
      if (verify) throw error
    } finally {
      if (listRead?.result === result) listRead = undefined
      if (request === sessionRequestGeneration) set({ loading: false })
    }
  },

  createSession: async (ref, name, options) => {
    const request = ++sessionRequestGeneration
    const account = get().session.user?.id
    const target = captureActiveWorkspaceTarget()
    const selection = get().selectedSessionId
    if (options?.select !== false) leaveRemoteBinding('cclink', ref)
    const intent = options?.select === false ? null : ++sessionSelectionGeneration
    const pending = { ref, account }
    if (intent === null) creatingUnselected.add(pending)

    set({
      loading: true,
      error: null,
      ...(options?.select === false && !selection && { emptySelection: true }),
    })
    try {
      const session = await window.cclinkStudio.cclink.createSession({
        ref,
        name,
        ...(options?.capability ? { capability: options.capability } : {}),
      })
      if (!sessionMatchesRemoteWorkspace(session, ref)) throw Error('远程会话来源不匹配')
      const activeRef = get().activeSessionsRef
      if (
        get().session.user?.id === account &&
        isWorkspaceTargetCurrent(target) &&
        (!activeRef || sameWorkspaceIdentity(activeRef, ref))
      ) {
        set((state) => ({
          sessions: [session, ...state.sessions.filter((item) => item.id !== session.id)],
          selectedSessionId:
            intent === sessionSelectionGeneration && state.selectedSessionId === selection
              ? session.id
              : state.selectedSessionId,
        }))
      }
      return session
    } catch (error) {
      if (request === sessionRequestGeneration && isWorkspaceTargetCurrent(target))
        set({ error: message(error) })
      throw error
    } finally {
      creatingUnselected.delete(pending)
      if (request === sessionRequestGeneration) set({ loading: false })
    }
  },

  setSessionArchived: async (sessionId, archived) => {
    const scope = sessionMutationScope(get(), sessionId)
    if (!scope) return false
    const { original, matches, sameAccount } = scope
    if (archived) {
      for (const [key, queue] of Object.entries(get().remoteMessageQueues)) {
        if (queue.sessionId === sessionId && sessionMatchesRemoteWorkspace(original, queue.ref))
          get().pauseRemoteMessageQueue(key, '会话已归档；恢复后请确认并继续队列')
      }
    }
    try {
      const session = await window.cclinkStudio.cclink.setSessionArchived({
        sessionId,
        archived,
      })
      if (!sameAccount() || !matches(session) || (session.status === 'archived') !== archived)
        return false
      if (!get().sessions.some(matches)) return true
      set((state) => ({
        error: null,
        sessions: state.sessions.map((item) => (matches(item) ? session : item)),
        selectedSessionId:
          archived && state.selectedSessionId === sessionId ? null : state.selectedSessionId,
      }))
      return true
    } catch (error) {
      if (sameAccount() && get().sessions.some(matches)) set({ error: message(error) })
      return false
    }
  },

  selectSession: (selectedSessionId, bound) => {
    if (!bound) leaveRemoteBinding('cclink', undefined, selectedSessionId)
    ++sessionSelectionGeneration
    set({ selectedSessionId, emptySelection: selectedSessionId === null })
  },

  loadMessages: async (sessionId, expectedRef, verify) => {
    const scope = sessionMutationScope(get(), sessionId, expectedRef)
    if (!scope) return
    const ref = remoteSessionRef(scope.original)
    if (!ref) return
    const key = remoteAgentComposerKey(ref, sessionId)
    const previous = messageReads.get(key)
    const read: { next?: Promise<void> } = {}
    messageReads.set(key, read)
    const { session, messages } = get()
    const current = () =>
      messageReads.get(key) === read &&
      session.user?.id === get().session.user?.id &&
      session.loggedIn === get().session.loggedIn
    // A newer same-session read owns the snapshot. A verifier follows that read's outcome.
    const result = (async (): Promise<void> => {
      const snapshot = await window.cclinkStudio.cclink.listMessages(sessionId, ref)
      if (!current()) throw Error('会话读取已更新，请重试')
      set((state) => ({
        messages: {
          ...state.messages,
          [key]: mergeHistory(snapshot, messages[key], state.messages[key]),
        },
      }))
    })().catch((error) => {
      if (read.next) return read.next
      throw error
    })
    if (previous) previous.next = result
    try {
      await result
    } catch (error) {
      if (current()) set({ error: message(error) })
      if (verify) throw error
    } finally {
      if (messageReads.get(key) === read) messageReads.delete(key)
    }
  },

  deleteSession: async (ref, sessionId) => {
    const scope = sessionMutationScope(get(), sessionId, ref)
    if (!scope) return false
    const { matches, sameAccount } = scope
    const key = remoteAgentComposerKey(ref, sessionId)
    const deleted = captureBindingDeletion(ref, sessionId, get().session.user?.id)
    get().pauseRemoteMessageQueue(key, '正在删除会话，队列已暂停')
    set({ error: null })
    try {
      const result = await window.cclinkStudio.cclink.deleteSession({ ref, sessionId })
      if (result.success) deleted?.()
      if (!sameAccount()) return false
      if (!result.success) {
        if (get().sessions.some(matches)) set({ error: result.error || '远程会话删除失败' })
        return false
      }
      const differentSession = get().sessions.some(
        (item) => item.id === sessionId && !matches(item),
      )
      const ordinary = ordinaryRemoteFilter(ref, get().session.user?.id)
      messageReads.delete(key)
      cancelImageImport('remote:' + key)
      set((state) => {
        const sessions = state.sessions.filter((session) => !matches(session))
        const messages = { ...state.messages }
        const remoteMessageQueues = { ...state.remoteMessageQueues }
        const remoteAgentDrafts = { ...state.remoteAgentDrafts }
        const remoteAgentImages = { ...state.remoteAgentImages }
        const remoteQuestionControls = { ...state.remoteQuestionControls }
        const remoteMissingAttachments = { ...state.remoteMissingAttachments }
        delete remoteMissingAttachments[key]
        const remoteTerminalMounts = { ...state.remoteTerminalMounts }
        delete remoteTerminalMounts[key]
        delete messages[key]
        delete remoteMessageQueues[key]
        delete remoteAgentDrafts[key]
        delete remoteAgentImages[key]
        delete remoteQuestionControls[key]
        return {
          sessions,
          messages,
          remoteMessageQueues,
          remoteAgentDrafts,
          remoteMissingAttachments,
          remoteTerminalMounts,
          remoteAgentImages,
          remoteQuestionControls,
          selectedSessionId:
            !differentSession && state.selectedSessionId === sessionId
              ? (sessions.find((session) => session.status !== 'archived' && ordinary(session.id))
                  ?.id ?? null)
              : state.selectedSessionId,
        }
      })
      return true
    } catch (error) {
      if (sameAccount() && get().sessions.some(matches)) set({ error: message(error) })
      return false
    }
  },

  stopTrackingAgentRun: async (ref, sessionId) => {
    const scope = sessionMutationScope(get(), sessionId, ref)
    if (!scope) return false
    const current = () => scope.sameAccount() && get().sessions.some(scope.matches)
    get().pauseRemoteMessageQueue(remoteAgentComposerKey(ref, sessionId), TRACKING_STOPPED)
    set({ error: null })
    try {
      const result = await window.cclinkStudio.cclink.stopTrackingAgentRun({ ref, sessionId })
      if (!current()) return false
      if (!result.success) {
        set({ error: result.error || '停止跟踪远程任务失败' })
        return false
      }
      set((state) => ({
        remoteMessageQueues: projectRemoteQueueEvent(state.remoteMessageQueues, {
          type: 'conversation',
          serverId: ref.endpointId,
          sessionId,
          ref,
          phase: 'untracked',
        }),
        sessions: state.sessions.map((session) =>
          scope.matches(session) && session.status === 'active'
            ? { ...session, status: 'idle' as const }
            : session,
        ),
      }))
      await get().loadMessages(sessionId, ref)
      return true
    } catch (error) {
      if (current()) set({ error: message(error) })
      return false
    }
  },

  setRemoteAgentDraft: (workspaceKey, content) =>
    set((state) => ({
      remoteAgentDrafts: {
        ...state.remoteAgentDrafts,
        [workspaceKey]: content,
      },
    })),

  clearRemoteAgentDraft: (workspaceKey, submittedContent) =>
    set((state) => {
      const current = state.remoteAgentDrafts[workspaceKey]
      if (submittedContent !== undefined && current?.trim() !== submittedContent.trim())
        return state
      if (current === undefined) return state
      const remoteAgentDrafts = { ...state.remoteAgentDrafts }
      delete remoteAgentDrafts[workspaceKey]
      return { remoteAgentDrafts }
    }),

  addRemoteAgentImages: (workspaceKey, images) =>
    set((state) => {
      const next = [...(state.remoteAgentImages[workspaceKey] ?? [])]
      for (const image of images) {
        const existingIndex = next.findIndex((item) => item.id === image.id)
        if (existingIndex >= 0) next[existingIndex] = image
        else if (next.length < MAX_AGENT_IMAGES) next.push(image)
      }
      return {
        ...(next.length &&
          state.remoteMissingAttachments[workspaceKey]?.missingImages && {
            remoteMissingAttachments: {
              ...state.remoteMissingAttachments,
              [workspaceKey]: {
                missingTerminal: state.remoteMissingAttachments[workspaceKey].missingTerminal,
              },
            },
          }),
        remoteAgentImages: { ...state.remoteAgentImages, [workspaceKey]: next },
      }
    }),

  removeRemoteAgentImage: (workspaceKey, imageId) =>
    set((state) => {
      const next = (state.remoteAgentImages[workspaceKey] ?? []).filter(
        (image) => image.id !== imageId,
      )
      const remoteAgentImages = { ...state.remoteAgentImages }
      if (next.length > 0) remoteAgentImages[workspaceKey] = next
      else delete remoteAgentImages[workspaceKey]
      return { remoteAgentImages }
    }),

  clearRemoteAgentImages: (workspaceKey, submittedImageIds) =>
    set((state) => {
      if (!state.remoteAgentImages[workspaceKey]) return state
      const submitted = submittedImageIds ? new Set(submittedImageIds) : null
      const next = submitted
        ? state.remoteAgentImages[workspaceKey].filter((image) => !submitted.has(image.id))
        : []
      const remoteAgentImages = { ...state.remoteAgentImages }
      if (next.length > 0) remoteAgentImages[workspaceKey] = next
      else delete remoteAgentImages[workspaceKey]
      return { remoteAgentImages }
    }),

  handleRealtimeEvent: (event) => {
    if (event.type === 'permission' && event.permission) {
      const next = { serverId: event.serverId, sessionId: event.sessionId, ...event.permission }
      set((state) => {
        const previous = state.pendingPermissions.find(
          (p) => p.serverId === next.serverId && p.requestId === next.requestId,
        )
        if (
          previous &&
          previous.sessionId === next.sessionId &&
          previous.operation === next.operation &&
          previous.path === next.path
        )
          return state
        return {
          pendingPermissions: [...state.pendingPermissions.filter((p) => p !== previous), next],
        }
      })
      return
    }
    if (event.type === 'sessions') {
      const ref = get().activeSessionsRef
      if (!ref || ref.endpointId !== event.serverId || !event.sessions) return
      const sessions = event.sessions
      set((state) => projectSessionList(state, ref, sessions))
      return
    }
    if (event.type !== 'conversation' || !event.sessionId) return
    let startedTurn: { workspaceKey: string; sessionId: string; runId: string } | undefined
    set((state) => {
      const sessionId = event.sessionId!
      const row = state.sessions.find(
        (item) => item.id === sessionId && item.serverId === event.serverId,
      )
      const ref = event.ref ?? (row && remoteSessionRef(row))
      const remoteMessageQueues = projectRemoteQueueEvent(
        state.remoteMessageQueues,
        event,
        state.realtime.state === 'online',
      )
      if (!ref || ref.endpointId !== event.serverId) return { remoteMessageQueues }
      const workspaceKey = workspaceRefKey(ref)
      if (workspaceKey && event.message?.type === 'user' && event.phase === 'started') {
        startedTurn = { workspaceKey, sessionId, runId: event.message.id }
      }
      const key = remoteAgentComposerKey(ref, sessionId)
      const current = state.messages[key] ?? []
      const nextMessages = event.message
        ? event.message.type === 'userQuestion' &&
          current.some((item) => item.id === event.message!.id)
          ? current.map((item) => (item.id === event.message!.id ? event.message! : item))
          : [...current.filter((item) => item.id !== event.message!.id), event.message]
        : current
      return {
        remoteMessageQueues,
        messages: event.message ? { ...state.messages, [key]: nextMessages } : state.messages,
        sessions: state.sessions.map((session) =>
          session.id === sessionId && sessionMatchesRemoteWorkspace(session, ref)
            ? {
                ...session,
                ...(event.phase === 'started' || event.phase === 'streaming'
                  ? { statusUnconfirmed: undefined }
                  : {}),
                status:
                  event.phase === 'started' || event.phase === 'streaming'
                    ? ('active' as const)
                    : event.phase === 'completed' ||
                        event.phase === 'error' ||
                        event.phase === 'untracked'
                      ? ('idle' as const)
                      : session.status,
                updatedAt: event.message?.timestamp ?? session.updatedAt,
                messageCount: nextMessages.length,
              }
            : session,
        ),
      }
    })
    if (startedTurn) {
      const target = captureActiveWorkspaceTarget()
      registerPromptSuggestionTurn({
        workspaceKey: startedTurn.workspaceKey,
        conversationId: startedTurn.sessionId,
        runId: startedTurn.runId,
        runtime: String(target.generation),
      })
    }
  },
}))

// Connection changes invalidate both cached rows and outstanding reads. Repeated
// status objects for the same connection do not start another generation.
useCclinkStore.subscribe((state, previous) => {
  const ref = state.activeSessionsRef
  if (
    !ref ||
    !previous.activeSessionsRef ||
    !sameWorkspaceIdentity(ref, previous.activeSessionsRef)
  )
    return
  const online = deviceAvailable(state, ref)
  if (online === deviceAvailable(previous, ref)) return
  ++sessionsRequestGeneration
  useCclinkStore.setState({ sessionsStale: true })
})

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
