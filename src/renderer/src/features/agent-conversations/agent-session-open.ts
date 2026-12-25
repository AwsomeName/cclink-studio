import { AGY_BINDING, OPEN_CODE_BINDING, type AgentRuntimeBinding } from '@shared/agent-runtime'
import type { CodexHostSessionHarness } from '@shared/codexhost-session'
import type {
  AgentOpenSessionHarness,
  AgentOpenSessionRequest,
  AgentOpenSessionResult,
} from '@shared/ipc/agent-session-open'
import {
  localWorkspaceRef,
  workspaceRefKey,
  type LocalWorkspaceRef,
  type RemoteWorkspaceRef,
} from '@shared/workspace-ref'
import { useToastStore } from '../../components/common/Toast'
import { useAgentStore } from '../../stores/agent-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  codexHostDraftKey,
  codexHostWorkspaceEntry,
  useCodexHostSessionStore,
} from '../codexhost-workspace/codexhost-session-store'
import { createConversationRunController } from './conversation-run-controller'
import {
  createProjectConversation,
  revealAgentChatAndFocus,
  revealProjectChat,
} from './project-conversations'

const CODEXHOST_HARNESSES = new Set<CodexHostSessionHarness>([
  'codex',
  'claude-code',
  'antigravity',
  'opencode',
  'cursor-cli',
])

function toLocalRuntimeBinding(harness?: AgentOpenSessionHarness): AgentRuntimeBinding | undefined {
  switch (harness) {
    case 'codex':
      return { kind: 'codex' }
    case 'claude-code':
      return { kind: 'claude-code' }
    case 'claude-local':
      return { kind: 'claude-local' }
    case 'antigravity':
      return AGY_BINDING
    case 'opencode':
      return OPEN_CODE_BINDING
    default:
      return undefined
  }
}

function toCodexHostHarness(
  harness?: AgentOpenSessionHarness,
): CodexHostSessionHarness | undefined {
  if (!harness) return undefined
  if (harness === 'claude-local') return 'claude-code'
  return CODEXHOST_HARNESSES.has(harness as CodexHostSessionHarness)
    ? (harness as CodexHostSessionHarness)
    : undefined
}

function resolveLocalWorkspace(workspaceKey: string): LocalWorkspaceRef | null {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (active.kind === 'local' && workspaceRefKey(active) === workspaceKey) return active
  for (const ref of useOpenProjectsStore.getState().openWorkspaceRefs) {
    if (ref.kind === 'local' && workspaceRefKey(ref) === workspaceKey) return ref
  }
  return workspaceKey.trim() ? localWorkspaceRef(workspaceKey) : null
}

function resolveCodexHostWorkspace(workspaceKey: string): RemoteWorkspaceRef | null {
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (
    active.kind === 'remote' &&
    active.transport === 'codexhost' &&
    workspaceRefKey(active) === workspaceKey
  ) {
    return active
  }
  for (const ref of useOpenProjectsStore.getState().openWorkspaceRefs) {
    if (
      ref.kind === 'remote' &&
      ref.transport === 'codexhost' &&
      workspaceRefKey(ref) === workspaceKey
    ) {
      return ref
    }
  }
  return null
}

function resolveSourceCodexHostHarness(
  ref: RemoteWorkspaceRef,
  sourceConversationId: string,
): CodexHostSessionHarness {
  const store = useCodexHostSessionStore.getState()
  const fromView = store.views[sourceConversationId]?.session.harness
  if (fromView && CODEXHOST_HARNESSES.has(fromView)) return fromView
  const sessions = codexHostWorkspaceEntry(store, ref)?.data?.sessions
  const fromList = sessions?.find((item) => item.id === sourceConversationId)?.harness
  if (fromList && CODEXHOST_HARNESSES.has(fromList)) return fromList
  return 'codex'
}

async function openLocalSession(request: AgentOpenSessionRequest): Promise<AgentOpenSessionResult> {
  const workspace = resolveLocalWorkspace(request.workspaceKey)
  if (!workspace) {
    return {
      requestId: request.requestId,
      ok: false,
      code: 'NO_WORKSPACE',
      message: '找不到对应的本地项目，无法新建会话。',
    }
  }

  const agentStore = useAgentStore.getState()
  const source = agentStore.conversations[request.sourceConversationId]
  const hubSource = source?.hubSource ?? undefined
  const wsState = useWorkspaceStore.getState()
  const activeWorkspaceKey = workspaceRefKey(wsState.activeWorkspaceRef)
  const shouldFocus =
    request.focus &&
    !wsState.committing &&
    activeWorkspaceKey === request.workspaceKey &&
    agentStore.activeConversationId === request.sourceConversationId

  const runtimeBinding = toLocalRuntimeBinding(request.harness) ?? source?.runtimeBinding
  const promptText = request.prompt?.trim() ?? ''
  const shouldSend = request.send && promptText.length > 0
  const conversationId = createProjectConversation(
    workspace,
    hubSource,
    runtimeBinding,
    shouldSend ? '' : promptText,
    { activate: shouldFocus },
  )

  if (request.title?.trim()) {
    useAgentStore.getState().renameConversation(conversationId, request.title.trim())
  }

  if (shouldFocus) {
    revealProjectChat(hubSource)
    revealAgentChatAndFocus({
      conversationId,
      shouldFocus: () =>
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) === request.workspaceKey &&
        useAgentStore.getState().activeConversationId === conversationId,
    })
  } else {
    useToastStore
      .getState()
      .show(
        `已在新会话中${shouldSend ? '发起' : '准备好草稿'}：${request.title || '新会话'}`,
        'info',
      )
  }

  if (shouldSend) {
    const sent = await createConversationRunController({ conversationId }).send(promptText)
    if (sent.status !== 'accepted' && sent.status !== 'queued') {
      // Never lose prepared context if sending fails: keep it in the new session's draft.
      useAgentStore.getState().setInput(promptText, conversationId)
      return {
        requestId: request.requestId,
        ok: false,
        mode: 'draft',
        sessionId: conversationId,
        focused: shouldFocus,
        code: 'CREATE_FAILED',
        message:
          sent.status === 'failed'
            ? sent.error
            : '新会话已创建，但首条消息未发送，内容已保留在输入框。',
      }
    }
    return {
      requestId: request.requestId,
      ok: true,
      mode: 'started',
      sessionId: conversationId,
      focused: shouldFocus,
    }
  }

  return {
    requestId: request.requestId,
    ok: true,
    mode: 'draft',
    sessionId: conversationId,
    focused: shouldFocus,
  }
}

async function openCodexHostSession(
  request: AgentOpenSessionRequest,
): Promise<AgentOpenSessionResult> {
  const ref = resolveCodexHostWorkspace(request.workspaceKey)
  if (!ref) {
    return {
      requestId: request.requestId,
      ok: false,
      code: 'NO_WORKSPACE',
      message: '找不到对应的远程项目，无法新建会话。',
    }
  }

  const isStillOnSource = (): boolean => {
    if (!request.focus) return false
    const ws = useWorkspaceStore.getState()
    if (ws.committing) return false
    if (workspaceRefKey(ws.activeWorkspaceRef) !== request.workspaceKey) return false
    return (
      codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)?.selectedSessionId ===
      request.sourceConversationId
    )
  }

  const harness =
    toCodexHostHarness(request.harness) ??
    resolveSourceCodexHostHarness(ref, request.sourceConversationId)
  const promptText = request.prompt?.trim() ?? ''
  const shouldSend = request.send && promptText.length > 0

  if (shouldSend) {
    const result = await window.cclinkStudio.codexHostWorkspace.createSession({
      ref,
      harness,
      text: promptText,
    })
    // Re-evaluate focus AFTER the remote RPC settles so a slow request never steals focus.
    const shouldFocusNow = isStillOnSource()
    if (result.success) {
      const createdId = result.value.id
      if (shouldFocusNow) {
        useCodexHostSessionStore.getState().select(ref, createdId, true)
        revealAgentChatAndFocus({
          shouldFocus: () => {
            const ws = useWorkspaceStore.getState()
            return (
              !ws.committing &&
              workspaceRefKey(ws.activeWorkspaceRef) === request.workspaceKey &&
              codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)
                ?.selectedSessionId === createdId
            )
          },
        })
      } else {
        useToastStore.getState().show(`已在远程新会话中发起：${request.title || '新会话'}`, 'info')
      }
      void useCodexHostSessionStore.getState().loadWorkspace(ref, true)
      void useCodexHostSessionStore.getState().loadSession(createdId, true)
      return {
        requestId: request.requestId,
        ok: true,
        mode: 'started',
        sessionId: createdId,
        focused: shouldFocusNow,
      }
    }

    const createdId = result.error.createdSessionId
    if (createdId) {
      const liveStore = useCodexHostSessionStore.getState()
      if (result.error.pendingMessageId) {
        liveStore.hold(createdId, {
          messageId: result.error.pendingMessageId,
          submitted: { text: promptText, images: [] },
        })
      } else {
        const sessionDraftKey = codexHostDraftKey(ref, createdId)
        const existingSessionDraft = liveStore.drafts[sessionDraftKey]
        if (!existingSessionDraft?.text.trim() && !existingSessionDraft?.images.length) {
          liveStore.updateDraft(sessionDraftKey, () => ({ text: promptText, images: [] }))
        }
      }
      if (shouldFocusNow) {
        liveStore.select(ref, createdId)
        revealAgentChatAndFocus({
          shouldFocus: () => {
            const ws = useWorkspaceStore.getState()
            return (
              !ws.committing &&
              workspaceRefKey(ws.activeWorkspaceRef) === request.workspaceKey &&
              codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)
                ?.selectedSessionId === createdId
            )
          },
        })
      }
      void liveStore.loadWorkspace(ref, true)
      void liveStore.loadSession(createdId, true)
      useToastStore
        .getState()
        .show(`远程新会话已创建但首句待核对：${result.error.message}`, 'warning')
      return {
        requestId: request.requestId,
        ok: false,
        mode: 'draft',
        sessionId: createdId,
        focused: shouldFocusNow,
        code: 'CREATE_FAILED',
        message: result.error.message,
      }
    }

    // Fallback when no remote thread was created: preserve the prompt in the workspace draft if empty.
    const draftKey = codexHostDraftKey(ref, null)
    const existing = useCodexHostSessionStore.getState().drafts[draftKey]
    if (!existing?.text.trim() && !existing?.images.length) {
      useCodexHostSessionStore
        .getState()
        .updateDraft(draftKey, () => ({ text: promptText, images: [] }))
      if (shouldFocusNow) {
        useCodexHostSessionStore.getState().select(ref, null)
        revealAgentChatAndFocus({
          shouldFocus: () => {
            const ws = useWorkspaceStore.getState()
            return (
              !ws.committing &&
              workspaceRefKey(ws.activeWorkspaceRef) === request.workspaceKey &&
              codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)
                ?.selectedSessionId === null
            )
          },
        })
      }
    }
    useToastStore.getState().show(`新建远程会话失败：${result.error.message}`, 'error')
    return {
      requestId: request.requestId,
      ok: false,
      mode: 'draft',
      sessionId: null,
      focused: shouldFocusNow,
      code: 'CREATE_FAILED',
      message: result.error.message,
    }
  }

  const store = useCodexHostSessionStore.getState()
  const shouldFocus = isStillOnSource()
  const draftKey = codexHostDraftKey(ref, null)
  const existing = store.drafts[draftKey]
  if (
    promptText &&
    existing &&
    ((existing.text.trim() && existing.text.trim() !== promptText) || existing.images.length > 0)
  ) {
    useToastStore.getState().show('该远程项目的新会话草稿框已有未发送内容，已保留原草稿', 'warning')
    return {
      requestId: request.requestId,
      ok: false,
      code: 'DRAFT_CONFLICT',
      message: '该远程项目的新会话草稿框已有未发送内容，未覆盖原草稿。',
    }
  }

  if (request.harness || harness !== 'codex') {
    useCodexHostSessionStore.setState((state) => ({
      draftHarness: {
        ...state.draftHarness,
        [request.workspaceKey]: { id: harness, path: ref.path },
      },
    }))
  }
  if (promptText) {
    store.updateDraft(draftKey, () => ({ text: promptText, images: [] }))
  }

  if (shouldFocus) {
    store.select(ref, null)
    revealAgentChatAndFocus({
      shouldFocus: () =>
        workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef) === request.workspaceKey &&
        codexHostWorkspaceEntry(useCodexHostSessionStore.getState(), ref)?.selectedSessionId ===
          null,
    })
  } else {
    useToastStore
      .getState()
      .show(`已为远程项目准备好新会话草稿：${request.title || '新会话'}`, 'info')
  }

  return {
    requestId: request.requestId,
    ok: true,
    mode: 'draft',
    sessionId: null,
    focused: shouldFocus,
  }
}

/**
 * Unified renderer executor for agent-initiated "open a new session" requests
 * across local projects and CodexHost remote projects.
 */
export async function handleAgentOpenSessionRequest(
  request: AgentOpenSessionRequest,
): Promise<AgentOpenSessionResult> {
  try {
    return request.workspaceKind === 'codexhost'
      ? await openCodexHostSession(request)
      : await openLocalSession(request)
  } catch (error) {
    return {
      requestId: request.requestId,
      ok: false,
      code: 'CREATE_FAILED',
      message: error instanceof Error ? error.message : '新建会话失败。',
    }
  }
}
