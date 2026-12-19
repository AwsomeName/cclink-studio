// @vitest-environment jsdom
import * as React from 'react'
import { createRoot } from 'react-dom/client'
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import {
  composerPresentation,
  ProjectConversation,
  type ProjectSession,
} from './project-conversation'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import { createMessageContextCommands } from '../../features/context-actions/domains/message-context-actions'
import { useAgentStore } from '../../stores/agent-store'
import {
  focusAgentComposer,
  focusConversationComposer,
} from '../../features/markdown/markdown-navigation'

function session(): ProjectSession {
  return {
    title: '同一任务',
    context: { activeWorkspaceRef: { kind: 'global' }, scope: { kind: 'all' } },
    runtime: 'remote',
    variant: 'side',
    timelineKey: 'device/project/session',
    status: { tone: 'ready', label: '就绪', detail: '' },
    diagnostics: { state: 'enabled', label: '诊断', onInvoke: vi.fn() },
    permissions: [],
    notices: [],
    timeline: [
      {
        kind: 'message',
        detached: true,
        id: 'm',
        workspaceKey: 'w',
        conversationId: 's',
        message: {
          id: 'm',
          role: 'user',
          content: [{ type: 'text', text: '第一条' }],
          rawText: '第一条',
          timestamp: 1,
        },
      },
    ],
    input: {
      textareaRef: React.createRef(),
      available: true,
      running: true,
      value: '第二条',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
      stopCapability: { state: 'enabled' },
      toolbar: { runtime: { label: 'Codex' }, onAddImages: vi.fn() },
    },
  }
}
describe('project conversation interaction policy', () => {
  it('gives reply priority and never dispatches a queued draft through an unsupported shortcut', () => {
    const { input } = session()
    const decide = () => composerPresentation(input, 'side', '⌘Enter')
    expect(decide()).toMatchObject({ submitLabel: '加入队列', canSubmit: true })
    expect(decide().placeholder).not.toContain('改变方向')
    input.running = false
    input.queue = {
      items: [],
      pauseReason: '编辑中',
      onPause: vi.fn(),
      onResume: vi.fn(),
      onEdit: vi.fn(),
      onRemove: vi.fn(),
    }
    expect(decide().submitLabel).toBe('加入队列')
    input.reply = 'pending'
    expect(decide().submitLabel).toBe('直接回复')
    input.reply = 'submitting'
    expect(decide().canSubmit).toBe(false)
    input.reply = undefined
    input.stopping = true
    expect(decide()).toMatchObject({ canSubmit: false, stopLabel: '正在停止' })
  })
  it('blocks partial sends during image preparation or after a capability is withdrawn', () => {
    const { input } = session()
    input.enhancements = {
      images: {
        items: [],
        onRemove: vi.fn(),
        preparation: { busy: false, blocked: true, error: '导入失败', cancel: vi.fn() },
      },
    }
    expect(composerPresentation(input, 'center', null).canSubmit).toBe(false)
    input.value = ''
    input.hasContent = true
    input.enhancements = undefined
    expect(composerPresentation(input, 'center', null).canSubmit).toBe(true)
    input.available = false
    expect(composerPresentation(input, 'center', null).canSubmit).toBe(false)
  })
})
describe('mounted project conversation', () => {
  let host: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  beforeEach(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    vi.stubGlobal('requestAnimationFrame', () => 0)
    Object.defineProperty(window, 'cclinkStudio', {
      configurable: true,
      value: { window: { focusRenderer: async () => {} } },
    })
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    useContextMenuStore.getState().hide()
    await React.act(async () => root.unmount())
    host.remove()
    Reflect.deleteProperty(window, 'cclinkStudio')
    vi.unstubAllGlobals()
  })
  it.each(['local', 'remote'] as const)(
    'uses identical IME, history, input, drop and queue behavior for %s',
    async (runtime) => {
      const data = session()
      data.runtime = runtime
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      const input = host.querySelector('textarea')!
      const key = (key: string, init: KeyboardEventInit = {}) =>
        input.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init }),
        )
      key('Enter', { isComposing: true })
      key('Enter', { shiftKey: true })
      key('Enter', { metaKey: true })
      expect(data.input.onSubmit).not.toHaveBeenCalled()
      key('Enter')
      expect(data.input.onSubmit).toHaveBeenCalledTimes(1)
      input.setSelectionRange(0, 0)
      key('ArrowUp')
      expect(data.input.onChange).toHaveBeenCalledWith('第一条')
      const file = new File(['abc'], 'file.png', { type: 'image/png' })
      for (const type of ['paste', 'drop']) {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, type === 'paste' ? 'clipboardData' : 'dataTransfer', {
          value: { files: [file] },
        })
        input.dispatchEvent(event)
        expect(event.defaultPrevented).toBe(true)
      }
      expect(data.input.toolbar.onAddImages).toHaveBeenCalledTimes(2)
      expect(data.input.toolbar.onAddImages).toHaveBeenCalledWith([file])
      await React.act(async () =>
        host.querySelector<HTMLButtonElement>('[data-agent-action=addContext]')!.click(),
      )
      expect(document.body.textContent).toContain('当前会话不支持挂资源')
      expect(document.body.textContent).toContain('当前会话不支持挂技能')
    },
  )
  it('does not overwrite an edited history entry or focus another session on the next frame', async () => {
    const data = session()
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    await render()
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
      frames.push(callback),
    )
    const input = host.querySelector('textarea')!
    const key = (key: string) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key }))
    input.setSelectionRange(0, 0)
    key('ArrowUp')
    data.input.value = '第一条'
    await render()
    data.input.value = '第一条，补充内容'
    await render()
    key('ArrowDown')
    data.timelineKey = 'another-session'
    await render()
    for (const frame of frames.splice(0)) frame(0)
    expect(document.activeElement).not.toBe(host.querySelector('textarea'))
    expect(data.input.onChange).toHaveBeenCalledTimes(1)
  })
  it('restores the draft even if a new assistant message arrives while browsing', async () => {
    const data = session()
    const render = () => React.act(async () => root.render(<ProjectConversation session={data} />))
    await render()
    const input = host.querySelector('textarea')!
    input.setSelectionRange(0, 0)
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowUp' }))
    data.input.value = '第一条'
    data.timeline = [
      ...data.timeline,
      {
        kind: 'message',
        id: 'new',
        conversationId: 's',
        workspaceKey: 'w',
        detached: true,
        message: {
          id: 'new',
          role: 'assistant',
          timestamp: 2,
          content: [{ type: 'text', text: '回答' }],
          rawText: '回答',
        },
      },
    ]
    await render()
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown' }))
    expect(data.input.onChange).toHaveBeenLastCalledWith('第二条')
  })
  it.each(['center', 'side'] as const)(
    'opens the same editor from title and note in %s',
    async (variant) => {
      const data = session()
      data.variant = variant
      const save = vi.fn()
      data.editTitle = { id: 's', annotation: '标注', save }
      await React.act(async () => root.render(<ProjectConversation session={data} />))
      for (const selector of ['.agent-chat-note', '.conversation-edit-title']) {
        await React.act(async () => host.querySelector<HTMLButtonElement>(selector)!.click())
        expect(host.querySelectorAll('.conversation-inline-form')).toHaveLength(1)
        await React.act(async () =>
          host
            .querySelector<HTMLFormElement>('.conversation-inline-form')!
            .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
        )
        expect(save).toHaveBeenLastCalledWith(data.title, '标注')
      }
      expect(save).toHaveBeenCalledTimes(2)
    },
  )
  it('focuses exactly one matching composer when the same session also has a tab', async () => {
    const side = session()
    const tab = session()
    tab.variant = 'center'
    const bind = (conversationId: string) => ({
      target: { kind: 'thread' as const, conversationId, workspaceKey: 'w' },
      unavailable: () => null,
      onError: vi.fn(),
      steerSupported: true,
    })
    side.input.followUp = bind('s')
    tab.input.followUp = bind('s')
    const render = () =>
      React.act(async () =>
        root.render(
          <>
            <ProjectConversation session={tab} />
            <ProjectConversation session={side} />
          </>,
        ),
      )
    await render()
    const onFocus = vi.fn()
    host.addEventListener('focusin', onFocus)
    focusConversationComposer('s')
    expect(document.activeElement).toBe(side.input.textareaRef.current)
    expect(onFocus).toHaveBeenCalledTimes(1)
    side.input.followUp = bind('another')
    await render()
    focusConversationComposer('s')
    expect(document.activeElement).toBe(tab.input.textareaRef.current)
    focusAgentComposer()
    expect(document.activeElement).toBe(side.input.textareaRef.current)
    expect(onFocus).toHaveBeenCalledTimes(3)
  })
  it('quotes only into the originating draft and rejects a stale menu after a session switch', async () => {
    const data = session()
    const local = useAgentStore.getState().input
    await React.act(async () => root.render(<ProjectConversation session={data} />))
    const quote = createMessageContextCommands().find(
      (c) => c.id === 'agent.quoteMessageInComposer',
    )!
    const message = host.querySelector('.agent-message')!
    message.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    const target = useContextMenuStore.getState().target!
    expect(target.kind).toBe('message')
    const ctx = { source: 'context-menu' as const, target }
    await React.act(async () => {
      quote.action(ctx)
    })
    expect(data.input.onChange).toHaveBeenCalledWith('第二条\n\n> 第一条\n\n')
    expect(useAgentStore.getState().input).toBe(local)
    const next = session()
    next.timelineKey = 'other'
    await React.act(async () => root.render(<ProjectConversation session={next} />))
    expect(quote.enabled?.(ctx)).toBe(false)
    expect(() => quote.action(ctx)).toThrow()
    expect(next.input.onChange).not.toHaveBeenCalled()
  })
})
