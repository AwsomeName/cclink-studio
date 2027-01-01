import { useCallback, useRef, useState } from 'react'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconFile, IconFolder, IconMonitor, IconReopen, IconHistory } from '../common/Icons'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import { useCommandStore } from '../../stores/command-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { useToastStore } from '../common/Toast'
import { RecentlyClosedMenu } from './RecentlyClosedMenu'
import {
  EntryIcon,
  entryFilePath,
  formatClosedTime,
  restoreBatch,
  useClosedBatches,
} from './closed-tab-menu-items'
import { resolveCommandAvailability } from './tab-command-availability'

export interface ProjectMenuActions {
  onNewDocument: () => void
  onOpenLocalFile: () => void
  onBrowseLocalFolder: () => void
}
export interface BackgroundAction {
  id: string
  label: string
  subtitle: string
  icon: React.ReactElement
  action: () => void
}

interface CreateMenuItem {
  id: string
  label: string
  subtitle?: string
  icon: React.ReactElement
  batchId?: string
  badge?: string
  shortcut: string | null
  enabled: boolean
  reason?: string
  action: () => void
}

type MenuProps = {
  quick?: CreateMenuItem[]
  onFocusGroup?: () => void
  hasHost: boolean
  markdownShortcut: string | null
} & (
  | { project: ProjectMenuActions; background?: never; summary?: never }
  | { project?: never; background: BackgroundAction[]; summary: string }
)
export function TabCreateMenu({
  quick = [],
  project,
  background,
  summary,
  onFocusGroup,
  hasHost,
  markdownShortcut,
}: MenuProps) {
  const [open, setOpen] = useState(false)
  const [recentOpen, setRecentOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const initialFocusRef = useRef<HTMLButtonElement>(null)

  const commands = useCommandStore((state) => state.commands)
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const showToast = useToastStore((state) => state.show)

  const remote = useWorkspaceStore((s) => s.activeWorkspaceRef.kind === 'remote')
  const workspaceHistory = useTabStore((s) => s.tabScope === undefined) && !!project
  const { visibleBatches, missingFiles, restoring, matches, total } = useClosedBatches(
    open && workspaceHistory,
    5,
  )
  const unseen = useRecentlyClosedStore((s) => s.unseen)
  const showUnseenDot = workspaceHistory && unseen && total > 0
  const reopenShortcut = useCommandShortcutLabel('workbench.reopenClosedTab')
  const fileShortcut = useCommandShortcutLabel('file.openLocal')
  const folderShortcut = useCommandShortcutLabel('folder.browseLocal')
  const showMenu = () => {
    onFocusGroup?.()
    if (workspaceHistory && matches) useRecentlyClosedStore.getState().markSeen()
    setRecentOpen(false)
    setOpen(true)
  }
  const closeAndReturnFocus = useCallback((): void => {
    setOpen(false)
    buttonRef.current?.focus({ preventScroll: true })
  }, [])

  const runCreateAction = (handler: () => void): void => {
    onFocusGroup?.()
    setOpen(false)
    handler()
  }

  const primaryItems: CreateMenuItem[] = quick.map((item) => ({
    ...item,
    label: item.id === 'terminal' && project ? '新建终端' : item.label,
    action: () => runCreateAction(item.action),
  }))
  if (project)
    primaryItems.push({
      id: 'markdown',
      label: '新建 Markdown',
      icon: <IconFile size={15} />,
      shortcut: markdownShortcut,
      ...resolveCommandAvailability(commands, 'editor.newMarkdown'),
      action: () => runCreateAction(project.onNewDocument),
    })
  primaryItems.push({
    id: 'other',
    label: '连接其他 VNC…',
    subtitle: hasHost ? '手动填写地址，不影响当前主机桌面' : undefined,
    icon: <IconMonitor size={15} />,
    shortcut: null,
    ...resolveCommandAvailability(commands, 'desktop.connectOther'),
    action: () =>
      runCreateAction(() => {
        void executeCommand('desktop.connectOther', { source: 'toolbar' }).then((result) => {
          if (!result.ok) showToast(result.message ?? '无法打开 VNC', 'error')
        })
      }),
  })
  const localItems: CreateMenuItem[] = project
    ? [
        {
          id: 'file',
          label: '打开文件…',
          icon: <IconFile size={15} />,
          shortcut: fileShortcut,
          ...resolveCommandAvailability(commands, 'file.openLocal'),
          action: () => runCreateAction(project.onOpenLocalFile),
        },
        {
          id: 'folder',
          label: '打开文件夹…',
          icon: <IconFolder size={15} />,
          shortcut: folderShortcut,
          ...resolveCommandAvailability(commands, 'folder.browseLocal'),
          action: () => runCreateAction(project.onBrowseLocalFolder),
        },
      ]
    : []
  const secondaryItems: CreateMenuItem[] = visibleBatches.map((batch, index) => {
    const entry = batch.entries[0]
    const multi = batch.entries.length > 1
    const path = entryFilePath(entry)
    const missing = !multi && !!path && missingFiles.has(path)
    const busy = batch.entries.some((e) => restoring.has(e.id))
    const reason = missing ? '文件已不存在' : busy ? '正在恢复' : undefined
    return {
      id: batch.id,
      batchId: batch.id,
      label: (entry.title || entry.url || '标签') + (multi ? ' 等' : ''),
      badge: multi ? batch.entries.length + '个' : undefined,
      icon: multi ? <IconReopen size={14} /> : <EntryIcon entry={entry} />,
      shortcut:
        reason ||
        (index === 0 && reopenShortcut) ||
        formatClosedTime(batch.closedAt, Date.now(), true),
      reason,
      enabled: !reason,
      action: () => runCreateAction(() => restoreBatch(batch)),
    }
  })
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
          data-closed-batch-id={item.batchId}
          tabIndex={-1}
          className="tab-create-menu-item"
          disabled={!item.enabled}
          title={title}
          aria-label={[item.badge, item.label, item.reason].filter(Boolean).join(' ')}
          onClick={() => {
            if (item.enabled) item.action()
          }}
        >
          {item.icon}
          <span className="tab-create-menu-label">
            {item.badge && <span className="tab-batch-count">{item.badge}</span>}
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
        className="tab-create-button tab-more-button"
        aria-description={summary || undefined}
        title={summary ? '更多 · ' + summary : '更多'}
        aria-label="更多"
        aria-haspopup="menu"
        aria-expanded={open || recentOpen}
        onClick={() => {
          if (open || recentOpen) {
            setRecentOpen(false)
            setOpen(false)
          } else showMenu()
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            showMenu()
          }
        }}
      >
        <svg width="15" height="15" viewBox="0 0 15 15" fill="currentColor" aria-hidden="true">
          {[2.5, 7.5, 12.5].map((cx) => (
            <circle key={cx} cx={cx} cy="7.5" r="1.25" />
          ))}
        </svg>
        {summary && <span className="tab-tool-sr">{summary}</span>}
        {!!background?.length && <span className="tab-background-dot" aria-hidden="true" />}
        {showUnseenDot && <span className="recently-closed-dot" aria-hidden="true" />}
      </button>
      <FloatingSurface
        open={open}
        anchorRef={buttonRef}
        initialFocusRef={initialFocusRef}
        placement="bottom-end"
        gap={6}
        className="tab-create-menu-popover"
        onRequestClose={closeAndReturnFocus}
      >
        <div
          role="menu"
          aria-label="更多"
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
          {background ? (
            <>
              <div className="tab-menu-heading">其他主机后台保活</div>
              {background.length ? (
                background.map((item) =>
                  renderMenuItem({
                    ...item,
                    enabled: true,
                    shortcut: null,
                    action: () => {
                      setOpen(false)
                      item.action()
                    },
                  }),
                )
              ) : (
                <div className="tab-menu-empty">无其他后台保活</div>
              )}
            </>
          ) : (
            <>
              {remote && <div className="tab-menu-heading">本机文件</div>}
              {localItems.map(renderMenuItem)}
              {workspaceHistory && (
                <>
                  <div className="tab-create-menu-divider" role="separator" />
                  <div className="tab-menu-heading">
                    最近关闭
                    {total > 0 && (
                      <span>
                        {visibleBatches.length} / {total}
                      </span>
                    )}
                  </div>
                  {secondaryItems.length ? (
                    <div role="group" aria-label="最近关闭">
                      {secondaryItems.map(renderMenuItem)}
                    </div>
                  ) : (
                    <div className="tab-menu-empty">暂无最近关闭的标签</div>
                  )}
                  {renderMenuItem({
                    id: 'history',
                    label: '全部关闭记录与浏览历史…',
                    icon: <IconHistory size={15} />,
                    shortcut: null,
                    enabled: true,
                    action: () => {
                      setOpen(false)
                      setRecentOpen(true)
                    },
                  })}
                </>
              )}
            </>
          )}
        </div>
      </FloatingSurface>
      {workspaceHistory && recentOpen && (
        <RecentlyClosedMenu open onOpenChange={setRecentOpen} anchorRef={buttonRef} hideTrigger />
      )}
    </>
  )
}
