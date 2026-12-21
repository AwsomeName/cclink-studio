import { dirname } from 'node:path'
import { checkDownloadDirectory, directoryIssue } from './download-location'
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
      event: Electron.Event,
      item: DownloadItem,
      sourceWebContents: WebContents,
    ): void => {
      const owner = owners.get(sourceWebContents)
      if (!owner) return
      // A paused task retains its lease, but manual downloads belong to the user.
      const active = this.browserTaskRuntime.getActiveTaskForTab(owner.tabId)
      const task = active?.status === 'running' ? active : null
      const filename = item.getFilename()
      const url = item.getURL()
      const downloadId = randomUUID()
      let start: ReturnType<BrowserDownloadStore['startDownloadNow']>
      try {
        start = this.store.startDownloadNow({
          id: downloadId,
          trigger: task ? 'agent' : 'user',
          taskRunId: task?.id,
          taskOrigin: task
            ? this.browserTaskRuntime.getTaskOutputOrigin(
                task.id,
                task.correlation?.workspaceKey ?? null,
              )
            : undefined,
          tabId: owner.tabId,
          workspaceKey: task ? (task.correlation?.workspaceKey ?? null) : owner.workspaceKey,
          sourceUrl: url,
          suggestedFilename: filename,
        })
      } catch {
        event.preventDefault()
        return
      }
      const { targetPath, ask } = start
      if (task) this.browserTaskRuntime.addDownload(task.id, downloadId)
      if (ask)
        item.setSaveDialogOptions({
          defaultPath: targetPath,
          properties: ['createDirectory', 'showOverwriteConfirmation'],
        })
      else item.setSavePath(targetPath)
      const releaseCancel = this.store.attachCancelHandle(downloadId, () => item.cancel())
      item.on('updated', () => {
        if (ask) this.store.confirmDownloadPath(downloadId, item.getSavePath())
        this.store.updateProgress(downloadId, item.getReceivedBytes(), item.getTotalBytes())
      })
      item.once('done', (_doneEvent, state) => {
        releaseCancel()
        if (state === 'completed') {
          // Chromium can report completion even when a CDP client diverted the bytes.
          const savedPath = item.getSavePath()
          let present = false
          try {
            present =
              (ask ? this.store.isUserSelectedFile(savedPath) : savedPath === targetPath) &&
              statSync(savedPath).isFile()
          } catch {
            // The file can be missing or the destination can have become inaccessible.
          }
          if (present) {
            this.store.completeDownload(downloadId, savedPath)
            if (ask) void this.store.rememberDirectory(savedPath)
          } else {
            this.store.failDownload(downloadId, new Error('下载结束，但在指定位置未找到文件'))
          }
        } else if (ask && state === 'cancelled') {
          this.store.dismissDownload(downloadId)
        } else {
          let message = state === 'cancelled' ? '下载已取消' : '下载已中断'
          const path = item.getSavePath()
          if (state === 'interrupted' && path) {
            const directory = dirname(path)
            try {
              checkDownloadDirectory(directory, false)
            } catch (error) {
              message = directoryIssue(error, directory).message
            }
          }
          this.store.failDownload(
            downloadId,
            new Error(message),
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
