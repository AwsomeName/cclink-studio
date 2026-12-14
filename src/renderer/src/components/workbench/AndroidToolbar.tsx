import type { AndroidDeviceInfo } from '@shared/ipc/android'
import {
  useAndroidStore,
  type DeviceMode,
  type PhysicalDeviceInfo,
} from '../../stores/android-store'
import { IconBrowserBack, IconHome } from '../common/Icons'
import { PageBar } from './PageBar'

export function describeAndroidToolbarStatus(input: {
  deviceMode: DeviceMode
  mirrorConnected: boolean
  deviceInfo: AndroidDeviceInfo | null
  physicalDevices: readonly PhysicalDeviceInfo[]
}): {
  connected: boolean
  deviceName: string
  statusLabel: string
} {
  const connected = input.deviceMode === 'physical' && input.mirrorConnected
  const infoName = [input.deviceInfo?.manufacturer?.trim(), input.deviceInfo?.model?.trim()]
    .filter((part): part is string => Boolean(part))
    .reduce<string[]>((acc, part) => {
      if (acc.length > 0 && part.toLowerCase().startsWith(acc[0].toLowerCase())) return [part]
      acc.push(part)
      return acc
    }, [])
    .join(' ')
  const fallbackDevice =
    input.physicalDevices.find((device) => device.state === 'device') ?? input.physicalDevices[0]
  const deviceName =
    infoName || fallbackDevice?.model?.trim() || fallbackDevice?.serial?.trim() || 'Android 设备'
  return {
    connected,
    deviceName,
    statusLabel: connected ? '已连接' : '未连接',
  }
}

function AndroidRecentIcon(): React.ReactElement {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3.2" y="3.5" width="8.3" height="8.3" rx="1.4" />
      <path d="M6.2 13.2h5.4a1.4 1.4 0 0 0 1.4-1.4V6.4" />
    </svg>
  )
}

function AndroidVolumeIcon({ plus }: { plus: boolean }): React.ReactElement {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 6.2H5l3.2-2.6v8.8L5 9.8H2.5z" />
      <path d="M10.8 8h3.2" />
      {plus && <path d="M12.4 6.4v3.2" />}
    </svg>
  )
}

function AndroidPowerIcon(): React.ReactElement {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 2.4v5.1" />
      <path d="M4.8 4.4a5 5 0 1 0 6.4 0" />
    </svg>
  )
}

/** Android 真机本页栏：左导航，中设备名与连接状态，右音量与电源。 */
export function AndroidToolbar(): React.ReactElement {
  const deviceMode = useAndroidStore((s) => s.deviceMode)
  const mirrorConnected = useAndroidStore((s) => s.mirrorConnected)
  const deviceInfo = useAndroidStore((s) => s.deviceInfo)
  const physicalDevices = useAndroidStore((s) => s.physicalDevices)
  const { connected, deviceName, statusLabel } = describeAndroidToolbarStatus({
    deviceMode,
    mirrorConnected,
    deviceInfo,
    physicalDevices,
  })

  const handleKey = async (key: string): Promise<void> => {
    if (!connected) return
    try {
      await window.cclinkStudio.android.pressKey(key)
    } catch (err) {
      console.error(`按键 ${key} 失败:`, err)
    }
  }

  return (
    <PageBar
      className="android-page-bar"
      title={`${deviceName} · ${statusLabel}`}
      left={
        <>
          <button
            type="button"
            className="page-bar-button"
            title="返回"
            aria-label="返回"
            disabled={!connected}
            onClick={() => void handleKey('back')}
          >
            <IconBrowserBack size={15} />
          </button>
          <button
            type="button"
            className="page-bar-button"
            title="桌面"
            aria-label="桌面"
            disabled={!connected}
            onClick={() => void handleKey('home')}
          >
            <IconHome size={15} />
          </button>
          <button
            type="button"
            className="page-bar-button"
            title="最近任务"
            aria-label="最近任务"
            disabled={!connected}
            onClick={() => void handleKey('recent')}
          >
            <AndroidRecentIcon />
          </button>
        </>
      }
      right={
        <>
          <button
            type="button"
            className="page-bar-button collapsible"
            title="减小音量"
            aria-label="减小音量"
            disabled={!connected}
            onClick={() => void handleKey('volume_down')}
          >
            <AndroidVolumeIcon plus={false} />
            <span className="page-bar-label">音量−</span>
          </button>
          <button
            type="button"
            className="page-bar-button collapsible"
            title="增大音量"
            aria-label="增大音量"
            disabled={!connected}
            onClick={() => void handleKey('volume_up')}
          >
            <AndroidVolumeIcon plus />
            <span className="page-bar-label">音量+</span>
          </button>
          <button
            type="button"
            className="page-bar-button collapsible"
            title="电源"
            aria-label="电源"
            disabled={!connected}
            onClick={() => void handleKey('power')}
          >
            <AndroidPowerIcon />
            <span className="page-bar-label">电源</span>
          </button>
        </>
      }
    >
      <span className={`page-bar-dot${connected ? ' connected' : ''}`} aria-hidden="true" />
      <span className="page-bar-text">{deviceName}</span>
      <span className="page-bar-status">{statusLabel}</span>
    </PageBar>
  )
}
