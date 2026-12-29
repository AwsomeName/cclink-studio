import { macKeyboard } from '@shared/keybindings'
import { useSettingsStore } from '../../stores/settings-store'
import { useCallback, useRef, useState } from 'react'
import type { TabType } from '../../types'
import { FloatingSurface } from '../common/FloatingSurface'
import {
  IconFile,
  IconFolder,
  IconGlobe,
  IconHistory,
  IconMonitor,
  IconPlus,
  IconReopen,
  IconTerminal,
} from '../common/Icons'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import { useCommandStore, type Command } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../common/Toast'
import { RecentlyClosedMenu } from './RecentlyClosedMenu'

export interface TabCreateHandlers {
  onNewDocument: () => void
  onNewBrowser: () => void
  localDesktop?: boolean
  onNewDesktop: () => void
  onOpenLocalFile: () => void
  onBrowseLocalFolder: () => void
  onNewTerminal: () => void
}

export interface TabCreateMenuProps extends TabCreateHandlers {
  activeTabType?: TabType
  onFocusGroup?: () => void
}

interface CreateMenuItem {
  id: string
  label: string
  subtitle?: string
  icon: React.ReactElement
  shortcut: string | null
  enabled: boolean
  reason?: string
  action: () => void
}

function resolveCommandAvailability(
  commands: readonly Command[],
  commandId: string,
): { enabled: boolean; reason?: string } {
  const command = commands.find((candidate) => candidate.id === commandId)
  if (!command?.enabled) return { enabled: true }
  const result = command.enabled({ source: 'toolbar' })
  return typeof result === 'boolean' ? { enabled: result } : result
}

/** 切页栏「＋」新建菜单按钮；首页折叠时也在页面顶栏复用。 */
export function TabCreateMenu({
  onNewDocument,
  onNewBrowser,
  localDesktop,
  onNewDesktop,
  onOpenLocalFile,
  onBrowseLocalFolder,
  onNewTerminal,
  activeTabType,
  onFocusGroup,
}: TabCreateMenuProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const initialFocusRef = useRef<HTMLButtonElement>(null)

  const commands = useCommandStore((state) => state.commands)
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const showToast = useToastStore((state) => state.show)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const storeActiveTabType = useTabStore(
    (state) => state.tabs.find((tab) => tab.id === state.activeTabId)?.type,
  )
  const batches = useRecentlyClosedStore((state) => state.batches)
  const storeWorkspaceKey = useRecentlyClosedStore((state) => state.workspaceKey)
  const unseen = useRecentlyClosedStore((state) => state.unseen)

  const visibleBatches = storeWorkspaceKey === workspaceRefKey(activeWorkspaceRef) ? batches : []
  const workspaceHistory = useTabStore((state) => state.tabScope === undefined)
  const showUnseenDot = workspaceHistory && unseen && visibleBatches.length > 0

  const newTabShortcut = useCommandShortcutLabel('workbench.newTab')
  const newBrowserShortcut = useCommandShortcutLabel('browser.newTab')
  const newMarkdownShortcut = useCommandShortcutLabel('editor.newMarkdown')
  const newTerminalShortcut = useCommandShortcutLabel('terminal.newTab')
  const newDesktopShortcut = useCommandShortcutLabel('desktop.newTab')
  const reopenShortcut = useCommandShortcutLabel('workbench.reopenClosedTab')

  const effectiveTabType = activeTabType ?? storeActiveTabType
  const terminalFirst = useSettingsStore(
    (s) => macKeyboard() && s.settings.macNewTabTarget === 'terminal',
  )
  const newTabCreatesBrowser = effectiveTabType === 'browser'

  const browserAvailability = resolveCommandAvailability(commands, 'browser.newTab')
  const markdownAvailability = resolveCommandAvailability(commands, 'editor.newMarkdown')
  // The registered terminal command depends on the current device probe.
  useWorkspaceStore((state) => state.remoteStatus)
  const terminalAvailability = resolveCommandAvailability(commands, 'terminal.newTab')
  const desktopAvailability = resolveCommandAvailability(commands, 'desktop.newTab')
  const reopenAvailability = resolveCommandAvailability(commands, 'workbench.reopenClosedTab')

  const closeAndReturnFocus = useCallback((): void => {
    setOpen(false)
    buttonRef.current?.focus({ preventScroll: true })
  }, [])

  const runCreateAction = (handler: () => void): void => {
    onFocusGroup?.()
    setOpen(false)
    handler()
  }

  const primaryItems: CreateMenuItem[] = [
    {
      id: 'browser',
      label: '网页',
      icon: <IconGlobe size={15} />,
      shortcut: newTabCreatesBrowser ? (newTabShortcut ?? newBrowserShortcut) : newBrowserShortcut,
      enabled: browserAvailability.enabled,
      reason: browserAvailability.reason,
      action: () => runCreateAction(onNewBrowser),
    },
    {
      id: 'markdown',
      label: 'Markdown',
      icon: <IconFile size={14} />,
      shortcut:
        !newTabCreatesBrowser && !terminalFirst
          ? (newTabShortcut ?? newMarkdownShortcut)
          : newMarkdownShortcut,
      enabled: markdownAvailability.enabled,
      reason: markdownAvailability.reason,
      action: () => runCreateAction(onNewDocument),
    },
    {
      id: 'terminal',
      label: '终端',
      icon: <IconTerminal size={15} />,
      shortcut:
        !newTabCreatesBrowser && terminalFirst
          ? (newTabShortcut ?? newTerminalShortcut)
          : newTerminalShortcut,
      enabled: terminalAvailability.enabled,
      reason: terminalAvailability.reason,
      action: () => runCreateAction(onNewTerminal),
    },
    {
      id: 'desktop',
      label: localDesktop ? '桌面 / 屏幕预览' : '远程桌面',
      subtitle: localDesktop ? '本机 / VNC' : undefined,
      icon: <IconMonitor size={15} />,
      shortcut: newDesktopShortcut,
      enabled: desktopAvailability.enabled,
      reason: desktopAvailability.reason,
      action: () => runCreateAction(onNewDesktop),
    },
  ]

  const localItems: CreateMenuItem[] = [
    {
      id: 'file.openLocal',
      label: '打开文件…',
      subtitle: '本机',
      icon: <IconFile size={15} />,
      shortcut: useCommandShortcutLabel('file.openLocal'),
      ...resolveCommandAvailability(commands, 'file.openLocal'),
      action: () => runCreateAction(onOpenLocalFile),
    },
    {
      id: 'folder.browseLocal',
      label: '打开文件夹…',
      subtitle: '本机',
      icon: <IconFolder size={15} />,
      shortcut: useCommandShortcutLabel('folder.browseLocal'),
      ...resolveCommandAvailability(commands, 'folder.browseLocal'),
      action: () => runCreateAction(onBrowseLocalFolder),
    },
  ]
  const secondaryItems: CreateMenuItem[] = [
    {
      id: 'reopen',
      label: '重新打开关闭的标签',
      icon: <IconReopen size={15} />,
      shortcut: reopenShortcut,
      enabled: reopenAvailability.enabled,
      reason: reopenAvailability.reason,
      action: () => {
        onFocusGroup?.()
        setOpen(false)
        void executeCommand('workbench.reopenClosedTab', { source: 'toolbar' }).then((result) => {
          if (!result.ok && result.message) showToast(result.message, 'error')
        })
      },
    },
    {
      id: 'recent',
      label: '最近关闭…',
      icon: <IconHistory size={15} />,
      shortcut: null,
      enabled: workspaceHistory,
      reason: workspaceHistory ? undefined : '仅记录项目工作台关闭的标签',
      action: () => {
        onFocusGroup?.()
        setOpen(false)
        useRecentlyClosedStore.getState().markSeen()
        setRecentOpen(true)
      },
    },
  ]

  const firstEnabledId = [...primaryItems, ...localItems, ...secondaryItems].find(
    (item) => item.enabled,
  )?.id

  const renderMenuItem = (item: CreateMenuItem): React.ReactElement => {
    const title = !item.enabled
      ? (item.reason ?? `${item.label}当前不可用`)
      : item.shortcut
        ? `${item.label}（${item.shortcut}）`
        : item.label
    return (
      <span
        key={item.id}
        className={`tab-create-menu-item-wrap${!item.enabled ? ' disabled' : ''}`}
        title={!item.enabled ? title : undefined}
      >
        <button
          ref={item.id === firstEnabledId ? initialFocusRef : undefined}
          type="button"
          role="menuitem"
          tabIndex={-1}
          className="tab-create-menu-item"
          disabled={!item.enabled}
          title={title}
          aria-label={item.label}
          onClick={() => {
            if (item.enabled) item.action()
          }}
        >
          {item.icon}
          <span className="tab-create-menu-label">
            {item.label}
            {item.subtitle && <small>{item.subtitle}</small>}
          </span>
          {item.shortcut && <kbd className="tab-create-menu-shortcut">{item.shortcut}</kbd>}
        </button>
      </span>
    )
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="tab-create-button tab-create-plus-button"
        title="新建"
        aria-label="新建"
        aria-haspopup="menu"
        aria-expanded={open || recentOpen}
        onClick={() => {
          if (open) {
            setOpen(false)
            return
          }
          onFocusGroup?.()
          setRecentOpen(false)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            onFocusGroup?.()
            setRecentOpen(false)
            setOpen(true)
          }
        }}
      >
        <IconPlus size={14} />
        {showUnseenDot && <span className="recently-closed-dot" aria-hidden="true" />}
      </button>
      <FloatingSurface
        open={open}
        anchorRef={buttonRef}
        initialFocusRef={initialFocusRef}
        placement="bottom-start"
        gap={6}
        className="tab-create-menu-popover"
        onRequestClose={closeAndReturnFocus}
      >
        <div
          role="menu"
          aria-label="新建"
          onKeyDown={(event) => {
            if (event.key === 'Escape' || event.key === 'Tab') {
              event.preventDefault()
              closeAndReturnFocus()
              return
            }
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                'button[role="menuitem"]:not(:disabled)',
              ),
            )
            if (!items.length) return
            const currentIdx = items.indexOf(document.activeElement as HTMLButtonElement)
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const delta = event.key === 'ArrowDown' ? 1 : -1
              const nextIdx =
                currentIdx === -1
                  ? delta > 0
                    ? 0
                    : items.length - 1
                  : (currentIdx + delta + items.length) % items.length
              items[nextIdx]?.focus()
              return
            }
            if (event.key === 'Home') {
              event.preventDefault()
              items[0]?.focus()
              return
            }
            if (event.key === 'End') {
              event.preventDefault()
              items[items.length - 1]?.focus()
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              ;(document.activeElement as HTMLButtonElement | null)?.click()
            }
          }}
        >
          {primaryItems.map(renderMenuItem)}
          <div className="tab-create-menu-divider" role="separator" />
          {localItems.map(renderMenuItem)}
          <div className="tab-create-menu-divider" role="separator" />
          {secondaryItems.map(renderMenuItem)}
        </div>
      </FloatingSurface>
      <RecentlyClosedMenu
        open={workspaceHistory && recentOpen}
        onOpenChange={setRecentOpen}
        anchorRef={buttonRef}
        hideTrigger
      />
    </>
  )
}
