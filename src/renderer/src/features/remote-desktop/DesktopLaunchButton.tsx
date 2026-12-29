import type { WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores/tab-store'
import { useDesktopSessionStore, desktopStatusLabel } from './desktop-session-store'
import { findLocalDesktopTab, openLocalDesktop } from './open-local-desktop'
import { IconMonitor } from '../../components/common/Icons'
import { dotState } from './desktop-controls'
import type { DesktopSessionView } from './desktop-session-store'
export function DesktopLaunchButton({
  view,
  label,
  hint,
  compact,
  scoped,
  refresh,
  onClick,
}: {
  view?: DesktopSessionView
  label: '桌面' | '远程桌面'
  hint: string
  compact: boolean
  scoped?: boolean
  refresh?: () => void
  onClick: () => void
}): React.ReactElement {
  const dot = view ? dotState(view) : 'idle'
  return (
    <button
      type="button"
      className={
        (scoped ? 'hosts-btn ' : '') +
        'remote-desktop-launch' +
        (label === '桌面' ? ' local' : '') +
        (compact ? ' compact' : '')
      }
      title={hint}
      aria-label={hint}
      onMouseEnter={refresh}
      onFocus={refresh}
      onClick={onClick}
    >
      <IconMonitor size={15} />
      {!compact && label}
      {dot !== 'idle' && <span className={'remote-desktop-dot ' + dot} aria-hidden="true" />}
    </button>
  )
}

export function LocalDesktopLaunchButton({
  workspaceRef,
  compact,
  onFocusGroup,
}: {
  workspaceRef: WorkspaceRef
  compact: boolean
  onFocusGroup?: () => void
}) {
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const sessions = useDesktopSessionStore((s) => s.sessions)
  const tab = findLocalDesktopTab(workspaceRef, tabs, active, sessions)
  const view = tab && sessions[tab.id]
  return (
    <DesktopLaunchButton
      label="桌面"
      hint={
        view && view.phase !== 'idle'
          ? '桌面 · ' + view.deviceName + ' · ' + desktopStatusLabel(view)
          : '打开本机屏幕 / 窗口预览，或连接远程 VNC 桌面'
      }
      view={view}
      compact={compact}
      onClick={() => openLocalDesktop(tab, onFocusGroup)}
    />
  )
}
