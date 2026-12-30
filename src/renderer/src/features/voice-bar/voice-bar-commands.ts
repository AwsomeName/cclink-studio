import { macKeyboard, type KeyChord } from '@shared/keybindings'
import { VOICE_BAR_MODES, type VoiceBarCommand, type VoiceBarMode } from '@shared/voice-bar'
import type { Command } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import type { MenuContribution } from '../context-actions/menu-contribution-registry'
import { useToastStore } from '../../components/common/Toast'

const current = () => useSettingsStore.getState().settings.voiceBarMode
async function send(command: VoiceBarCommand) {
  try {
    await window.cclinkStudio.voiceBar.command(command)
  } catch (error) {
    useToastStore.getState().show('语音控制栏暂不可用', 'error')
    throw error
  }
}
function shortcut(shift: boolean): Command['shortcutPolicy'] {
  const modifiers: KeyChord['modifiers'] = ['primary', 'alt']
  if (shift) modifiers.push('shift')
  return {
    scope: 'global',
    inputPolicy: 'allow',
    defaultBindings: macKeyboard() ? [{ code: 'KeyV', modifiers }] : [],
  }
}
export function createVoiceBarCommands(): Command[] {
  return [
    {
      id: 'voiceBar.toggle',
      label: '切换语音控制栏',
      category: '语音',
      risk: 'local-write',
      shortcutPolicy: shortcut(false),
      contextLabel: () => '关闭语音',
      enabled: (ctx) => ctx.source !== 'context-menu' || current() !== 'off',
      action: (ctx) =>
        send(
          ctx?.source === 'context-menu' ? { type: 'set-mode', mode: 'off' } : { type: 'toggle' },
        ),
    },
    {
      id: 'voiceBar.talk',
      label: '唤出语音控制栏（语音识别尚未开放）',
      category: '语音',
      risk: 'local-write',
      shortcutPolicy: shortcut(true),
      contextLabel: () => '打开控制栏',
      action: (ctx) => {
        if (ctx?.source === 'context-menu') {
          if (current() === 'off')
            return send({
              type: 'set-mode',
              mode: useSettingsStore.getState().settings.voiceBarLastOnMode,
            })
          return
        }
        return send({ type: 'talk' })
      },
    },
    {
      id: 'voiceBar.setMode',
      label: '切换静音待命',
      risk: 'local-write',
      contextOnly: true,
      contextLabel: () => (current() === 'quiet' ? '恢复自动播报' : '静音自动播报'),
      action: (ctx) => {
        const mode: VoiceBarMode | undefined = VOICE_BAR_MODES.find(
          (value) => value === ctx?.inputValue,
        )
        return send({
          type: 'set-mode',
          mode: mode ?? (current() === 'quiet' ? 'announce' : 'quiet'),
        })
      },
    },
    {
      id: 'voiceBar.resetPosition',
      label: '语音控制栏归位居中',
      category: '语音',
      risk: 'local-write',
      action: () => send({ type: 'reset-position' }),
    },
  ]
}
export const voiceBarContributions: MenuContribution[] = [
  'voiceBar.setMode',
  'voiceBar.talk',
  'voiceBar.resetPosition',
  'voiceBar.toggle',
].map((commandId, order) => ({
  id: 'topbar.' + commandId,
  targetKinds: ['voice-bar'],
  group: order === 3 ? '90-close' : '10-voice',
  order,
  commandId,
}))
