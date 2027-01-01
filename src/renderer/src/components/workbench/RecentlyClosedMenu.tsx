import { activateOrFocusTab } from '../../utils/activate-or-focus-tab'
import { useCallback, useRef, useState, type RefObject } from 'react'
import type { BrowserHistoryEntry } from '@shared/ipc/browser'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconGlobe, IconReopen } from '../common/Icons'
import { useTabStore } from '../../stores/tab-store'
import { useBrowserStore } from '../../stores/browser-store'
import { useUIStore } from '../../stores/ui-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { useBrowserHistory } from '../../features/browser/use-browser-history'
import { openDefaultBrowserTab } from '../../features/web-resources/open-default-browser-tab'
import { findOrdinaryBrowserTabByUrl } from '../sidebar/browser-sidebar-view-model'
import { useRecentlyClosedStore } from '../../features/tab-recovery/recently-closed-store'
import {
  closedEntryKind,
  closeReasonLabel,
  type ClosedTabBatch,
  type ClosedTabEntry,
} from '../../features/tab-recovery/recently-closed-model'

import {
  useClosedBatches,
  restoreBatch,
  entryFilePath,
  EntryIcon,
  formatClosedTime,
} from './closed-tab-menu-items'
const HISTORY_PREVIEW_LIMIT = 8

export interface RecentlyClosedMenuProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  anchorRef?: RefObject<HTMLElement | null>
  hideTrigger?: boolean
}

function formatUrl(url: string | undefined): string {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    return parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname)
  } catch {
    return url
  }
}

function projectName(key: string | null): string {
  if (!key) return ''
  return key.split('/').filter(Boolean).pop() ?? key
}

/** “最近关闭 / 浏览历史”弹层；支持自带按钮或受控锚定到「···」按钮。 */
export function RecentlyClosedMenu({
  open: controlledOpen,
  onOpenChange,
  anchorRef: externalAnchorRef,
  hideTrigger = false,
}: RecentlyClosedMenuProps = {}): React.ReactElement {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen
  const setOpen = useCallback(
    (next: boolean): void => {
      if (!isControlled) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [isControlled, onOpenChange],
  )
  const { history } = useBrowserHistory(HISTORY_PREVIEW_LIMIT, open)
  const internalAnchorRef = useRef<HTMLDivElement>(null)
  const anchorRef = externalAnchorRef ?? internalAnchorRef
  const storeWorkspaceKey = useRecentlyClosedStore((state) => state.workspaceKey)
  const unseen = useRecentlyClosedStore((state) => state.unseen)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const reopenShortcut = useCommandShortcutLabel('workbench.reopenClosedTab')
  const { visibleBatches, missingFiles, restoring, matches } = useClosedBatches(open)
  const toggle = (): void => {
    if (!open) useRecentlyClosedStore.getState().markSeen()
    setOpen(!open)
  }

  const closeFromDismiss = (): void => {
    setOpen(false)
    if (hideTrigger) {
      externalAnchorRef?.current?.focus({ preventScroll: true })
    }
  }

  const restore = (batch: ClosedTabBatch, entryIds?: string[]): void => {
    setOpen(false)
    restoreBatch(batch, entryIds)
  }

  const openHistory = (entry: BrowserHistoryEntry): void => {
    setOpen(false)
    const existing = findOrdinaryBrowserTabByUrl(
      useTabStore.getState().tabs,
      useBrowserStore.getState().tabs,
      entry.url,
    )
    if (existing) {
      void activateOrFocusTab(existing.id)
      return
    }
    void openDefaultBrowserTab(activeWorkspaceRef, {
      initialUrl: entry.url,
      title: entry.title?.trim() || '浏览器',
      reuseSiteLogin: true,
    })
  }

  const showAllHistory = (): void => {
    setOpen(false)
    useUIStore.getState().showPanel('browser')
    requestAnimationFrame(() => {
      document
        .querySelector('.browser-sidebar-history-section')
        ?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    })
  }

  const renderEntry = (batch: ClosedTabBatch, entry: ClosedTabEntry, meta: string) => {
    const filePath = entryFilePath(entry)
    const missing = Boolean(filePath && missingFiles.has(filePath))
    const displayLabel = entry.title || formatUrl(entry.url)
    return (
      <button
        key={`${batch.id}:${entry.id}`}
        type="button"
        className="recently-closed-entry"
        disabled={missing || restoring.has(entry.id)}
        title={entry.url ?? entry.filePath ?? entry.snapshot?.filePath ?? entry.title}
        aria-label={`恢复 ${displayLabel}`}
        onClick={() => restore(batch, [entry.id])}
      >
        <EntryIcon entry={entry} />
        <span className="recently-closed-entry-title">{displayLabel}</span>
        <span className="recently-closed-entry-meta">{missing ? '文件已不存在' : meta}</span>
      </button>
    )
  }

  const popover = (
    <FloatingSurface
      anchorRef={anchorRef}
      open={open}
      placement={hideTrigger ? 'bottom-start' : 'bottom-end'}
      gap={6}
      role="dialog"
      className="recently-closed-popover"
      style={{ maxHeight: 'min(560px, calc(100vh - 16px))' }}
      onRequestClose={closeFromDismiss}
    >
      <div className="recently-closed-header">
        <strong>最近关闭</strong>
        {matches && storeWorkspaceKey && (
          <span className="recently-closed-scope">
            · 仅当前项目 {projectName(storeWorkspaceKey)}
          </span>
        )}
        {visibleBatches.length > 0 && (
          <button
            type="button"
            className="recently-closed-text-action"
            title="清空记录，并清除这些网页未保存的登录状态（已保存的账号不受影响）"
            aria-label="清空最近关闭记录"
            onClick={() => useRecentlyClosedStore.getState().clear()}
          >
            清空
          </button>
        )}
      </div>
      {visibleBatches.length === 0 ? (
        <div className="recently-closed-empty">
          {activeWorkspaceRef.kind === 'local'
            ? '当前项目还没有关闭过的 Tab'
            : '当前工作台还没有关闭过的本机文件或文件夹'}
        </div>
      ) : (
        <div className="recently-closed-list">
          {visibleBatches.map((batch) =>
            batch.entries.length > 1 ? (
              <div key={batch.id} className="recently-closed-batch">
                <div className="recently-closed-batch-header">
                  <span className="recently-closed-batch-title">
                    {formatClosedTime(batch.closedAt)} · {closeReasonLabel(batch.reason)}
                  </span>
                  <span className="recently-closed-entry-meta">{batch.entries.length} 个</span>
                  <button
                    type="button"
                    className="recently-closed-restore-all"
                    disabled={batch.entries.some((e) => restoring.has(e.id))}
                    title={`全部恢复这一批（${batch.entries.length} 个标签）`}
                    aria-label={`全部恢复（${batch.entries.length} 个标签）`}
                    onClick={() => restore(batch)}
                  >
                    全部恢复
                  </button>
                </div>
                {batch.entries.map((entry) =>
                  renderEntry(
                    batch,
                    entry,
                    closedEntryKind(entry) === '其他' ? 'Tab' : closedEntryKind(entry),
                  ),
                )}
              </div>
            ) : (
              renderEntry(batch, batch.entries[0], `${formatClosedTime(batch.closedAt)} · 单个`)
            ),
          )}
        </div>
      )}
      <div className="recently-closed-divider" />
      <div className="recently-closed-header">
        <strong>浏览历史</strong>
        <span className="recently-closed-scope">· 最近 {HISTORY_PREVIEW_LIMIT} 条</span>
      </div>
      {history.length === 0 ? (
        <div className="recently-closed-empty">暂无访问记录</div>
      ) : (
        <div className="recently-closed-list">
          {history.map((entry) => {
            const displayLabel = entry.title || formatUrl(entry.url)
            return (
              <button
                key={entry.id}
                type="button"
                className="recently-closed-entry"
                title={entry.url}
                aria-label={displayLabel}
                onClick={() => openHistory(entry)}
              >
                <IconGlobe size={13} />
                <span className="recently-closed-entry-title">{displayLabel}</span>
                <span className="recently-closed-entry-meta">
                  {formatClosedTime(entry.visitedAt)}
                </span>
              </button>
            )
          })}
        </div>
      )}
      <div className="recently-closed-footer">
        <button
          type="button"
          className="recently-closed-text-action"
          title="在侧边栏查看全部浏览历史"
          aria-label="查看全部浏览历史"
          onClick={showAllHistory}
        >
          查看全部历史 →
        </button>
        {reopenShortcut && <span>{reopenShortcut} 恢复最近一批</span>}
      </div>
    </FloatingSurface>
  )

  if (hideTrigger) return popover

  return (
    <div className="recently-closed-menu" ref={internalAnchorRef}>
      <button
        type="button"
        className="tab-create-button recently-closed-button"
        title={`最近关闭和浏览历史${reopenShortcut ? `（${reopenShortcut} 恢复最近一批）` : ''}`}
        aria-label="最近关闭和浏览历史"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <IconReopen size={16} />
        {unseen && visibleBatches.length > 0 && (
          <span className="recently-closed-dot" aria-hidden="true" />
        )}
      </button>
      {popover}
    </div>
  )
}
