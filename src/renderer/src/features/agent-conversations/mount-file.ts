import { workspaceRefKey } from '@shared/workspace-ref'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { insertCurrentReference, showInserted } from '../agent-composer/current-reference'
import { parseMessageParts } from '@shared/message-parts'
import { useToastStore } from '../../components/common/Toast'
import { mountTerminal } from './mount-terminal'
import type { AgentResourceCandidate } from './view-model'
import { overlapNotice, overlaps, toMountedResource, referenceLimit } from './payload'
import { revealAgentChatAndFocus, selectedProjectConversation } from './project-conversations'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { useAgentStore } from '../../stores/agent-store'
import type { AgentMountedResource } from '../../types'
import { attachMarkdownImages, describeMarkdownImageAttach } from './markdown-image-attachments'

/**
 * Mounts a local file or folder. A Markdown file's local pictures go along as images (first ones
 * within the limit); the returned note says what happened to them.
 */
export async function mountFileResource(
  resource: AgentMountedResource,
  conversationId: string,
  workspaceRoot: string | null,
  current: () => boolean = () => true,
): Promise<string> {
  return applyFileResource(resource, conversationId, workspaceRoot, () => {
    if (!current() || !useAgentStore.getState().conversations[conversationId]) return false
    useAgentStore.getState().addMountedResource(resource, conversationId)
    return true
  })
}

export async function mountCurrentResource(
  item: AgentMountedResource | AgentResourceCandidate,
  sourceCurrent = () => true,
  conversationId = useAgentStore.getState().activeConversationId,
) {
  const workspace = captureActiveWorkspaceTarget()
  const key = workspaceRefKey(workspace.ref)
  const current = () => {
    const state = useAgentStore.getState()
    const chat = state.conversations[conversationId]
    return (
      workspace.ref.kind !== 'remote' &&
      isWorkspaceTargetCurrent(workspace) &&
      chat?.runtime.location === 'local' &&
      !chat.archivedAt &&
      (chat.runtime.workspaceRef ? workspaceRefKey(chat.runtime.workspaceRef) : null) === key &&
      (item.ref.workspaceKey === undefined || item.ref.workspaceKey === key) &&
      sourceCurrent()
    )
  }
  if (!current()) throw Error('项目、会话或引用来源已切换，请重新选择')
  const resource =
    item.kind === 'terminal' && 'source' in item
      ? await mountTerminal(item, conversationId)
      : 'source' in item
        ? toMountedResource(item)
        : item
  if (!resource) return
  const checkLimit = () => {
    if (!current()) return '项目、会话或引用来源已切换，请重新选择'
    const chat = useAgentStore.getState().conversations[conversationId]
    return referenceLimit(
      chat.input,
      [...chat.mountedResources.filter((r) => r.id !== resource.id), resource],
      key,
    )
  }
  const reason = checkLimit()
  if (reason) {
    if (resource.ref.terminalMount)
      await window.cclinkStudio.terminal.access({
        action: 'revoke',
        mount: resource.ref.terminalMount,
      })
    throw Error(reason)
  }
  const note = await mountFileResource(resource, conversationId, key, () => {
    // Reading Markdown can yield while the user is editing this same draft.
    const blocked = checkLimit()
    if (blocked) throw Error(blocked)
    return true
  })
  if (!current()) return
  const overlap = overlaps(
    resource,
    parseMessageParts(useAgentStore.getState().conversations[conversationId].input).refs,
  )
  useToastStore
    .getState()
    .show(
      [overlap ? overlapNotice : '已挂载到会话，每条消息都带', note].filter(Boolean).join('，'),
      'success',
    )
  if (useAgentStore.getState().activeConversationId === conversationId)
    revealAgentChatAndFocus({ conversationId })
}

export async function insertFileReference(resource: AgentMountedResource, current = () => true) {
  const workspace = captureActiveWorkspaceTarget()
  if (workspace.ref.kind === 'remote') throw Error('远程会话暂不支持引用本地文件')
  const chat = selectedProjectConversation(useAgentStore.getState(), workspace.ref)
  if (
    !chat ||
    chat.runtime.location !== 'local' ||
    resource.ref.workspaceKey !== workspaceRefKey(workspace.ref)
  )
    throw Error('请先打开当前项目的可编辑会话')
  let referenceId: string | undefined
  const note = await applyFileResource(resource, chat.id, workspaceRefKey(workspace.ref), () => {
    if (
      !isWorkspaceTargetCurrent(workspace) ||
      useAgentStore.getState().activeConversationId !== chat.id ||
      !current()
    )
      throw Error('项目、会话或引用来源已切换，请重新选择')
    insertCurrentReference(resource, (id) => {
      referenceId = id
    })
    return referenceId ?? false
  })
  if (
    referenceId &&
    useAgentStore.getState().activeConversationId === chat.id &&
    isWorkspaceTargetCurrent(workspace)
  )
    showInserted(
      [overlaps(resource, chat.mountedResources) ? overlapNotice : '', note]
        .filter(Boolean)
        .join('，'),
    )
}

async function applyFileResource(
  resource: AgentMountedResource,
  conversationId: string,
  workspaceRoot: string | null,
  apply: () => boolean | string,
) {
  const path = resource.ref.path
  const file =
    !resource.messageOnly && resource.kind === 'file' && path && isMarkdownDocumentPath(path)
      ? await window.cclinkStudio.fs.readFile(path)
      : null
  const owner = apply()
  if (!owner || !path || file?.encoding !== 'utf-8') return ''
  return describeMarkdownImageAttach(
    await attachMarkdownImages({
      conversationId,
      referenceId: typeof owner === 'string' ? owner : undefined,
      markdown: file.content,
      documentPath: path,
      workspaceRoot,
    }),
  )
}
