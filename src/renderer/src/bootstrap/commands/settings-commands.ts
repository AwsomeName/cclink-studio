import { macShortcut } from '@shared/keybindings'
import type { Command } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'

export function createSettingsCommands(): Command[] {
  const openSettings = (): void => {
    useTabStore.getState().openTab({ type: 'settings', title: 'Studio 设置', icon: '⚙️' })
  }

  return [
    {
      id: 'settings.open',
      label: '打开 Studio 设置',
      category: '设置',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'Comma', modifiers: ['primary'] }],
      },
      action: openSettings,
    },
    {
      id: 'preferences.openKeybindings',
      ...macShortcut('global'),
      label: '打开快捷键设置',
      category: '偏好',
      action: () =>
        useTabStore
          .getState()
          .openTab({ type: 'settings', title: '快捷键', icon: '⚙️', settingsSection: 'shortcuts' }),
    },
  ]
}
