import type { AgentMessage } from '../../types'
import { editMessageBody, prependMessageBody } from '@shared/message-parts'
import { create } from 'zustand'
import {
  sameWorkspaceIdentity,
  workspaceRefKey,
  type RemoteWorkspaceRef,
  type WorkspaceRef,
} from '@shared/workspace-ref'
import { isBoundConversation } from '../../utils/conversation-workspace'
import { promotionPage, type PromotionStage } from '../promotion/promotion-stages'
import { ASSET_LIBRARY } from '@shared/promotion-assets'
import { manuscriptRoot } from '@shared/promotion-writing'
import { writingMessage, writingMark, remoteWritingPrefix } from '../promotion/writing-context'
import { CURRENT_VERSION_ID } from '@shared/media-production/video-versions'

export interface VideoContext {
  directory?: string
  projectId: string
  title: string
  versionId: string
  versionLabel: string
  platform: string
  aspectRatio: string
  scene?: { id: string; number: number }
  seconds: number
}
export type HostingContext = {
  能力: string
  名称: string
  [key: string]: string | number | boolean | undefined
}
export interface Binding {
  manuscript?: string
  returning?: true
  remote?: { ref: RemoteWorkspaceRef; key: string; title: string }
  rebuild?: () => void
  contextHeader?: React.ComponentType
  promotion?: { stage: PromotionStage; read: () => Record<string, string> | undefined }
  hosting?: () => HostingContext | undefined
  tabId: string
  conversationId?: string
  workspacePath: string
  error?: string
  retry: () => void
  video?: () => VideoContext | undefined
  phase: 'checking' | 'rechecking' | 'ready' | 'failed' | 'left'
  leave?: () => void
  current: () => boolean
}

// Only a mounted, verified Tab supplies context. The queue owns the resulting text.
export const useBoundTab = create<Binding | null>(() => null)

export function leaveRemoteBinding(
  transport: RemoteWorkspaceRef['transport'],
  ref?: RemoteWorkspaceRef,
  selected?: string | null,
) {
  const binding = useBoundTab.getState()
  if (
    binding?.remote?.ref.transport === transport &&
    !(
      selected &&
      (binding.conversationId === selected || localStorage.getItem(binding.remote.key) === selected)
    ) &&
    (!ref || sameWorkspaceIdentity(binding.remote.ref, ref))
  )
    binding.leave?.()
}

export function remoteSendBlocked(ref: RemoteWorkspaceRef, id: string | null) {
  const binding = useBoundTab.getState()
  return (
    !!binding?.remote &&
    binding.phase !== 'left' &&
    sameWorkspaceIdentity(binding.remote.ref, ref) &&
    (!binding.current() || binding.phase !== 'ready' || binding.conversationId !== (id ?? ''))
  )
}

// Terminal grants can arrive after a tab switch. Only the bound destination
// waits for its verification. Unrelated background queues keep their own target.
export function remoteDispatchGuard(workspace: string, id: string) {
  const binding = useBoundTab.getState()
  if (
    !binding?.remote ||
    binding.phase === 'left' ||
    workspaceRefKey(binding.remote.ref) !== workspace ||
    (binding.conversationId ?? localStorage.getItem(binding.remote.key) ?? '') !== id
  )
    return
  return () => binding.phase === 'ready' && binding === boundTabFor(id)
}

export function boundTabFor(id: string) {
  const binding = useBoundTab.getState()
  return binding?.current() && binding.conversationId === id && binding.phase !== 'left'
    ? binding
    : undefined
}

export function boundTabSendBlock(id: string) {
  const binding = boundTabFor(id)
  if (!binding || binding.phase === 'ready') return
  return {
    status: 'failed' as const,
    error: binding.error ?? '正在核对专属会话，草稿已保留，请稍后发送',
  }
}

export function setVideoRechecking(tabId: string, checking: boolean) {
  const binding = useBoundTab.getState()
  if (binding?.tabId !== tabId || !binding.current()) return
  if (binding.phase === (checking ? 'ready' : 'rechecking'))
    useBoundTab.setState({ phase: checking ? 'rechecking' : 'ready' })
}

function fileMark(id: string) {
  if (id.startsWith('circuit-')) return '〔电路设计图纸，仅作资料〕'
  return id.startsWith('design-')
    ? '〔结构设计目录，仅作资料〕'
    : id.startsWith('board-')
      ? '〔硬件生产目录，仅作资料〕'
      : documentMark
}
const documentMark = '〔写作文稿，仅作资料〕'
const promotionKeys = {
  assets: ['相对路径', '类型', '大小'],
  topics: ['视图', '功能筛选', '选题'],
  publish: ['平台', '状态', '关键词', '待处理'],
} as const
function promotionMark(stage: PromotionStage) {
  return '〔' + promotionPage(stage)!.name + '上下文，仅作资料，不授予权限〕'
}
const hostingMark = '〔托管上下文，仅作资料，不授予权限〕'
const videoMark = '〔视频工程上下文，仅作资料〕'
const versionWarning =
  '当前分镜工具仅修改主版本，不支持指定 versionId。请勿将主版修改当作当前版本修改。\n'

// Undo one generated envelope only. A lookalike in user text or a malformed header is literal.
export function editableBoundText(value: string, id: string) {
  if (!isBoundConversation(id)) return value
  return editMessageBody(value, (body) => stripBoundHeader(body, id))
}

// Only a registered scope can undo its own complete, canonical envelope.
export function editableRemoteText(value: string, scope?: string) {
  const stage = promotionPage(scope)?.id
  if (!stage && !scope?.startsWith(manuscriptRoot + '/')) return value
  return editMessageBody(value, (body) => {
    if (!stage && !body.startsWith(remoteWritingPrefix)) return body
    const payload = stage ? body : body.slice(remoteWritingPrefix.length)
    const result = stripBoundHeader(payload, stage ? stage + '-' : 'writing-', scope)
    return result === payload ? body : result
  })
}

function stripBoundHeader(value: string, id: string, scope?: string) {
  const video = id.startsWith('video-')
  const hosting = /^(frontend|backend)-/.test(id)
  const stage = promotionPage(id.split('-', 1)[0])?.id
  if (stage === 'drafts') return value
  const document = /^(design|circuit|board|document)-/.test(id)
  const mark = document
    ? fileMark(id)
    : stage
      ? promotionMark(stage)
      : hosting
        ? hostingMark
        : video
          ? videoMark
          : writingMark
  const end = value.indexOf('\n')
  if (!value.startsWith(mark) || end < 0) return value
  try {
    const data = JSON.parse(value.slice(mark.length, end))
    const keys = document
      ? ['文件']
      : stage
        ? promotionKeys[stage]
        : hosting
          ? ['能力', '名称']
          : video
            ? ['title', 'projectId', 'versionId', 'versionLabel', 'platform', 'aspectRatio']
            : ['主题', '平台', '文风', '模式', '文件']
    if (
      !keys.every((key) => typeof data[key] === 'string') ||
      (video && typeof data.seconds !== 'number')
    )
      return value
    if (
      (scope || stage) &&
      (Object.keys(data).join() !== keys.join() ||
        JSON.stringify(data) !== value.slice(mark.length, end) ||
        (scope &&
          stage === 'assets' &&
          (!data.相对路径.startsWith(ASSET_LIBRARY + '/') || !data.类型 || !data.大小)) ||
        (scope && !stage && !data.文件.startsWith(scope + '/')))
    )
      return value
    const body = value.slice(end + 1)
    if (video && data.versionId !== CURRENT_VERSION_ID)
      return body.startsWith(versionWarning) ? body.slice(versionWarning.length) : value
    return body
  } catch {
    return value
  }
}

// Queued turns (including restored history) retain the original wire prompt for retries.
// Project the user-visible text without modifying the stored blocks or the queue.
export function visibleBoundMessage(message: AgentMessage, id: string): AgentMessage {
  if (message.role !== 'user' || !isBoundConversation(id)) return message
  return {
    ...message,
    rawText: editableBoundText(message.rawText, id),
    content: message.content.map((block) =>
      block.type === 'text' ? { ...block, text: editableBoundText(block.text, id) } : block,
    ),
  }
}

export function boundMessage(text: string, id: string, workspace?: WorkspaceRef) {
  const binding = boundTabFor(id)
  if (
    text &&
    binding?.phase === 'ready' &&
    binding.manuscript &&
    workspace?.kind === 'local' &&
    binding.workspacePath === workspace.path
  )
    return prependMessageBody(
      text,
      fileMark(id) + JSON.stringify({ 文件: binding.manuscript }) + '\n',
    )
  if (
    text &&
    binding?.phase === 'ready' &&
    (binding.promotion || binding.hosting) &&
    workspace &&
    (binding.remote
      ? sameWorkspaceIdentity(binding.remote.ref, workspace)
      : workspace.kind === 'local' && binding.workspacePath === workspace.path)
  ) {
    const info = binding.promotion ? binding.promotion.read() : binding.hosting?.()
    return info
      ? prependMessageBody(
          text,
          (binding.promotion ? promotionMark(binding.promotion.stage) : hostingMark) +
            JSON.stringify(info) +
            '\n',
        )
      : text
  }
  if (
    !text ||
    !binding?.video ||
    binding.phase !== 'ready' ||
    workspace?.kind !== 'local' ||
    binding.workspacePath !== workspace.path
  )
    return workspace?.kind === 'remote' && (!binding?.remote || binding.phase !== 'ready')
      ? text
      : writingMessage(text, id, workspace)
  const video = binding.video()
  if (!video) return text
  const limitation = video.versionId !== CURRENT_VERSION_ID ? versionWarning : ''
  return prependMessageBody(text, videoMark + JSON.stringify(video) + '\n' + limitation)
}
