// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { ConversationMessageRenderer } from '../../components/common/ConversationMessageRenderer'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { resolveContextMenu } from './resolve-context-menu'
import { useMenuContributionRegistry } from './menu-contribution-registry'
import { MessageImageCard } from '../../components/common/MessageImageCard'
import { sessionRowActions } from '../agent-conversations/local-session-sidebar'
import { useTabStore } from '../../stores/tab-store'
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
        <main data-workbench-content-tab="home">
          <p>首页选区</p>
          <span>自有菜单</span>
        </main>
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
      workspaceKey: null,
      text: '选中的消息',
    })
    useTabStore.setState({
      tabs: [{ id: 'home', type: 'workspace-home', title: '项目首页', icon: '' }],
      activeTabId: 'home',
    })
    const own = host.querySelector('main span')!
    selection.selectAllChildren(own)
    const before = useContextMenuStore.getState().menuId
    own.addEventListener('contextmenu', (event) => event.preventDefault(), { once: true })
    expect(rightClick(own)).toBe(false)
    expect(useContextMenuStore.getState().menuId).toBe(before)
    const page = host.querySelector('main p')!
    selection.selectAllChildren(page)
    expect(rightClick(page)).toBe(false)
    expect(useContextMenuStore.getState().target).toMatchObject({
      kind: 'page-selection',
      text: '首页选区',
    })
    expect(useContextMenuStore.getState().menuId).toBe(before + 1)
  } finally {
    useTabStore.setState(useTabStore.getInitialState(), true)
    selection.removeAllRanges()
    useContextMenuStore.getState().hide('execute')
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})

it('uses the actual href for both message menus and never infers a URL from plain text', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('React', React)
  const openConversationLink = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  vi.stubGlobal('cclinkStudio', { browser: { openConversationLink } })
  const url = 'https://example.org/family?q=1#group'
  const text = '[**账号管理**](' + url + ') 和普通文字'
  function Fixture() {
    useRegisterContextActions()
    useConversationSelectionMenu()
    return (
      <div className="conversation-copy-surface">
        <ConversationMessageRenderer
          conversationId="c"
          workspaceKey={null}
          message={{
            id: 'm',
            role: 'assistant',
            rawText: text,
            content: [{ type: 'text', text }],
            timestamp: 1,
          }}
        />
      </div>
    )
  }
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const selection = window.getSelection()!
  const menu = (element: Element) => {
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const target = useContextMenuStore.getState().target!
    const context = { source: 'context-menu' as const, target }
    const { items } = resolveContextMenu({
      context,
      commands: useCommandStore.getState().commands,
      contributions: useMenuContributionRegistry.getState().contributions,
    })
    return { context, items }
  }
  const command = 'conversation.openExternalLink'
  const tabs = useTabStore.getState().tabs
  const toast = vi.spyOn(useToastStore.getState(), 'show').mockImplementation(() => {})
  try {
    act(() => root.render(<Fixture />))
    const label = host.querySelector('a strong')!
    for (const kind of ['message', 'conversation-selection']) {
      if (kind === 'conversation-selection') selection.selectAllChildren(label)
      const { context, items } = menu(label)
      expect(context.target.kind).toBe(kind)
      expect(items[0]).toMatchObject({
        commandId: command,
        label: '用本机默认浏览器打开',
        enabled: true,
      })
      expect(items.some((item) => item.label === (kind === 'message' ? '复制消息' : '复制'))).toBe(
        true,
      )
      expect(await useCommandStore.getState().executeCommand(command, context)).toEqual({
        ok: true,
      })
      if (kind === 'message') expect(toast).not.toHaveBeenCalled()
    }
    expect(openConversationLink.mock.calls).toEqual([[url], [url]])
    const reason = '此网址可能包含登录凭证，不能交给系统浏览器'
    openConversationLink.mockRejectedValueOnce(
      Error("Error invoking remote method 'browser:openConversationLink': Error: " + reason),
    )
    const execute = useCommandStore.getState().executeCommand
    expect(await execute(command, menu(label).context)).toMatchObject({
      ok: false,
      message: reason,
    })
    openConversationLink.mockClear()

    // A streaming reply can replace the href, or the conversation can disappear
    // between opening the menu and running the command.
    const selected = menu(label)
    const anchor = host.querySelector('a')!
    anchor.href = 'https://example.org/other'
    expect(await execute(command, selected.context)).toMatchObject({
      ok: false,
      reason: 'stale-target',
    })
    selection.removeAllRanges()
    const hidden = menu(label)
    host.hidden = true
    expect(await execute(command, hidden.context)).toMatchObject({
      ok: false,
      reason: 'stale-target',
    })
    host.hidden = false
    const direct = menu(label)
    anchor.remove()
    expect(await execute(command, direct.context)).toMatchObject({
      ok: false,
      reason: 'stale-target',
    })
    expect(openConversationLink).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledExactlyOnceWith('已交给本机默认浏览器', 'success')
    expect(useTabStore.getState().tabs).toBe(tabs)
    selection.removeAllRanges()
    expect(menu(host.querySelector('p')!).items.map((i) => i.commandId)).not.toContain(command)
  } finally {
    selection.removeAllRanges()
    toast.mockRestore()
    useContextMenuStore.getState().hide('execute')
    act(() => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
