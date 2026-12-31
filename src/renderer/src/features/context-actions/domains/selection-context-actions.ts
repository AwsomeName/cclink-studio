import { SEND_SELECTION_COMMAND_ID } from '../editor-context-surface'
import type { CommandContext } from '../context-target'
import type { Command } from '../../../stores/command-store'
import { useToastStore } from '../../../components/common/Toast'
import { copyTextToClipboard } from '../../../utils/clipboard'
import type { MenuContribution } from '../menu-contribution-registry'

function selectedText(context?: CommandContext) {
  const target = context?.target
  return target?.kind === 'conversation-selection' || target?.kind === 'page-selection'
    ? target.text
    : ''
}

export function createSelectionContextCommands(): Command[] {
  return [
    {
      id: 'conversation.copySelection',
      label: '复制',
      contextOnly: true,
      category: '会话',
      enabled: (context) => Boolean(selectedText(context).trim()),
      action: async (context) => {
        const text = selectedText(context)
        if (!text.trim()) throw new Error('选区已失效')
        await copyTextToClipboard(text)
        useToastStore.getState().show('已复制选中文本', 'success')
      },
    },
  ]
}

export const selectionMenuContributions: MenuContribution[] = [
  {
    id: 'selection.send',
    targetKinds: ['conversation-selection', 'page-selection'],
    group: '20-edit',
    order: 10,
    hint: '仅本条消息',
    commandId: SEND_SELECTION_COMMAND_ID,
    showShortcut: true,
  },
  {
    id: 'conversation-selection.copy',
    targetKinds: ['conversation-selection', 'page-selection'],
    group: '40-copy',
    order: 10,
    commandId: 'conversation.copySelection',
    icon: '▣',
  },
]
