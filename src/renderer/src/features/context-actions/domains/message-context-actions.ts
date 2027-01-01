import {
  BranchIcon,
  type ConversationBranches,
} from '../../agent-conversations/conversation-branch'
import { visibleBoundMessage } from '../../agent-conversations/bound-tab-context'
import { sanitizedAgentError } from '@shared/agent-error'
import { userCopyText, editMessageBody } from '@shared/message-parts'
import { resolvePanelMessage } from '../message-panel-target'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { AgentMessage } from '../../../types'
import type { Command } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { IconExternalLink } from '../../../components/common/Icons'
import { useToastStore } from '../../../components/common/Toast'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { StaleContextTargetError, type CommandContext } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

function resolveMessage(context?: CommandContext): {
  conversationId: string
  message: AgentMessage
  branches?: ConversationBranches
  quote?: (text: string) => void
} | null {
  const target = context?.target?.kind === 'message' ? context.target : null
  if (!target) return null
  if (target.panelId) {
    const resolved = resolvePanelMessage(target)
    return resolved ? { ...resolved, conversationId: target.conversationId } : null
  }
  const conversation = useAgentStore.getState().conversations[target.conversationId]
  const workspaceKey = conversation?.runtime.workspaceRef
    ? workspaceRefKey(conversation.runtime.workspaceRef)
    : null
  const message = conversation?.messages.find((item) => item.id === target.messageId)
  return conversation && workspaceKey === target.workspaceKey && message
    ? { conversationId: conversation.id, message }
    : null
}

function messageText(resolved: { message: AgentMessage; conversationId: string }): string {
  const message = visibleBoundMessage(resolved.message, resolved.conversationId)
  if (message.rawText.trim())
    return message.role === 'user' ? userCopyText(message.rawText.trim()) : message.rawText.trim()
  return message.content
    .flatMap((block) => {
      if (block.type === 'text')
        return [message.role === 'user' ? userCopyText(block.text) : block.text]
      if (block.type === 'thinking') return [block.thinking]
      if (block.type === 'tool_result') return [block.content]
      return []
    })
    .join('\n\n')
    .trim()
}

function conversationLinkResolver(context?: CommandContext) {
  const target = context?.target
  return target?.kind === 'message' || target?.kind === 'conversation-selection'
    ? target.resolveLinkUrl
    : undefined
}

export function createMessageContextCommands(): Command[] {
  return [
    {
      id: 'conversation.openExternalLink',
      label: '用本机默认浏览器打开',
      risk: 'external-side-effect',
      category: '会话消息',
      contextOnly: true,
      visible: (context) => Boolean(conversationLinkResolver(context)),
      action: async (context) => {
        const url = conversationLinkResolver(context)?.()
        if (!url) throw new StaleContextTargetError('链接已变化，请重新右键打开')
        try {
          if (await window.cclinkStudio.browser.openConversationLink(url))
            useToastStore.getState().show('已交给本机默认浏览器', 'success')
        } catch (error) {
          throw sanitizedAgentError(error)
        }
      },
    },
    {
      id: 'agent.branchConversation',
      label: '从这里新建分支',
      contextOnly: true,
      category: '会话消息',
      enabled: (context) => {
        const item = resolveMessage(context)
        if (!item?.branches || context?.target?.kind !== 'message' || !context.target.branchSurface)
          return false
        const result = item.branches.availability(item.conversationId, item.message.id)
        return result.ok || { enabled: false, reason: result.reason }
      },
      action: async (context) => {
        const item = resolveMessage(context)
        if (!item?.branches || context?.target?.kind !== 'message' || !context.target.branchSurface)
          throw Error('原消息已不可用')
        await item.branches.create(
          item.conversationId,
          item.message.id,
          context.target.branchSurface,
        )
      },
    },
    {
      id: 'agent.copyMessage',
      label: '复制消息',
      contextOnly: true,
      category: '会话消息',
      enabled: (context) =>
        Boolean(resolveMessage(context) && messageText(resolveMessage(context)!)),
      action: async (context) => {
        const resolved = resolveMessage(context)
        if (!resolved) throw new Error('消息已不存在')
        await copyTextToClipboard(messageText(resolved))
        useToastStore.getState().show('消息已复制', 'success')
      },
    },
    {
      id: 'agent.copyMessageMarkdown',
      label: '复制为 Markdown',
      contextOnly: true,
      category: '会话消息',
      enabled: (context) =>
        Boolean(resolveMessage(context) && messageText(resolveMessage(context)!)),
      action: async (context) => {
        const resolved = resolveMessage(context)
        if (!resolved) throw new Error('消息已不存在')
        await copyTextToClipboard(messageText(resolved))
        useToastStore.getState().show('消息 Markdown 已复制', 'success')
      },
    },
    {
      id: 'agent.quoteMessageInComposer',
      label: '引用到输入框',
      enabled: (context) => {
        const resolved = resolveMessage(context)
        return Boolean(
          resolved &&
          messageText(resolved) &&
          (context?.target?.kind !== 'message' || !context.target.panelId || resolved.quote),
        )
      },
      contextOnly: true,
      category: '会话消息',
      action: (context) => {
        const resolved = resolveMessage(context)
        if (!resolved) throw new Error('消息已不存在')
        const store = useAgentStore.getState()
        const text = messageText(resolved)
        const quote = text
          .split('\n')
          .map((line) => `> ${line}`)
          .join('\n')
        if (context?.target?.kind === 'message' && context.target.panelId) {
          if (!resolved.quote) throw new Error('当前会话无法引用消息')
          resolved.quote(quote)
          useToastStore.getState().show('消息已引用到输入框，尚未发送', 'success')
          return
        }
        const current = store.conversations[resolved.conversationId]?.input ?? ''
        store.setInput(
          editMessageBody(current, (body) => `${body}${body.trim() ? '\n\n' : ''}${quote}\n\n`),
          resolved.conversationId,
        )
        store.switchConversation(resolved.conversationId)
        useUIStore.getState().setAgentPanelMode('right', 'user')
        useToastStore.getState().show('消息已引用到输入框，尚未发送', 'success')
        revealAgentChatAndFocus()
      },
    },
  ]
}

export const messageMenuContributions: MenuContribution[] = [
  {
    id: 'message.open-external-link',
    targetKinds: ['message', 'conversation-selection'],
    group: '10-link',
    order: 10,
    commandId: 'conversation.openExternalLink',
    menuIcon: IconExternalLink,
  },
  {
    id: 'message.branch',
    targetKinds: ['message'],
    group: '20-branch',
    order: 10,
    commandId: 'agent.branchConversation',
    rowIcon: BranchIcon,
    when: (context) => context.target?.kind === 'message' && !!context.target.branchSurface,
  },
  {
    id: 'message.copy',
    targetKinds: ['message'],
    group: '40-copy',
    order: 10,
    commandId: 'agent.copyMessage',
  },
  {
    id: 'message.copy-markdown',
    targetKinds: ['message'],
    group: '40-copy',
    order: 20,
    commandId: 'agent.copyMessageMarkdown',
  },
  {
    id: 'message.quote',
    targetKinds: ['message'],
    group: '50-compose',
    order: 10,
    commandId: 'agent.quoteMessageInComposer',
  },
]
