import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BrowserDownloadRecord } from '@shared/ipc/browser'
import { IconDownload } from '../common/Icons'
import { FloatingSurface } from '../common/FloatingSurface'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useToastStore } from '../common/Toast'

const MAX_VISIBLE_DOWNLOADS = 20

/**
 * 浏览器工具栏的下载气泡。下载事实由主进程 BrowserDownloadStore 唯一拥有；
 * 这里只订阅 downloadChanged 并调用已有的打开 / 定位 / 取消 IPC。
 */
export function BrowserDownloadsMenu(): React.ReactElement | null {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const downloads = useBrowserDownloadStore((s) => s.downloads)
  const upsertDownload = useBrowserDownloadStore((s) => s.upsertDownload)
  const refresh = useBrowserDownloadStore((s) => s.refresh)
  const showToast = useToastStore((s) => s.show)
  // 打开气泡时记下“已看过”的时间；之后完成的下载显示提示点。
  const [seenAt, setSeenAt] = useState(() => Date.now())
  const announcedRef = useRef(new Set<string>())

  useEffect(() => {
    void refresh().catch(() => undefined)
    return window.cclinkStudio.browser.onDownloadChanged(({ download }) => {
      upsertDownload(download)
      // 用户下载开始时给一次轻提示；气泡不自动弹出，避免遮住网页。
      if (
        download.trigger === 'user' &&
        download.status === 'downloading' &&
        !announcedRef.current.has(download.id)
      ) {
        announcedRef.current.add(download.id)
        showToast(`开始下载：${download.suggestedFilename}`, 'info')
      }
    })
  }, [refresh, showToast, upsertDownload])

  const items = useMemo(
    () =>
      Object.values(downloads)
        .filter((download) => download.retention !== 'discarded')
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_VISIBLE_DOWNLOADS),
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

  const run = (label: string, action: () => Promise<unknown>): void => {
    void action().catch((error: unknown) => {
      showToast(`${label}失败：${error instanceof Error ? error.message : String(error)}`, 'error')
    })
  }

  if (items.length === 0 && !open) return null

  return (
    <div className="browser-downloads-menu" ref={wrapRef}>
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
      <FloatingSurface
        anchorRef={wrapRef}
        open={open}
        placement="bottom-end"
        gap={6}
        className="browser-history-popover browser-downloads-popover"
        style={{ maxHeight: 'min(460px, calc(100vh - 16px))' }}
        onRequestClose={() => setOpen(false)}
      >
        <div className="browser-history-header">
          <span>下载</span>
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
              <div className="browser-download-actions">
                {download.status === 'downloading' && download.cancellable && (
                  <button
                    type="button"
                    onClick={() =>
                      run('取消下载', () => window.cclinkStudio.browser.cancelDownload(download.id))
                    }
                  >
                    取消
                  </button>
                )}
                {download.status === 'completed' && !download.fileMissing && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        run('打开文件', () => window.cclinkStudio.browser.openDownload(download.id))
                      }
                    >
                      打开
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        run('定位文件', () =>
                          window.cclinkStudio.browser.revealDownload(download.id),
                        )
                      }
                    >
                      在访达中显示
                    </button>
                  </>
                )}
              </div>
            </div>
          ))
        )}
      </FloatingSurface>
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
  const owner = download.trigger === 'agent' ? 'Agent · ' : ''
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
