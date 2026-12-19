import type { DownloadLocationStatus } from '@shared/ipc/settings'
import { useAppPageStore } from '../../stores/app-page-store'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import {
  getBrowserDownloadActions,
  invokeBrowserDownloadAction,
  isActionableAgentTemp,
} from '../../features/browser/browser-download-actions'
import { IconDownload } from '../common/Icons'
import { FloatingSurface } from '../common/FloatingSurface'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useToastStore } from '../common/Toast'

const MAX_VISIBLE_DOWNLOADS = 20

/**
 * 浏览器工具栏的下载气泡。下载事实由主进程 BrowserDownloadStore 唯一拥有；
 * 菜单与 Agent 卡片共用下载操作。
 */
export function BrowserDownloadsMenu({
  anchor,
  onBack,
  onClose,
}: {
  anchor?: React.RefObject<HTMLButtonElement | null>
  onBack?: () => void
  onClose?: () => void
} = {}): React.ReactElement | null {
  const [open, setOpen] = useState(!!anchor)
  const close = () => {
    setOpen(false)
    onClose?.()
  }
  const [location, setLocation] = useState<DownloadLocationStatus>()
  useEffect(() => {
    if (!open) return
    let active = true
    void window.cclinkStudio.settings
      .getDownloadLocationStatus()
      .then((status) => {
        if (active) setLocation(status)
      })
      .catch(() => {
        if (active) setLocation(undefined)
      })
    return () => {
      active = false
    }
  }, [open])
  const wrapRef = useRef<HTMLDivElement>(null)
  const downloads = useBrowserDownloadStore((s) => s.downloads)
  const upsertDownload = useBrowserDownloadStore((s) => s.upsertDownload)
  const refresh = useBrowserDownloadStore((s) => s.refresh)
  // 打开气泡时记下“已看过”的时间；之后完成的下载显示提示点。
  const [seenAt, setSeenAt] = useState(() => Date.now())

  useEffect(() => {
    void refresh().catch(() => undefined)
    return window.cclinkStudio.browser.onDownloadChanged(({ download }) => {
      upsertDownload(download)
    })
  }, [refresh, upsertDownload])

  const items = useMemo(
    () =>
      Object.values(downloads)
        .filter(
          (download): download is BrowserDownloadRecord =>
            !!download && download.retention !== 'discarded',
        )
        .sort((a, b) => b.createdAt - a.createdAt)
        .filter(
          (download, index) => index < MAX_VISIBLE_DOWNLOADS || isActionableAgentTemp(download),
        ),
    [downloads],
  )
  const active = items.filter((download) => download.status === 'downloading')
  const unseen = items.some(
    (download) =>
      download.status !== 'downloading' && (download.completedAt ?? download.createdAt) > seenAt,
  )
  const progress = aggregateProgress(active)

  const toggle = useCallback((): void => {
    setOpen((current) => {
      if (!current) {
        void refresh().catch(() => undefined)
        setSeenAt(Date.now())
      }
      return !current
    })
  }, [refresh])

  return (
    <div className="browser-downloads-menu" ref={wrapRef}>
      {!anchor && (
        <button
          type="button"
          className={`browser-downloads-button${active.length ? ' active' : ''}`}
          onClick={toggle}
          title={active.length ? `正在下载 ${active.length} 个文件` : '下载'}
          aria-label={active.length ? `下载，正在下载 ${active.length} 个文件` : '下载'}
          aria-expanded={open}
        >
          <IconDownload size={15} />
          {active.length > 0 && (
            <span
              className="browser-downloads-progress"
              style={{ '--download-progress': `${Math.round((progress ?? 0) * 100)}%` } as never}
              data-indeterminate={progress === null ? 'true' : undefined}
              aria-hidden="true"
            />
          )}
          {active.length === 0 && unseen && (
            <span className="browser-downloads-dot" aria-hidden="true" />
          )}
        </button>
      )}
      <FloatingSurface
        anchorRef={anchor ?? wrapRef}
        open={open}
        placement="bottom-end"
        gap={6}
        className="browser-history-popover browser-downloads-popover"
        style={{ maxHeight: 'min(460px, calc(100vh - 16px))' }}
        onEscape={onBack}
        onRequestClose={close}
      >
        <div className="browser-history-header">
          {onBack && (
            <button aria-label="返回更多操作" onClick={onBack}>
              ←
            </button>
          )}
          <span>下载</span>
          {location?.issue && <small title={location.issue.message}>目录不可用</small>}
          <button
            type="button"
            title={
              location?.mode === 'custom'
                ? location.customDirectoryLabel
                : location?.mode === 'ask'
                  ? '每次下载前询问'
                  : location?.systemDownloadsLabel
            }
            onClick={() => {
              close()
              useAppPageStore.getState().openSettings('browser')
            }}
          >
            保存位置
          </button>
        </div>
        {items.length === 0 ? (
          <div className="browser-history-empty">暂无下载</div>
        ) : (
          items.map((download) => (
            <div key={download.id} className="browser-download-item" title={download.sourceUrl}>
              <div className="browser-download-main">
                <span className="browser-download-name">{download.suggestedFilename}</span>
                <span className={`browser-download-status status-${download.status}`}>
                  {describeDownload(download)}
                </span>
                {download.status === 'downloading' && (
                  <span className="browser-download-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round((fraction(download) ?? 0) * 100)}%` }} />
                  </span>
                )}
              </div>
              <DownloadActions download={download} />
            </div>
          ))
        )}
      </FloatingSurface>
    </div>
  )
}

export function DownloadActions({
  download,
}: {
  download: BrowserDownloadRecord
}): React.ReactElement {
  const actions = getBrowserDownloadActions(download)
  return (
    <div className="browser-download-actions">
      {actions
        .filter((action) => action.id !== 'save-as' || isActionableAgentTemp(download))
        .map((action) => {
          const label =
            action.id === 'keep'
              ? '保留到工作空间'
              : action.id === 'reveal'
                ? '在访达中显示'
                : action.label
          return (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                void invokeBrowserDownloadAction(download.id, action.id).catch((error: unknown) => {
                  useToastStore
                    .getState()
                    .show(
                      `${label}失败：${error instanceof Error ? error.message : String(error)}`,
                      'error',
                    )
                })
              }}
            >
              {label}
            </button>
          )
        })}
    </div>
  )
}

function fraction(download: BrowserDownloadRecord): number | null {
  if (!download.totalBytes || download.totalBytes <= 0) return null
  return Math.min(1, (download.receivedBytes ?? 0) / download.totalBytes)
}

function aggregateProgress(active: BrowserDownloadRecord[]): number | null {
  let received = 0
  let total = 0
  for (const download of active) {
    if (!download.totalBytes) return null
    received += download.receivedBytes ?? 0
    total += download.totalBytes
  }
  return total > 0 ? Math.min(1, received / total) : null
}

export function describeDownload(download: BrowserDownloadRecord): string {
  const owner =
    download.trigger === 'agent'
      ? download.retention === 'temporary'
        ? 'Agent 临时文件 · '
        : 'Agent · '
      : ''
  switch (download.status) {
    case 'pending':
    case 'downloading': {
      const received = download.receivedBytes ?? 0
      if (download.totalBytes && download.totalBytes > 0) {
        return `${owner}${formatBytes(received)} / ${formatBytes(download.totalBytes)}`
      }
      return received > 0 ? `${owner}已下载 ${formatBytes(received)}` : `${owner}正在下载…`
    }
    case 'completed':
      return download.fileMissing ? `${owner}文件已被移动或删除` : `${owner}已完成`
    case 'cancelled':
      return `${owner}已取消`
    case 'failed':
      return `${owner}失败${download.errorMessage ? `：${download.errorMessage}` : ''}`
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`
}
