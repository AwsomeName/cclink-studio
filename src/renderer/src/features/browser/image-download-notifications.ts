import { useAppPageStore } from '../../stores/app-page-store'
import { useEffect } from 'react'
import { useBrowserDownloadStore } from '../../stores/browser-download-store'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import { openHttpUrlInNewBrowserTab } from './browser-link-navigation'

export async function copySavedDownloadPath(id: string): Promise<void> {
  const record = await window.cclinkStudio.browser.getDownload(id)
  if (record?.status !== 'completed' || record.fileMissing || !record.savedPath) {
    if (record) useBrowserDownloadStore.getState().upsertDownload(record)
    throw new Error('图片文件已移动或删除')
  }
  await copyTextToClipboard(record.savedPath)
  useToastStore.getState().show('已复制文件路径', 'success')
}

export function useImageDownloadNotifications(): void {
  useEffect(() => {
    const api = window.cclinkStudio.browser
    const store = useBrowserDownloadStore.getState()
    const show = useToastStore.getState().show
    const refresh = () => {
      void store.refresh().catch(() => undefined)
    }
    const failure = (error: unknown) =>
      show(error instanceof Error ? error.message : '下载文件操作失败', 'error')
    const transfers = new Map<string, ReturnType<typeof setTimeout> | null>()
    const off = api.onDownloadChanged(({ download }) => {
      store.upsertDownload(download)
      if (download.trigger !== 'user') return
      if (download.status === 'downloading') {
        if (!download.imageDestination && !transfers.has(download.id)) {
          transfers.set(
            download.id,
            setTimeout(() => {
              transfers.set(download.id, null)
              show('开始下载：' + download.suggestedFilename, 'info')
            }, 500),
          )
        }
        return
      }
      const timer = transfers.get(download.id)
      if (timer) clearTimeout(timer)
      transfers.delete(download.id)
      if (download.status === 'failed') {
        show(
          download.errorMessage ?? '下载失败',
          'error',
          download.imageErrorCode === 'referer_or_auth_blocked'
            ? {
                action: {
                  label: '在浏览器打开',
                  run: () => {
                    void openHttpUrlInNewBrowserTab({
                      url: download.sourceUrl,
                      title: download.suggestedFilename,
                    }).catch(failure)
                  },
                },
              }
            : undefined,
        )
      }
      if (download.status !== 'completed' || !download.savedPath) return
      const folder =
        download.directoryLabel ??
        download.imageDirectoryLabel ??
        download.savedPath.slice(0, -download.suggestedFilename.length).replace(/[/\\]$/, '')
      const fallback = download.fallbackReason
      const message = fallback
        ? fallback.message + '，已改存至 ' + folder + '：' + download.suggestedFilename
        : (download.imageDestination ? '已保存：' : '已下载：') +
          download.suggestedFilename +
          '（' +
          folder +
          '）'
      show(message, fallback ? 'warning' : 'success', {
        durationMs: 8000,
        actions: [
          {
            label: '在 Finder 中显示',
            detail: download.savedPath,
            run: () => {
              void api.revealDownload(download.id).catch(failure)
            },
          },
          fallback
            ? { label: '修改目录', run: () => useAppPageStore.getState().openSettings('browser') }
            : !download.imageDestination
              ? {
                  label: '打开',
                  run: () => {
                    void api.openDownload(download.id).catch(failure)
                  },
                }
              : {
                  label: '复制路径',
                  run: () => {
                    void copySavedDownloadPath(download.id).catch(failure)
                  },
                },
        ],
      })
    })
    const offCopy = api.onImageCopied((kind) =>
      show({ image: '已复制图片', path: '已复制文件路径', url: '已复制图片地址' }[kind], 'success'),
    )
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      off()
      offCopy()
      for (const timer of transfers.values()) if (timer) clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [])
}
