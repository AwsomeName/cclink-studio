import { plainMessage } from '@shared/message-parts'
import type { ProjectRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import type { CapabilityBinding } from '@shared/custom-capability/capability-prompt'
import type { AgentRequestStatus, CapabilityMode } from '@shared/ipc/custom-capability'
import { useCclinkStore } from '../../stores/cclink-store'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import {
  codexHostDraftKey,
  useCodexHostSessionStore as host,
} from '../codexhost-workspace/codexhost-session-store'
import {
  dispatchRemote,
  selectRemote,
  type CommandTarget,
} from '../remote-session/remote-session-command'
import {
  belongsToProject,
  rememberSelectedOrdinaryConversation,
} from '../agent-conversations/project-conversations'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'

export function capabilityDraftKey(ref: RemoteWorkspaceRef, binding: CapabilityBinding) {
  return codexHostDraftKey(ref, null) + ':capability:' + binding.capabilityId + ':' + binding.mode
}
export function remoteTarget(
  id: string | null,
  capabilityId: string,
  mode: CapabilityMode,
  name: string,
): CommandTarget {
  return {
    id,
    capability: { capabilityId, mode },
    name: name + (mode === 'design' ? ' · 定制' : ' · 工作'),
  }
}
export type Intent = {
  name?: string
  draft?: string
  submit?: boolean
  replace?: boolean
  fromPage?: boolean
}
export async function selectCapabilitySession(
  ref: ProjectRef,
  id: string,
  mode: CapabilityMode,
  name: string,
  options: Intent,
  current: () => boolean,
  selected: (id: string) => void,
  notice: (message: string) => void,
): Promise<AgentRequestStatus> {
  const api = () => window.cclinkStudio.customCapability
  const input = { workspaceRef: ref, id, mode }
  let conversationId = options.replace ? null : (await api().session(input)).conversationId
  if (!current()) return 'busy'
  if (ref.kind === 'remote') {
    const target = remoteTarget(conversationId, id, mode, name)
    const session = await selectRemote(ref, target, current)
    if (session === undefined || !current()) return 'busy'
    selected(session)
    const prompt = options.draft?.trim()
    if (!prompt) return 'drafted'
    const draft = plainMessage(prompt)
    const key =
      ref.transport === 'codexhost'
        ? session || capabilityDraftKey(ref, target.capability!)
        : remoteAgentComposerKey(ref, session)
    const existing =
      ref.transport === 'codexhost'
        ? host.getState().drafts[key]?.text
        : useCclinkStore.getState().remoteAgentDrafts[key]
    if (existing?.trim() && existing !== draft) {
      notice('已有草稿，未覆盖。请先处理草稿。')
      return 'draft-exists'
    }
    const save = () => {
      if (ref.transport === 'codexhost')
        host.getState().updateDraft(key, (d) => ({ ...d, text: d.text || draft }))
      else if (!useCclinkStore.getState().remoteAgentDrafts[key])
        useCclinkStore.getState().setRemoteAgentDraft(key, draft)
    }
    if (!options.submit) {
      save()
      return 'drafted'
    }
    try {
      await dispatchRemote(
        ref,
        { ...target, id: session || null },
        prompt,
        () => {
          if (!current()) throw Error('会话已切换')
        },
        (sid) => {
          if (current()) selected(sid)
        },
        () => {},
      )
      return 'submitted'
    } catch (e) {
      if (current()) save()
      throw e
    }
  }
  const agent = useAgentStore.getState()
  if (!conversationId) {
    conversationId = agent.createConversation({
      runtime: createConversationRuntimeForWorkspace(ref),
      runtimeBinding: agent.conversations[agent.activeConversationId]?.runtimeBinding ?? {
        kind: 'codex',
      },
      activate: false,
    })
    useAgentStore
      .getState()
      .renameConversation(conversationId, name + (mode === 'design' ? ' · 定制' : ' · 工作'))
    await api().bindSession({ ...input, conversationId, replace: !!options.replace })
    if (!current()) return 'busy'
  }
  const chat = useAgentStore.getState().conversations[conversationId]
  if (!chat || !belongsToProject(chat, ref)) throw Error('会话归属已变化，请新开会话')
  selected(conversationId)
  if (
    options.fromPage &&
    !options.submit &&
    (chat.activeRunId || chat.loading || chat.queuedMessages?.length)
  )
    return 'busy'
  rememberSelectedOrdinaryConversation(ref)
  useAgentStore.getState().switchConversation(conversationId)
  useUIStore.getState().setAgentContentMode('chat')
  useUIStore.getState().setAgentPanelMode('right', 'user')
  const prompt = options.draft?.trim()
  if (!prompt) return 'drafted'
  const text = plainMessage(prompt)
  if (chat.input.trim() && chat.input.trim() !== text) {
    notice('已有草稿，未覆盖。请先处理草稿。')
    return 'draft-exists'
  }
  if (!options.submit) {
    useAgentStore.getState().setInput(text, conversationId)
    return 'drafted'
  }
  try {
    const result = await createConversationRunController({ conversationId }).send(prompt)
    if (result.status === 'accepted' || result.status === 'queued') return 'submitted'
    throw Error(result.status === 'failed' ? result.error : '发送未开始，已保留草稿')
  } catch (error) {
    const state = useAgentStore.getState()
    if (state.conversations[conversationId]?.input === '') state.setInput(text, conversationId)
    notice(error instanceof Error ? error.message : '发送失败')
    return 'drafted'
  }
}
