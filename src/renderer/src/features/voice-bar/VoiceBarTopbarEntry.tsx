import { IconVoiceWave } from '../../components/common/Icons'
import { useCommandStore } from '../../stores/command-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'

export function VoiceBarTopbarEntry({ status = false }: { status?: boolean }) {
  const mode = useSettingsStore((s) => s.settings.voiceBarMode)
  const open = mode !== 'off'
  const muted = mode === 'quiet'
  const label = '语音控制栏' + (muted ? '，静音待命' : open ? '，待命' : '，已关闭')
  const target = { kind: 'voice-bar' } as const
  return (
    <button
      type="button"
      className={
        (status
          ? 'status-bar-item status-voice-bar'
          : 'app-topbar-icon app-topbar-panel app-topbar-voice') +
        (open ? ' active' : '') +
        (muted ? ' muted-mode' : '')
      }
      title={label + (status ? '' : '，右键打开菜单')}
      aria-label={label}
      aria-pressed={open}
      onClick={() =>
        void useCommandStore.getState().executeCommand('voiceBar.toggle', { source: 'toolbar' })
      }
      onContextMenu={
        status
          ? undefined
          : (event) => {
              event.preventDefault()
              useContextMenuStore.getState().show({
                target,
                x: event.clientX,
                y: event.clientY,
                focusReturn: event.currentTarget,
              })
            }
      }
      onKeyDown={
        status
          ? undefined
          : (event) => {
              if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
              event.preventDefault()
              useContextMenuStore
                .getState()
                .show(buildKeyboardContextMenuInput(target, event.currentTarget))
            }
      }
    >
      <IconVoiceWave size={14} muted={muted} />
      <span className={status ? 'status-bar-text' : 'app-topbar-panel-label'}>
        {status && muted ? '静音待命' : status && open ? '语音 · 待命' : '语音'}
      </span>
    </button>
  )
}
