import { ipcRenderer } from 'electron'
import { focusedWorkbenchViewport, visibleWorkbenchRect } from '../shared/workbench-viewport'
import { dialogIpc, type DialogApiContract } from '../shared/ipc/dialog'
import {
  editorIpc,
  editorIpcEvents,
  parseRelocationPrepare,
  parseRelocationCommit,
  parseRelocationAbort,
  parseEditorReadRequest,
  parseEditorSaveRequest,
  parseEditorSessionStateRequest,
  type EditorApiContract,
} from '../shared/ipc/editor'
import { identityIpc, type IdentityApiContract } from '../shared/ipc/identity'
import type { UpdateApiContract } from '../shared/ipc/update'
import {
  parseUpdateSnapshot,
  updateIpc,
  updateIpcEvents,
  updateSnapshotChangedEventSchema,
} from '../shared/update'
import { wechatIpc, type WechatApiContract } from '../shared/ipc/wechat'
import {
  windowIpc,
  windowIpcEvents,
  parseShortcutCaptureInputEvent,
  isMenuCommand,
  type WindowApiContract,
} from '../shared/ipc/window'
import { invokeIpcContract } from './ipc-contract-client'

// Keep the actual user gesture in the isolated preload. Page code cannot nominate a URL,
// file or point. Chromium can copy a cross-origin image without re-fetching or reading it.
let contextImage: { ref: WeakRef<HTMLImageElement>; src: string; x: number; y: number } | undefined
if (typeof window !== 'undefined') {
  window.addEventListener(
    'contextmenu',
    (event) => {
      contextImage = undefined
      const image = event.target
      if (
        event.isTrusted &&
        image instanceof HTMLImageElement &&
        image.naturalWidth &&
        !/^data:image\/[^,]+;base64,/i.test(image.currentSrc)
      ) {
        contextImage = {
          ref: new WeakRef(image),
          src: image.currentSrc,
          x: event.clientX,
          y: event.clientY,
        }
      }
    },
    true,
  )
  window.addEventListener('blur', () => {
    contextImage = undefined
  })
}

export const windowApi: WindowApiContract = {
  setThemeSource: (theme) => invokeIpcContract(windowIpc.setThemeSource, theme),
  // Resolve the rectangle in the isolated world. Callers cannot supply window coordinates.
  captureWorkbenchTab: async (tabId) => {
    if (!navigator.userActivation.isActive || typeof tabId !== 'string' || !tabId) return null
    const viewport = focusedWorkbenchViewport(tabId)
    const rect = viewport && visibleWorkbenchRect(viewport)
    return rect ? invokeIpcContract(windowIpc.captureWorkbenchTab, rect) : null
  },
  copyContextImage: async () => {
    const target = contextImage
    contextImage = undefined
    const image = target?.ref.deref()
    if (!target || !image || !navigator.userActivation.isActive) return { success: false }
    // The menu must have unmounted before hit testing the original click.
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (
      !image.isConnected ||
      !image.naturalWidth ||
      image.currentSrc !== target.src ||
      document.elementFromPoint(target.x, target.y) !== image
    )
      return { success: false }
    return invokeIpcContract(windowIpc.copyContextImage, target.x, target.y)
  },
  recording: (command) => {
    if (command.action === 'start' && !navigator.userActivation.isActive)
      return Promise.resolve({ phase: 'failed', message: '请点击开始录制' })
    return invokeIpcContract(windowIpc.recording, command)
  },
  syncMenuKeys: (keys) => invokeIpcContract(windowIpc.syncMenuKeys, keys),
  onMenuCommand: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, id: unknown) => {
      if (isMenuCommand(id)) callback(id)
    }
    ipcRenderer.on(windowIpcEvents.menuCommand, handler)
    return () => ipcRenderer.removeListener(windowIpcEvents.menuCommand, handler)
  },
  toggleFullscreen: () => invokeIpcContract(windowIpc.toggleFullscreen),
  setFullscreen: (fullscreen) => invokeIpcContract(windowIpc.setFullscreen, fullscreen),
  toggleDevtools: () => invokeIpcContract(windowIpc.toggleDevtools),
  reload: () => invokeIpcContract(windowIpc.reload),
  requestClose: () => invokeIpcContract(windowIpc.requestClose),
  isForeground: () => invokeIpcContract(windowIpc.isForeground),
  onFullscreenExit: (callback) => {
    const handler = (): void => callback()
    ipcRenderer.on(windowIpcEvents.fullscreenExit, handler)
    return () => ipcRenderer.removeListener(windowIpcEvents.fullscreenExit, handler)
  },
  onForegroundChanged: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, active: unknown): void => {
      if (typeof active === 'boolean') callback(active)
    }
    ipcRenderer.on(windowIpcEvents.foregroundChanged, handler)
    return () => ipcRenderer.removeListener(windowIpcEvents.foregroundChanged, handler)
  },
  focusRenderer: () => invokeIpcContract(windowIpc.focusRenderer),
  setShortcutCaptureGuard: (input) => invokeIpcContract(windowIpc.setShortcutCaptureGuard, input),
  onShortcutCaptureInput: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown): void => {
      const input = parseShortcutCaptureInputEvent(value)
      if (input) callback(input)
    }
    ipcRenderer.on(windowIpcEvents.shortcutCaptureInput, handler)
    return () => ipcRenderer.removeListener(windowIpcEvents.shortcutCaptureInput, handler)
  },
}

export const identityApi: IdentityApiContract = {
  getLocalIdentity: () => invokeIpcContract(identityIpc.getLocalIdentity),
}

export const dialogApi: DialogApiContract = {
  showOpenDialog: (options) => invokeIpcContract(dialogIpc.showOpenDialog, options),
  showSaveDialog: (options) => invokeIpcContract(dialogIpc.showSaveDialog, options),
  showMessageBox: (options) => invokeIpcContract(dialogIpc.showMessageBox, options),
}

export const wechatApi: WechatApiContract = {
  inbox: (request) => invokeIpcContract(wechatIpc.inbox, request),
  convert: (markdown, documentPath) =>
    invokeIpcContract(wechatIpc.convert, { markdown, documentPath }),
}

type OwnedEditorListener = (event: Electron.IpcRendererEvent, ...args: unknown[]) => void

function registerOwnedEditorListener(channel: string, listener: OwnedEditorListener): () => void {
  ipcRenderer.on(channel, listener)

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    ipcRenderer.removeListener(channel, listener)
  }
}

export const editorApi: EditorApiContract = {
  onRelocationAbort: (callback) => {
    const handler: OwnedEditorListener = (_event, data) => {
      const request = parseRelocationAbort(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.relocationAbort, handler)
  },
  onRelocationCommitRequest: (callback) => {
    const handler: OwnedEditorListener = (_event, data) => {
      const request = parseRelocationCommit(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.relocationCommitRequest, handler)
  },
  onRelocationPrepareRequest: (callback) => {
    const handler: OwnedEditorListener = (_event, data) => {
      const request = parseRelocationPrepare(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.relocationPrepareRequest, handler)
  },
  onReadRequest: (callback) => {
    const handler: OwnedEditorListener = (_event, data): void => {
      const request = parseEditorReadRequest(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.readRequest, handler)
  },
  relocationPrepareResult: (result) => invokeIpcContract(editorIpc.relocationPrepareResult, result),
  relocationCommitResult: (result) => invokeIpcContract(editorIpc.relocationCommitResult, result),
  readResponse: (id, content) => invokeIpcContract(editorIpc.readResponse, id, content),
  onSaveRequest: (callback) => {
    const handler: OwnedEditorListener = (_event, data): void => {
      const request = parseEditorSaveRequest(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.saveRequest, handler)
  },
  saveResult: (id, success, error) => invokeIpcContract(editorIpc.saveResult, id, success, error),
  onSessionStateRequest: (callback) => {
    const handler: OwnedEditorListener = (_event, data): void => {
      const request = parseEditorSessionStateRequest(data)
      if (request) callback(request)
    }
    return registerOwnedEditorListener(editorIpcEvents.sessionStateRequest, handler)
  },
  sessionStateResult: (id, state) => invokeIpcContract(editorIpc.sessionStateResult, id, state),
}

export const updateApi: UpdateApiContract = {
  getSnapshot: async () => parseUpdateSnapshot(await invokeIpcContract(updateIpc.getSnapshot)),
  check: () => invokeIpcContract(updateIpc.check),
  startDownload: () => invokeIpcContract(updateIpc.startDownload),
  cancelDownload: () => invokeIpcContract(updateIpc.cancelDownload),
  defer: () => invokeIpcContract(updateIpc.defer),
  ignoreVersion: () => invokeIpcContract(updateIpc.ignoreVersion),
  openManualInstaller: () => invokeIpcContract(updateIpc.openManualInstaller),
  manualAction: (input) => invokeIpcContract(updateIpc.manualAction, input),
  prepareInstall: () => invokeIpcContract(updateIpc.prepareInstall),
  installAndRestart: (input) => invokeIpcContract(updateIpc.installAndRestart, input),
  onSnapshotChanged: (callback) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      value: Parameters<typeof callback>[0],
    ): void => callback(updateSnapshotChangedEventSchema.parse(value))
    ipcRenderer.on(updateIpcEvents.snapshotChanged, handler)
    return () => ipcRenderer.removeListener(updateIpcEvents.snapshotChanged, handler)
  },
}
