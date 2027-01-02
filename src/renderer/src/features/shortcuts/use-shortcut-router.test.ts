import { describe, expect, it } from 'vitest'
import type { EffectiveKeybinding } from './keybinding-resolver'
import { useAppPageStore } from '../../stores/app-page-store'
import {
  registerFloatingSurface,
  isAnyFloatingSurfaceOpen,
} from '../../components/common/floating-surface-registry'
import {
  isCommandBlockedBySettings,
  selectShortcutBinding,
  shouldSuppressShortcutForUi,
} from './use-shortcut-router'

const chord = { code: 'KeyB', modifiers: ['primary'] as const }

describe('selectShortcutBinding', () => {
  it('resolves the interface scope between global and focused content commands', () => {
    const bindings: EffectiveKeybinding[] = (
      ['global', 'interface', 'workbench', 'agent'] as const
    ).map((scope) => ({
      commandId: scope,
      scope,
      chord: { code: chord.code, modifiers: [...chord.modifiers] },
      inputPolicy: 'allow',
    }))
    const selected = (...scopes: string[]) =>
      selectShortcutBinding(bindings, 'primary:KeyB', new Set(scopes), false)?.commandId
    expect(selected('global', 'interface')).toBe('interface')
    expect(selected('global', 'interface', 'workbench')).toBe('workbench')
    expect(selected('global', 'interface', 'agent')).toBe('agent')
    expect(selected('global', 'browser')).toBe('global')
  })

  it('prefers the active Markdown command over a global command on the same chord', () => {
    const bindings: EffectiveKeybinding[] = [
      {
        commandId: 'view.toggleSidebar',
        chord: { code: chord.code, modifiers: [...chord.modifiers] },
        scope: 'global',
        inputPolicy: 'deny',
      },
      {
        commandId: 'markdown.bold',
        chord: { code: chord.code, modifiers: [...chord.modifiers] },
        scope: 'markdown',
        inputPolicy: 'allow',
      },
    ]
    expect(
      selectShortcutBinding(bindings, 'primary:KeyB', new Set(['global', 'markdown']), true)
        ?.commandId,
    ).toBe('markdown.bold')
  })

  it('falls through to the next command when the more specific one is unavailable', () => {
    const shiftT = { code: 'KeyT', modifiers: ['primary', 'shift'] as const }
    const bindings: EffectiveKeybinding[] = [
      {
        commandId: 'workbench.reopenClosedTab',
        chord: { code: shiftT.code, modifiers: [...shiftT.modifiers] },
        scope: 'global',
        inputPolicy: 'allow',
      },
      {
        commandId: 'markdown.insertTime',
        chord: { code: shiftT.code, modifiers: [...shiftT.modifiers] },
        scope: 'markdown',
        inputPolicy: 'allow',
      },
    ]
    const scopes = new Set(['global', 'markdown'])
    const editorFocused = (binding: EffectiveKeybinding) => binding.commandId !== ''
    const editorBlurred = (binding: EffectiveKeybinding) =>
      binding.commandId !== 'markdown.insertTime'
    expect(
      selectShortcutBinding(bindings, 'primary+shift:KeyT', scopes, false, editorFocused)
        ?.commandId,
    ).toBe('markdown.insertTime')
    expect(
      selectShortcutBinding(bindings, 'primary+shift:KeyT', scopes, false, editorBlurred)
        ?.commandId,
    ).toBe('workbench.reopenClosedTab')
    expect(
      selectShortcutBinding(bindings, 'primary+shift:KeyT', scopes, false, () => false)?.commandId,
    ).toBe('markdown.insertTime')
  })

  it('does not run a deny-input command while typing', () => {
    const bindings: EffectiveKeybinding[] = [
      {
        commandId: 'view.toggleSidebar',
        chord: { code: chord.code, modifiers: [...chord.modifiers] },
        scope: 'global',
        inputPolicy: 'deny',
      },
    ]
    expect(
      selectShortcutBinding(bindings, 'primary:KeyB', new Set(['global']), true),
    ).toBeUndefined()
  })
})

describe('shortcut UI suppression', () => {
  it('does not route application shortcuts through an open dialog', () => {
    expect(
      shouldSuppressShortcutForUi({
        commandId: 'markdown.bold',
        paletteOpen: false,
        contextMenuOpen: false,
        floatingSurfaceOpen: false,
        dialogOpen: true,
      }),
    ).toBe(true)
  })

  it('lets the command-palette shortcut close the open palette', () => {
    expect(
      shouldSuppressShortcutForUi({
        commandId: 'workbench.showCommands',
        paletteOpen: true,
        contextMenuOpen: false,
        floatingSurfaceOpen: false,
        dialogOpen: false,
      }),
    ).toBe(false)
  })
})

it.each(['settings', 'memory'] as const)(
  'allows only the restore shortcut among tab actions from %s',
  (page) => {
    const previous = useAppPageStore.getState()
    try {
      useAppPageStore.setState({ page })
      expect(isCommandBlockedBySettings('workspace.nextProject')).toBe(false)
      expect(isCommandBlockedBySettings('workspace.prevProject')).toBe(false)
      expect(isCommandBlockedBySettings('tab.nextTab')).toBe(true)
      expect(isCommandBlockedBySettings('workbench.reopenClosedTab')).toBe(false)
      expect(isCommandBlockedBySettings('workbench.closeTab')).toBe(true)
      expect(isCommandBlockedBySettings('workbench.newTab')).toBe(true)
    } finally {
      useAppPageStore.setState(previous, true)
    }
  },
)

it('allows reopening from WeChat but not through another overlay or dialog', () => {
  const previous = useAppPageStore.getState()
  const leave = registerFloatingSurface('page')
  const blocked = (commandId = 'workbench.reopenClosedTab', dialogOpen = false) =>
    shouldSuppressShortcutForUi({
      commandId,
      paletteOpen: false,
      contextMenuOpen: false,
      floatingSurfaceOpen: isAnyFloatingSurfaceOpen(),
      dialogOpen,
    })
  try {
    useAppPageStore.setState({ page: 'wechat' })
    expect(blocked()).toBe(false)
    expect(blocked('workspace.nextProject')).toBe(false)
    expect(blocked('workspace.prevProject')).toBe(false)
    expect(blocked('workbench.closeTab')).toBe(true)
    expect(blocked(undefined, true)).toBe(true)
    const close = registerFloatingSurface()
    try {
      expect(blocked()).toBe(true)
      expect(blocked('workspace.nextProject')).toBe(true)
      expect(blocked('workspace.prevProject')).toBe(true)
    } finally {
      close()
    }
  } finally {
    leave()
    useAppPageStore.setState(previous, true)
  }
})
