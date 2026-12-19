import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  writeText: vi.fn(),
  buildFromTemplate: vi.fn(),
}))

vi.mock('electron', () => ({
  clipboard: { writeText: mocks.writeText },
  Menu: { buildFromTemplate: mocks.buildFromTemplate },
}))

import { buildBrowserContextMenuTemplate, normalizeBrowserContext } from './browser-context-menu'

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
