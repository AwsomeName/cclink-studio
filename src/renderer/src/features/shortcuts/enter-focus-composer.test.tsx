// @vitest-environment jsdom
import { useAppPageStore } from '../../stores/app-page-store'
import { useAgentStore } from '../../stores/agent-store'
import { parseMessageParts } from '@shared/message-parts'
import { createConversationRuntimeForWorkspace } from '../agent-conversations/view-model'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { createEditorContextCommands } from '../context-actions/domains/editor-context-actions'
import { createTerminalContextCommands } from '../context-actions/domains/terminal-context-actions'
import { registerTerminalContextSurface } from '../context-actions/terminal-context-surface'
import { SEND_SELECTION_COMMAND_ID } from '../context-actions/editor-context-surface'
import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isValidKeyChord } from '@shared/keybindings'
import { createAgentCommands } from '../../bootstrap/commands/agent-commands'
import { createEditorGroupCommands } from '../editor-groups/editor-group-commands'
import { CodexHostSlotMenu } from '../codexhost-workspace/CodexHostSlotMenu'
import {
  ProjectConversation,
  type ProjectSession,
} from '../../components/agent-panel/project-conversation'
import { registerFloatingSurface } from '../../components/common/floating-surface-registry'
import { useCommandStore } from '../../stores/command-store'
import { startShortcutCapture, stopShortcutCapture } from './shortcut-capture'
import { useShortcutRouter } from './use-shortcut-router'

// Xterm measures a canvas on import. Terminals are outside these tests.
vi.mock('@xterm/xterm', () => ({ Terminal: class {} }))

function session(variant: 'side' | 'center' = 'side'): ProjectSession {
  return {
    title: '会话',
    context: { activeWorkspaceRef: { kind: 'global' } },
    runtime: 'remote',
    variant,
    timelineKey: 'device/project/' + variant,
    status: { tone: 'ready', label: '就绪', detail: '' },
    diagnostics: { state: 'enabled', label: '诊断', onInvoke: vi.fn() },
    permissions: [],
    notices: [],
    timeline: [],
    input: {
      textareaRef: React.createRef(),
      available: true,
      running: false,
      value: '未发送的草稿',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
      onStop: vi.fn(),
      stopCapability: { state: 'enabled' },
      toolbar: { runtime: { label: 'Codex' } },
    },
  }
}

function Harness({ children }: { children?: React.ReactNode }) {
  useShortcutRouter()
  return <>{children}</>
}

let host: HTMLDivElement
let root: Root

const render = (children?: React.ReactNode) =>
  React.act(async () => root.render(<Harness>{children}</Harness>))

async function press(
  init: KeyboardEventInit = {},
  target: Element = document.activeElement ?? document.body,
): Promise<KeyboardEvent> {
  const event = new KeyboardEvent('keydown', {
    key: 'Enter',
    code: 'Enter',
    bubbles: true,
    cancelable: true,
    ...init,
  })
  await React.act(async () => {
    target.dispatchEvent(event)
  })
  return event
}

function append(tag: string, attributes: Record<string, string>): HTMLElement {
  const node = document.createElement(tag)
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value)
  return document.body.appendChild(node)
}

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
    value: { window: { focusRenderer: async () => {} }, browser: {} },
  })
  useCommandStore.setState({ commands: [], paletteOpen: false })
  useCommandStore.getState().registerCommands(createAgentCommands())
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(async () => {
  stopShortcutCapture()
  await React.act(async () => root.unmount())
  document.body.replaceChildren()
  useCommandStore.setState({ commands: [], paletteOpen: false })
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('macOS runtime shortcuts', () => {
  const digit = (n: number) => ({ key: String(n), code: 'Digit' + n, metaKey: true })
  beforeEach(() => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    useCommandStore
      .getState()
      .registerCommands([...createAgentCommands(), ...createEditorGroupCommands()])
  })

  it('uses the focused input and current menu order, preserving drafts and split shortcuts elsewhere', async () => {
    const pick = vi.fn()
    const focusLeft = vi.fn()
    const left = useCommandStore
      .getState()
      .commands.find((c) => c.id === 'workbench.focusLeftGroup')!
    useCommandStore.getState().registerCommand({ ...left, enabled: () => true, action: focusLeft })
    const side = session()
    const tab = session('center')
    let order = ['a', 'b', 'c', 'd', 'e']
    tab.input.toolbar.runtime.renderMenu = (close) =>
      order.map((id) => (
        <button
          key={id}
          data-runtime-option={id}
          disabled={id === 'b'}
          aria-current={id === 'c'}
          onClick={() => {
            pick(id)
            close()
          }}
        >
          {id}
        </button>
      ))
    await render(
      <>
        <ProjectConversation session={side} />
        <ProjectConversation session={tab} />
      </>,
    )
    const input = tab.input.textareaRef.current!
    input.focus()
    expect((await press(digit(1))).defaultPrevented).toBe(true)
    expect(pick).toHaveBeenCalledWith('a')
    order = ['d', 'b', 'c', 'a', 'e']
    await press(digit(1))
    await press(digit(4))
    await press(digit(3))
    expect(document.querySelector('.agent-runtime-menu')).toBeNull()
    expect((await press(digit(5))).defaultPrevented).toBe(false)
    await press({ ...digit(1), repeat: true })
    await press({ ...digit(1), isComposing: true })
    expect(document.activeElement).toBe(input.element)
    expect(focusLeft).not.toHaveBeenCalled()
    host.querySelector<HTMLButtonElement>('[data-agent-action="runtime"]')!.focus()
    await press(digit(1))
    expect(focusLeft).toHaveBeenCalledOnce()
    input.focus()
    await press(digit(2))
    expect(document.querySelector('[data-runtime-option="b"]:disabled')).toBeTruthy()
    await press(digit(1))
    expect(pick.mock.calls).toEqual([['a'], ['d'], ['a']])
    expect(input.value).toBe('未发送的草稿')
    expect(tab.input.onSubmit).not.toHaveBeenCalled()
  })

  it('does not fall through to split focus when only the editor reports IME composition', async () => {
    const data = session()
    const focusGroup = vi.fn()
    for (const group of createEditorGroupCommands().filter((c) =>
      c.id.startsWith('workbench.focus'),
    )) {
      useCommandStore
        .getState()
        .registerCommand({ ...group, enabled: () => true, action: focusGroup })
    }
    await render(<ProjectConversation session={data} />)
    const editor = data.input.textareaRef.current!
    editor.focus()
    await React.act(async () => {
      editor.element.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    })
    expect(editor.isComposing).toBe(true)
    for (const n of [1, 2, 3, 4]) expect((await press(digit(n))).defaultPrevented).toBe(false)
    expect(focusGroup).not.toHaveBeenCalled()
    expect(document.querySelector('.agent-runtime-menu')).toBeNull()
    await React.act(async () => {
      editor.element.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    })
    expect((await press(digit(1))).defaultPrevented).toBe(true)
    expect(document.querySelector('.agent-runtime-menu')).not.toBeNull()
    expect(focusGroup).not.toHaveBeenCalled()
  })

  it('allows re-confirmation of the current unverified CodexHost slot without granting it', async () => {
    const data = session()
    const selected = { id: 'extra', name: 'Extra', ready: true, verified: false }
    const onSelect = vi.fn()
    data.input.toolbar.runtime.renderMenu = (close) => (
      <CodexHostSlotMenu
        machineId="mac"
        mode="new"
        machineName="Mac"
        connected
        linkText="已连接"
        options={[selected]}
        probe="done"
        selected={selected}
        hostSupportsHandoff
        canSwitch={false}
        running={false}
        fallback={false}
        needsAcknowledgement={(option) => !option.verified}
        propose={vi.fn()}
        onSelect={onSelect}
        onHandoff={vi.fn()}
        onCancelReservation={vi.fn()}
        onRefresh={vi.fn()}
        onOpenSettings={vi.fn()}
        close={close}
      />
    )
    await render(<ProjectConversation session={data} />)
    data.input.textareaRef.current!.focus()
    await press(digit(4))
    expect(document.querySelector('.agent-runtime-menu')?.textContent).toContain('使用未验证算力位')
    expect(onSelect).not.toHaveBeenCalled()
    const confirm = Array.from(
      document.querySelectorAll<HTMLButtonElement>('.agent-runtime-menu button'),
    ).find((button) => button.textContent?.includes('继续使用'))
    await React.act(async () => confirm!.click())
    expect(onSelect).toHaveBeenCalledWith(selected, true)
  })

  it.each([2, 4])(
    'uses the actual handoff or authorization page for Cmd+%i without switching directly',
    async (n) => {
      const data = session()
      const id = 'agent-default'
      const handoff = vi.fn()
      Object.assign(window.cclinkStudio, {
        agent: { handoff },
        runtimeComponents: { openCode: async () => ({}) },
        computeSlots: { refresh: () => new Promise(() => {}) },
      })
      const initial = useAgentStore.getState()
      try {
        useAgentStore.getState().beginRun(id)
        data.input.toolbar.runtime.management = {
          settings: useSettingsStore.getState().settings,
          conversationId: id,
          runtimeBinding: { kind: 'codex' },
          canChangeRuntime: false,
          onRuntimeChange: vi.fn(),
          onOpenSettings: vi.fn(),
        }
        await render(<ProjectConversation session={data} />)
        data.input.textareaRef.current!.focus()
        await press(digit(n))
        const menu = document.querySelector('.agent-runtime-menu')
        expect(menu?.textContent).toContain(n === 2 ? '本轮结束后换' : 'Studio Key 授权')
        expect(handoff).not.toHaveBeenCalled()
        expect(useAgentStore.getState().conversations[id].handoff?.pending).toBeUndefined()
      } finally {
        await render()
        useAgentStore.setState(initial, true)
      }
    },
  )
})

describe('macOS Cmd+A in plain text fields', () => {
  const selectAll = { key: 'a', code: 'KeyA', metaKey: true }

  it.each(['textarea', 'input'])('selects the whole %s', async (tag) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await render()
    const field = append(tag, {}) as HTMLTextAreaElement | HTMLInputElement
    field.value = 'const a = 1'
    field.focus()
    field.setSelectionRange(2, 2)
    expect((await press(selectAll)).defaultPrevented).toBe(true)
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, field.value.length])
  })

  it('leaves the terminal helper textarea to xterm', async () => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    await render()
    const field = document.createElement('textarea')
    append('div', { class: 'xterm' }).append(field)
    field.focus()
    expect((await press(selectAll)).defaultPrevented).toBe(false)
  })
})

describe('plain Enter on a blank workbench', () => {
  it.each(['Enter', 'NumpadEnter'])('focuses the composer without sending on %s', async (code) => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    expect(document.activeElement).toBe(document.body)

    const first = await press({ code })
    expect(first.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
    expect(data.input.onSubmit).not.toHaveBeenCalled()
    expect(data.input.onChange).not.toHaveBeenCalled()
  })

  it('also accepts the document element as the blank target', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    await press({}, document.documentElement)
    expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
  })

  it('swallows the rest of a long press, then lets a new Enter send as before', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    await press()
    const reachedInput = vi.fn()
    data.input.textareaRef.current!.element.addEventListener('keydown', reachedInput)

    for (let i = 0; i < 3; i++) expect((await press({ repeat: true })).defaultPrevented).toBe(true)
    // Adding a modifier mid-press must not turn the repeats into new lines.
    await press({ key: 'Shift', code: 'ShiftLeft', shiftKey: true })
    reachedInput.mockClear()
    expect((await press({ repeat: true, shiftKey: true })).defaultPrevented).toBe(true)
    expect(reachedInput).not.toHaveBeenCalled()
    expect(data.input.onSubmit).not.toHaveBeenCalled()

    await press()
    expect(reachedInput).toHaveBeenCalledOnce()
    expect(data.input.onSubmit).toHaveBeenCalledOnce()
  })

  it('keeps swallowing a long press when the bindings change mid-press', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    await press()
    const reachedInput = vi.fn()
    data.input.textareaRef.current!.element.addEventListener('keydown', reachedInput)
    // New command objects rebuild the bindings and re-attach the router listeners.
    await React.act(async () => useCommandStore.getState().registerCommands(createAgentCommands()))

    for (const shiftKey of [false, true])
      expect((await press({ repeat: true, shiftKey })).defaultPrevented).toBe(true)
    expect(reachedInput).not.toHaveBeenCalled()
    expect(data.input.onSubmit).not.toHaveBeenCalled()

    await press()
    expect(reachedInput).toHaveBeenCalledOnce()
    expect(data.input.onSubmit).toHaveBeenCalledOnce()
  })

  it('ignores a repeat whose press started elsewhere', async () => {
    await render(<ProjectConversation session={session()} />)
    expect((await press({ repeat: true })).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it.each(['keyup', 'blur'])('ends the long-press guard on %s', async (end) => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    await press()
    expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
    if (end === 'keyup')
      data.input.textareaRef.current!.element.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }),
      )
    else window.dispatchEvent(new Event('blur'))

    // A repeat from a press that started outside the router belongs to the new control.
    const search = append('input', { type: 'search' })
    search.focus()
    expect((await press({ repeat: true })).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(search)
  })

  it('leaves Shift+Enter in a focused composer alone', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    data.input.textareaRef.current!.element.focus()
    expect((await press({ shiftKey: true })).defaultPrevented).toBe(true)
    expect(data.input.onChange).toHaveBeenCalledWith('\n' + data.input.value)
    expect(data.input.onSubmit).not.toHaveBeenCalled()
  })

  it.each([
    ['Shift', { shiftKey: true }],
    ['Control', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
    ['composition', { isComposing: true }],
    ['IME key code', { keyCode: 229 }],
  ])('does not act on Enter with %s', async (_name, init) => {
    await render(<ProjectConversation session={session()} />)
    expect((await press(init)).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it.each([
    ['input', {}],
    ['textarea', {}],
    ['button', {}],
    ['div', { contenteditable: 'true', tabindex: '0' }],
    ['div', { tabindex: '-1' }],
  ] as const)('does not take Enter from a focused %s %o', async (tag, attributes) => {
    await render(<ProjectConversation session={session()} />)
    const control = append(tag, attributes)
    control.focus()
    expect(document.activeElement).toBe(control)
    expect((await press()).defaultPrevented).toBe(false)
    // The target and the active element must both be blank.
    expect((await press({}, document.body)).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(control)
  })

  it.each([
    ['dialog', { open: '' }],
    ['div', { role: 'dialog' }],
    ['div', { role: 'alertdialog' }],
    ['div', { role: 'menu' }],
  ] as const)('does not act behind an open %s %o', async (tag, attributes) => {
    await render(<ProjectConversation session={session()} />)
    append(tag, attributes)
    expect((await press()).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it('does not act behind an open native popover, but ignores a closed one', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    // jsdom has no popover layout, so state the display the browser would apply.
    const popover = append('div', { popover: 'auto', style: 'display: block' })
    expect((await press()).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(document.body)

    popover.style.display = 'none'
    expect((await press()).defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
  })

  it('ignores dialogs kept mounted inside a hidden panel', async () => {
    const data = session()
    await render(<ProjectConversation session={data} />)
    const panel = append('div', { hidden: '' })
    panel.append(append('div', { role: 'dialog', 'aria-modal': 'true' }))
    await press()
    expect(document.activeElement).toBe(data.input.textareaRef.current?.element)
  })

  it('does not act behind a floating surface or the command palette', async () => {
    await render(<ProjectConversation session={session()} />)
    const release = registerFloatingSurface()
    expect((await press()).defaultPrevented).toBe(false)
    release()
    useCommandStore.setState({ paletteOpen: true })
    expect((await press()).defaultPrevented).toBe(false)
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves Enter to shortcut recording and keeps it unbindable', async () => {
    await render(<ProjectConversation session={session()} />)
    startShortcutCapture('recording', vi.fn())
    await press()
    expect(document.activeElement).toBe(document.body)
    expect(isValidKeyChord({ code: 'Enter', modifiers: [] })).toBe(false)
    expect(
      createAgentCommands().find((command) => command.id === 'agent.focusComposer')?.shortcutPolicy,
    ).toBeUndefined()
  })

  it('does not consume Enter without a usable, visible composer', async () => {
    await render()
    expect((await press()).defaultPrevented).toBe(false)

    const disabled = session()
    disabled.input.disabled = true
    await render(<ProjectConversation session={disabled} />)
    expect((await press()).defaultPrevented).toBe(false)

    for (const props of [
      { hidden: true },
      { style: { display: 'none' } },
      { style: { visibility: 'hidden' as const } },
    ]) {
      await render(
        <div {...props}>
          <ProjectConversation session={session()} />
        </div>,
      )
      expect((await press()).defaultPrevented).toBe(false)
      expect(document.activeElement).toBe(document.body)
    }
  })

  it('prefers the side panel and falls back to the tab when the side is hidden', async () => {
    const side = session()
    const tab = session('center')
    const view = (display?: string) => (
      <>
        <ProjectConversation session={tab} />
        <div style={{ display }}>
          <ProjectConversation session={side} />
        </div>
      </>
    )
    await render(view())
    await press()
    expect(document.activeElement).toBe(side.input.textareaRef.current?.element)

    side.input.textareaRef.current!.element.blur()
    await render(view('none'))
    await press()
    expect(document.activeElement).toBe(tab.input.textareaRef.current?.element)
  })
})

it.each(['default', 'disabled', 'custom'] as const)(
  'honors %s Terminal selection bindings on actual keydown',
  async (mode) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const settings = useSettingsStore.getState().settings
    const tabs = useTabStore.getState()
    const legacy = 'terminal.sendSelectionToAgent'
    const dispatch = vi.fn()
    const commands = [...createEditorContextCommands(), ...createTerminalContextCommands()]
    useCommandStore
      .getState()
      .registerCommands(
        commands
          .filter((c) => [legacy, SEND_SELECTION_COMMAND_ID].includes(c.id))
          .map((c) => ({ ...c, action: dispatch })),
      )
    useSettingsStore.setState({
      settings: {
        ...settings,
        keybindingOverrides:
          mode === 'default'
            ? []
            : [
                {
                  commandId: legacy,
                  bindings: mode === 'disabled' ? [] : [{ code: 'KeyJ', modifiers: ['primary'] }],
                },
              ],
      },
    })
    const tab = {
      id: 'term',
      type: 'terminal',
      terminal: {
        sessionId: 'pty',
        runtime: { workspaceRef: useWorkspaceStore.getState().activeWorkspaceRef },
      },
    } as Tab
    useTabStore.setState({ tabs: [tab], activeTabId: tab.id })
    let selection = '选区'
    const remove = registerTerminalContextSurface('pty', {
      getSelectionText: () => selection,
      copy: vi.fn(),
      paste: vi.fn(),
      clear: vi.fn(),
      openFind: vi.fn(),
      closeFind: vi.fn(),
    })
    try {
      await render()
      const field = append('div', { 'data-terminal-session-id': 'pty' }).appendChild(
        document.createElement('textarea'),
      )
      field.focus()
      const key = async (k: string) =>
        (await press({ key: k, code: 'Key' + k.toUpperCase(), metaKey: true }, field))
          .defaultPrevented
      expect(await key('l')).toBe(mode === 'default')
      expect(await key('j')).toBe(mode === 'custom')
      expect(dispatch).toHaveBeenCalledTimes(mode === 'disabled' ? 0 : 1)
      selection = ''
      expect(await key(mode === 'custom' ? 'j' : 'l')).toBe(false)
    } finally {
      remove()
      await React.act(async () => {
        useSettingsStore.setState({ settings })
        useTabStore.setState(tabs, true)
      })
    }
  },
)

it.each(['settings', 'memory'] as const)(
  'inserts selected reply on %s via actual Command-L',
  async (page) => {
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
    const old = useAppPageStore.getState()
    const ws = useWorkspaceStore.getState().activeWorkspaceRef
    useAppPageStore.setState({ page })
    const id = useAgentStore
      .getState()
      .createConversation({ runtime: createConversationRuntimeForWorkspace(ws) })
    useCommandStore.getState().registerCommands(createEditorContextCommands())
    try {
      await render()
      const surface = append('section', { class: 'conversation-copy-surface' })
      const reply = surface.appendChild(document.createElement('p'))
      reply.className = 'agent-message assistant'
      reply.textContent = '回复选区'
      getSelection()!.selectAllChildren(reply)
      expect((await press({ key: 'l', code: 'KeyL', metaKey: true })).defaultPrevented).toBe(true)
      expect(
        parseMessageParts(useAgentStore.getState().conversations[id].input).refs[0].ref
          .selectedText,
      ).toBe('回复选区')
    } finally {
      getSelection()?.removeAllRanges()
      useAppPageStore.setState(old, true)
    }
  },
)
