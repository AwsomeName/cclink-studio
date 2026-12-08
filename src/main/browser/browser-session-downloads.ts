import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { DownloadItem, Session, WebContents } from 'electron'
import type { BrowserDownloadStore } from './browser-download-store'
import type { BrowserTaskRuntime } from './browser-task-runtime'

type ViewOwner = { tabId: string; workspaceKey: string | null }

export class BrowserSessionDownloads {
  private readonly bindings = new Map<
    Session,
    {
      owners: Map<WebContents, ViewOwner>
      handler: (event: Electron.Event, item: DownloadItem, source: WebContents) => void
    }
  >()

  constructor(
    private readonly store: BrowserDownloadStore,
    private readonly browserTaskRuntime: BrowserTaskRuntime,
  ) {}

  bind(wc: WebContents, owner: ViewOwner): void {
    const existing = this.bindings.get(wc.session)
    if (existing) {
      existing.owners.set(wc, owner)
      return
    }
    const owners = new Map([[wc, owner]])
    const handler = (
      _event: Electron.Event,
      item: DownloadItem,
      sourceWebContents: WebContents,
    ): void => {
      const owner = owners.get(sourceWebContents)
      if (!owner) return
      const task = this.browserTaskRuntime.getActiveTaskForTab(owner.tabId)
      const filename = item.getFilename()
      const url = item.getURL()
      const downloadId = randomUUID()
      const { targetPath } = this.store.startDownloadNow({
        id: downloadId,
        trigger: task ? 'agent' : 'user',
        taskRunId: task?.id,
        tabId: owner.tabId,
        workspaceKey: task?.correlation?.workspaceKey ?? owner.workspaceKey,
        sourceUrl: url,
        suggestedFilename: filename,
      })
      if (task) this.browserTaskRuntime.addDownload(task.id, downloadId)
      item.setSavePath(targetPath)
      const releaseCancel = this.store.attachCancelHandle(downloadId, () => item.cancel())
      item.on('updated', () => {
        this.store.updateProgress(downloadId, item.getReceivedBytes(), item.getTotalBytes())
      })
      item.once('done', (_doneEvent, state) => {
        releaseCancel()
        if (state === 'completed') {
          // Chromium can report completion even when a CDP client diverted the bytes.
          const savedPath = item.getSavePath()
          let present = false
          try {
            present = savedPath === targetPath && statSync(savedPath).isFile()
          } catch {
            // The file can be missing or the destination can have become inaccessible.
          }
          if (present) this.store.completeDownload(downloadId, savedPath)
          else {
            this.store.failDownload(downloadId, new Error('下载结束，但在指定位置未找到文件'))
          }
        } else {
          this.store.failDownload(
            downloadId,
            new Error(`Electron 下载${state === 'cancelled' ? '已取消' : '已中断'}`),
            state === 'cancelled' ? 'cancelled' : 'failed',
          )
        }
      })
    }
    wc.session.on('will-download', handler)
    this.bindings.set(wc.session, { owners, handler })
  }

  release(wc: WebContents, session: Session): void {
    const binding = this.bindings.get(session)
    if (!binding) return
    binding.owners.delete(wc)
    if (binding.owners.size) return
    session.removeListener('will-download', binding.handler)
    this.bindings.delete(session)
  }
}
