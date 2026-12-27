import { DEFAULT_SETTINGS } from '@shared/ipc/settings'
import type { AppSettings } from '@shared/ipc/settings'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from '../../features/context-actions/context-menu-trigger'
import { IconSettings } from '../common/Icons'
export type AppSettingKey = Extract<keyof AppSettings, string>

/** 控件旁已有「恢复」按钮的设置，不再重复显示单项恢复。 */
const INLINE_RESET_KEYS: ReadonlySet<AppSettingKey> = new Set(['appZoomLevel', 'editorFontSize'])

function isModified<K extends AppSettingKey>(key: K, settings: AppSettings): boolean {
  return settings[key] !== DEFAULT_SETTINGS[key]
}

export function SettingsRow({
  settingKey,
  settings,
  onReset,
  children,
}: {
  settingKey: AppSettingKey
  settings: AppSettings
  onReset: (key: AppSettingKey) => void
  children: React.ReactNode
}): React.ReactElement {
  const modified = isModified(settingKey, settings)
  const showContextMenu = useContextMenuStore((state) => state.show)
  const target = {
    kind: 'setting' as const,
    settingKey,
    label: settingKey,
    modified,
  }
  return (
    <div
      className={`settings-row ${modified ? 'modified' : ''}`}
      data-setting-key={settingKey}
      data-context-target="setting"
      tabIndex={-1}
      onContextMenu={(event) => {
        if (isNativeEditableInputTarget(event.target)) return
        event.preventDefault()
        event.stopPropagation()
        showContextMenu({
          target,
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (isNativeEditableInputTarget(event.target)) return
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        event.preventDefault()
        event.stopPropagation()
        showContextMenu(buildKeyboardContextMenuInput(target, event.currentTarget))
      }}
    >
      {modified && <span className="settings-modified-dot" />}
      {children}
      {modified && !INLINE_RESET_KEYS.has(settingKey) && (
        <button
          className="settings-reset-setting"
          type="button"
          onClick={() => onReset(settingKey)}
          title="恢复默认值"
        >
          <IconSettings size={12} />
        </button>
      )}
    </div>
  )
}
