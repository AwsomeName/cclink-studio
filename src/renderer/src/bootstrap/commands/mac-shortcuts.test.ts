import { afterEach, expect, it, vi } from 'vitest'
import { keyChordId, macShortcutProtection } from '@shared/keybindings'
import { isBrowserPageCommand } from '@shared/ipc/browser'
import { remoteWorkspaceRef } from '@shared/workspace-ref'
import { createEditorContextCommands } from '../../features/context-actions/domains/editor-context-actions'
import { createEditorGroupCommands } from '../../features/editor-groups/editor-group-commands'
import { createVoiceInputCommands } from '../../features/voice-input/voice-input-commands'
import {
  findKeybindingConflicts,
  resolveOverrides,
  resolveEffectiveKeybindings,
  matchShortcutQuery,
} from '../../features/shortcuts/keybinding-resolver'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { createTabCommands } from './tab-commands'
import { createAgentCommands } from './agent-commands'
import { createMarkdownCommands } from './markdown-commands'
import { createWorkbenchCommands } from './workbench-commands'
import { createWorkspaceCommands } from './workspace-commands'
import { createWindowCommands } from './window-commands'
import { createViewCommands } from './view-commands'
import { createBrowserCommands } from './browser-commands'
import { createSettingsCommands } from './settings-commands'
import { newTerminal } from './terminal-navigation'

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
    ...createMarkdownCommands(standard),
    ...createWorkspaceCommands(),
    ...createVoiceInputCommands(),
    ...createAgentCommands(),
  ].filter((c) => c.shortcutPolicy)
}
afterEach(() => vi.unstubAllGlobals())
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
  expect(commands).toHaveLength(71)
  expect(new Set(bindings.map((b) => b.commandId)).size).toBe(61)
  expect(bindings).toHaveLength(66)
  expect(new Set(bindings.map((b) => keyChordId(b.chord))).size).toBe(57)
})
it('retains legacy habits without exposing shell or window reload to a web page', () => {
  const bindings = resolveEffectiveKeybindings(registry(false), [])
  const ids = (key: string) =>
    bindings.filter((b) => keyChordId(b.chord) === key).map((b) => b.commandId)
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
it('does not open a local terminal on a disconnected or unsupported remote workspace', async () => {
  const previous = useWorkspaceStore.getState()
  const tabs = useTabStore.getState().tabs
  const getStatus = vi
    .fn()
    .mockResolvedValueOnce({ state: 'offline' })
    .mockResolvedValueOnce({ state: 'online', capabilities: { shell: { pty: false } } })
  vi.stubGlobal('window', { cclinkStudio: { remote: { getStatus } } })
  try {
    const remote = { endpointId: 'host-1', workspaceId: 'ws-1', path: '/remote/repo' }
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteWorkspaceRef(remote, 'codexhost') })
    await expect(newTerminal()).rejects.toThrow('CodexHost')
    useWorkspaceStore.setState({ activeWorkspaceRef: remoteWorkspaceRef(remote, 'cclink') })
    await expect(newTerminal()).rejects.toThrow('未在线')
    await expect(newTerminal()).rejects.toThrow('PTY')
    expect(useTabStore.getState().tabs).toBe(tabs)
  } finally {
    useWorkspaceStore.setState(previous)
  }
})
