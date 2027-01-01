import { macKeyboard } from '@shared/keybindings'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { LocalDesktopLaunchButton } from '../../features/remote-desktop/DesktopLaunchButton'
import { RemoteDesktopLaunchButton } from '../../features/remote-desktop/RemoteDesktopLaunchButton'
import type { DesktopEntry } from '../../features/remote-desktop/desktop-entry'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useSettingsStore } from '../../stores/settings-store'
import type { TabType } from '../../types'
import { IconGlobe, IconTerminal } from '../common/Icons'
import { TabCreateMenu, type BackgroundAction, type ProjectMenuActions } from './TabCreateMenu'
import { resolveCommandAvailability } from './tab-command-availability'

export interface TabCreateHandlers extends ProjectMenuActions {
  onNewBrowser: () => void
  onNewTerminal: () => void
}
interface HostTools {
  terminal?: string
  background: BackgroundAction[]
  summary: string
}
type Props = {
  entry: DesktopEntry
  collapsed?: boolean
  hideDesktop?: boolean
  activeTabType?: TabType
  onFocusGroup?: () => void
} & (
  | { host: HostTools; project?: never; onNewTerminal: () => void }
  | { project: TabCreateHandlers; host?: never; onNewTerminal?: never }
)
export function TabQuickTools({
  entry,
  collapsed = false,
  hideDesktop,
  host,
  project,
  onNewTerminal,
  activeTabType,
  onFocusGroup,
}: Props) {
  const commands = useCommandStore((s) => s.commands)
  useWorkspaceStore((s) => s.remoteStatus)
  const current = useTabStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.type)
  const browser = (activeTabType ?? current) === 'browser'
  const terminalFirst = useSettingsStore(
    (s) => macKeyboard() && s.settings.macNewTabTarget === 'terminal',
  )
  const newTab = useCommandShortcutLabel('workbench.newTab')
  const webKey = useCommandShortcutLabel('browser.newTab')
  const terminalKey = useCommandShortcutLabel('terminal.newTab')
  const markdownKey = useCommandShortcutLabel('editor.newMarkdown')
  const markdownShortcut = !browser && !terminalFirst ? (newTab ?? markdownKey) : markdownKey
  const remote = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'remote')
  const terminal = host ? host.terminal : remote ? '新建远程终端' : '新建本机终端'
  function quickAction(
    type: 'browser' | 'terminal',
    label: string,
    shortcut: string | null,
    action: () => void,
  ) {
    return {
      id: type,
      label,
      shortcut,
      action,
      icon: type === 'browser' ? <IconGlobe size={15} /> : <IconTerminal size={15} />,
      ...resolveCommandAvailability(commands, type + '.newTab'),
    }
  }
  const quick = [
    ...(project
      ? [
          quickAction(
            'browser',
            '新建网页',
            browser ? (newTab ?? webKey) : webKey,
            project.onNewBrowser,
          ),
        ]
      : []),
    ...(terminal
      ? [
          quickAction(
            'terminal',
            terminal,
            !browser && terminalFirst ? (newTab ?? terminalKey) : terminalKey,
            project ? project.onNewTerminal : onNewTerminal,
          ),
        ]
      : []),
  ]
  function tool({
    id: type,
    label,
    shortcut,
    action,
    icon,
    enabled,
    reason,
  }: ReturnType<typeof quickAction>) {
    const title = enabled
      ? label + (shortcut ? '（' + shortcut + '）' : '')
      : reason || label + '当前不可用'
    const button = (
      <button
        type="button"
        key={type}
        className={'tab-create-button tab-new-' + type}
        title={title}
        disabled={!enabled}
        aria-label={label}
        aria-description={enabled ? undefined : title}
        onClick={() => {
          onFocusGroup?.()
          action()
        }}
      >
        {icon}
        {host && <span className="tab-tool-sr">{label}</span>}
      </button>
    )
    return enabled ? (
      button
    ) : (
      <span key={type} className="tab-tool-disabled" title={title}>
        {button}
      </span>
    )
  }
  const hasHost = entry.kind === 'host'
  return (
    <div className="tab-quick-tools" role="group" aria-label="标签工具">
      {!collapsed && quick.map(tool)}
      {!hideDesktop &&
        (hasHost ? (
          <RemoteDesktopLaunchButton
            key={entry.target.hostKey}
            target={entry.target}
            compact
            onFocusGroup={onFocusGroup}
          />
        ) : entry.kind === 'workspace' ? (
          <LocalDesktopLaunchButton entry={entry} onFocusGroup={onFocusGroup} />
        ) : null)}
      {host ? (
        <TabCreateMenu
          quick={collapsed ? quick : []}
          hasHost={hasHost}
          background={host.background}
          summary={host.summary}
          markdownShortcut={null}
          onFocusGroup={onFocusGroup}
        />
      ) : (
        <TabCreateMenu
          project={project}
          quick={collapsed ? quick : []}
          hasHost={hasHost}
          markdownShortcut={markdownShortcut}
          onFocusGroup={onFocusGroup}
        />
      )}
    </div>
  )
}
