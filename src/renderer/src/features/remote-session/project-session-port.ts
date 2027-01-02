import { plainMessage } from '@shared/message-parts'
import type { ProjectRef, RemoteWorkspaceRef } from '@shared/workspace-ref'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { capabilityDraftKey } from '../codexhost-workspace/codexhost-composer-draft'
import type { AgentRequestStatus, CapabilityMode } from '@shared/ipc/custom-capability'
import { useCclinkStore } from '../../stores/cclink-store'
import { useAgentStore } from '../../stores/agent-store'
import { useUIStore } from '../../stores/ui-store'
import { useCodexHostSessionStore as host } from '../codexhost-workspace/codexhost-session-store'
import {
  dispatchRemote,
  waitForRemote,
  selectRemote,
  type CommandTarget,
  type Receipt,
} from './remote-session-command'
import {
  belongsToProject,
  rememberSelectedOrdinaryConversation,
} from '../agent-conversations/project-conversations'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { createConversationRunController } from '../agent-conversations/conversation-run-controller'

import { useSettingsStore } from '../../stores/settings-store'
import { remoteStorageKey, remoteTitle } from './project-session-bindings'
import { captureWorkbenchIntent } from '../../utils/workbench-intent'
import { MAX_CODEXHOST_MESSAGE_LENGTH } from '@shared/codexhost-session'
import { remoteMessageSizeError } from '../cclink-remote/remote-message-queue-state'

export function storageKey(ref: RemoteWorkspaceRef, scope: string) {
  return remoteStorageKey(ref, scope, useCclinkStore.getState().session.user?.id)
}

export function projectCurrent(ref: ProjectRef) {
  const { workspaceCurrent } = captureWorkbenchIntent(ref)
  const account = () =>
    ref.kind === 'remote' && ref.transport === 'cclink'
      ? useCclinkStore.getState().session.user?.id
      : undefined
  const original = account()
  return () => workspaceCurrent() && original === account()
}

type ObjectBinding =
  | { folder: string }
  | { plan: string; frontend?: boolean }
  | { capabilityId: string; mode: CapabilityMode; name: string; session?: string | null }
function target(
  ref: RemoteWorkspaceRef,
  object: Exclude<ObjectBinding, { capabilityId: string }>,
): CommandTarget {
  const frontend = 'plan' in object && object.frontend
  const folder = 'folder' in object ? object.folder : undefined
  const key = 'plan' in object ? 'plan:' + object.plan : storageKey(ref, object.folder)
  const current = projectCurrent(ref)
  return {
    id: folder ? localStorage.getItem(key) : null,
    bindingKey: key,
    name: folder
      ? (remoteTitle(ref, folder) ?? '宣发 · ' + folder.split('/').pop())
      : frontend
        ? '更新前端清单'
        : '更新开发计划',
    created(id) {
      if (folder && current() && !localStorage.getItem(key)) localStorage.setItem(key, id)
    },
    async enableChat() {
      const task = folder ? '发送本次宣发指令' : frontend ? '更新前端清单' : '保存开发计划'
      if (
        useSettingsStore.getState().settings.permissionMode !== 'full' &&
        !window.confirm('开启此主机的远程对话授权并' + task + '？')
      )
        throw Error('未开启远程对话')
      const enabled = await window.cclinkStudio.codexHostWorkspace.setChatEnabled({
        machineId: ref.endpointId,
        enabled: true,
      })
      if (!current()) throw Error('项目或账号已切换')
      if (!enabled.success) throw Error(enabled.error.message)
    },
  }
}
function lookup(ref: ProjectRef, id: string, mode: CapabilityMode) {
  return window.cclinkStudio.customCapability.session({ workspaceRef: ref, id, mode })
}
export const ProjectSessionPort = {
  lookup,
  selectCapability: selectCapabilitySession,
  bind(ref: RemoteWorkspaceRef, folder: string, current: () => boolean) {
    return selectRemote(ref, target(ref, { folder }), current, 'bound')
  },
  async dispatch(
    ref: RemoteWorkspaceRef,
    object: ObjectBinding,
    text: string,
    check: () => void,
    record: (id: string, turn?: string) => void,
    submitted: () => void,
    canReveal?: () => boolean,
  ) {
    const live = projectCurrent(ref)
    const guard = () => {
      check()
      if (!live()) throw Error('项目或账号已切换')
    }
    guard()
    if ('folder' in object) {
      const tooLong =
        ref.transport === 'cclink'
          ? remoteMessageSizeError(text)
          : text.length > MAX_CODEXHOST_MESSAGE_LENGTH
            ? 'CodexHost 单条消息不能超过 ' + MAX_CODEXHOST_MESSAGE_LENGTH + ' 字符'
            : undefined
      if (tooLong) throw Error(tooLong + '。本次未发送，请缩短内容后重试。')
    }
    const binding =
      'capabilityId' in object
        ? remoteTarget(
            object.session === undefined
              ? (await lookup(ref, object.capabilityId, object.mode)).conversationId
              : object.session,
            object.capabilityId,
            object.mode,
            object.name,
          )
        : target(ref, object)
    guard()
    await dispatchRemote(
      ref,
      { ...binding, canReveal },
      text,
      guard,
      (id, turn) => {
        guard()
        binding.created?.(id)
        record(id, turn)
      },
      submitted,
    )
    guard()
  },
  wait(
    ref: RemoteWorkspaceRef,
    receipt: Receipt,
    check: () => void,
    progress: (message: string) => void,
    failed: (message: string) => void,
  ) {
    const current = projectCurrent(ref)
    const guard = () => {
      check()
      if (!current()) throw Error('项目或账号已切换')
    }
    guard()
    return waitForRemote(ref, receipt, guard, progress, failed, true)
  },
}

function remoteTarget(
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
async function selectCapabilitySession(
  ref: ProjectRef,
  id: string,
  mode: CapabilityMode,
  name: string,
  options: Intent,
  selectedNow: () => boolean,
  selected: (id: string) => void,
  notice: (message: string) => void,
): Promise<AgentRequestStatus> {
  const active = projectCurrent(ref)
  const current = () => active() && selectedNow()
  const api = () => window.cclinkStudio.customCapability
  const input = { workspaceRef: ref, id, mode }
  let conversationId = options.replace ? null : (await lookup(ref, id, mode)).conversationId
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
        host.getState().updateDraft(key, (d) => ({ ...d, text: d.text || draft }), ref.endpointId)
      else if (!useCclinkStore.getState().remoteAgentDrafts[key])
        useCclinkStore.getState().setRemoteAgentDraft(key, draft)
    }
    if (!options.submit) {
      save()
      return 'drafted'
    }
    try {
      await ProjectSessionPort.dispatch(
        ref,
        { capabilityId: id, mode, name, session: session || null },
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
    if (!active()) return 'busy'
    if (result.status === 'accepted' || result.status === 'queued') return 'submitted'
    throw Error(result.status === 'failed' ? result.error : '发送未开始，已保留草稿')
  } catch (error) {
    if (!active()) return 'busy'
    const state = useAgentStore.getState()
    if (state.conversations[conversationId]?.input === '') state.setInput(text, conversationId)
    notice(error instanceof Error ? error.message : '发送失败')
    return 'drafted'
  }
}
