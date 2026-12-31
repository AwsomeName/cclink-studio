import type { AgentMountedResource } from '../../../types'
import type { Command } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { useToastStore } from '../../../components/common/Toast'
import { insertCurrentReference } from '../../agent-composer/current-reference'
import { localResourceActions, currentConversationReason } from './tab-conversation-actions'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { revealAgentChatAndFocus } from '../../agent-conversations/project-conversations'
import { editMessageBody } from '@shared/message-parts'
import type { CommandContext, ContextTarget } from '../context-target'
import type { MenuContribution } from '../menu-contribution-registry'

type AltiumTarget = Extract<ContextTarget, { kind: 'altium-drawing' }>
type AltiumComponent = NonNullable<AltiumTarget['component']>

function altiumTarget(context?: CommandContext): AltiumTarget | null {
  return context?.target?.kind === 'altium-drawing' ? context.target : null
}

const SIDE_LABEL: Record<AltiumComponent['side'], string> = {
  top: '顶层',
  bottom: '底层',
  unknown: '',
}

/** One line the user can keep typing after, e.g. "LCD.PcbDoc 里的 U3（STM32 · LQFP48 · 顶层）：". */
export function describeAltiumComponent(target: AltiumTarget, component: AltiumComponent): string {
  const facts = [component.comment, component.footprint, SIDE_LABEL[component.side]]
    .map((item) => item?.trim())
    .filter(Boolean)
  return `${target.fileName} 里的 ${component.designator}${facts.length ? `（${facts.join(' · ')}）` : ''}：`
}

function drawingResource(context?: CommandContext): AgentMountedResource {
  const target = altiumTarget(context)
  if (!target) throw Error('图纸已关闭')
  return {
    id: 'file:' + target.filePath,
    kind: 'file',
    label: target.fileName,
    detail: target.filePath,
    ref: { type: 'file', path: target.filePath, workspaceKey: target.workspaceKey },
  }
}
const drawingActions = localResourceActions(
  'altium-drawing',
  '电路',
  'altium',
  'altium.send-drawing',
  'altium.sendDrawingToConversation',
  drawingResource,
)

export function createAltiumContextCommands(): Command[] {
  return [
    {
      id: 'altium.sendComponentToConversation',
      label: '发送器件到会话',
      enabled: () => ({
        enabled: !currentConversationReason(),
        reason: currentConversationReason(),
      }),
      contextOnly: true,
      category: '电路',
      visible: (context) => Boolean(altiumTarget(context)?.component),
      contextLabel: (context) => {
        const component = altiumTarget(context)?.component
        return component ? `发送 ${component.designator} 到会话` : '发送器件到会话'
      },
      action: (context) => {
        const target = altiumTarget(context)
        const component = target?.component
        if (!target || !component) throw new Error('器件已失效，请重新点选')
        const store = useAgentStore.getState()
        const conversationId = store.activeConversationId
        insertCurrentReference(drawingResource(context))
        const current =
          (conversationId
            ? useAgentStore.getState().conversations[conversationId]?.input
            : undefined) ?? ''
        const line = describeAltiumComponent(target, component)
        store.setInput(
          editMessageBody(current, (body) => `${body}${body.trim() ? '\n' : ''}${line}`),
          conversationId ?? undefined,
        )
        useUIStore.getState().setAgentPanelMode('right', 'user')
        revealAgentChatAndFocus()
      },
    },
    ...drawingActions.commands,
    {
      id: 'altium.copyComponent',
      label: '复制器件信息',
      contextOnly: true,
      category: '电路',
      visible: (context) => Boolean(altiumTarget(context)?.component),
      action: async (context) => {
        const target = altiumTarget(context)
        const component = target?.component
        if (!target || !component) throw new Error('器件已失效，请重新点选')
        await copyTextToClipboard(describeAltiumComponent(target, component).replace(/：$/u, ''))
        useToastStore.getState().show(`已复制 ${component.designator}`, 'success')
      },
    },
  ]
}

export const altiumMenuContributions: MenuContribution[] = [
  {
    id: 'altium.send-component',
    targetKinds: ['altium-drawing'],
    group: '10-conversation',
    hint: '仅本条消息',
    order: 1,
    commandId: 'altium.sendComponentToConversation',
    icon: '↗',
  },
  ...drawingActions.contributions,
  {
    id: 'altium.copy-component',
    targetKinds: ['altium-drawing'],
    group: '40-copy',
    order: 1,
    commandId: 'altium.copyComponent',
    icon: '⧉',
  },
]
