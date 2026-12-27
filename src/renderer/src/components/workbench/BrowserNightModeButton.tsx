import { IconMoon } from '../common/Icons'

export function BrowserNightModeButton({
  enabled,
  onToggle,
  menu = false,
  disabled,
}: {
  enabled: boolean
  onToggle: () => void
  menu?: boolean
  disabled?: boolean
}): React.ReactElement {
  const label = enabled ? '关闭网页夜览' : '开启网页夜览'
  return (
    <button
      type="button"
      className={`${menu ? '' : 'page-bar-button '}browser-night-mode-button${enabled ? ' active' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={enabled}
      disabled={disabled}
      onClick={onToggle}
    >
      <IconMoon size={menu ? 15 : 16} />
      {menu && <span>网页夜览</span>}
    </button>
  )
}
