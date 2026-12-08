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
      show(error instanceof Error ? error.message : '图片操作失败', 'error')
    const off = api.onDownloadChanged(({ download }) => {
      store.upsertDownload(download)
      if (!download.imageDestination) return
      if (download.status === 'failed') {
        show(
          download.errorMessage ?? '图片保存失败',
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
        download.imageDirectoryLabel ??
        download.savedPath.slice(0, -download.suggestedFilename.length).replace(/[/\\]$/, '')
      show('已保存：' + download.suggestedFilename + '（' + folder + '）', 'success', {
        durationMs: 8000,
        actions: [
          {
            label: '在 Finder 中显示',
            run: () => {
              void api.revealDownload(download.id).catch(failure)
            },
          },
          {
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
      window.removeEventListener('focus', refresh)
    }
  }, [])
}
