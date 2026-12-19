import { clipboard, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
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
    editFlags: {
      canUndo: params.editFlags?.canUndo === true,
      canRedo: params.editFlags?.canRedo === true,
      canCut: params.editFlags?.canCut === true,
      canCopy: params.editFlags?.canCopy === true,
      canPaste: params.editFlags?.canPaste === true,
      canDelete: params.editFlags?.canDelete === true,
      canSelectAll: params.editFlags?.canSelectAll === true,
    },
  }
  const parsed = browserContextSchema.safeParse(candidate)
  return parsed.success ? parsed.data : null
}

function separator(): MenuItemConstructorOptions {
  return { type: 'separator' }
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
    template.push(
      separator(),
      {
        id: 'undo',
        label: '撤销',
        enabled: context.editFlags.canUndo,
        click: run(() => webContents.undo()),
      },
      {
        id: 'redo',
        label: '重做',
        enabled: context.editFlags.canRedo,
        click: run(() => webContents.redo()),
      },
      separator(),
      {
        id: 'cut',
        label: '剪切',
        enabled: context.editFlags.canCut,
        click: run(() => webContents.cut()),
      },
      {
        id: 'copy',
        label: '复制',
        enabled: context.editFlags.canCopy,
        click: run(() => webContents.copy()),
      },
      {
        id: 'paste',
        label: '粘贴',
        enabled: context.editFlags.canPaste,
        click: run(() => webContents.paste()),
      },
      {
        id: 'delete',
        label: '删除',
        enabled: context.editFlags.canDelete,
        click: run(() => webContents.delete()),
      },
      {
        id: 'select-all',
        label: '全选',
        enabled: context.editFlags.canSelectAll,
        click: run(() => webContents.selectAll()),
      },
    )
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
      label: '将选中文本挂到 Agent',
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
    const current = () => !win.isDestroyed() && valid() && params.frame === frame && !frame.detached
    if (!current()) return
    Menu.buildFromTemplate([nativeImageCopyItem(wc, params, current)]).popup({ window: win })
  })
}

export function showBrowserContextMenu(
  window: Electron.BrowserWindow,
  options: BrowserContextMenuOptions,
): void {
  const menu = Menu.buildFromTemplate(buildBrowserContextMenuTemplate(options))
  menu.popup({ window })
  if (process.env.CCLINK_STUDIO_TEST_USER_DATA_PATH) {
    // Playwright's page-level Escape cannot dismiss a native macOS menu. The isolated smoke still
    // proves that the real menu was built and opened, then closes it so later window checks can run.
    setTimeout(() => menu.closePopup(window), 50)
  }
}
