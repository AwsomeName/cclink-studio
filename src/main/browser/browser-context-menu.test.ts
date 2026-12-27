import { EventEmitter } from 'node:events'
import { nativeEditIpcEvents } from '../../shared/ipc/native-edit'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  app: { isPackaged: false },
  writeText: vi.fn(),
  buildFromTemplate: vi.fn(),
}))

vi.mock('electron', () => ({
  app: mocks.app,
  clipboard: { writeText: mocks.writeText },
  Menu: { buildFromTemplate: mocks.buildFromTemplate },
}))

import {
  buildBrowserContextMenuTemplate,
  buildRendererContextMenuTemplate,
  installRendererContextMenu,
  normalizeBrowserContext,
} from './browser-context-menu'

function context() {
  return normalizeBrowserContext(
    { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: 'v2ex' },
    'https://www.v2ex.com/',
    {
      selectionText: 'selected',
      linkURL: 'https://www.v2ex.com/t/1',
      mediaType: 'none',
      editFlags: { canCopy: true },
    },
  )!
}

function webContents() {
  return {
    isDestroyed: vi.fn(() => false),
    canGoBack: vi.fn(() => true),
    canGoForward: vi.fn(() => false),
    goBack: vi.fn(),
    goForward: vi.fn(),
    reload: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    cut: vi.fn(),
    copy: vi.fn(),
    paste: vi.fn(),
    delete: vi.fn(),
    selectAll: vi.fn(),
  }
}

describe('browser context menu', () => {
  beforeEach(() => vi.clearAllMocks())

  it.each(['data:image/png;base64,AA==', 'blob:https://example.com/image-id'])(
    'copies pixels without forwarding a non-navigable source %s',
    (srcURL) => {
      const target = normalizeBrowserContext(
        { workspaceKey: null, tabId: 'tab-1', profileId: null },
        'https://example.com/',
        { mediaType: 'image', hasImageContents: true, srcURL, x: 25, y: 30 },
      )!
      const wc = { ...webContents(), copyImageAt: vi.fn() }
      const validate = vi.fn(() => true)
      const menu = buildBrowserContextMenuTemplate({
        context: target,
        webContents: wc as never,
        validate,
        requestOpenTab: vi.fn(),
        requestAgentMount: vi.fn(),
      })
      expect(menu.some((item) => item.id === 'copy-image-url')).toBe(false)
      const copy = menu.find((item) => item.id === 'copy-image')!
      copy.click?.({} as never, {} as never, {} as never)
      validate.mockReturnValue(false)
      copy.click?.({} as never, {} as never, {} as never)
      expect(wc.copyImageAt).toHaveBeenCalledExactlyOnceWith(25, 30)
    },
  )

  it('bounds text and rejects executable URLs before building a context', () => {
    const parsed = normalizeBrowserContext(
      { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: null },
      'https://example.com/',
      {
        selectionText: `${'a'.repeat(9_000)}\0`,
        linkURL: 'javascript:alert(1)',
        srcURL: 'https://example.com/image.png',
        mediaType: 'image',
      },
    )

    expect(parsed?.selectionText).toHaveLength(8_000)
    expect(parsed?.selectionText).not.toContain('\0')
    expect(parsed?.linkUrl).toBeNull()
    expect(parsed?.srcUrl).toBe('https://example.com/image.png')
  })

  it('keeps new-tab and Agent requests bound to workspace, tab and profile', () => {
    const requestOpenTab = vi.fn()
    const requestAgentMount = vi.fn()
    const wc = webContents()
    const template = buildBrowserContextMenuTemplate({
      context: context(),
      webContents: wc as never,
      validate: () => true,
      requestOpenTab,
      requestAgentMount,
    })

    template.find((item) => item.id === 'open-link')?.click?.({} as never, {} as never, {} as never)
    template
      .find((item) => item.id === 'send-selection-to-agent')
      ?.click?.({} as never, {} as never, {} as never)

    expect(requestOpenTab).toHaveBeenCalledWith({
      initialUrl: 'https://www.v2ex.com/t/1',
      workspaceKey: '/workspace/a',
      profileId: 'v2ex',
      sourceTabId: 'tab-1',
      forceNew: true,
    })
    expect(requestAgentMount).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceKey: '/workspace/a',
        tabId: 'tab-1',
        profileId: 'v2ex',
        source: 'selection',
        text: 'selected',
      }),
    )
  })

  it('treats an exact plain-text HTTP(S) selection as a link without accepting other text', () => {
    const plainUrl = normalizeBrowserContext(
      { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: null },
      'https://example.com/',
      { selectionText: '  https://toas.sbj.cnipa.gov.cn/toas-extra-prod/login  ' },
    )
    const sentence = normalizeBrowserContext(
      { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: null },
      'https://example.com/',
      { selectionText: '访问 https://example.com/' },
    )
    const executable = normalizeBrowserContext(
      { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: null },
      'https://example.com/',
      { selectionText: 'javascript:alert(1)' },
    )
    const editable = normalizeBrowserContext(
      { workspaceKey: '/workspace/a', tabId: 'tab-1', profileId: null },
      'https://example.com/',
      { selectionText: 'https://example.com/', isEditable: true },
    )

    expect(plainUrl?.linkUrl).toBe('https://toas.sbj.cnipa.gov.cn/toas-extra-prod/login')
    expect(sentence?.linkUrl).toBeNull()
    expect(executable?.linkUrl).toBeNull()
    expect(editable?.linkUrl).toBeNull()
  })

  it('routes speech selection through the existing validated native menu only', () => {
    const requestReadSelection = vi.fn()
    let valid = true
    const template = buildBrowserContextMenuTemplate({
      context: context(),
      webContents: webContents() as never,
      validate: () => valid,
      requestOpenTab: vi.fn(),
      requestAgentMount: vi.fn(),
      requestReadSelection,
    })
    const read = template.find((item) => item.id === 'tts.readSelection')!
    expect(read.label).toBe('朗读选中内容')
    read.click?.({} as never, {} as never, {} as never)
    expect(requestReadSelection).toHaveBeenCalledTimes(1)
    valid = false
    read.click?.({} as never, {} as never, {} as never)
    expect(requestReadSelection).toHaveBeenCalledTimes(1)
  })

  it('invalidates every callback when the bound view token is stale', () => {
    const wc = webContents()
    const requestOpenTab = vi.fn()
    const template = buildBrowserContextMenuTemplate({
      context: context(),
      webContents: wc as never,
      validate: () => false,
      requestOpenTab,
      requestAgentMount: vi.fn(),
    })

    template.find((item) => item.id === 'back')?.click?.({} as never, {} as never, {} as never)
    template.find((item) => item.id === 'open-link')?.click?.({} as never, {} as never, {} as never)

    expect(wc.goBack).not.toHaveBeenCalled()
    expect(requestOpenTab).not.toHaveBeenCalled()
  })
})

it('offers checked image actions and omits open-image on the direct image document', () => {
  const url = 'https://example.com/image'
  const context = normalizeBrowserContext(
    { tabId: 't', workspaceKey: null, profileId: null },
    url,
    { mediaType: 'image', srcURL: url, x: 16, y: 32, hasImageContents: true },
  )!
  const wc = { ...webContents(), copyImageAt: vi.fn() }
  const saveImage = vi.fn()
  const savedImage = { reveal: vi.fn(), copyPath: vi.fn() }
  const options = {
    context,
    webContents: wc as never,
    validate: () => true,
    requestOpenTab: vi.fn(),
    requestAgentMount: vi.fn(),
    saveImage,
    savedImage,
  }
  const menu = buildBrowserContextMenuTemplate(options)
  expect(menu.map((i) => i.id)).not.toContain('open-image')
  for (const id of [
    'save-image',
    'save-image-as',
    'copy-image',
    'reveal-saved-image',
    'copy-saved-image-path',
  ])
    menu.find((i) => i.id === id)!.click!({} as never, {} as never, {} as never)
  expect(saveImage.mock.calls).toEqual([['downloads'], ['save-as']])
  expect(wc.copyImageAt).toHaveBeenCalledWith(16, 32)
  expect(savedImage.reveal).toHaveBeenCalledOnce()
  expect(savedImage.copyPath).toHaveBeenCalledOnce()
  const embedded = buildBrowserContextMenuTemplate({
    ...options,
    savedImage: undefined,
    context: { ...context, pageUrl: 'https://example.com/', hasImageContents: false },
  })
  expect(embedded.find((i) => i.id === 'copy-image')?.enabled).toBe(false)
  expect(embedded.map((i) => i.id)).toContain('open-image')
  expect(embedded.map((i) => i.id)).not.toContain('copy-saved-image-path')
})

describe('renderer native editing context menu', () => {
  beforeEach(() => vi.clearAllMocks())

  it('builds standard editing items for editable inputs and respects editFlags', () => {
    const wc = webContents()
    const template = buildRendererContextMenuTemplate({
      params: {
        isEditable: true,
        formControlType: 'text-area',
        editFlags: {
          canUndo: true,
          canRedo: false,
          canCut: true,
          canCopy: true,
          canPaste: false,
          canDelete: true,
          canSelectAll: true,
          canEditRichly: false,
        },
      },
      webContents: wc as never,
      validate: () => true,
    })

    expect(template.filter((item) => item.type !== 'separator').map((item) => item.id)).toEqual([
      'undo',
      'redo',
      'cut',
      'copy',
      'paste',
      'delete',
      'select-all',
    ])
    expect(template.find((item) => item.id === 'paste')?.enabled).toBe(false)
    expect(template.find((item) => item.id === 'undo')?.enabled).toBe(true)

    template.find((item) => item.id === 'paste')?.click?.({} as never, {} as never, {} as never)
    template.find((item) => item.id === 'undo')?.click?.({} as never, {} as never, {} as never)
    expect(wc.paste).not.toHaveBeenCalled()
    expect(wc.undo).toHaveBeenCalledOnce()
  })

  it('omits cut and copy for password inputs while keeping paste and select-all', () => {
    const wc = webContents()
    const template = buildRendererContextMenuTemplate({
      params: {
        isEditable: true,
        formControlType: 'input-password',
        editFlags: {
          canUndo: false,
          canRedo: false,
          canCut: true,
          canCopy: true,
          canPaste: true,
          canDelete: true,
          canSelectAll: true,
          canEditRichly: false,
        },
      },
      webContents: wc as never,
      validate: () => true,
    })

    const ids = template.filter((item) => item.type !== 'separator').map((item) => item.id)
    expect(ids).toEqual(['undo', 'redo', 'paste', 'delete', 'select-all'])
    expect(ids).not.toContain('cut')
    expect(ids).not.toContain('copy')
    expect(template.find((item) => item.id === 'paste')?.enabled).toBe(true)
  })

  it('offers copy and select-all for read-only text controls and nothing for plain text', () => {
    const wc = webContents()
    const readonlyTemplate = buildRendererContextMenuTemplate({
      params: {
        isEditable: false,
        formControlType: 'text-area',
        editFlags: {
          canUndo: false,
          canRedo: false,
          canCut: false,
          canCopy: true,
          canPaste: false,
          canDelete: false,
          canSelectAll: true,
          canEditRichly: false,
        },
      },
      webContents: wc as never,
      validate: () => true,
    })
    expect(readonlyTemplate.map((item) => item.id)).toEqual(['copy', 'select-all'])

    const plainTextTemplate = buildRendererContextMenuTemplate({
      params: {
        isEditable: false,
        formControlType: 'none',
        editFlags: {
          canUndo: false,
          canRedo: false,
          canCut: false,
          canCopy: true,
          canPaste: false,
          canDelete: false,
          canSelectAll: true,
          canEditRichly: false,
        },
      },
      webContents: wc as never,
      validate: () => true,
    })
    expect(plainTextTemplate).toEqual([])
  })

  function shell() {
    const popup = vi.fn()
    const closePopup = vi.fn()
    mocks.buildFromTemplate.mockReturnValue({ popup, closePopup })
    const mainFrame = { detached: false }
    const subFrame = { detached: false }
    const wc = Object.assign(new EventEmitter(), webContents(), {
      ipc: new EventEmitter(),
      mainFrame,
      focusedFrame: mainFrame,
      isFocused: vi.fn(() => true),
      focus: vi.fn(),
      getZoomFactor: () => 1.5,
      copyImageAt: vi.fn(),
    })
    const win = Object.assign(new EventEmitter(), {
      isDestroyed: vi.fn(() => false),
      isFocused: vi.fn(() => true),
      webContents: wc,
    })
    const trusted = vi.fn(() => true)
    installRendererContextMenu(win as never, wc as never, trusted)
    const signal = (value: unknown, senderFrame = mainFrame) =>
      wc.ipc.emit(nativeEditIpcEvents.target, { sender: wc, senderFrame }, value)
    const editFlags = {
      canUndo: true,
      canRedo: true,
      canPaste: true,
      canCopy: true,
      canCut: true,
      canSelectAll: true,
      canDelete: true,
    }
    const menu = (frame: typeof mainFrame | null = mainFrame, type = 'input-text') =>
      wc.emit('context-menu', {}, { frame, isEditable: true, formControlType: type, editFlags })
    const trigger = { sensitive: false, readOnly: false }
    const open = () => {
      signal(trigger)
      menu()
    }
    const template = () =>
      mocks.buildFromTemplate.mock.calls.at(-1)![0] as Array<{ id?: string; click?: () => void }>
    return {
      popup,
      closePopup,
      mainFrame,
      subFrame,
      wc,
      win,
      signal,
      menu,
      open,
      trusted,
      template,
      trigger,
      editFlags,
    }
  }

  it('removes only the owned native edit listener when the shell is destroyed', () => {
    const { wc } = shell()
    const other = vi.fn()
    wc.ipc.on(nativeEditIpcEvents.target, other)
    expect(wc.ipc.listenerCount(nativeEditIpcEvents.target)).toBe(2)
    wc.emit('destroyed')
    expect(wc.ipc.listeners(nativeEditIpcEvents.target)).toEqual([other])
  })

  it('requires a trusted one-shot preload gesture and a live, focused main frame', () => {
    const { menu, signal, trigger, open, subFrame, trusted, popup, wc } = shell()
    menu()
    signal(trigger, subFrame)
    menu()
    signal({ ...trigger, value: 'unexpected' })
    menu()
    signal(trigger)
    menu(null)
    menu()
    signal(trigger)
    menu(subFrame)
    signal(trigger)
    menu(undefined, 'none')
    trusted.mockReturnValue(false)
    open()
    trusted.mockReturnValue(true)
    wc.focusedFrame = subFrame
    open()
    expect(popup).not.toHaveBeenCalled()
    wc.focusedFrame = wc.mainFrame
    open()
    menu()
    expect(popup).toHaveBeenCalledOnce()
  })

  it('reclaims focus from a browser view on direct right-click but never on paste', () => {
    const { wc, signal, trigger, menu, popup, template, open } = shell()
    wc.isFocused.mockReturnValue(false)
    wc.focus.mockImplementation(() => wc.isFocused.mockReturnValue(true))
    signal(trigger)
    menu(wc.mainFrame, 'text-area')
    expect(wc.focus).toHaveBeenCalledOnce()
    expect(popup).toHaveBeenCalledOnce()
    template().find((item) => item.id === 'paste')!.click!()
    expect(wc.paste).toHaveBeenCalledOnce()

    open()
    expect(popup).toHaveBeenCalledTimes(2)
    const stalePaste = template().find((item) => item.id === 'paste')!.click!
    wc.isFocused.mockReturnValue(false)
    stalePaste()
    wc.emit('blur')
    wc.isFocused.mockReturnValue(true)
    stalePaste()
    expect(wc.paste).toHaveBeenCalledOnce()
    expect(wc.focus).toHaveBeenCalledOnce()
  })

  it('does not reclaim focus for keyboard triggers, background windows or detached frames', () => {
    const { wc, win, signal, trigger, editFlags, open, popup } = shell()
    wc.isFocused.mockReturnValue(false)
    signal({ ...trigger, keyboard: { x: 20, y: 41, editFlags } })
    signal({ ...trigger, credentialMouse: editFlags })
    win.isFocused.mockReturnValue(false)
    signal({ sensitive: true, readOnly: false, credentialMouse: editFlags })
    open()
    win.isFocused.mockReturnValue(true)
    wc.mainFrame.detached = true
    open()
    expect(wc.focus).not.toHaveBeenCalled()
    expect(popup).not.toHaveBeenCalled()
  })

  it('keeps revealed credentials private and accepts only the applicable read-only commands', () => {
    const { signal, menu, template, popup, wc } = shell()
    signal({ sensitive: true, readOnly: false })
    menu()
    expect(
      template()
        .map((i) => i.id)
        .filter(Boolean),
    ).toEqual(['undo', 'redo', 'paste', 'delete', 'select-all'])
    template().find((i) => i.id === 'paste')!.click!()
    expect(wc.paste).toHaveBeenCalledOnce()
    signal({ sensitive: false, readOnly: true })
    menu()
    expect(template().map((i) => i.id)).toEqual(['copy', 'select-all'])
    signal({ sensitive: true, readOnly: true })
    menu()
    expect(popup).toHaveBeenCalledTimes(2)
  })

  it('opens a credential mouse menu without waiting for a native selection payload', () => {
    const { wc, signal, editFlags, menu, popup, template } = shell()
    wc.isFocused.mockReturnValue(false)
    wc.focus.mockImplementation(() => wc.isFocused.mockReturnValue(true))
    signal({ sensitive: true, readOnly: false, credentialMouse: editFlags })
    expect(popup).toHaveBeenCalledOnce()
    expect(wc.focus).toHaveBeenCalledOnce()
    expect(
      template()
        .map((i) => i.id)
        .filter(Boolean),
    ).toEqual(['undo', 'redo', 'paste', 'delete', 'select-all'])
    template().find((i) => i.id === 'paste')!.click!()
    expect(wc.paste).toHaveBeenCalledOnce()
    menu()
    expect(popup).toHaveBeenCalledOnce()
  })

  it('revokes dismissed callbacks without letting a late dismissal revoke the next menu', () => {
    const { open, popup, wc, template } = shell()
    open()
    const paste = template().find((i) => i.id === 'paste')!.click!
    popup.mock.calls[0][0].callback()
    paste()
    expect(wc.paste).not.toHaveBeenCalled()
    open()
    open()
    popup.mock.calls[1][0].callback()
    template().find((i) => i.id === 'paste')!.click!()
    expect(wc.paste).toHaveBeenCalledOnce()
  })

  it('anchors a keyboard menu at the zoomed control and consumes its callback once', () => {
    const { signal, menu, template, popup, trigger, editFlags, win, wc } = shell()
    signal({ ...trigger, keyboard: { x: 20, y: 41, editFlags } })
    menu()
    expect(popup).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ window: win, x: 30, y: 62 }),
    )
    const select = template().find((i) => i.id === 'select-all')!.click!
    select()
    select()
    expect(wc.selectAll).toHaveBeenCalledOnce()
  })

  it.each([
    'cancel',
    'blur',
    'view',
    'switch',
    'navigation',
    'trust',
    'frame',
    'destroy',
    'replace',
  ])('rejects stale edits after %s', (reason) => {
    const { open, win, wc, trusted, mainFrame, subFrame, signal, template } = shell()
    open()
    const paste = template().find((i) => i.id === 'paste')!.click!
    switch (reason) {
      case 'cancel':
        signal('cancel')
        break
      case 'blur':
        win.emit('blur')
        break
      case 'view':
        wc.emit('blur')
        break
      case 'switch':
        wc.focusedFrame = subFrame
        break
      case 'navigation':
        wc.emit('did-start-navigation', { isMainFrame: true })
        break
      case 'trust':
        trusted.mockReturnValue(false)
        break
      case 'frame':
        mainFrame.detached = true
        break
      case 'destroy':
        wc.isDestroyed.mockReturnValue(true)
        break
      case 'replace':
        open()
        break
    }
    paste()
    expect(wc.paste).not.toHaveBeenCalled()
  })

  it('keeps isolated image copying bound to its original subframe', () => {
    const { wc, template, subFrame } = shell()
    wc.emit(
      'context-menu',
      {},
      { frame: subFrame, mediaType: 'image', hasImageContents: true, x: 12, y: 34 },
    )
    expect(template().map((i) => i.id)).toEqual(['copy-image'])
    template()[0].click!()
    subFrame.detached = true
    template()[0].click!()
    expect(wc.copyImageAt).toHaveBeenCalledExactlyOnceWith(12, 34)
  })

  it('does not auto-dismiss packaged menus just because a test path is present', () => {
    vi.useFakeTimers()
    vi.stubEnv('CCLINK_STUDIO_TEST_USER_DATA_PATH', '/isolated')
    vi.stubEnv('CCLINK_STUDIO_PACKAGED_SMOKE', undefined)
    mocks.app.isPackaged = true
    try {
      const { open, closePopup } = shell()
      open()
      vi.advanceTimersByTime(100)
      expect(closePopup).not.toHaveBeenCalled()
    } finally {
      mocks.app.isPackaged = false
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })

  it('cancels the smoke timer on dismissal and never closes a replacement or destroyed window', () => {
    vi.useFakeTimers()
    vi.stubEnv('CCLINK_STUDIO_TEST_USER_DATA_PATH', '/isolated')
    try {
      const { open, popup, closePopup, win, template, wc } = shell()
      open()
      popup.mock.calls[0][0].callback()
      open()
      vi.advanceTimersByTime(50)
      expect(closePopup).toHaveBeenCalledOnce()
      template().find((i) => i.id === 'paste')!.click!()
      expect(wc.paste).not.toHaveBeenCalled()
      open()
      win.isDestroyed.mockReturnValue(true)
      vi.advanceTimersByTime(50)
      expect(closePopup).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })
})
