import type { KeyChord, KeybindingOverride } from '@shared/keybindings'
import {
  keyChordId,
  normalizeKeyChord,
  macKeyboard,
  macShortcutProtection,
  formatKeyChord,
} from '@shared/keybindings'
import type { Command } from '../../stores/command-store'

function shortcutScopesOverlap(a: Command, b: Command, chordId: string): boolean {
  const left = a.shortcutPolicy?.scope,
    right = b.shortcutPolicy?.scope
  if (!left || !right) return false
  if (left === right) return true
  if (left === 'global' || right === 'global') {
    const global = left === 'global' ? a : b
    const local = left === 'global' ? b : a
    // Agent input takes precedence over the two split-group defaults only on their own keys.
    if (
      (chordId === 'primary:Digit1' &&
        global.id === 'workbench.focusLeftGroup' &&
        local.id === 'agent.runtimeSlot1') ||
      (chordId === 'primary:Digit2' &&
        global.id === 'workbench.focusRightGroup' &&
        local.id === 'agent.runtimeSlot2')
    )
      return false
    if (
      global.id === 'workbench.reopenClosedTab' &&
      local.id === 'markdown.insertTime' &&
      chordId === 'primary+shift:KeyT' &&
      local.shortcutPolicy?.defaultBindings.some((k) => keyChordId(k) === chordId)
    )
      return false
    return !(
      global.shortcutPolicy?.inputPolicy === 'deny' &&
      ['markdown', 'editor', 'agent'].includes(local.shortcutPolicy!.scope)
    )
  }
  if (left === 'interface' || right === 'interface')
    return left !== 'browser' && right !== 'browser'
  if (left === 'agent' || right === 'agent') return false
  if (left === 'workbench' || right === 'workbench') return true
  return (left === 'editor' && right === 'markdown') || (left === 'markdown' && right === 'editor')
}

export function matchShortcutQuery(
  query: string,
  command: Command,
  bindings: KeyChord[],
  mac: boolean,
  scope = '',
): boolean {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/command|cmd/g, '⌘')
      .replace(/option|alt/g, '⌥')
      .replace(/shift/g, '⇧')
      .replace(/control|ctrl/g, '⌃')
      .replace(/enter|return/g, '↩')
      .replace(/[+\s]/g, '')
      .replace(/^[⌃⌥⇧⌘]+/, (m) => [...'⌃⌥⇧⌘'].filter((x) => m.includes(x)).join(''))
  const needle = normalize(query)
  const exact = /^[⌃⌥⇧⌘]+[^⌃⌥⇧⌘]+$/.test(needle)
  return (
    [command.id, command.label, command.category ?? '', scope].some((s) =>
      s.toLowerCase().includes(query.toLowerCase()),
    ) ||
    bindings.some((k) => {
      const key = normalize(formatKeyChord(k, mac))
      return exact ? key === needle : key.includes(needle)
    })
  )
}

/** Derive disabled defaults from the user's actual overrides. Never persist these synthetic entries. */
export function resolveOverrides(
  commands: Command[],
  saved: KeybindingOverride[],
  mac = macKeyboard(),
): KeybindingOverride[] {
  if (!mac || saved.length === 0) return saved
  const result = saved.map((o) => ({
    ...o,
    bindings: o.bindings.filter((k) => !macShortcutProtection(k, o.commandId)),
  }))
  const byId = new Map(commands.map((c) => [c.id, c]))
  const custom = new Set(saved.map((o) => o.commandId))
  const claimed = result.flatMap((o) =>
    o.bindings.map((k) => ({ owner: byId.get(o.commandId), id: keyChordId(k) })),
  )
  for (const c of commands) {
    const defaults = c.shortcutPolicy?.defaultBindings
    if (!defaults?.length || custom.has(c.id)) continue
    const bindings = defaults.filter(
      (key) =>
        !claimed.some(
          ({ owner, id }) => owner && id === keyChordId(key) && shortcutScopesOverlap(c, owner, id),
        ),
    )
    if (bindings.length !== defaults.length) result.push({ commandId: c.id, bindings })
  }
  return result
}

export interface EffectiveKeybinding {
  commandId: string
  chord: KeyChord
  scope: NonNullable<Command['shortcutPolicy']>['scope']
  inputPolicy: NonNullable<Command['shortcutPolicy']>['inputPolicy']
}

export function effectiveBindingsForCommand(
  command: Command,
  overrides: KeybindingOverride[],
): KeyChord[] {
  const policy = command.shortcutPolicy
  if (!policy) return []
  const override = overrides.find((candidate) => candidate.commandId === command.id)
  return (override?.bindings ?? policy.defaultBindings).map(normalizeKeyChord)
}

export function resolveEffectiveKeybindings(
  commands: Command[],
  overrides: KeybindingOverride[],
): EffectiveKeybinding[] {
  return commands.flatMap((command) => {
    const policy = command.shortcutPolicy
    if (!policy) return []
    return effectiveBindingsForCommand(command, overrides).map((chord) => ({
      commandId: command.id,
      chord,
      scope: policy.scope,
      inputPolicy: policy.inputPolicy,
    }))
  })
}

export function findKeybindingConflicts(
  commands: Command[],
  overrides: KeybindingOverride[],
  commandId: string,
  chord: KeyChord,
): Command[] {
  const command = commands.find((candidate) => candidate.id === commandId)
  if (!command?.shortcutPolicy) return []
  const chordId = keyChordId(chord)
  return commands.filter(
    (candidate) =>
      candidate.id !== commandId &&
      candidate.shortcutPolicy &&
      shortcutScopesOverlap(candidate, command, chordId) &&
      effectiveBindingsForCommand(candidate, overrides).some(
        (binding) => keyChordId(binding) === chordId,
      ),
  )
}

export function setKeybindingOverride(
  overrides: KeybindingOverride[],
  commandId: string,
  bindings: KeyChord[],
): KeybindingOverride[] {
  return [
    ...overrides.filter((candidate) => candidate.commandId !== commandId),
    { commandId, bindings: bindings.map(normalizeKeyChord) },
  ]
}

export function clearKeybindingOverride(
  overrides: KeybindingOverride[],
  commandId: string,
): KeybindingOverride[] {
  return overrides.filter((candidate) => candidate.commandId !== commandId)
}
