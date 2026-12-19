import { useMemo } from 'react'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { resolveOverrides } from './keybinding-resolver'
import type { KeybindingOverride } from '@shared/keybindings'

export function useResolvedOverrides(): KeybindingOverride[] {
  const commands = useCommandStore((s) => s.commands)
  const saved = useSettingsStore((s) => s.settings.keybindingOverrides)
  return useMemo(() => resolveOverrides(commands, saved), [commands, saved])
}
