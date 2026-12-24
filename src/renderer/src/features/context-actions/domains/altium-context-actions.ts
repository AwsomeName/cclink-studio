import type { AgentMountedResource } from '../../../types'
import type { Command } from '../../../stores/command-store'
import { useAgentStore } from '../../../stores/agent-store'
import { useUIStore } from '../../../stores/ui-store'
import { useToastStore } from '../../../components/common/Toast'
import { copyTextToClipboard } from '../../../utils/clipboard'
import { focusAgentComposer } from '../../markdown/markdown-navigation'
import { editPastedTextBody } from '../../agent-conversations/pasted-text'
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

function mountDrawing(target: AltiumTarget, conversationId: string | null): void {
  const resource: AgentMountedResource = {
    // Same id as the file tree's "发送到当前会话", so the drawing is mounted once.
    id: `file:${target.filePath}`,
    kind: 'file',
    label: target.fileName,
    detail: target.filePath,
    ref: { type: 'file', path: target.filePath },
  }
  useAgentStore.getState().addMountedResource(resource, conversationId ?? undefined)
}

export function createAltiumContextCommands(): Command[] {
  return [
    {
      id: 'altium.sendComponentToConversation',
      label: '发送器件到当前会话',
      contextOnly: true,
      category: '电路',
      visible: (context) => Boolean(altiumTarget(context)?.component),
      contextLabel: (context) => {
        const component = altiumTarget(context)?.component
        return component ? `发送 ${component.designator} 到当前会话` : '发送器件到当前会话'
      },
      action: (context) => {
        const target = altiumTarget(context)
        const component = target?.component
        if (!target || !component) throw new Error('器件已失效，请重新点选')
        const store = useAgentStore.getState()
        const conversationId = store.activeConversationId
        mountDrawing(target, conversationId)
        const current =
          (conversationId ? store.conversations[conversationId]?.input : undefined) ?? ''
        const line = describeAltiumComponent(target, component)
        store.setInput(
          editPastedTextBody(current, (body) => `${body}${body.trim() ? '\n' : ''}${line}`),
          conversationId ?? undefined,
        )
        useUIStore.getState().setAgentPanelMode('right', 'user')
        useToastStore
          .getState()
          .show(`${component.designator} 已放进输入框，图纸已挂到资源栏，尚未发送`, 'success')
        requestAnimationFrame(focusAgentComposer)
      },
    },
    {
      id: 'altium.sendDrawingToConversation',
      label: '发送图纸到当前会话',
      contextOnly: true,
      category: '电路',
      visible: (context) => Boolean(altiumTarget(context)),
      action: (context) => {
        const target = altiumTarget(context)
        if (!target) throw new Error('图纸已关闭')
        mountDrawing(target, useAgentStore.getState().activeConversationId)
        useUIStore.getState().setAgentPanelMode('right', 'user')
        useToastStore.getState().show(`${target.fileName} 已挂到当前会话资源栏`, 'success')
        requestAnimationFrame(focusAgentComposer)
      },
    },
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
    group: '10-agent',
    order: 10,
    commandId: 'altium.sendComponentToConversation',
    icon: '↗',
  },
  {
    id: 'altium.send-drawing',
    targetKinds: ['altium-drawing'],
    group: '10-agent',
    order: 20,
    commandId: 'altium.sendDrawingToConversation',
    icon: '▧',
  },
  {
    id: 'altium.copy-component',
    targetKinds: ['altium-drawing'],
    group: '40-copy',
    order: 10,
    commandId: 'altium.copyComponent',
    icon: '⧉',
  },
]
