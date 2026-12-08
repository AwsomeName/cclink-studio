import type { Command } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useUIStore } from '../../stores/ui-store'
import { focusAgentComposer } from '../markdown/markdown-navigation'
import { toggleVoiceInputByShortcut } from './voice-input-controller'

export const VOICE_INPUT_TOGGLE_COMMAND = 'voiceInput.toggle'

function openAgentComposer(): void {
  const ui = useUIStore.getState()
  if (ui.agentPanelMode === 'hidden')
    ui.setAgentPanelMode(ui.agentPanelLastVisibleMode ?? 'right', 'user')
  focusAgentComposer()
}

export function createVoiceInputCommands(): Command[] {
  return [
    {
      id: VOICE_INPUT_TOGGLE_COMMAND,
      label: '语音输入：开始 / 完成',
      category: '输入',
      configurable: true,
      shortcutPolicy: {
        scope: 'global',
        inputPolicy: 'allow',
        defaultBindings: [{ code: 'KeyM', modifiers: ['primary', 'shift'] }],
      },
      action: () => toggleVoiceInputByShortcut(openAgentComposer),
    },
    {
      id: 'voiceInput.openSettings',
      label: '语音输入设置：麦克风与自动结束',
      category: '输入',
      action: () =>
        useTabStore.getState().openTab({
          type: 'settings',
          title: '语音输入',
          icon: '⚙️',
          settingsSection: 'voice-input',
        }),
    },
  ]
}
