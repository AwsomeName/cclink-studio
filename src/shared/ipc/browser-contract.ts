import { z } from 'zod'
import { httpUrlSchema } from './bounded-text-schema'
import type { IpcInvokeDefinition } from './contract'
import { bindIpcParser, ipcArgs } from './contract'
import { browserDownloadIpc, browserIpc, browserTaskIpc } from './browser'
import {
  browserCreateViewOptionsSchema,
  saveImageRequestSchema,
  imageDocumentRequestSchema,
  browserHistoryLimitSchema,
  browserFindRequestSchema,
  browserFindShortcutSyncSchema,
  browserIdentifierSchema,
  browserOptionalIdentifierSchema,
  browserReconcileViewsSchema,
  browserSessionDiagnosticRequestSchema,
  browserTaskGoalSchema,
  browserStopFindRequestSchema,
  browserUrlSchema,
  browserViewModeSchema,
  browserWorkspaceKeySchema,
  browserZoomFactorSchema,
} from './browser-schema'

function requireArgs(args: unknown[], count: number, channel: string): void {
  if (args.length !== count) throw new Error(`IPC ${channel} 需要 ${count} 个参数`)
}

function bindBrowserParser<Args extends unknown[], Result>(
  definition: IpcInvokeDefinition<Args, Result>,
  parseArgs: (args: unknown[]) => NoInfer<Args>,
) {
  return bindIpcParser(definition, parseArgs, (error) => Promise.reject(error))
}

function bindNoArgs<Result>(definition: IpcInvokeDefinition<[], Result>) {
  return bindBrowserParser(definition, (args) => {
    requireArgs(args, 0, definition.channel)
    return ipcArgs()
  })
}

function bindIdentifier<Result>(definition: IpcInvokeDefinition<[string], Result>) {
  return bindBrowserParser(definition, (args) => {
    requireArgs(args, 1, definition.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]))
  })
}

function bindOptionalIdentifier<Result>(definition: IpcInvokeDefinition<[string | null], Result>) {
  return bindBrowserParser(definition, (args) => {
    requireArgs(args, 1, definition.channel)
    return ipcArgs(browserOptionalIdentifierSchema.parse(args[0]))
  })
}

export const browserIpcContracts = {
  copyOpenImage: bindBrowserParser(browserIpc.copyOpenImage, (args) => {
    requireArgs(args, 1, browserIpc.copyOpenImage.channel)
    return ipcArgs(imageDocumentRequestSchema.parse(args[0]))
  }),
  createView: bindBrowserParser(browserIpc.createView, (args) => {
    if (args.length < 1 || args.length > 3) {
      throw new Error(`IPC ${browserIpc.createView.channel} 需要 1 至 3 个参数`)
    }
    return ipcArgs(
      browserIdentifierSchema.parse(args[0]),
      args[1] === undefined ? undefined : browserUrlSchema.parse(args[1]),
      args[2] === undefined ? undefined : browserCreateViewOptionsSchema.parse(args[2]),
    )
  }),
  destroyView: bindIdentifier(browserIpc.destroyView),
  beginPopupAdoption: bindIdentifier(browserIpc.beginPopupAdoption),
  acceptPopup: bindIdentifier(browserIpc.acceptPopup),
  rejectPopup: bindIdentifier(browserIpc.rejectPopup),
  setActive: bindOptionalIdentifier(browserIpc.setActive),
  reconcileViews: bindBrowserParser(browserIpc.reconcileViews, (args) => {
    requireArgs(args, 1, browserIpc.reconcileViews.channel)
    return ipcArgs(browserReconcileViewsSchema.parse(args[0]))
  }),
  navigate: bindBrowserParser(browserIpc.navigate, (args) => {
    requireArgs(args, 2, browserIpc.navigate.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]), browserUrlSchema.parse(args[1]))
  }),
  goBack: bindIdentifier(browserIpc.goBack),
  goForward: bindIdentifier(browserIpc.goForward),
  reload: bindIdentifier(browserIpc.reload),
  clearCacheAndReload: bindIdentifier(browserIpc.clearCacheAndReload),
  openConversationLink: bindBrowserParser(browserIpc.openConversationLink, (args) => {
    requireArgs(args, 1, browserIpc.openConversationLink.channel)
    try {
      return ipcArgs(httpUrlSchema().parse(args[0]))
    } catch {
      throw Error('链接无效、过长或包含明文凭证，不能交给系统浏览器')
    }
  }),
  pageAction: bindBrowserParser(browserIpc.pageAction, (args) => {
    requireArgs(args, 2, browserIpc.pageAction.channel)
    return ipcArgs(
      browserIdentifierSchema.parse(args[0]),
      z.enum(['copy-url', 'open-external', 'print', 'stop']).parse(args[1]),
    )
  }),
  previewScreenshot: bindBrowserParser(browserIpc.previewScreenshot, (args) => {
    requireArgs(args, 2, browserIpc.previewScreenshot.channel)
    return ipcArgs(
      browserIdentifierSchema.parse(args[0]),
      z.enum(['visible', 'full']).parse(args[1]),
    )
  }),
  outputScreenshot: bindBrowserParser(browserIpc.outputScreenshot, (args) => {
    requireArgs(args, 3, browserIpc.outputScreenshot.channel)
    return ipcArgs(
      browserIdentifierSchema.parse(args[0]),
      z.string().uuid().parse(args[1]),
      z.enum(['save', 'copy', 'discard']).parse(args[2]),
    )
  }),
  capturePage: bindIdentifier(browserIpc.capturePage),
  getCurrentURL: bindIdentifier(browserIpc.getCurrentURL),
  getActiveViewId: bindBrowserParser(browserIpc.getActiveViewId, (args) => {
    if (args.length > 1)
      throw new Error(`IPC ${browserIpc.getActiveViewId.channel} 最多接受 1 个参数`)
    return ipcArgs(args[0] === undefined ? undefined : browserWorkspaceKeySchema.parse(args[0]))
  }),
  syncFindShortcut: bindBrowserParser(browserIpc.syncFindShortcut, (args) => {
    requireArgs(args, 1, browserIpc.syncFindShortcut.channel)
    return ipcArgs(browserFindShortcutSyncSchema.parse(args[0]))
  }),
  getRuntimeIdentity: bindIdentifier(browserIpc.getRuntimeIdentity),
  findInPage: bindBrowserParser(browserIpc.findInPage, (args) => {
    requireArgs(args, 1, browserIpc.findInPage.channel)
    return ipcArgs(browserFindRequestSchema.parse(args[0]))
  }),
  stopFindInPage: bindBrowserParser(browserIpc.stopFindInPage, (args) => {
    requireArgs(args, 1, browserIpc.stopFindInPage.channel)
    return ipcArgs(browserStopFindRequestSchema.parse(args[0]))
  }),
  dispatchFindShortcutForSmoke: bindBrowserParser(
    browserIpc.dispatchFindShortcutForSmoke,
    (args) => {
      if (args.length < 1 || args.length > 2)
        throw new Error(`IPC ${browserIpc.dispatchFindShortcutForSmoke.channel} 参数数量不正确`)
      return ipcArgs(
        browserIdentifierSchema.parse(args[0]),
        z.enum(['workbench.find', 'workbench.newTab']).optional().parse(args[1]),
      )
    },
  ),
  getDiagnostics: bindIdentifier(browserIpc.getDiagnostics),
  getRuntimeDiagnostics: bindIdentifier(browserIpc.getRuntimeDiagnostics),
  getSessionDiagnostics: bindBrowserParser(browserIpc.getSessionDiagnostics, (args) => {
    requireArgs(args, 1, browserIpc.getSessionDiagnostics.channel)
    return ipcArgs(browserSessionDiagnosticRequestSchema.parse(args[0]))
  }),
  zoomIn: bindIdentifier(browserIpc.zoomIn),
  zoomOut: bindIdentifier(browserIpc.zoomOut),
  resetZoom: bindIdentifier(browserIpc.resetZoom),
  setZoom: bindBrowserParser(browserIpc.setZoom, (args) => {
    requireArgs(args, 2, browserIpc.setZoom.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]), browserZoomFactorSchema.parse(args[1]))
  }),
  fitWidth: bindIdentifier(browserIpc.fitWidth),
  listAudioTabs: bindNoArgs(browserIpc.listAudioTabs),
  setTabMuted: bindBrowserParser(browserIpc.setTabMuted, (args) => {
    requireArgs(args, 2, browserIpc.setTabMuted.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]), z.boolean().parse(args[1]))
  }),
  setDeviceMode: bindBrowserParser(browserIpc.setDeviceMode, (args) => {
    requireArgs(args, 2, browserIpc.setDeviceMode.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]), browserViewModeSchema.parse(args[1]))
  }),
  getViewState: bindNoArgs(browserIpc.getViewState),
  listSnapshots: bindNoArgs(browserIpc.listSnapshots),
  removeSnapshot: bindIdentifier(browserIpc.removeSnapshot),
  clearSnapshots: bindNoArgs(browserIpc.clearSnapshots),
  listHistory: bindBrowserParser(browserIpc.listHistory, (args) => {
    if (args.length > 1) throw new Error(`IPC ${browserIpc.listHistory.channel} 最多接受 1 个参数`)
    return ipcArgs(browserHistoryLimitSchema.parse(args[0]))
  }),
  clearHistory: bindNoArgs(browserIpc.clearHistory),
} as const

export const browserTaskIpcContracts = {
  start: bindBrowserParser(browserTaskIpc.start, (args) => {
    requireArgs(args, 2, browserTaskIpc.start.channel)
    return ipcArgs(browserIdentifierSchema.parse(args[0]), browserTaskGoalSchema.parse(args[1]))
  }),
  list: bindNoArgs(browserTaskIpc.list),
  get: bindIdentifier(browserTaskIpc.get),
  getActiveForTab: bindIdentifier(browserTaskIpc.getActiveForTab),
  pause: bindIdentifier(browserTaskIpc.pause),
  resume: bindBrowserParser(browserTaskIpc.resume, (args) => {
    if (args.length === 1) return ipcArgs(browserIdentifierSchema.parse(args[0]))
    requireArgs(args, 2, browserTaskIpc.resume.channel)
    return ipcArgs(
      browserIdentifierSchema.parse(args[0]),
      z
        .string()
        .max(2048)
        .refine((value) => /^https?:\/\//.test(value) && URL.parse(value)?.origin === value)
        .parse(args[1]),
    )
  }),
  cancel: bindIdentifier(browserTaskIpc.cancel),
  finish: bindIdentifier(browserTaskIpc.finish),
  listActionLogs: bindIdentifier(browserTaskIpc.listActionLogs),
} as const

export const browserDownloadIpcContracts = {
  saveImage: bindBrowserParser(browserDownloadIpc.saveImage, (args) => {
    requireArgs(args, 1, browserDownloadIpc.saveImage.channel)
    return ipcArgs(saveImageRequestSchema.parse(args[0]))
  }),
  readImageForClipboard: bindIdentifier(browserDownloadIpc.readImageForClipboard),
  list: bindNoArgs(browserDownloadIpc.list),
  get: bindIdentifier(browserDownloadIpc.get),
  keepToWorkspace: bindIdentifier(browserDownloadIpc.keepToWorkspace),
  saveAs: bindIdentifier(browserDownloadIpc.saveAs),
  discard: bindIdentifier(browserDownloadIpc.discard),
  open: bindIdentifier(browserDownloadIpc.open),
  reveal: bindIdentifier(browserDownloadIpc.reveal),
  cancel: bindIdentifier(browserDownloadIpc.cancel),
} as const
