import { TabQuickTools } from '../../components/workbench/TabQuickTools'
import type { BackgroundAction } from '../../components/workbench/TabCreateMenu'
import { resolveDesktopEntry } from '../remote-desktop/desktop-entry'
import { returnToSession } from '../remote-desktop/open-host-desktop'
import { useDesktopSessionStore, desktopStatusLabel } from '../remote-desktop/desktop-session-store'
import { useTabStore } from '../../stores/tab-store'
import { useTerminalStore } from '../../stores/terminal-store'
import { IconMonitor, IconTerminal } from '../../components/common/Icons'
import { selectHost } from './navigation'
import { runningTerminalHost } from './host-terminals'
import { useDesktopKeepAliveStore } from '../remote-desktop/desktop-keep-alive'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { hostIdFromScope, hostScope, LOCAL_HOST_ID } from '@shared/hosts'
import { useAndroidStore } from '../../stores/android-store'
import { androidSerialFromHostId, useHostEntries } from './host-entries'
import './hosts.css'

/** Right end of the Tab strip on the hosts page, in place of the general create menu. */
export function HostTabActions({
  hostId,
  collapsed,
  hideDesktop,
  onNewTerminal,
  onFocusGroup,
}: {
  hostId: string
  collapsed?: boolean
  hideDesktop?: boolean
  onNewTerminal: () => void
  onFocusGroup?: () => void
}): React.ReactElement {
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const entries = useHostEntries()
  const entry = resolveDesktopEntry(ref, hostScope(hostId))
  const target = entry.kind === 'host'
  const tabs = useTabStore((s) => s.tabs)
  const access = useTerminalStore((s) => s.accessBySessionId)
  const parked = useDesktopKeepAliveStore((s) => s.parked)
  const sessions = useDesktopSessionStore((s) => s.sessions)
  const background: BackgroundAction[] = []
  for (const tab of tabs) {
    const id = runningTerminalHost(tab, access)
    if (!id || id === hostId) continue
    const name = entries.find((item) => item.id === id)?.name ?? id
    background.push({
      id: tab.id,
      label: tab.title,
      subtitle: name + ' · 运行中 · 点击切回',
      icon: <IconTerminal size={15} />,
      action: () => {
        selectHost(id, name)
        useTabStore.getState().activateTab(tab.id)
      },
    })
  }
  const terminals = background.length
  const desktopsByHost = new Map<string, number>()
  for (const tab of Object.values(parked)) {
    const id = hostIdFromScope(tab.tabScope)
    if (id) desktopsByHost.set(id, (desktopsByHost.get(id) ?? 0) + 1)
  }
  for (const tab of Object.values(parked)) {
    const id = hostIdFromScope(tab.tabScope)
    if (!id || id === hostId) continue
    const name = entries.find((item) => item.id === id)?.name ?? tab.desktopTarget?.hostName ?? id
    const view = sessions[tab.id]
    background.push({
      id: tab.id,
      label:
        name +
        ' · 远程桌面' +
        ((desktopsByHost.get(id) ?? 0) > 1 ? ' · ' + (view?.deviceName || tab.title) : ''),
      subtitle: (view ? desktopStatusLabel(view) : '后台保活') + ' · 点击切回',
      icon: <IconMonitor size={15} />,
      action: () => void returnToSession(tab),
    })
  }
  const desktops = background.length - terminals
  const androidSerial = androidSerialFromHostId(hostId)
  const androidOnline = useAndroidStore(
    (s) =>
      Boolean(androidSerial) &&
      s.adbAvailable !== false &&
      s.physicalDevices.some((item) => item.serial === androidSerial && item.state === 'device'),
  )
  const canOpenTerminal = Boolean(target || hostId === LOCAL_HOST_ID || androidOnline)
  const label = androidOnline ? '新建 ADB Shell' : target ? '新建 SSH 终端' : '新建本机终端'
  const summary = [terminals && terminals + ' 个终端', desktops && desktops + ' 个桌面']
    .filter(Boolean)
    .join('、')
  return (
    <TabQuickTools
      entry={entry}
      collapsed={collapsed}
      hideDesktop={hideDesktop}
      onNewTerminal={onNewTerminal}
      onFocusGroup={onFocusGroup}
      host={{
        terminal: canOpenTerminal ? label : undefined,
        background,
        summary: summary ? '其他 ' + summary + '保活' : '',
      }}
    />
  )
}
