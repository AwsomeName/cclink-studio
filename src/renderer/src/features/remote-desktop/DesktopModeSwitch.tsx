import { useTabStore } from '../../stores/tab-store'
import type { Tab } from '../../types'
import { desktopModeOf } from './desktop-mode'
export function DesktopModeSwitch({ tab }: { tab: Tab }) {
  return (
    <div className="desktop-mode-switch" role="group" aria-label="桌面来源">
      {(['local-capture', 'vnc'] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={mode === desktopModeOf(tab)}
          onClick={() => useTabStore.getState().setDesktopMode(tab.id, mode)}
        >
          {mode === 'vnc' ? '远程 VNC' : '本机屏幕 / 窗口'}
        </button>
      ))}
    </div>
  )
}
