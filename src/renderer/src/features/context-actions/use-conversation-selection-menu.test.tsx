// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MessageImageCard } from '../../components/common/MessageImageCard'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { useContextMenuStore } from './context-menu-store'
import { useConversationSelectionMenu } from './use-conversation-selection-menu'
import { useRegisterContextActions } from './use-register-context-actions'

it('keeps a message selection from taking over images, a CodexHost row or another conversation', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  const target = { kind: 'codexhost-thread', workspaceKey: 'remote', sessionId: 's' } as const
  function Fixture() {
    useRegisterContextActions()
    useConversationSelectionMenu()
    return (
      <>
        <div className="conversation-copy-surface">
          <p>选中的消息</p>
          <img alt="会话截图" />
          <MessageImageCard src="https://example.com/card.png" title="图片卡片" />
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
    const image = host.querySelector('img')!
    Object.defineProperties(image, {
      naturalWidth: { value: 300 },
      currentSrc: { value: 'https://example.com/screenshot.png' },
    })
    expect(rightClick(image)).toBe(false)
    expect(useContextMenuStore.getState().target).toMatchObject({
      kind: 'rendered-image',
      imageSrc: image.currentSrc,
    })
    const menuId = useContextMenuStore.getState().menuId
    image.addEventListener('contextmenu', (event) => event.preventDefault(), { once: true })
    expect(rightClick(image)).toBe(false)
    expect(useContextMenuStore.getState().menuId).toBe(menuId)
    expect(rightClick(host.querySelector('.message-image-card strong')!)).toBe(false)
    expect(useContextMenuStore.getState().target).toMatchObject({
      kind: 'message-image',
      src: 'https://example.com/card.png',
    })
    // The card focuses itself on right click, clearing the previous text selection.
    selection.selectAllChildren(message)
    expect(rightClick(host.querySelector('button > span')!)).toBe(false)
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
