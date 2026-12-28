import { RemoteDesktopLaunchButton } from '../remote-desktop/RemoteDesktopLaunchButton'
import { hostDesktopTarget } from '../remote-desktop/open-host-desktop'
import { useDesktopKeepAliveStore } from '../remote-desktop/desktop-keep-alive'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { hostIdFromScope, LOCAL_HOST_ID } from '@shared/hosts'
import { IconPlus } from '../../components/common/Icons'
import { useAndroidStore } from '../../stores/android-store'
import { androidSerialFromHostId, useHostEntries } from './host-entries'
import { useHostTerminalCounts } from './host-terminals'
import './hosts.css'

/** Right end of the Tab strip on the hosts page, in place of the general create menu. */
export function HostTabActions({
  hostId,
  compact = false,
  onNewTerminal,
  onFocusGroup,
}: {
  hostId: string
  compact?: boolean
  onNewTerminal: () => void
  onFocusGroup?: () => void
}): React.ReactElement {
  const counts = useHostTerminalCounts()
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const entry = useHostEntries().find((item) => item.id === hostId)
  const target = entry && hostDesktopTarget(entry.id, ref)
  const desktops = useDesktopKeepAliveStore(
    (s) =>
      Object.values(s.parked).filter((tab) => {
        const id = hostIdFromScope(tab.tabScope)
        return id && id !== hostId
      }).length,
  )
  const androidSerial = androidSerialFromHostId(hostId)
  const androidOnline = useAndroidStore(
    (s) =>
      Boolean(androidSerial) &&
      s.adbAvailable !== false &&
      s.physicalDevices.some((item) => item.serial === androidSerial && item.state === 'device'),
  )
  const others = Object.entries(counts).reduce(
    (sum, [id, count]) => (id === hostId ? sum : sum + count),
    0,
  )
  const canOpenTerminal = Boolean(target || hostId === LOCAL_HOST_ID || androidOnline)
  const label = androidOnline ? '新建 ADB Shell' : target ? '新建 SSH 终端' : '新建本机终端'
  const background = [others && others + ' 个终端', desktops && desktops + ' 个桌面']
    .filter(Boolean)
    .join('、')
  return (
    <>
      {canOpenTerminal && (
        <button
          type="button"
          className="hosts-btn hosts-tab-new"
          aria-label={label}
          title={label}
          onClick={() => {
            onFocusGroup?.()
            onNewTerminal()
          }}
        >
          <IconPlus size={12} /> {!compact && label}
        </button>
      )}
      {target && (
        <RemoteDesktopLaunchButton
          key={target.hostKey}
          target={target}
          compact={compact}
          onFocusGroup={onFocusGroup}
        />
      )}
      {background && (
        <span
          className="hosts-tab-background"
          title={'其他 ' + background + '保活，切回对应主机或设备即可继续使用'}
        >
          其他 {background}保活
        </span>
      )}
    </>
  )
}
