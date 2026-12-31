import { editHistory } from '../runtime/composer-edit'
import { isAbsolute } from 'node:path'
import {
  app,
  clipboard,
  Menu,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'
import type {
  BrowserContext,
  BrowserContextAgentRequest,
  BrowserOpenTabRequest,
} from '../../shared/ipc/browser'
import {
  browserContextSchema,
  browserUrlSchema,
  imageDocumentRequestSchema,
} from '../../shared/ipc/browser-schema'
import {
  nativeEditIpcEvents,
  nativeEditSchema,
  type NativeEditTarget,
} from '../../shared/ipc/native-edit'
import { resolveMainUserDataOverride } from '../runtime/user-data-path'

const MAX_CONTEXT_TEXT_LENGTH = 8_000

export type BrowserContextActionId =
  | 'back'
  | 'forward'
  | 'reload'
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'delete'
  | 'select-all'
  | 'copy-selection'
  | 'copy-link'
  | 'save-image'
  | 'save-image-as'
  | 'copy-image'
  | 'reveal-saved-image'
  | 'copy-saved-image-path'
  | 'copy-image-url'
  | 'open-link'
  | 'open-image'
  | 'send-selection-to-agent'
  | 'send-link-to-agent'
  | 'send-image-to-agent'
  | 'send-page-to-agent'
  | 'tts.readSelection'

export interface BrowserContextMenuBinding {
  workspaceKey: string | null
  tabId: string
  profileId: string | null
}

interface BrowserContextMenuOptions {
  context: BrowserContext
  webContents: WebContents
  validate: () => boolean
  requestOpenTab: (request: BrowserOpenTabRequest) => void
  requestAgentMount: (request: BrowserContextAgentRequest) => void
  saveImage?: (destination: 'downloads' | 'save-as') => void
  savedImage?: { reveal: () => void; copyPath: () => void }
  requestReadSelection?: () => void
}

function boundedText(value: string): string {
  return value.replaceAll('\0', '').slice(0, MAX_CONTEXT_TEXT_LENGTH)
}

function optionalBrowserUrl(value: string | undefined): string | null {
  if (!value) return null
  const parsed = browserUrlSchema.safeParse(value.trim())
  return parsed.success ? parsed.data : null
}

function optionalHttpBrowserUrl(value: string | undefined): string | null {
  const parsed = optionalBrowserUrl(value)
  if (!parsed || parsed === 'about:blank') return null
  return ['http:', 'https:'].includes(new URL(parsed).protocol) ? parsed : null
}

export function normalizeBrowserContext(
  binding: BrowserContextMenuBinding,
  pageUrl: string,
  params: {
    x?: number
    y?: number
    hasImageContents?: boolean
    selectionText?: string
    linkURL?: string
    srcURL?: string
    isEditable?: boolean
    mediaType?: string
    editFlags?: Partial<BrowserContext['editFlags']>
  },
): BrowserContext | null {
  const selectionText = boundedText(params.selectionText ?? '')
  const candidate = {
    ...binding,
    x: params.x ?? 0,
    y: params.y ?? 0,
    hasImageContents: params.hasImageContents === true,
    pageUrl,
    selectionText,
    // ADR 0013：isolated world 会在右键纯文本 URL 时只选中该 URL。
    linkUrl:
      optionalBrowserUrl(params.linkURL) ??
      (params.isEditable === true ? null : optionalHttpBrowserUrl(selectionText)),
    srcUrl: optionalBrowserUrl(params.srcURL),
    isEditable: params.isEditable === true,
    mediaType: params.mediaType ?? 'none',
    editFlags: normalizeEditFlags(params.editFlags),
  }
  const parsed = browserContextSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

function separator(): MenuItemConstructorOptions {
  return { type: 'separator' }
}

const TEXT_FORM_CONTROL_TYPES = new Set<ContextMenuParams['formControlType']>([
  'text-area',
  'input-text',
  'input-search',
  'input-url',
  'input-email',
  'input-telephone',
  'input-number',
])

type NativeEditFlags = Pick<
  BrowserContext['editFlags'],
  'canUndo' | 'canRedo' | 'canCut' | 'canCopy' | 'canPaste' | 'canDelete' | 'canSelectAll'
>

function normalizeEditFlags(
  editFlags?: Partial<BrowserContext['editFlags']>,
): BrowserContext['editFlags'] {
  return {
    canUndo: editFlags?.canUndo === true,
    canRedo: editFlags?.canRedo === true,
    canCut: editFlags?.canCut === true,
    canCopy: editFlags?.canCopy === true,
    canPaste: editFlags?.canPaste === true,
    canDelete: editFlags?.canDelete === true,
    canSelectAll: editFlags?.canSelectAll === true,
  }
}

function buildNativeEditMenuItems(
  webContents: WebContents,
  editFlags: NativeEditFlags,
  run: (action: () => void) => () => void,
  options: { studio?: boolean; hideCopyCut?: boolean; readOnly?: boolean } = {},
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [
    {
      id: 'undo',
      label: '撤销',
      enabled: editFlags.canUndo,
      click: run(() => (options.studio ? editHistory(webContents, 'undo') : webContents.undo())),
    },
    {
      id: 'redo',
      label: '重做',
      enabled: editFlags.canRedo,
      click: run(() => (options.studio ? editHistory(webContents, 'redo') : webContents.redo())),
    },
    separator(),
  ]
  if (!options.hideCopyCut) {
    items.push(
      {
        id: 'cut',
        label: '剪切',
        enabled: editFlags.canCut,
        click: run(() => webContents.cut()),
      },
      {
        id: 'copy',
        label: '复制',
        enabled: editFlags.canCopy,
        click: run(() => webContents.copy()),
      },
    )
  }
  items.push(
    {
      id: 'paste',
      label: '粘贴',
      enabled: editFlags.canPaste,
      click: run(() => webContents.paste()),
    },
    {
      id: 'delete',
      label: '删除',
      enabled: editFlags.canDelete,
      click: run(() => webContents.delete()),
    },
    {
      id: 'select-all',
      label: '全选',
      enabled: editFlags.canSelectAll,
      click: run(() => webContents.selectAll()),
    },
  )
  return items
    .filter((item) => !options.readOnly || item.id === 'copy' || item.id === 'select-all')
    .map((item) => (item.enabled === false ? { ...item, click: undefined } : item))
}

export function buildRendererContextMenuTemplate({
  params,
  webContents,
  validate,
  sensitive = false,
}: {
  params: Pick<ContextMenuParams, 'isEditable' | 'formControlType' | 'editFlags'>
  webContents: WebContents
  validate: () => boolean
  sensitive?: boolean
}): MenuItemConstructorOptions[] {
  const password = params.formControlType === 'input-password'
  if (!password && !TEXT_FORM_CONTROL_TYPES.has(params.formControlType)) return []
  const editFlags = normalizeEditFlags(params.editFlags)
  const run =
    (action: () => void): (() => void) =>
    () => {
      if (webContents.isDestroyed() || !validate()) return
      action()
    }
  const hideCopyCut = password || sensitive
  if (!params.isEditable && (hideCopyCut || !(editFlags.canCopy || editFlags.canSelectAll)))
    return []
  return buildNativeEditMenuItems(webContents, editFlags, run, {
    hideCopyCut,
    studio: true,
    readOnly: !params.isEditable,
  })
}

function popupNativeContextMenu(
  window: Electron.BrowserWindow,
  template: MenuItemConstructorOptions[],
  position?: Electron.Point,
  onClosed?: () => void,
): (() => void) | undefined {
  if (template.length === 0 || window.isDestroyed()) return
  const menu = Menu.buildFromTemplate(template)
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const finish = () => {
    if (closed) return
    closed = true
    clearTimeout(timer)
    onClosed?.()
  }
  const close = () => {
    if (closed) return
    finish()
    if (!window.isDestroyed()) menu.closePopup(window)
  }
  menu.popup({ window, ...position, callback: finish })
  if (
    !closed &&
    process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH &&
    isAbsolute(resolveMainUserDataOverride(app.isPackaged) ?? '')
  ) {
    // Playwright's page-level Escape cannot dismiss a native macOS menu.
    timer = setTimeout(close, 50)
  }
  return closed ? undefined : close
}

export function buildBrowserContextMenuTemplate({
  context,
  webContents,
  validate,
  requestOpenTab,
  requestAgentMount,
  requestReadSelection,
  saveImage,
  savedImage,
}: BrowserContextMenuOptions): MenuItemConstructorOptions[] {
  const run =
    (action: () => void): (() => void) =>
    () => {
      if (!validate() || webContents.isDestroyed()) return
      action()
    }
  const open = (url: string): void =>
    requestOpenTab({
      initialUrl: url,
      workspaceKey: context.workspaceKey,
      profileId: context.profileId,
      sourceTabId: context.tabId,
      forceNew: true,
    })
  const send = (
    source: BrowserContextAgentRequest['source'],
    values: Pick<BrowserContextAgentRequest, 'text' | 'url'> = {},
  ): void =>
    requestAgentMount({
      workspaceKey: context.workspaceKey,
      tabId: context.tabId,
      profileId: context.profileId,
      source,
      pageUrl: context.pageUrl,
      ...values,
    })

  const template: MenuItemConstructorOptions[] = [
    {
      id: 'back',
      label: '后退',
      enabled: webContents.canGoBack(),
      click: run(() => webContents.goBack()),
    },
    {
      id: 'forward',
      label: '前进',
      enabled: webContents.canGoForward(),
      click: run(() => webContents.goForward()),
    },
    { id: 'reload', label: '刷新', click: run(() => webContents.reload()) },
  ]

  if (context.isEditable) {
    template.push(separator(), ...buildNativeEditMenuItems(webContents, context.editFlags, run))
  } else if (context.selectionText) {
    template.push(separator(), {
      id: 'copy-selection',
      label: '复制选中文本',
      click: run(() => clipboard.writeText(context.selectionText)),
    })
  }

  if (context.linkUrl) {
    template.push(
      separator(),
      { id: 'open-link', label: '在新 Tab 打开链接', click: run(() => open(context.linkUrl!)) },
      {
        id: 'copy-link',
        label: '复制链接',
        click: run(() => clipboard.writeText(context.linkUrl!)),
      },
      {
        id: 'send-link-to-agent',
        label: '将链接挂到 Agent',
        click: run(() => send('link', { url: context.linkUrl! })),
      },
    )
  }

  // Blob/data images have pixels even when the URL is not eligible for navigation or sharing.
  if (context.mediaType === 'image') {
    template.push(separator(), nativeImageCopyItem(webContents, context, validate))
  }
  if (context.mediaType === 'image' && context.srcUrl) {
    if (context.srcUrl !== context.pageUrl)
      template.push({
        id: 'open-image',
        label: '在新 Tab 打开图片',
        click: run(() => open(context.srcUrl!)),
      })
    if (saveImage && imageDocumentRequestSchema.shape.sourceUrl.safeParse(context.srcUrl).success)
      template.push(
        { id: 'save-image', label: '保存图片', click: run(() => saveImage('downloads')) },
        { id: 'save-image-as', label: '图片另存为…', click: run(() => saveImage('save-as')) },
      )
    if (savedImage)
      template.push(
        {
          id: 'reveal-saved-image',
          label: '在 Finder 中显示已保存图片',
          click: run(savedImage.reveal),
        },
        { id: 'copy-saved-image-path', label: '复制已保存路径', click: run(savedImage.copyPath) },
      )
    template.push(
      {
        id: 'copy-image-url',
        label: '复制图片地址',
        click: run(() => clipboard.writeText(context.srcUrl!)),
      },
      {
        id: 'send-image-to-agent',
        label: '将图片挂到 Agent',
        click: run(() => send('image', { url: context.srcUrl! })),
      },
    )
  }

  if (context.selectionText) {
    if (requestReadSelection && !context.isEditable)
      template.push({
        id: 'tts.readSelection',
        label: '朗读选中内容',
        click: run(requestReadSelection),
      })
    template.push({
      id: 'send-selection-to-agent',
      label: '发送到会话',
      sublabel: '仅本条消息',
      click: run(() => send('selection', { text: context.selectionText })),
    })
  } else if (!context.linkUrl && !(context.mediaType === 'image' && context.srcUrl)) {
    template.push(separator(), {
      id: 'send-page-to-agent',
      label: '将当前页面挂到 Agent',
      click: run(() => send('page', { url: context.pageUrl })),
    })
  }

  return template
}

function nativeImageCopyItem(
  wc: WebContents,
  { x, y, hasImageContents }: { x: number; y: number; hasImageContents: boolean },
  valid: () => boolean,
): MenuItemConstructorOptions {
  return {
    id: 'copy-image',
    label: '复制图片',
    enabled: hasImageContents,
    click: () => {
      if (hasImageContents && !wc.isDestroyed() && valid()) wc.copyImageAt(x, y)
    },
  }
}

// Sandboxed document frames and personal views have no Studio context bridge.
export function installIsolatedImageMenu(
  win: Electron.BrowserWindow,
  wc: WebContents,
  valid: () => boolean,
): void {
  wc.on('context-menu', (_event, params) => {
    const frame = params.frame
    if (!frame || params.mediaType !== 'image' || !params.hasImageContents) return
    if (wc === win.webContents && frame === wc.mainFrame) return
    const current = () =>
      !win.isDestroyed() &&
      !wc.isDestroyed() &&
      valid() &&
      params.frame === frame &&
      !frame.detached
    if (!current()) return
    popupNativeContextMenu(win, [nativeImageCopyItem(wc, params, current)])
  })
}

function subscribeNativeEdit(
  wc: WebContents,
  listener: (event: Electron.IpcMainEvent, value: unknown) => void,
): () => void {
  const ipc = wc.ipc
  wc.ipc.on(nativeEditIpcEvents.target, listener)
  return () => ipc.removeListener(nativeEditIpcEvents.target, listener)
}

/**
 * Trusted Studio renderer windows delegate business menus to ContextMenuHost.
 * Standard text controls (<input>/<textarea>) that do not call preventDefault()
 * fall through here for native editing (including image/long-text paste via DOM
 * paste events), while sandboxed subframes keep isolated image copy.
 */
export function installRendererContextMenu(
  win: Electron.BrowserWindow,
  wc: WebContents,
  valid: () => boolean,
): void {
  let pending: NativeEditTarget | undefined
  let close: (() => void) | undefined
  let generation = 0
  const invalidate = () => {
    generation++
    pending = undefined
    close?.()
    close = undefined
  }
  const trusted = () => !win.isDestroyed() && !wc.isDestroyed() && win.webContents === wc && valid()
  const activeMainFrame = (frame: Electron.WebFrameMain) =>
    trusted() && win.isFocused() && !frame.detached && frame === wc.mainFrame
  const focused = (frame: Electron.WebFrameMain) =>
    activeMainFrame(frame) && wc.isFocused() && frame === wc.focusedFrame
  const popup = (template: MenuItemConstructorOptions[], position?: Electron.Point) => {
    const atOpen = generation
    close = popupNativeContextMenu(win, template, position, () => {
      if (generation !== atOpen) return
      generation++
      close = undefined
    })
  }
  const open = (
    frame: Electron.WebFrameMain,
    target: NativeEditTarget,
    params: Pick<ContextMenuParams, 'isEditable' | 'formControlType' | 'editFlags'>,
  ) => {
    // A direct right-click can leave native focus in the embedded WebContentsView.
    if (!target.keyboard && activeMainFrame(frame) && !wc.isFocused()) wc.focus()
    if (!focused(frame)) return
    const atOpen = generation
    const template = buildRendererContextMenuTemplate({
      params: {
        formControlType: params.formControlType,
        editFlags: params.editFlags,
        isEditable: params.isEditable && !target.readOnly,
      },
      sensitive: target.sensitive,
      webContents: wc,
      validate: () => {
        if (generation !== atOpen || !focused(frame)) return false
        generation++
        close = undefined
        return true
      },
    })
    const point = target.keyboard
    const zoom = point ? wc.getZoomFactor() : 1
    popup(
      template,
      point && {
        x: Math.round(point.x * zoom),
        y: Math.round(point.y * zoom),
      },
    )
  }

  // Scoped to this shell, with no API exposed to the page or Browser WebContentsViews.
  const unsubscribeNativeEdit = subscribeNativeEdit(wc, (event, value) => {
    if (event.sender !== wc || !trusted() || event.senderFrame !== wc.mainFrame) return
    invalidate()
    const result = nativeEditSchema.safeParse(value)
    if (!result.success || result.data === 'cancel') return
    const target = result.data
    const editFlags = target.keyboard?.editFlags ?? target.credentialMouse
    if (!editFlags) {
      pending = target
      return
    }
    open(wc.mainFrame, target, {
      formControlType: 'input-text',
      isEditable: !target.readOnly,
      editFlags: { ...editFlags, canEditRichly: false },
    })
  })
  win.on('blur', invalidate)
  wc.on('blur', invalidate)
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame) invalidate()
  })
  wc.once('destroyed', () => {
    unsubscribeNativeEdit()
    invalidate()
  })
  wc.on('context-menu', (_event, params) => {
    const frame = params.frame
    const target = pending
    pending = undefined
    if (!frame || !trusted()) return
    if (frame !== wc.mainFrame) {
      invalidate()
      if (params.mediaType !== 'image' || !params.hasImageContents) return
      const atOpen = generation
      const current = () =>
        generation === atOpen &&
        trusted() &&
        win.isFocused() &&
        params.frame === frame &&
        !frame.detached
      if (!current()) return
      popup([nativeImageCopyItem(wc, params, current)])
      return
    }
    if (target) open(frame, target, params)
  })
}

export function showBrowserContextMenu(
  window: Electron.BrowserWindow,
  options: BrowserContextMenuOptions,
): void {
  popupNativeContextMenu(window, buildBrowserContextMenuTemplate(options))
}
