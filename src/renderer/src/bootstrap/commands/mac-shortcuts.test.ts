import { afterEach, expect, it, vi } from 'vitest'
import { keyChordId, macShortcutProtection } from '@shared/keybindings'
import { isBrowserPageCommand } from '@shared/ipc/browser'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { createEditorContextCommands } from '../../features/context-actions/domains/editor-context-actions'
import { createTerminalContextCommands } from '../../features/context-actions/domains/terminal-context-actions'
import { createEditorGroupCommands } from '../../features/editor-groups/editor-group-commands'
import { createVoiceInputCommands } from '../../features/voice-input/voice-input-commands'
import {
  findKeybindingConflicts,
  resolveOverrides,
  resolveEffectiveKeybindings,
  matchShortcutQuery,
} from '../../features/shortcuts/keybinding-resolver'
import { selectShortcutBinding } from '../../features/shortcuts/use-shortcut-router'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { setWorkspaceStateRef } from '../../utils/workspace-state'
import { createTabCommands } from './tab-commands'
import { createAgentCommands } from './agent-commands'
import { createMarkdownCommands } from './markdown-commands'
import { createWorkbenchCommands } from './workbench-commands'
import { createWorkspaceCommands } from './workspace-commands'
import { createWindowCommands } from './window-commands'
import { createViewCommands } from './view-commands'
import { createBrowserCommands } from './browser-commands'
import { createSettingsCommands } from './settings-commands'
import { newTerminal, terminalAvailability } from './terminal-navigation'

function registry(standard = true) {
  vi.stubGlobal('navigator', { platform: 'MacIntel' })
  return [
    ...createTabCommands(standard, standard),
    ...createWorkbenchCommands(standard),
    ...createViewCommands({
      toggleSidebar: vi.fn(),
      toggleAgentPanel: vi.fn(),
      focusAgentPanel: vi.fn(),
      resetAgentLayout: vi.fn(),
    }),
    ...createBrowserCommands(),
    ...createWindowCommands(),
    ...createSettingsCommands(),
    ...createEditorGroupCommands(),
    ...createEditorContextCommands(),
    ...createTerminalContextCommands(),
    ...createMarkdownCommands(standard),
    ...createWorkspaceCommands(),
    ...createVoiceInputCommands(),
    ...createAgentCommands(),
  ].filter((c) => c.shortcutPolicy)
}
afterEach(() => vi.unstubAllGlobals())
it.each([true, false])('uses Cmd+N for project chat unless remapped (standard=%s)', (standard) => {
  const commands = registry(standard)
  const chord = { code: 'KeyN', modifiers: ['primary' as const] }
  const owners = (saved: { commandId: string; bindings: (typeof chord)[] }[]) =>
    resolveEffectiveKeybindings(commands, resolveOverrides(commands, saved))
      .filter((binding) => keyChordId(binding.chord) === 'primary:KeyN')
      .map((binding) => binding.commandId)
  expect(owners([])).toEqual(['agent.newConversation'])
  expect(owners([{ commandId: 'editor.newMarkdown', bindings: [chord] }])).toEqual([
    'editor.newMarkdown',
  ])
  expect(owners([{ commandId: 'agent.newConversation', bindings: [] }])).toEqual([])
})

it.each([true, false])(
  'scopes Cmd+1…4 to runtime rows without stealing split focus (standard=%s)',
  (standard) => {
    const commands = registry(standard)
    const bindings = resolveEffectiveKeybindings(commands, [])
    const owner = (n: number, agent: boolean) =>
      selectShortcutBinding(
        bindings,
        'primary:Digit' + n,
        new Set(agent ? ['global', 'interface', 'agent'] : ['global', 'interface', 'workbench']),
        agent,
      )?.commandId
    expect([1, 2, 3, 4, 5].map((n) => owner(n, true))).toEqual([
      'agent.runtimeSlot1',
      'agent.runtimeSlot2',
      'agent.runtimeSlot3',
      'agent.runtimeSlot4',
      undefined,
    ])
    expect([1, 2, 3, 4].map((n) => owner(n, false))).toEqual([
      'workbench.focusLeftGroup',
      'workbench.focusRightGroup',
      undefined,
      undefined,
    ])
    const custom = resolveOverrides(commands, [
      {
        commandId: 'agent.newConversation',
        bindings: [{ code: 'Digit1', modifiers: ['primary'] }],
      },
    ])
    expect(
      resolveEffectiveKeybindings(commands, custom)
        .filter((b) => keyChordId(b.chord) === 'primary:Digit1')
        .map((b) => b.commandId),
    ).toEqual(['agent.newConversation'])
  },
)

it.each([true, false])(
  'cycles projects and tabs without replacing saved keys (standard=%s)',
  (standard) => {
    const commands = registry(standard)
    const bindings = resolveEffectiveKeybindings(commands, [])
    const keys = (id: string) =>
      bindings.filter((b) => b.commandId === id).map((b) => keyChordId(b.chord))
    expect(keys('workspace.nextProject')).toEqual(['primary:Period'])
    expect(keys('workspace.prevProject')).toEqual(['primary+shift:Period'])
    expect(keys('tab.nextTab')).toEqual(
      standard
        ? ['control:Tab', 'primary+shift:BracketRight', 'primary:Slash']
        : ['primary+alt:BracketRight', 'primary:Slash'],
    )
    expect(keys('tab.prevTab')).toEqual(
      standard
        ? ['control+shift:Tab', 'primary+shift:BracketLeft', 'primary+shift:Slash']
        : ['primary+alt:BracketLeft', 'primary+shift:Slash'],
    )
    for (const id of [
      'workspace.nextProject',
      'workspace.prevProject',
      'tab.nextTab',
      'tab.prevTab',
    ])
      expect(isBrowserPageCommand(id)).toBe(true)
    const saved = resolveOverrides(commands, [
      { commandId: 'workbench.newTab', bindings: [{ code: 'Period', modifiers: ['primary'] }] },
      { commandId: 'workspace.prevProject', bindings: [] },
      { commandId: 'tab.nextTab', bindings: [] },
      { commandId: 'tab.prevTab', bindings: [] },
    ])
    const custom = resolveEffectiveKeybindings(commands, saved)
    expect(
      custom
        .filter((b) =>
          [
            'primary:Period',
            'primary+shift:Period',
            'primary:Slash',
            'primary+shift:Slash',
          ].includes(keyChordId(b.chord)),
        )
        .map((b) => b.commandId),
    ).toEqual(['workbench.newTab'])
  },
)

it('keeps all standard Mac shortcuts reachable with only disjoint defaults', () => {
  const commands = registry()
  const bindings = resolveEffectiveKeybindings(commands, [])
  expect(
    bindings.flatMap((b) =>
      findKeybindingConflicts(commands, [], b.commandId, b.chord).map((c) => [b.commandId, c.id]),
    ),
  ).toEqual([])
  expect(bindings.filter((b) => macShortcutProtection(b.chord, b.commandId))).toEqual([])
  expect(
    commands
      .filter((c) => matchShortcutQuery('cmd+t', c, c.shortcutPolicy!.defaultBindings, true))
      .map((c) => c.id),
  ).toEqual(['workbench.newTab'])
  const owner = (...scopes: string[]) =>
    selectShortcutBinding(
      bindings,
      'primary:KeyL',
      new Set(['global', 'workbench', ...scopes]),
      true,
    )?.commandId
  expect(owner('browser')).toBe('browser.navigate')
  expect(owner('interface', 'editor')).toBe('markdown.sendSelectionToConversation')
  expect(owner('interface', 'terminal')).toBe('markdown.sendSelectionToConversation')
  expect(
    bindings
      .filter((b) => keyChordId(b.chord) === 'primary:KeyL')
      .map((b) => b.scope)
      .sort(),
  ).toEqual(['browser', 'interface'])
  expect(commands).toHaveLength(82)
  expect(new Set(bindings.map((b) => b.commandId)).size).toBe(71)
  expect(bindings).toHaveLength(78)
  expect(new Set(bindings.map((b) => keyChordId(b.chord))).size).toBe(67)
})
it.each([true, false])(
  'keeps global search, command palette and in-page find distinct (standard=%s)',
  (standard) => {
    const bindings = resolveEffectiveKeybindings(registry(standard), [])
    const owners = (key: string) =>
      bindings.filter((b) => keyChordId(b.chord) === key).map((b) => b.commandId)
    expect(owners('primary:KeyP')).toEqual(['workbench.globalSearch'])
    expect(owners('primary+shift:KeyP')).toEqual(['workbench.showCommands'])
    expect(owners('primary:KeyF')).toEqual(['workbench.find'])
  },
)
it('retains legacy habits without exposing shell or window reload to a web page', () => {
  const bindings = resolveEffectiveKeybindings(registry(false), [])
  const ids = (key: string) =>
    bindings.filter((b) => keyChordId(b.chord) === key).map((b) => b.commandId)
  expect(ids('primary:KeyO')).toEqual(['file.openLocal'])
  expect(ids('primary+shift:KeyO')).toEqual(['folder.browseLocal'])
  expect(ids('primary+shift:KeyT')).toEqual(['workbench.reopenClosedTab', 'markdown.insertTime'])
  expect(ids('primary+shift:KeyS')).toEqual(['markdown.strike'])
  expect(ids('primary:KeyR')).toEqual(['browser.reload'])
  const reopen = { code: 'KeyT', modifiers: ['primary' as const, 'shift' as const] }
  expect(
    findKeybindingConflicts(registry(true), [], 'markdown.insertTime', reopen).map((c) => c.id),
  ).toEqual(['workbench.reopenClosedTab'])
  expect(findKeybindingConflicts(registry(false), [], 'markdown.insertTime', reopen)).toEqual([])
  for (const id of ['window.reload', 'terminal.newTab', 'agent.supplementCurrentRun'])
    expect(isBrowserPageCommand(id)).toBe(false)
})
it('reserves system keys and preserves explicit overrides without rewriting them', () => {
  const commands = registry()
  const key = { code: 'KeyR', modifiers: ['primary' as const] }
  const saved = [
    { commandId: 'window.reload', bindings: [key] },
    { commandId: 'workbench.newTab', bindings: [] },
    { commandId: 'terminal.newTab', bindings: [{ ...key, code: 'KeyC' }] },
  ]
  const bindings = resolveEffectiveKeybindings(commands, resolveOverrides(commands, saved))
  expect(
    bindings.filter((b) =>
      ['browser.reload', 'terminal.newTab', 'workbench.newTab'].includes(b.commandId),
    ),
  ).toEqual([])
  expect(saved[2].bindings).toHaveLength(1)
  expect(matchShortcutQuery('cmd+r', commands[0], [key], true)).toBe(true)
})
it.each(['cclink', 'codexhost'] as const)(
  'does not open a local terminal on an unavailable %s workspace',
  async (transport) => {
    const previous = useWorkspaceStore.getState()
    const tabs = useTabStore.getState().tabs
    const remote = { endpointId: 'host-1', workspaceId: 'ws-1', path: '/remote/repo' }
    const ref = remoteWorkspaceRef(remote, transport)
    const online = {
      ref,
      state: 'online',
      compatibility: 'compatible',
      capabilities: { shell: { pty: true } },
    }
    const getStatus = vi
      .fn()
      .mockResolvedValueOnce({ ...online, state: 'offline' })
      .mockResolvedValueOnce({ ...online, capabilities: { shell: { pty: false } } })
      .mockResolvedValueOnce({ ...online, compatibility: 'upgrade-required' })
      .mockResolvedValueOnce({ ...online, ref: { ...ref, endpointId: 'other-host' } })
      .mockRejectedValueOnce(new Error('disconnected'))
    vi.stubGlobal('window', { cclinkStudio: { remote: { getStatus } } })
    try {
      useWorkspaceStore.setState({ activeWorkspaceRef: ref })
      for (const message of ['未在线', 'PTY', '版本不兼容', '无法确认', '无法确认']) {
        await expect(newTerminal()).rejects.toThrow(message)
        expect(terminalAvailability()).toMatchObject({
          enabled: false,
          reason: expect.stringContaining(message),
        })
      }
      expect(useTabStore.getState().tabs).toBe(tabs)
    } finally {
      useWorkspaceStore.setState(previous)
    }
  },
)

it.each(['cclink', 'codexhost'] as const)(
  'opens a %s PTY only for the confirmed project, discarding a probe after switching',
  async (transport) => {
    const previous = useWorkspaceStore.getState()
    const tabs = useTabStore.getState()
    const ref = remoteWorkspaceRef(
      { endpointId: 'host-1', workspaceId: 'ws-1', path: '/repo' },
      transport,
    )
    const getStatus = vi.fn().mockResolvedValue({
      ref,
      state: 'online',
      compatibility: 'compatible',
      capabilities: { shell: { pty: true } },
    })
    const recordLifecycleEvent = vi.fn().mockResolvedValue({ success: true })
    vi.stubGlobal('window', {
      cclinkStudio: { remote: { getStatus }, terminal: { recordLifecycleEvent } },
    })
    try {
      useTabStore.setState(useTabStore.getInitialState(), true)
      previous.commitActiveWorkspace(ref)
      const pending = newTerminal()
      previous.commitActiveWorkspace({ kind: 'local', path: ref.path })
      await expect(pending).rejects.toThrow('已切换项目')
      expect(useTabStore.getState().tabs).toHaveLength(0)
      previous.commitActiveWorkspace(ref)
      await newTerminal()
      expect(terminalAvailability()).toBe(true)
      expect(useTabStore.getState().tabs).toHaveLength(1)
      expect(useTabStore.getState().getActiveTab()?.terminal?.runtime).toMatchObject({
        location: 'remote',
        transport,
        workspaceRef: ref,
        cwd: ref.path,
        endpointId: ref.endpointId,
      })
    } finally {
      useTabStore.setState(tabs, true)
      setWorkspaceStateRef(previous.activeWorkspaceRef)
      useWorkspaceStore.setState(previous)
    }
  },
)
