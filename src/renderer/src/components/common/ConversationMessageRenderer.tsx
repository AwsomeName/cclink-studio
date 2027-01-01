import { shallow } from 'zustand/shallow'
import { useContext as useSearchContext } from 'react'
import { SEARCH_NAMES, SEARCH_STRATEGIES, SEARCH_IDS } from '@shared/web-search/web-search-types'
import { searchPolicySchema } from '@shared/ipc/web-search-contract'
import { SearchProposalContext, type SearchProposal } from '../settings/search-proposal'
import { supportsConversationCommands } from '../../features/terminal/conversation-command'
import {
  ConversationDocuments,
  type Documents,
} from '../../features/agent-conversations/conversation-documents'
import { memo, useState, useContext, useEffect, useRef } from 'react'
import { sameWorkspaceIdentity, workspaceRefKey } from '@shared/workspace-ref'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useSettingsStore } from '../../stores/settings-store'
import { studioClockParts } from '../../utils/studio-clock'
import { SyncRepositoryReply } from '../../features/project-sync/SyncRepositoryReply'
import { ReminderFromReply } from '../../features/reminders/ReminderForm'
import './message-actions.css'
import {
  BranchButton,
  BranchFeedback,
  BranchLinks,
  BranchOrigin,
  useBranchRow,
} from '../../features/agent-conversations/conversation-branch'
import { TtsButton } from '../../features/local-tts/TtsButton'
import type { AgentMessage, AgentMountedResource, ContentBlock } from '../../types'
import { IconCheck, IconClipboard, IconRobot, IconError, IconThinking, IconTool } from './Icons'
import { openMountedResource } from '../../features/agent-conversations/open-mounted-resource'
import { copyTextToClipboard } from '../../utils/clipboard'
import { useToastStore } from './Toast'
import { captureConversationLink } from '../../features/context-actions/conversation-selection'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import { ConversationMarkdown, markdownPreviewText } from './ConversationMarkdown'
import { MessageImagePreview } from '../../features/agent-conversations/message-image-preview'
import { visibleBoundMessage } from '../../features/agent-conversations/bound-tab-context'
import { parseMessageParts, parseProductMessage, userCopyText } from '@shared/message-parts'
import { UserMessageText } from '../../features/agent-conversations/pasted-text-cards'
import { FileAttachmentCard } from '../../features/agent-conversations/composer-attachments'
import { isMessageFile } from '../../features/agent-conversations/payload'
import { useAgentStore } from '../../stores/agent-store'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  RemoteConversationTerminal,
  type ConversationCodeCommandContext,
} from '../../features/terminal/conversation-code-run-button'
import {
  useConversationAltiumPartEnv,
  type ConversationAltiumPartEnv,
} from '../../features/altium/altium-part-index'
import { MAX_PART_LINKS_PER_MESSAGE } from '../../features/altium/altium-part-matcher'

type ToolContentBlock = Extract<ContentBlock, { type: 'tool_use' | 'tool_result' }>
type ThinkingContentBlock = Extract<ContentBlock, { type: 'thinking' }>

type ContentRenderUnit =
  | { type: 'block'; block: ContentBlock }
  | { type: 'tool_group'; blocks: ToolContentBlock[] }
  | { type: 'thinking_group'; blocks: ThinkingContentBlock[] }

const MessageTime = memo(function MessageTime({ timestamp }: { timestamp: number }) {
  const clockTimeZone = useSettingsStore((state) => state.settings.clockTimeZone)
  const instant = new Date(timestamp)
  if (timestamp <= 0 || !Number.isFinite(instant.getTime())) return null
  return <time>{studioClockParts(instant, clockTimeZone).time}</time>
})

function ConversationMessage({
  message: storedMessage,
  surface = 'center',
  conversationId,
  workspaceKey,
  onOpenFilePath,
  author,
  panelId,
  documents,
  detached = false,
}: {
  message: AgentMessage
  /** Navigation destination for branches. Message presentation is independent of position. */
  surface?: 'side' | 'center'
  conversationId: string
  workspaceKey: string | null
  onOpenFilePath?: (path: string) => void
  /** Who speaks for an assistant message; defaults to 助手 with the robot icon. */
  author?: { name: string; avatar?: React.ReactNode }
  /** Resolves menu actions against the originating live project conversation. */
  panelId?: string
  documents?: Documents
  /** Projected messages cannot run local commands or fall back to a local conversation. */
  detached?: boolean
}): React.ReactElement {
  const message = visibleBoundMessage(storedMessage, conversationId)
  const activeWorkspaceKey = useWorkspaceStore((state) => workspaceRefKey(state.activeWorkspaceRef))
  const partLinkEnv = useConversationAltiumPartEnv({
    conversationId,
    workspaceKey: workspaceKey ?? activeWorkspaceKey,
    messageId: message.id,
    enabled: !detached && message.role === 'assistant' && !message.isStreaming,
  })
  const activePartLinkEnv = partLinkEnv.catalog.totalParts > 0 ? partLinkEnv : undefined
  const messagePartLinkBudget = { remaining: MAX_PART_LINKS_PER_MESSAGE }
  const scope = useContext(RemoteConversationTerminal)
  const remote = detached ? scope : undefined
  const remoteCurrent = useWorkspaceStore(
    (state) => !!remote && sameWorkspaceIdentity(remote.ref, state.activeWorkspaceRef),
  )
  const commandKey = remote ? workspaceRefKey(remote.ref) : workspaceKey
  const canRunCommands = useAgentStore((state) => {
    if (detached) return remoteCurrent
    const conversation = state.conversations[conversationId]
    return supportsConversationCommands(conversation) && workspaceKey === activeWorkspaceKey
  })
  const { row, branch } = useBranchRow(
    !!panelId && workspaceKey === activeWorkspaceKey,
    detached,
    conversationId,
    message.id,
    surface,
  )
  const hasAuthor = message.role === 'assistant'
  const control = hasAuthor && message.id !== 'welcome' && !message.isStreaming ? branch : undefined
  const target = {
    kind: 'message' as const,
    workspaceKey,
    conversationId,
    messageId: message.id,
    panelId,
    branchSurface: control ? surface : undefined,
  }
  const copyText = getMessageCopyText(message)
  const imageResources = (message.resources ?? []).filter((resource) => resource.kind === 'image')
  const sentFileResources =
    message.role === 'user'
      ? (message.resources ?? []).filter((resource) => isMessageFile(resource))
      : []
  const inlineIds = new Set(
    message.role === 'user'
      ? message.content.flatMap((block) =>
          block.type === 'text' ? parseMessageParts(block.text).refs.map((r) => r.id) : [],
        )
      : [],
  )
  const chipResources = (message.resources ?? []).filter(
    (resource) =>
      !inlineIds.has(resource.id) &&
      resource.kind !== 'image' &&
      !(message.role === 'user' && isMessageFile(resource)),
  )
  const isUserImageMessage = message.role === 'user' && imageResources.length > 0
  const units = buildContentRenderUnits(
    isUserImageMessage
      ? message.content.filter((block) => block.type !== 'text' || block.text.trim().length > 0)
      : message.content,
  )
  const firstUserTextUnitIndex =
    message.role === 'user'
      ? units.findIndex((unit) => unit.type === 'block' && unit.block.type === 'text')
      : -1
  const imageList = imageResources.length > 0 && (
    <div
      className={`message-image-list${imageResources.length === 1 ? ' single' : ''}`}
      aria-label="消息图片"
    >
      {imageResources.map((resource) => (
        <MessageImagePreview
          key={resource.id}
          resource={resource}
          conversationId={conversationId}
        />
      ))}
    </div>
  )

  const speechText = message.isStreaming
    ? ''
    : message.content
        .flatMap((block) =>
          block.type !== 'text'
            ? []
            : [
                message.role === 'user'
                  ? parseMessageParts(parseProductMessage(block.text).text).body
                  : block.text,
              ],
        )
        .join('\n\n')
  const copy = copyText && <CopyMessageButton text={copyText} />
  const speech = speechText.trim() && (
    <TtsButton
      target={{
        kind: 'message',
        workspaceKey: workspaceKey ?? activeWorkspaceKey,
        conversationId,
        messageId: message.id,
      }}
      text={speechText}
    />
  )
  const actions =
    copy || speech || control ? (
      <div className="message-actions" role="group" aria-label="消息操作">
        {hasAuthor && copy}
        {speech}
        {!hasAuthor && copy}
        {control && <BranchButton branch={control} />}
      </div>
    ) : null

  const replyText =
    !detached && !message.isStreaming && message.role === 'assistant'
      ? message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
      : undefined
  return (
    <>
      {row?.origin && <BranchOrigin origin={row.origin} />}
      <div
        data-branch-chat={row ? conversationId : undefined}
        data-branch-message={row ? message.id : undefined}
        data-scroll-message={message.id}
        className={`agent-message ${message.role} ${message.isStreaming ? 'streaming' : ''}${isUserImageMessage ? ' has-images' : ''}`}
        tabIndex={0}
        onContextMenu={(event) => {
          if (event.target instanceof HTMLImageElement) return
          if (detached && !panelId) return
          event.preventDefault()
          event.stopPropagation()
          useContextMenuStore.getState().show({
            target: { ...target, resolveLinkUrl: captureConversationLink(event.target) },
            x: event.clientX,
            y: event.clientY,
            focusReturn: event.currentTarget,
          })
        }}
        onKeyDown={(event) => {
          if ((detached && !panelId) || !isContextMenuKeyboardEvent(event.nativeEvent)) return
          event.preventDefault()
          useContextMenuStore
            .getState()
            .show(
              buildKeyboardContextMenuInput(
                { ...target, resolveLinkUrl: captureConversationLink(event.target) },
                event.currentTarget,
              ),
            )
        }}
      >
        {hasAuthor && (
          <div className="agent-chat-author">
            {author ? (author.avatar ?? <IconRobot size={14} />) : <IconRobot size={14} />}
            {author?.name ?? '助手'} <MessageTime timestamp={message.timestamp} />
          </div>
        )}
        {!hasAuthor && actions}
        {isUserImageMessage && imageList}
        <div className="agent-message-body">
          {!detached &&
            message.role === 'user' &&
            Array.isArray(message.delegationLinks) &&
            message.delegationLinks.slice(0, 500).map(
              (id, i) =>
                typeof id === 'string' && (
                  <button
                    className="conversation-markdown-file-link"
                    key={i}
                    type="button"
                    title={id}
                    onClick={() => {
                      void import('../../features/agent-conversations/delegation-link')
                        .then((m) => m.visitDelegation(id, workspaceKey))
                        .catch((error) =>
                          useToastStore
                            .getState()
                            .show(
                              error instanceof Error ? error.message : '打开会话失败',
                              'warning',
                            ),
                        )
                    }}
                  >
                    打开{id.startsWith('ch1:') ? '远程' : '本地'}会话 {i + 1}
                  </button>
                ),
            )}
          {message.role === 'user' && typeof message.referenceLabel === 'string' && (
            <small>〔资料 · {message.referenceLabel}〕</small>
          )}
          {message.supplement ? (
            <div className="agent-supplement-receipt" role="status">
              补充当前任务 ·{' '}
              {
                {
                  pending: '待接收',
                  received: '已接收',
                  rejected: '发送失败',
                  unknown: '接收状态未确认',
                }[message.supplement.status]
              }
              {message.supplement.error ? <div>{message.supplement.error}</div> : null}
            </div>
          ) : null}
          <ConversationDocuments.Provider value={documents}>
            {sentFileResources.length > 0 && firstUserTextUnitIndex === -1 && (
              <div className="pasted-text-cards" role="group" aria-label="本条消息附件">
                {sentFileResources.map((file) => (
                  <FileAttachmentCard
                    key={file.id}
                    file={file}
                    variant="sent"
                    onOpen={openMountedResource}
                  />
                ))}
              </div>
            )}
            {units.map((unit, index) => (
              <ContentRenderUnitRenderer
                key={index}
                workspaceKey={workspaceKey}
                unit={unit}
                isStreaming={message.isStreaming === true}
                renderMarkdown={message.role === 'assistant'}
                userText={
                  message.role !== 'user' ? undefined : message.supplement ? 'full' : 'fold'
                }
                leadingFiles={
                  sentFileResources.length > 0 && index === firstUserTextUnitIndex
                    ? sentFileResources
                    : undefined
                }
                onOpenFilePath={onOpenFilePath}
                partLinkEnv={activePartLinkEnv}
                partLinkBudget={messagePartLinkBudget}
                commandContext={
                  canRunCommands && commandKey && unit.type === 'block'
                    ? {
                        conversationId,
                        messageId: message.id,
                        workspaceKey: commandKey,
                        remote,
                        contentIndex: message.content.indexOf(unit.block),
                        isStreaming: message.isStreaming === true,
                      }
                    : undefined
                }
              />
            ))}
          </ConversationDocuments.Provider>
          {!isUserImageMessage && imageList}
          {replyText && workspaceKey && /git|仓库|同步|origin|https:\/\//i.test(replyText) && (
            <SyncRepositoryReply
              text={replyText}
              workspace={workspaceKey}
              conversation={conversationId}
            />
          )}
          {replyText !== undefined && (
            <ReminderFromReply
              text={replyText}
              workspace={workspaceKey}
              conversation={conversationId}
            />
          )}
          {chipResources.length > 0 && (
            <div className="message-resource-list">
              {chipResources.map((resource) => (
                <button
                  key={resource.id}
                  type="button"
                  className="message-resource-chip"
                  onClick={() => openMountedResource(resource)}
                  title={resource.detail}
                >
                  {resource.kind === 'image' ? `图片：${resource.label}` : resource.label}
                </button>
              ))}
            </div>
          )}
          {message.role === 'system' && message.remedy === 'enable-managed-claude' && (
            <div className="agent-message-remedy">
              <button
                type="button"
                className="agent-message-remedy-btn"
                onClick={() => useAppPageStore.getState().openSettings('components')}
              >
                启用 Studio 管理版本
              </button>
            </div>
          )}
          {hasAuthor ? (
            <div className="message-footer-row">
              {message.isStreaming ? <span className="streaming-cursor" /> : actions}
              {control?.feedback && <BranchFeedback key={conversationId} branch={control} />}
            </div>
          ) : (
            message.isStreaming && <span className="streaming-cursor" />
          )}
          {row && message.role === 'assistant' && <BranchLinks row={row} />}
        </div>
      </div>
    </>
  )
}

export const ConversationMessageRenderer = memo(ConversationMessage, (prev, next) => {
  if (prev.message === next.message || !next.detached) return shallow(prev, next)
  // Remote snapshots recreate even completed messages. Compare projected blocks
  // without serializing the timeline or ignoring changed handlers and resources.
  const a = prev.message,
    b = next.message
  return (
    shallow({ ...prev, message: b }, next) &&
    a.content.length === b.content.length &&
    shallow({ ...a, content: b.content }, b) &&
    a.content.every((block, i) => {
      const other = b.content[i]
      if (block.type === 'tool_use' && other.type === 'tool_use')
        return shallow({ ...block, input: other.input }, other) && shallow(block.input, other.input)
      return shallow(block, other)
    })
  )
})

function CopyMessageButton({ text }: { text: string }): React.ReactElement {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const handleCopy = async (): Promise<void> => {
    try {
      await copyTextToClipboard(text)
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
      useToastStore.getState().show('已复制整条消息', 'success')
    } catch (error) {
      useToastStore.getState().show(`复制失败: ${String(error)}`, 'error')
    }
  }
  const title = copied ? '已复制' : '复制整条消息'
  return (
    <button
      type="button"
      data-copied={copied}
      onClick={() => void handleCopy()}
      title={title}
      aria-label={title}
    >
      {copied ? <IconCheck size={14} /> : <IconClipboard size={14} />}
    </button>
  )
}

export function getMessageCopyText(message: AgentMessage): string {
  const plain = (text: string): string => (message.role === 'user' ? userCopyText(text) : text)
  if (message.rawText.trim()) return plain(message.rawText)

  return message.content
    .map((block) => {
      switch (block.type) {
        case 'text':
          return plain(block.text)
        case 'thinking':
          return ''
        case 'tool_use':
          return `${productToolLabel(block.name)}\n${formatToolInput(block.input)}`
        case 'tool_result':
          return block.content
      }
    })
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

export function buildContentRenderUnits(blocks: ContentBlock[]): ContentRenderUnit[] {
  const units: ContentRenderUnit[] = []
  let pendingTools: ToolContentBlock[] = []
  let pendingThinking: ThinkingContentBlock[] = []

  const flushTools = (): void => {
    if (pendingTools.length === 0) return
    units.push({ type: 'tool_group', blocks: pendingTools })
    pendingTools = []
  }
  const flushThinking = (): void => {
    if (pendingThinking.length === 0) return
    units.push({ type: 'thinking_group', blocks: pendingThinking })
    pendingThinking = []
  }

  for (const block of blocks) {
    if (block.type === 'tool_use' || block.type === 'tool_result') {
      flushThinking()
      pendingTools.push(block)
      continue
    }

    if (block.type === 'thinking') {
      flushTools()
      pendingThinking.push(block)
      continue
    }

    flushTools()
    flushThinking()
    units.push({ type: 'block', block })
  }

  flushTools()
  flushThinking()
  return units
}

type ContentRenderUnitProps = {
  unit: ContentRenderUnit
  isStreaming: boolean
  workspaceKey?: string | null
  renderMarkdown: boolean
  /** Set for user messages only: pasted attachments become cards; `fold` also collapses long text. */
  userText?: 'full' | 'fold'
  leadingFiles?: AgentMountedResource[]
  onOpenFilePath?: (path: string) => void
  commandContext?: ConversationCodeCommandContext
  partLinkEnv?: ConversationAltiumPartEnv
  partLinkBudget?: { remaining: number }
}

function sameContentRenderUnit(previous: ContentRenderUnit, next: ContentRenderUnit): boolean {
  if (previous.type === 'block') return next.type === 'block' && previous.block === next.block
  if (next.type === 'block' || next.type !== previous.type) return false
  if (previous.blocks.length !== next.blocks.length) return false
  return previous.blocks.every((block, index) => block === next.blocks[index])
}

function sameCommandContext(
  previous: ConversationCodeCommandContext | undefined,
  next: ConversationCodeCommandContext | undefined,
): boolean {
  if (!previous || !next) return previous === next
  return (
    previous.remote === next.remote &&
    previous.conversationId === next.conversationId &&
    previous.messageId === next.messageId &&
    previous.contentIndex === next.contentIndex &&
    previous.workspaceKey === next.workspaceKey &&
    previous.isStreaming === next.isStreaming
  )
}

function sameLeadingFiles(
  previous: AgentMountedResource[] | undefined,
  next: AgentMountedResource[] | undefined,
): boolean {
  if (!previous || !next) return previous === next
  if (previous.length !== next.length) return false
  return previous.every((item, index) => item === next[index])
}

/**
 * 流式输出时消息每来一个 token 都会重渲染；块对象没变的单元（已完成的思考、工具组、正文）
 * 直接复用上次结果，只重算正在增长的那一块。器件链接共享整条消息的预算，启用时不跳过。
 */
function sameContentRenderUnitProps(
  previous: ContentRenderUnitProps,
  next: ContentRenderUnitProps,
): boolean {
  if (previous.partLinkEnv || next.partLinkEnv) return false
  return (
    sameContentRenderUnit(previous.unit, next.unit) &&
    previous.isStreaming === next.isStreaming &&
    previous.renderMarkdown === next.renderMarkdown &&
    previous.userText === next.userText &&
    sameLeadingFiles(previous.leadingFiles, next.leadingFiles) &&
    previous.workspaceKey === next.workspaceKey &&
    previous.onOpenFilePath === next.onOpenFilePath &&
    sameCommandContext(previous.commandContext, next.commandContext)
  )
}

const ContentRenderUnitRenderer = memo(function ContentRenderUnitRenderer({
  unit,
  isStreaming,
  renderMarkdown,
  userText,
  leadingFiles,
  workspaceKey,
  onOpenFilePath,
  commandContext,
  partLinkEnv,
  partLinkBudget,
}: ContentRenderUnitProps): React.ReactElement {
  if (unit.type === 'tool_group') {
    return <ToolExecutionGroup blocks={unit.blocks} isStreaming={isStreaming} />
  }
  if (unit.type === 'thinking_group') {
    return <ThinkingGroup blocks={unit.blocks} />
  }
  if (userText && unit.block.type === 'text') {
    return (
      <UserMessageText
        text={unit.block.text}
        foldLong={userText === 'fold'}
        leadingAttachments={
          leadingFiles?.length
            ? leadingFiles.map((file) => (
                <FileAttachmentCard
                  key={file.id}
                  file={file}
                  variant="sent"
                  onOpen={openMountedResource}
                />
              ))
            : undefined
        }
      />
    )
  }

  return (
    <ContentBlockRenderer
      workspaceKey={workspaceKey}
      block={unit.block}
      renderMarkdown={renderMarkdown}
      onOpenFilePath={onOpenFilePath}
      commandContext={commandContext}
      partLinkEnv={partLinkEnv}
      partLinkBudget={partLinkBudget}
    />
  )
}, sameContentRenderUnitProps)

export function ContentBlockRenderer({
  block,
  renderMarkdown = false,
  workspaceKey,
  onOpenFilePath,
  commandContext,
  partLinkEnv,
  partLinkBudget,
}: {
  block: ContentBlock
  workspaceKey?: string | null
  renderMarkdown?: boolean
  onOpenFilePath?: (path: string) => void
  commandContext?: ConversationCodeCommandContext
  partLinkEnv?: ConversationAltiumPartEnv
  partLinkBudget?: { remaining: number }
}): React.ReactElement {
  switch (block.type) {
    case 'text':
      if (renderMarkdown) {
        return (
          <ConversationMarkdown
            source={block.text}
            workspaceKey={workspaceKey}
            onOpenFilePath={onOpenFilePath}
            commandContext={commandContext}
            partLinkEnv={partLinkEnv}
            partLinkBudget={partLinkBudget}
          />
        )
      }
      return (
        <div className="content-text">
          {block.text.split('\n').map((line, index) => (
            <span key={index}>
              {line}
              {index < block.text.split('\n').length - 1 && <br />}
            </span>
          ))}
        </div>
      )

    case 'thinking': {
      const thinkingPreview = previewText(markdownPreviewText(block.thinking), 56) || '查看推理摘要'
      return (
        <details className="content-thinking">
          <summary>
            <IconThinking size={12} />
            <span>思考摘要</span>
            <em>{thinkingPreview}</em>
          </summary>
          <div className="thinking-content">{block.thinking}</div>
        </details>
      )
    }

    case 'tool_use': {
      const toolLabel = productToolLabel(block.name)
      const toolInputPreview = previewText(JSON.stringify(block.input), 72)
      return (
        <details className="content-tool-use">
          <summary className="tool-summary">
            <IconTool size={12} />
            <span>{toolLabel}</span>
            <em>{toolInputPreview || '无参数'}</em>
          </summary>
          <div className="tool-detail">
            <div className="tool-raw-name">{block.name}</div>
            <pre className="tool-input">{formatToolInput(block.input)}</pre>
          </div>
        </details>
      )
    }

    case 'tool_result': {
      const cadResult = parseCadModificationResult(block.content)
      const resultLabel = block.is_error ? '工具失败' : '工具完成'
      const resultPreview =
        cadResult?.summary ||
        previewText(block.content, 92) ||
        (block.is_error ? '执行失败' : '执行成功')
      return (
        <details className={`content-tool-result ${block.is_error ? 'error' : 'success'}`}>
          <summary>
            {block.is_error ? <IconError size={12} /> : <IconCheck size={12} />}
            <span>{resultLabel}</span>
            <em>{resultPreview}</em>
          </summary>
          {cadResult ? (
            <CadModificationResultDetails result={cadResult} />
          ) : (
            <div className="tool-result-content">{block.content}</div>
          )}
        </details>
      )
    }
  }
}

function ThinkingGroup({ blocks }: { blocks: ThinkingContentBlock[] }): React.ReactElement {
  const preview =
    previewText(markdownPreviewText(thinkingPreviewSource(blocks)), 72) || '查看推理摘要'

  return (
    <details className="content-thinking content-thinking-group">
      <summary>
        <IconThinking size={12} />
        <span>思考摘要</span>
        <em>
          {blocks.length > 1 ? `${blocks.length} 段 · ` : ''}
          {preview}
        </em>
      </summary>
      <div className="thinking-content">
        {blocks.map((block, index) => (
          <div key={index} className="thinking-segment">
            {block.thinking}
          </div>
        ))}
      </div>
    </details>
  )
}

/** 只拼接预览需要的开头部分，长思考不必每次渲染都整段 join。 */
function thinkingPreviewSource(blocks: ThinkingContentBlock[]): string {
  let source = ''
  for (const block of blocks) {
    source = source ? `${source}\n\n${block.thinking}` : block.thinking
    if (source.length >= 1_000) break
  }
  return source
}

export function getToolExecutionSummary(blocks: ToolContentBlock[]): {
  actionCount: number
  completedCount: number
  failedCount: number
  pendingCount: number
} {
  const toolUses = blocks.filter((block) => block.type === 'tool_use')
  const results = new Map(
    blocks
      .filter((block) => block.type === 'tool_result')
      .map((block) => [block.tool_use_id, block]),
  )
  let completedCount = 0
  let failedCount = 0
  let pendingCount = 0
  for (const toolUse of toolUses) {
    const result = results.get(toolUse.id)
    if (!result) pendingCount += 1
    else if (result.is_error) failedCount += 1
    else completedCount += 1
  }
  return {
    actionCount: toolUses.length || blocks.length,
    completedCount,
    failedCount,
    pendingCount,
  }
}

function ToolExecutionGroup({
  blocks,
  isStreaming,
}: {
  blocks: ToolContentBlock[]
  isStreaming: boolean
}): React.ReactElement {
  const [expanded, setExpanded] = useState(false)
  const summary = getToolExecutionSummary(blocks)
  const preview = blocks
    .slice(0, 3)
    .map((block) =>
      block.type === 'tool_use'
        ? productToolLabel(block.name)
        : block.is_error
          ? '工具失败'
          : (parseCadModificationResult(block.content)?.summary ??
            parseWebSearchResult(block.content)?.summary ??
            '工具完成'),
    )
    .join('、')

  return (
    <details
      className="content-tool-group"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        <IconTool size={12} />
        <span>执行过程</span>
        <em>
          {summary.actionCount} 个动作
          {summary.completedCount > 0 ? ` · ${summary.completedCount} 完成` : ''}
          {summary.failedCount > 0 ? ` · ${summary.failedCount} 失败` : ''}
          {summary.pendingCount > 0
            ? ` · ${summary.pendingCount} ${isStreaming ? '等待结果' : '未完成'}`
            : ''}
          {preview ? ` · ${preview}` : ''}
        </em>
      </summary>
      {expanded && (
        <div className="tool-group-rows">
          {blocks.map((block, index) => (
            <ToolExecutionRow
              key={index}
              block={block}
              isPending={
                block.type === 'tool_use' &&
                !blocks.some(
                  (candidate) =>
                    candidate.type === 'tool_result' && candidate.tool_use_id === block.id,
                )
              }
              isStreaming={isStreaming}
            />
          ))}
        </div>
      )}
    </details>
  )
}

function ToolExecutionRow({
  block,
  isPending,
  isStreaming,
}: {
  block: ToolContentBlock
  isPending: boolean
  isStreaming: boolean
}): React.ReactElement {
  if (block.type === 'tool_use') {
    return (
      <details className={`tool-group-row tool-group-row-use ${isPending ? 'pending' : ''}`}>
        <summary>
          <IconTool size={12} />
          <span>{productToolLabel(block.name)}</span>
          <em>
            {isPending ? `${isStreaming ? '等待结果' : '未完成'} · ` : ''}
            {previewText(JSON.stringify(block.input), 72) || '无参数'}
          </em>
        </summary>
        <div className="tool-detail">
          <div className="tool-raw-name">{block.name}</div>
          <pre className="tool-input">{formatToolInput(block.input)}</pre>
        </div>
      </details>
    )
  }

  if (block.type === 'tool_result') {
    const cadResult = parseCadModificationResult(block.content)
    const webResult = cadResult ? null : parseWebSearchResult(block.content)
    return (
      <details
        className={`tool-group-row tool-group-row-result ${block.is_error ? 'error' : 'success'}`}
      >
        <summary>
          {block.is_error ? <IconError size={12} /> : <IconCheck size={12} />}
          <span>{block.is_error ? '工具失败' : '工具完成'}</span>
          <em>
            {cadResult?.summary ||
              webResult?.summary ||
              previewText(block.content, 92) ||
              (block.is_error ? '执行失败' : '执行成功')}
          </em>
        </summary>
        {cadResult ? (
          <CadModificationResultDetails result={cadResult} />
        ) : webResult ? (
          <WebSearchResultDetails result={webResult} />
        ) : (
          <div className="tool-result-content">{block.content}</div>
        )}
      </details>
    )
  }

  return <div className="tool-result-content">未知工具事件</div>
}

interface WebSearchResultView {
  proposal?: SearchProposal
  summary: string
  items: Array<{ title: string; url: string; snippet?: string }>
  note?: string
}

/** Recognises the Studio web_search / web_fetch result shape; anything else renders as raw text. */
export function parseWebSearchResult(content: string): WebSearchResultView | null {
  if (!/^\s*\{/.test(content)) return null
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const data = value as Record<string, unknown>
  if (data.success !== true) return null
  if (data.kind === 'search_proposal') {
    const base = searchPolicySchema.safeParse(data.base),
      next = searchPolicySchema.safeParse(data.next)
    if (!base.success || !next.success) return null
    const n = next.data
    return {
      summary:
        '建议默认策略 · ' +
        SEARCH_STRATEGIES[n.strategy] +
        (n.strategy === 'single' ? ' · ' + SEARCH_NAMES[n.single] : ''),
      proposal: { base: base.data, next: n },
      items: [],
    }
  }
  if (data.provider !== 'DeepSeek' && data.kind !== 'web_search' && data.kind !== 'web_fetch')
    return null
  const provider = typeof data.provider === 'string' ? data.provider.slice(0, 90) : ''
  const text = (input: unknown) => (typeof input === 'string' ? input : '')
  if (Array.isArray(data.results)) {
    const items = data.results
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map((item) => ({
        title:
          (Array.isArray(item.providers)
            ? SEARCH_IDS.filter((id) => (item.providers as unknown[]).includes(id))
                .map((id) => SEARCH_NAMES[id])
                .join('、') + ' · '
            : '') + text(item.title),
        url: text(item.url),
        snippet: text(item.snippet),
      }))
    return {
      summary: `搜索“${text(data.query)}” · ${items.length} 条 · ${provider}`,
      items,
      note: text(data.note) || undefined,
    }
  }
  if (typeof data.content === 'string' && typeof data.url === 'string') {
    return {
      summary: `读取 ${data.url} · ${data.content.length.toLocaleString()} 字 · ${provider}`,
      items: [{ title: text(data.title) || data.url, url: data.url }],
      note: text(data.note) || '正文已作为模型输入',
    }
  }
  return null
}

function WebSearchResultDetails({ result }: { result: WebSearchResultView }): React.ReactElement {
  const review = useSearchContext(SearchProposalContext)
  const proposal = result.proposal
  if (proposal)
    return (
      <div className="tool-web-search">
        <strong>{result.summary}</strong>
        {proposal.next.strategy === 'priority' && (
          <span>{proposal.next.order.map((id) => SEARCH_NAMES[id]).join(' → ')}</span>
        )}
        {review ? (
          <button type="button" onClick={() => review(proposal)}>
            核对全局更改…
          </button>
        ) : (
          <span>尚未更改。请在 Studio 设置的联网搜索页确认。</span>
        )}
      </div>
    )
  return (
    <div className="tool-web-search">
      {result.items.map((item, index) => (
        <div key={index} className="tool-web-search-item">
          <strong>{item.title || item.url}</strong>
          <span>{item.url}</span>
          {item.snippet && <p>{item.snippet}</p>}
        </div>
      ))}
      <small>只读 · 网址只显示，不会自动打开{result.note ? ` · ${result.note}` : ''}</small>
    </div>
  )
}

interface CadModificationResultView {
  outputPath: string
  axis: 'x' | 'y' | 'z'
  direction: 'positive' | 'negative'
  distanceMm: number
  solidCount: number
  volume: number
  size: { x: number; y: number; z: number }
  status: 'passed' | 'passed-with-baseline-warning'
  fixedRegionDifferenceMm3?: number
  fixedRegionToleranceMm3?: number
  bopErrorCount?: number
  bopParserComplete?: boolean
  warning?: string
  summary: string
}

export function parseCadModificationResult(content: string): CadModificationResultView | null {
  if (!/^\s*\{/.test(content)) return null
  let value: unknown
  try {
    value = JSON.parse(content)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const result = value as Record<string, unknown>
  const output = result.output as Record<string, unknown> | undefined
  const bounds = output?.bounds as Record<string, unknown> | undefined
  const size = bounds?.size as Record<string, unknown> | undefined
  const validation = result.validation as Record<string, unknown> | undefined
  const fixedRegion = validation?.fixedRegion as Record<string, unknown> | undefined
  const bop = output?.bop as Record<string, unknown> | undefined
  if (
    result.kind !== 'cad-modification-result' ||
    result.success !== true ||
    typeof result.outputPath !== 'string' ||
    !['x', 'y', 'z'].includes(String(result.axis)) ||
    !['positive', 'negative'].includes(String(result.direction)) ||
    typeof result.distanceMm !== 'number' ||
    !Number.isFinite(result.distanceMm) ||
    typeof output?.solidCount !== 'number' ||
    typeof output.volume !== 'number' ||
    typeof size?.x !== 'number' ||
    typeof size.y !== 'number' ||
    typeof size.z !== 'number' ||
    !['passed', 'passed-with-baseline-warning'].includes(String(validation?.status))
  ) {
    return null
  }
  const axis = result.axis as 'x' | 'y' | 'z'
  const direction = result.direction as 'positive' | 'negative'
  const status = validation!.status as 'passed' | 'passed-with-baseline-warning'
  const normalizedSize = { x: size.x, y: size.y, z: size.z }
  return {
    outputPath: result.outputPath,
    axis,
    direction,
    distanceMm: result.distanceMm,
    solidCount: output.solidCount,
    volume: output.volume,
    size: normalizedSize,
    status,
    ...(typeof fixedRegion?.symmetricDifferenceVolume === 'number'
      ? { fixedRegionDifferenceMm3: fixedRegion.symmetricDifferenceVolume }
      : {}),
    ...(typeof validation?.fixedRegionToleranceMm3 === 'number'
      ? { fixedRegionToleranceMm3: validation.fixedRegionToleranceMm3 }
      : {}),
    ...(typeof bop?.errorCount === 'number' ? { bopErrorCount: bop.errorCount } : {}),
    ...(typeof bop?.parserComplete === 'boolean' ? { bopParserComplete: bop.parserComplete } : {}),
    ...(typeof validation?.warning === 'string' ? { warning: validation.warning } : {}),
    summary: `STEP 已生成 · ${axis.toUpperCase()} ${direction === 'positive' ? '+' : '-'}${result.distanceMm} mm · ${normalizedSize.x.toFixed(2)} × ${normalizedSize.y.toFixed(2)} × ${normalizedSize.z.toFixed(2)} mm`,
  }
}

function CadModificationResultDetails({
  result,
}: {
  result: CadModificationResultView
}): React.ReactElement {
  return (
    <div className="cad-modification-result">
      <strong>
        {result.status === 'passed' ? '基础几何核验通过' : '基础几何通过，带源模型基线警告'}
      </strong>
      <dl>
        <div>
          <dt>输出</dt>
          <dd>{result.outputPath}</dd>
        </div>
        <div>
          <dt>修改</dt>
          <dd>
            {result.axis.toUpperCase()} 轴{result.direction === 'positive' ? '正向' : '负向'}增加{' '}
            {result.distanceMm} mm
          </dd>
        </div>
        <div>
          <dt>尺寸</dt>
          <dd>
            {result.size.x.toFixed(2)} × {result.size.y.toFixed(2)} × {result.size.z.toFixed(2)} mm
          </dd>
        </div>
        <div>
          <dt>实体 / 体积</dt>
          <dd>
            {result.solidCount} / {result.volume.toFixed(2)} mm³
          </dd>
        </div>
        {result.fixedRegionDifferenceMm3 !== undefined &&
        result.fixedRegionToleranceMm3 !== undefined ? (
          <div>
            <dt>固定区域几何差</dt>
            <dd>
              {result.fixedRegionDifferenceMm3.toExponential(3)} / 门限{' '}
              {result.fixedRegionToleranceMm3.toExponential(3)} mm³
            </dd>
          </div>
        ) : null}
        {result.bopErrorCount !== undefined ? (
          <div>
            <dt>BOP 检查</dt>
            <dd>
              {result.bopParserComplete ? '完整解析' : '解析失败'} / {result.bopErrorCount} 条
            </dd>
          </div>
        ) : null}
      </dl>
      {result.warning ? <p>{result.warning}</p> : null}
      <small>该结果不代表结构可制造，打样前仍需专业 CAD 复核。</small>
    </div>
  )
}

function formatToolInput(input: Record<string, unknown>): string {
  try {
    return JSON.stringify(input, null, 2)
  } catch {
    return String(input)
  }
}

function previewText(value: string, maxLength: number): string {
  const normalized = value.replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized
}

function productToolLabel(name: string): string {
  const normalized = name
    .replace(/^mcp__cclink_studio__/, '')
    .replace(/^mcp__[^_]+__/, '')
    .replace(/^cclink_studio__/, '')

  const labels: Record<string, string> = {
    browser_navigate: '浏览器导航',
    browser_get_tab_info: '读取标签页信息',
    browser_click: '点击页面',
    browser_fill: '填写表单',
    browser_screenshot: '截取页面',
    browser_extract: '提取页面信息',
    browser_scroll: '滚动页面',
    browser_wait: '等待页面',
    fs_read_file: '读取文件',
    fs_write_file: '写入文件',
    terminal_run: '运行命令',
    web_search: '联网搜索',
    web_fetch: '读取网页',
    food_purchase_list: '查看采购记录',
    food_purchase_add: '添加采购记录',
    food_purchase_update: '修改采购记录',
  }

  return labels[normalized] ?? normalized.replace(/_/g, ' ')
}
