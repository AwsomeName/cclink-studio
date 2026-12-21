/**
 * 对话框 IPC 处理器
 *
 * 封装 Electron dialog API，暴露给渲染进程用于：
 * - browser_upload_file 工具需要用户选择本地文件
 * - 未来导出文档时让用户选择保存位置
 */

import { dialog, type BrowserWindow } from 'electron'
import { dialogIpcContracts as dialogIpc } from '../../shared/ipc/dialog-contract'
import { registerTrustedIpcContract, type TrustedRendererGuard } from './trusted-renderer-guard'
export type {
  MessageBoxOptions,
  OpenDialogOptions,
  SaveDialogOptions,
} from '../../shared/ipc/dialog'

interface DialogFileCapabilitySink {
  captureEditorSaveTarget(
    rendererId: number,
    path: string,
  ): Promise<{
    filePath: string
    saveAsId: string
    markdownTargetHash?: string | null
  }>
  captureMarkdownSaveTarget(rendererId: number, path: string): Promise<string | null | undefined>
  registerPickerSelection(
    rendererId: number,
    paths: string[],
    kind: 'workspace' | 'file-read' | 'file-write',
  ): void
}

/**
 * 注册对话框相关的 IPC 处理器
 */
export function registerDialogIpc(
  mainWindow: BrowserWindow,
  trustedRendererGuard: TrustedRendererGuard,
  getFileCapabilitySink: () => DialogFileCapabilitySink | null = () => null,
): void {
  const capture = () => {
    const generation = trustedRendererGuard.workspaceActivation?.().generation
    return () =>
      !mainWindow.isDestroyed() &&
      generation === trustedRendererGuard.workspaceActivation?.().generation
  }
  /** 打开文件选择对话框 */
  registerTrustedIpcContract(
    dialogIpc.showOpenDialog,
    trustedRendererGuard,
    async (event, options) => {
      if (mainWindow.isDestroyed()) {
        return { canceled: true, filePaths: [] }
      }
      const current = capture()
      const result = await dialog.showOpenDialog(mainWindow, {
        title: options?.title ?? (options?.selectDirectory ? '选择文件夹' : '选择文件'),
        defaultPath: options?.defaultPath,
        properties: options?.selectDirectory
          ? ['openDirectory']
          : ['openFile', ...(options?.multiSelections ? ['multiSelections' as const] : [])],
        filters: options?.filters,
      })
      if (!current()) return { canceled: true, filePaths: [] }
      if (!result.canceled && result.filePaths.length > 0) {
        getFileCapabilitySink()?.registerPickerSelection(
          event.sender.id,
          result.filePaths,
          options?.selectDirectory ? 'workspace' : 'file-read',
        )
      }
      return {
        canceled: result.canceled,
        filePaths: result.filePaths,
      }
    },
  )

  /** 打开保存文件对话框 */
  registerTrustedIpcContract(
    dialogIpc.showSaveDialog,
    trustedRendererGuard,
    async (event, options) => {
      if (mainWindow.isDestroyed()) {
        return { canceled: true, filePath: '' }
      }
      const current = capture()
      const result = await dialog.showSaveDialog(mainWindow, {
        title: options?.title ?? '保存文件',
        defaultPath: options?.defaultPath,
        filters: options?.filters,
      })
      if (!current()) return { canceled: true, filePath: '' }
      let markdownTargetHash: string | null | undefined
      if (!result.canceled && result.filePath) {
        const sink = getFileCapabilitySink()
        if (options?.editorSaveAs) {
          if (!sink) throw Error('文件服务不可用')
          const selection = await sink.captureEditorSaveTarget(event.sender.id, result.filePath)
          return current() ? { canceled: false, ...selection } : { canceled: true, filePath: '' }
        }
        sink?.registerPickerSelection(event.sender.id, [result.filePath], 'file-write')
        markdownTargetHash = await sink?.captureMarkdownSaveTarget(event.sender.id, result.filePath)
      }
      if (!current()) return { canceled: true, filePath: '' }
      return {
        canceled: result.canceled,
        filePath: result.filePath ?? '',
        ...(markdownTargetHash !== undefined ? { markdownTargetHash } : {}),
      }
    },
  )

  /** 打开普通消息对话框 */
  registerTrustedIpcContract(
    dialogIpc.showMessageBox,
    trustedRendererGuard,
    async (_event, options) => {
      if (mainWindow.isDestroyed()) {
        return { response: options.cancelId ?? 0 }
      }
      const current = capture()
      const result = await dialog.showMessageBox(mainWindow, {
        type: options.type ?? 'none',
        title: options.title,
        message: options.message,
        detail: options.detail,
        buttons: options.buttons,
        defaultId: options.defaultId,
        cancelId: options.cancelId,
      })
      if (!current()) throw Error('工作空间已变化，请重新确认操作')
      return result
    },
  )
}
