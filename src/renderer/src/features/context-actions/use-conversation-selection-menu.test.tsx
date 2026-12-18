// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { useContextMenuStore } from './context-menu-store'
import { useConversationSelectionMenu } from './use-conversation-selection-menu'

it('keeps a message selection from taking over a CodexHost row or another conversation', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const target = { kind: 'codexhost-thread', workspaceKey: 'remote', sessionId: 's' } as const
  function Fixture() {
    useConversationSelectionMenu()
    return (
      <>
        <div className="conversation-copy-surface">
          <p>选中的消息</p>
        </div>
        <div className="conversation-copy-surface">另一段会话</div>
        <button {...sessionRowActions(target).rowProps}>
          <span>远程会话</span>
        </button>
      </>
    )
  }

  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const selection = window.getSelection()!
  const rightClick = (element: Element) =>
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  try {
    act(() => root.render(<Fixture />))
    const message = host.querySelector('p')!
    selection.selectAllChildren(message)
    expect(rightClick(host.querySelector('span')!)).toBe(false)
    expect(useContextMenuStore.getState().target).toEqual(target)
    expect(rightClick(host.querySelectorAll('.conversation-copy-surface')[1])).toBe(true)
    expect(rightClick(message)).toBe(false)
    expect(useContextMenuStore.getState().target).toEqual({
      kind: 'conversation-selection',
      text: '选中的消息',
    })
  } finally {
    selection.removeAllRanges()
    useContextMenuStore.getState().hide('execute')
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
