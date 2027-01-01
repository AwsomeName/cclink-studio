import { useEffect } from 'react'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useContextMenuStore } from './context-menu-store'
import {
  captureConversationLink,
  readTextSelection,
  resolveConversationSelection,
} from './conversation-selection'

export function useConversationSelectionMenu(): void {
  useEffect(() => {
    const show = (event: MouseEvent, inConversation: boolean): void => {
      const origin = event.target
      if (
        event.defaultPrevented ||
        !(origin instanceof Element) ||
        Boolean(origin.closest('.conversation-copy-surface')) !== inConversation ||
        origin.closest('img, .message-image-card, [data-image-stage]')
      )
        return
      const target = resolveConversationSelection(origin, 'context-menu')
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      useContextMenuStore.getState().show({
        target:
          target.kind === 'conversation-selection'
            ? { ...target, resolveLinkUrl: captureConversationLink(origin) }
            : target,
        x: event.clientX,
        y: event.clientY,
        focusReturn: origin instanceof HTMLElement ? origin : null,
      })
    }
    // The message row has a whole-message menu. Pages only use the unhandled bubble phase.
    const conversationMenu = (event: MouseEvent) => show(event, true)
    const pageMenu = (event: MouseEvent) => show(event, false)
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== 'c')
        return
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable]')
      )
        return
      const target = readTextSelection()
      if (target?.kind !== 'conversation-selection') return
      event.preventDefault()
      void useCommandStore
        .getState()
        .executeCommand('conversation.copySelection', { source: 'shortcut', target })
        .then((result) => {
          if (!result.ok) {
            useToastStore.getState().show(`复制失败: ${result.message ?? '未知错误'}`, 'error')
          }
        })
    }
    document.addEventListener('contextmenu', conversationMenu, true)
    document.addEventListener('contextmenu', pageMenu)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('contextmenu', conversationMenu, true)
      document.removeEventListener('contextmenu', pageMenu)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [])
}
