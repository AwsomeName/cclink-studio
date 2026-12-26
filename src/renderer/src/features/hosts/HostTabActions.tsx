import { LOCAL_HOST_ID } from '@shared/hosts'
import { IconPlus } from '../../components/common/Icons'
import { useAndroidStore } from '../../stores/android-store'
import { androidSerialFromHostId } from './host-entries'
import { useHostTerminalCounts } from './host-terminals'
import { useHostsStore } from './hosts-store'
import './hosts.css'

/** Right end of the Tab strip on the hosts page, in place of the general create menu. */
export function HostTabActions({
  hostId,
  onNewTerminal,
  onFocusGroup,
}: {
  hostId: string
  onNewTerminal: () => void
  onFocusGroup?: () => void
}): React.ReactElement {
  const counts = useHostTerminalCounts()
  const ssh = useHostsStore((s) => s.snapshot?.hosts.some((host) => host.id === hostId))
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
  const canOpenTerminal = Boolean(ssh || hostId === LOCAL_HOST_ID || androidOnline)
  const label = androidOnline ? '新建 ADB Shell' : ssh ? '新建 SSH 终端' : '新建本机终端'
  return (
    <>
      {canOpenTerminal && (
        <button
          type="button"
          className="hosts-btn hosts-tab-new"
          onClick={() => {
            onFocusGroup?.()
            onNewTerminal()
          }}
        >
          <IconPlus size={12} /> {label}
        </button>
      )}
      {others > 0 && (
        <span className="hosts-tab-background" title="切回对应主机或设备即可继续使用">
          其他 {others} 个终端保活
        </span>
      )}
    </>
  )
}
