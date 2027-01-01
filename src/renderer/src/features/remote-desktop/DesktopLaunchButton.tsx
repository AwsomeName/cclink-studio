import { useRef } from 'react'
import { workspaceRefKey, workspaceRefLabel } from '@shared/workspace-ref'
import { useCommandStore } from '../../stores/command-store'
import { useToastStore } from '../../components/common/Toast'
import { useTabStore } from '../../stores/tab-store'
import {
  useDesktopSessionStore,
  desktopStatusLabel,
  isDesktopSessionLive,
} from './desktop-session-store'
import { findLocalDesktopTab } from './open-local-desktop'
import { IconMonitor } from '../../components/common/Icons'
import { dotState } from './desktop-controls'
import type { DesktopSessionView } from './desktop-session-store'
import {
  disconnectLabel,
  connectionId,
  type DesktopEntry,
  type DesktopContext,
} from './desktop-entry'
import type { Tab } from '../../types'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../context-actions/context-menu-trigger'

export function DesktopLaunchButton({
  entry,
  tab,
  view,
  elsewhere = false,
  compact = true,
  refresh,
  onFocusGroup,
  device,
}: {
  entry: Exclude<DesktopEntry, { kind: 'unsupported' }>
  tab?: Tab
  view?: DesktopSessionView
  elsewhere?: boolean
  compact?: boolean
  refresh?: () => void
  onFocusGroup?: () => void
  device?: { id: string; host: string; port: number } | null
}): React.ReactElement {
  const host = entry.kind === 'host' ? entry.target : undefined
  const { workspaceRef, tabScope } = entry.kind === 'host' ? entry.target : entry
  const capture = entry.kind === 'workspace' && entry.capture
  const label = capture ? '桌面' : '远程桌面'
  const name = host?.hostName || view?.deviceName || (capture ? '本机屏幕' : 'VNC 桌面')
  const dot = elsewhere ? 'parked' : view ? dotState(view) : 'idle'
  const status = elsewhere
    ? '他处保活'
    : view && view.phase !== 'idle'
      ? desktopStatusLabel(view)
      : '未连接'
  const reconnect = dot === 'interrupted' && view?.mode !== 'local-capture'
  const primary = reconnect ? '重新连接' : dot !== 'idle' ? '切回桌面标签' : '连接当前桌面'
  const location = tab?.tabScope
    ? '主机「' + (tab.desktopTarget?.hostName || tab.title) + '」'
    : tab?.workspaceRef
      ? '项目「' + workspaceRefLabel(tab.workspaceRef) + '」'
      : ''
  const targetName = host ? '「' + name + '」远程桌面' : name
  const hint = elsewhere
    ? '切回' + location + '的远程桌面 · ' + status
    : view && isDesktopSessionLive(view)
      ? '切回' + targetName + ' · ' + view.endpoint + ' · ' + status
      : reconnect
        ? '重新连接' + targetName + ' · ' + view?.endpoint
        : dot === 'interrupted'
          ? '切回屏幕预览 · 已中断，请重新选择来源'
          : host
            ? device
              ? '打开' + targetName + ' · ' + device.host + ':' + device.port
              : '连接' + targetName + ' · 首次需确认地址'
            : capture
              ? '打开本机屏幕 / 窗口预览，或连接远程 VNC 桌面'
              : '打开远程 VNC 桌面'
  const pressed = useRef<DesktopContext | null>(null)
  const contextTarget = (): DesktopContext => ({
    kind: 'desktop-entry',
    workspaceKey: workspaceRefKey(workspaceRef),
    tabScope,
    hostKey: host?.hostKey,
    tabId: tab?.id,
    connectionId: tab && connectionId(tab.id),
    deviceId: device?.id,
    heading: name + ' · ' + status,
    primary,
    disconnect: disconnectLabel(view),
    elsewhere,
  })
  return (
    <button
      type="button"
      className={`remote-desktop-launch ${capture ? 'local' : ''} ${compact ? 'tab-create-button icon-only' : 'hosts-btn'}`}
      data-state={dot}
      title={hint}
      aria-label={hint}
      onMouseEnter={refresh}
      onFocus={refresh}
      onPointerDown={(event) => {
        if (event.button === 0) pressed.current = contextTarget()
      }}
      onPointerCancel={() => {
        pressed.current = null
      }}
      onClick={(event) => {
        const target = (event.detail && pressed.current) || contextTarget()
        pressed.current = null
        if (!target.tabId) onFocusGroup?.()
        void useCommandStore
          .getState()
          .executeCommand('desktop.newTab', { source: 'toolbar', target })
          .then((result) => {
            if (!result.ok) useToastStore.getState().show(result.message ?? '桌面打开失败', 'error')
          })
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        useContextMenuStore.getState().show({
          target: contextTarget(),
          x: event.clientX,
          y: event.clientY,
          focusReturn: event.currentTarget,
        })
      }}
      onKeyDown={(event) => {
        if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
        event.preventDefault()
        useContextMenuStore
          .getState()
          .show(buildKeyboardContextMenuInput(contextTarget(), event.currentTarget))
      }}
    >
      <IconMonitor size={15} />
      {!compact && label}
      {dot !== 'idle' && <span className={'remote-desktop-dot ' + dot} aria-hidden="true" />}
    </button>
  )
}

export function LocalDesktopLaunchButton({
  entry,
  onFocusGroup,
}: {
  entry: Extract<DesktopEntry, { kind: 'workspace' }>
  onFocusGroup?: () => void
}) {
  const tabs = useTabStore((s) => s.tabs)
  const active = useTabStore((s) => s.activeTabId)
  const sessions = useDesktopSessionStore((s) => s.sessions)
  const tab = findLocalDesktopTab(
    entry.workspaceRef,
    tabs,
    active,
    sessions,
    entry.tabScope,
    entry.capture,
  )
  return (
    <DesktopLaunchButton
      entry={entry}
      tab={tab}
      view={tab && sessions[tab.id]}
      onFocusGroup={onFocusGroup}
    />
  )
}
