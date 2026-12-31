// @vitest-environment jsdom
import { useCapabilities } from '../custom-capability/capability-projection'
import { capabilityDraftKey } from './codexhost-composer-draft'
import { terminalChoiceError } from '../agent-composer/inline-terminal-grants'
import { parseMessageParts } from '@shared/message-parts'
import { ComposerEditor } from '../agent-composer/composer-editor'
import type { ComposerEditorHandle } from '../agent-composer/composer-handle'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentPanelViewModel } from '../../components/agent-panel/agent-panel-view'
import { createEditorContextCommands } from '../context-actions/domains/editor-context-actions'
import { SEND_SELECTION_COMMAND_ID } from '../context-actions/editor-context-surface'
import { createTerminalContextCommands } from '../context-actions/domains/terminal-context-actions'
import {
  registerTerminalContextSurface,
  terminalContextTarget,
} from '../context-actions/terminal-context-surface'
import { createTabConversationCommands } from '../context-actions/domains/tab-conversation-actions'
import { hostTabMounts } from './codexhost-terminal-target'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { CodexHostAgentPanel } from './CodexHostAgentPanel'
import { codexHostDraftKey, useCodexHostSessionStore } from './codexhost-session-store'

let model: AgentPanelViewModel
vi.mock('../../components/agent-panel/agent-panel-view', () => ({
  AgentPanelView: (props: { model: AgentPanelViewModel }) => {
    model = props.model
    const c = model.composer
    return (
      <ComposerEditor
        session={c.session!}
        ref={c.textareaRef!}
        draft={c.draft!}
        placeholder={c.placeholder}
        onChange={c.onDraftChange!}
      />
    )
  },
}))
vi.mock('./codexhost-session-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./codexhost-session-store')>()),
  startCodexHostSessionSync: vi.fn(),
}))

const ref: RemoteWorkspaceRef = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'mac',
  workspaceId: '/w',
  path: '/w',
}
const newKey = codexHostDraftKey(ref, null)
const ok = (value: unknown) => ({ success: true as const, value })
const summary = (id: string) => ({
  id,
  machineId: 'mac',
  workspacePath: '/w',
  harness: 'codex',
  title: id,
  origin: 'studio',
  createdAt: 1,
  updatedAt: 1,
})
const terminalTab = (id: string, workspaceRef: RemoteWorkspaceRef) =>
  ({
    id,
    type: 'terminal',
    title: id,
    icon: '',
    terminal: { sessionId: 'pty-' + id, status: 'running', runtime: { workspaceRef } },
  }) as unknown as Tab

const store = useCodexHostSessionStore.getState
let sessions: string[]
let root: Root
let grants = 0
const access = vi.fn(async (input: { action: string }) =>
  input.action === 'mount' ? 'mount-' + ++grants : '',
)
const api = {
  listSessions: vi.fn(async () =>
    ok({
      machineName: 'Mac',
      chatEnabled: true,
      link: 'online',
      sessions: sessions.map(summary),
      harnesses: [],
    }),
  ),
  readSession: vi.fn(async ({ sessionId }: { sessionId: string }) =>
    ok({
      session: summary(sessionId),
      turns: [{ id: 't', state: 'completed', items: [] }],
      interactions: [],
      epoch: 'e',
    }),
  ),
  createSession: vi.fn(),
  sendMessage: vi.fn(async () => ok({ turnId: 'next' })),
}

const resources = () => model.composer.enhancements!.resourceCandidates!
const mounts = () => model.composer.enhancements!.mountedResources!
const mountsOf = (key: string) =>
  (store().terminalMounts[key] ?? []).map((item) => item.ref.terminalMount)
async function mount(label: string) {
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  const item = resources().items.find((entry) => entry.label.startsWith(label))!
  await act(async () => void (await resources().onPick(item)))
}
async function send(text: string) {
  await act(async () => model.composer.onChange(text))
  await act(async () => void (await model.composer.onSubmit()))
}

beforeEach(async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  grants = 0
  sessions = []
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { codexHostWorkspace: api, terminal: { access } },
  })
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useWorkspaceStore.getState().commitActiveWorkspace(ref)
  useTabStore.setState({
    tabs: [
      terminalTab('build', ref),
      terminalTab('tests', ref),
      terminalTab('elsewhere', { ...ref, workspaceId: '/x', path: '/x' }),
    ],
  })
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(<CodexHostAgentPanel workspaceRef={ref} />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  useCodexHostSessionStore.setState(useCodexHostSessionStore.getInitialState(), true)
  useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true)
  useTabStore.setState(useTabStore.getInitialState(), true)
  Reflect.deleteProperty(window, 'cclinkStudio')
  vi.unstubAllGlobals()
})

it('mounts this project’s terminals only and says when their output is sent', async () => {
  await act(async () =>
    (model.composer.textareaRef as React.RefObject<ComposerEditorHandle>).current.replaceRange(
      0,
      0,
      'look @bui',
    ),
  )
  expect(resources().open).toBe(true)
  expect(resources().items.map((item) => item.label)).toEqual(['build · Mac'])
  await act(async () => void (await resources().onPick(resources().items[0]!)))
  expect(access).not.toHaveBeenCalled()
  expect(mounts().items).toHaveLength(0)
  expect(parseMessageParts(model.composer.draft!).refs[0]?.ref.tabId).toBe('build')
  await mount('build')
  expect(access).toHaveBeenCalledWith(
    expect.objectContaining({
      action: 'mount',
      tabId: 'build',
      sessionId: 'pty-build',
      conversationId: 'pending-remote',
    }),
  )
  expect(model.composer.value).toMatch(/^look /)
  expect(mounts().items[0]!.detail).toContain('每次发送时附带该终端的最新输出')
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  expect(resources().items.map((item) => item.label)).toEqual(['build · Mac', 'tests · Mac'])
  await act(async () => useCodexHostSessionStore.setState({ links: { mac: 'offline' } }))
  expect(resources().open).toBe(false)
})

it('follows the first message into its session and stops sending a removed terminal', async () => {
  await mount('build')
  await mount('tests')
  let create!: () => void
  api.createSession.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        create = () => {
          sessions = ['s']
          resolve(ok({ ...summary('s'), turnId: 't' }))
        }
      }),
  )
  await send('first')
  expect(api.createSession).toHaveBeenCalledWith({
    ref,
    harness: 'codex',
    text: 'first',
    terminalMounts: ['mount-1', 'mount-2'],
  })
  // Removed while the session is being created: it must not come back with the receipt.
  await act(async () => mounts().onRemove(mounts().items[1]!.id))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-2' })
  await act(async () => create())
  expect(mountsOf(newKey)).toEqual([])
  expect(mountsOf('s')).toEqual(['mount-1'])

  await send('second')
  expect(api.sendMessage).toHaveBeenLastCalledWith({
    sessionId: 's',
    text: 'second',
    terminalMounts: ['mount-1'],
  })
  await act(async () => mounts().onRemove(mounts().items[0]!.id))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-1' })
  await act(async () => store().select(ref, null))
  expect(mounts().items).toEqual([])
})

it('keeps the mount with the draft when the session was not created', async () => {
  await mount('build')
  api.createSession.mockResolvedValueOnce({ success: false, error: { message: '创建失败' } })
  await send('first')
  expect(model.composer.value).toBe('first')
  expect(mountsOf(newKey)).toEqual(['mount-1'])
  expect(access).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'revoke' }))
})

it('revokes a grant that arrives after the user moved to another session', async () => {
  let grant!: (key: string) => void
  access.mockImplementationOnce(() => new Promise((resolve) => (grant = resolve)))
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  await act(async () => void resources().onPick(resources().items[0]!))
  await act(async () => store().select(ref, 'other'))
  await act(async () => grant('late'))
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'late' })
  expect(store().terminalMounts).toEqual({})
})

it('preserves the grant on failure and replaces it in place on a successful remount', async () => {
  await mount('build')
  await mount('tests')
  access.mockRejectedValueOnce(new Error('终端未就绪'))
  await mount('build')
  expect(mountsOf(newKey)).toEqual(['mount-1', 'mount-2'])
  expect(access).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'revoke' }))
  await mount('build')
  expect(mountsOf(newKey)).toEqual(['mount-3', 'mount-2'])
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-1' })
})

it('does not undo removal when a replacement grant arrives late', async () => {
  await mount('build')
  let grant!: (key: string) => void
  access.mockImplementationOnce(() => new Promise((resolve) => (grant = resolve)))
  await act(async () => model.composer.toolbar.onOpenResourceMenu!())
  await act(async () => void resources().onPick(resources().items[0]!))
  await act(async () => mounts().onRemove(mounts().items[0]!.id))
  await act(async () => grant('late'))
  expect(mounts().items).toEqual([])
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'late' })
})

it('sends a pathless reply selection with its snapshot on the first turn', async () => {
  const command = createEditorContextCommands().find(
    (item) => item.id === SEND_SELECTION_COMMAND_ID,
  )!
  await act(async () => {
    await command.action({
      source: 'context-menu',
      target: {
        kind: 'conversation-selection',
        text: '回复原文',
        assistant: true,
        workspaceKey: workspaceRefKey(ref),
      },
    })
  })
  const text = model.composer.draft!
  expect(parseMessageParts(text).refs[0].ref.sourceSnapshot).toBe('回复原文')
  expect(model.composer.canSubmit).toBe(true)
  expect(api.createSession).not.toHaveBeenCalled()
  api.createSession.mockImplementationOnce(async () => {
    sessions = ['s']
    return ok({ ...summary('s'), turnId: 't' })
  })
  await act(async () => void (await model.composer.onSubmit()))
  expect(api.createSession).toHaveBeenCalledWith({ ref, harness: 'codex', text })
})

it('submits a selection by itself and keeps it separate from the same terminal’s grant', async () => {
  const tab = useTabStore.getState().tabs[0]
  await act(async () => useTabStore.setState({ activeTabId: tab.id }))
  const unregister = registerTerminalContextSurface('pty-build', {
    getSelectionText: () => '  first\nsecond',
    copy: vi.fn(),
    paste: vi.fn(),
    clear: vi.fn(),
    openFind: vi.fn(),
    closeFind: vi.fn(),
  })
  try {
    const command = createTerminalContextCommands().find(
      (c) => c.id === 'terminal.sendSelectionToAgent',
    )!
    const context = { source: 'shortcut' as const, target: terminalContextTarget(tab) }
    expect(command.enabled?.(context)).toBe(true)
    await act(async () => {
      await command.action(context)
    })
  } finally {
    unregister()
  }
  const text = model.composer.draft!
  const selection = parseMessageParts(text).refs[0]
  expect(mounts().items).toHaveLength(0)
  expect(selection.label).toBe('Terminal 选区')
  expect(api.createSession).not.toHaveBeenCalled()
  expect(model.composer.canSubmit).toBe(true)
  expect(model.composer.value).toBe('[引用1: Terminal 选区]')
  api.createSession.mockImplementationOnce(async () => {
    sessions = ['s']
    return ok({ ...summary('s'), turnId: 't' })
  })
  await act(async () => void (await model.composer.onSubmit()))
  expect(api.createSession).toHaveBeenCalledWith({
    ref,
    harness: 'codex',
    text,
  })
  expect(access).not.toHaveBeenCalled()
  await mount('build')
  expect(mounts().items).toHaveLength(1)
  await send('both')
  expect(api.sendMessage).toHaveBeenLastCalledWith({
    sessionId: 's',
    text: 'both',

    terminalMounts: ['mount-1'],
  })
  expect(selection.ref.selectedText).toBe('  first\nsecond')
  expect(access).toHaveBeenCalledTimes(1)
  await send('live')
  expect(api.sendMessage).toHaveBeenLastCalledWith({
    sessionId: 's',
    text: 'live',
    terminalMounts: ['mount-1'],
  })
})

it('shares grants, badges and removal between the Tab menu and the composer', async () => {
  const commands = createTabConversationCommands()
  const run = async (id: string, inputValue?: string) => {
    const command = commands.find((c) => c.id === id)!
    const context = {
      source: 'context-menu' as const,
      target: {
        kind: 'tab' as const,
        workspaceKey: workspaceRefKey(ref),
        tabId: 'build',
        tabType: 'terminal',
      },
      inputValue,
    }
    expect(command.visible?.(context)).toBe(true)
    await act(async () => {
      await command.action(context)
    })
  }
  const badges = () => hostTabMounts(store(), useTabStore.getState().tabs[0], ref)
  await run('workbench.sendTabToConversation')
  expect(parseMessageParts(model.composer.draft!).refs[0]?.ref.tabId).toBe('build')
  expect(access).not.toHaveBeenCalled()
  expect(badges()).toEqual([])
  await mount('build')
  expect(mountsOf(newKey)).toEqual(['mount-1'])
  expect(mounts().items[0].ref.terminalMount).toBe('mount-1')
  expect(badges().map((b) => b.conversationId)).toEqual([newKey])
  sessions = ['s']
  await act(async () => {
    await store().loadWorkspace(ref)
  })
  const original = store().drafts[newKey]
  await run('workbench.sendTabToOtherConversation', 's')
  expect(store().drafts[newKey]).toEqual(original)
  expect(mountsOf('s')).toEqual([])
  expect(parseMessageParts(store().drafts.s.text).refs[0].ref.tabId).toBe('build')
  expect(access).toHaveBeenCalledTimes(1)
  await run('workbench.mountTabToConversation')
  expect(mountsOf('s')).toEqual(['mount-2'])
  expect(badges().map((b) => b.conversationId)).toEqual([newKey, 's'])
  await run('workbench.removeTabFromConversation', newKey)
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-1' })
  expect(mounts().items[0].ref.terminalMount).toBe('mount-2')
  await act(async () => mounts().onRemove(mounts().items[0].id))
  expect(badges()).toEqual([])
  expect(access).toHaveBeenLastCalledWith({ action: 'revoke', mount: 'mount-2' })
})

it('keeps the first capability turn and its Terminal choice out of the ordinary draft', async () => {
  const capability = { capabilityId: 'cap', mode: 'work' as const }
  const key = capabilityDraftKey(ref, capability)
  const page = {
    id: 'cap',
    mode: capability.mode,
    instance: 'instance',
    files: [],
    conversationId: '',
  }
  const previous = useCapabilities.getState()
  try {
    await act(async () => {
      useCapabilities.setState({ root: ref, pages: { cap: page } })
      useTabStore.setState((s) => ({
        activeTabId: 'cap',
        tabs: [
          ...s.tabs,
          {
            id: 'cap',
            type: 'custom-capability',
            capabilityId: 'cap',
            title: '能力',
            icon: '',
            workspaceRef: ref,
          } as Tab,
        ],
      }))
      store().updateDraft(newKey, (d) => ({ ...d, text: '普通' }))
      store().updateDraft(key, (d) => ({ ...d, text: '专属' }))
    })
    expect(model.composer.draftKey).toBe(key)
    const command = createTabConversationCommands().find(
      (c) => c.id === 'workbench.sendTabToConversation',
    )!
    const insert = () =>
      command.action({
        source: 'context-menu',
        target: {
          kind: 'tab',
          workspaceKey: workspaceRefKey(ref),
          tabId: 'build',
          tabType: 'terminal',
        },
      })
    await act(async () =>
      useCapabilities.setState({ pages: { cap: { ...page, conversationId: undefined } } }),
    )
    await expect(insert()).rejects.toThrow('能力会话尚未确认')
    expect(store().drafts[newKey].text).toBe('普通')
    expect(store().drafts[key].text).toBe('专属')
    await act(async () => useCapabilities.setState({ pages: { cap: page } }))
    await act(async () => {
      await insert()
    })
    expect(store().drafts[newKey].text).toBe('普通')
    const draft = store().drafts[key].text
    expect(draft).toContain('专属')
    const item = parseMessageParts(draft).refs[0]
    expect(item.ref.tabId).toBe('build')
    expect(terminalChoiceError(item, key)).toBeUndefined()
    expect(terminalChoiceError(item, newKey)).toBeTruthy()
    expect(access).not.toHaveBeenCalled()
    api.createSession.mockImplementationOnce(async () => {
      sessions = ['s']
      return ok({ ...summary('s'), turnId: 't' })
    })
    await act(async () => void (await model.composer.onSubmit()))
    expect(api.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ capability, terminalMounts: ['mount-1'] }),
    )
    expect(store().drafts[newKey].text).toBe('普通')
  } finally {
    await act(async () => useCapabilities.setState(previous, true))
  }
})
