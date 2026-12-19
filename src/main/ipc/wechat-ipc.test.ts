import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockIpcMain = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  handle: vi.fn((channel: string, handler: (...args: any[]) => any) => {
    mockIpcMain.handlers.set(channel, handler)
  }),
}))
const mockConvert = vi.hoisted(() => vi.fn())

vi.mock('electron', () => ({ ipcMain: mockIpcMain }))
vi.mock('../wechat/convert', () => ({
  convertMarkdownDocumentToWechatHTML: mockConvert,
}))

import { registerWechatIPC } from './wechat-ipc'

describe('registerWechatIPC', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    mockConvert.mockReset()
  })

  it('passes the Markdown document path to the document-level converter', async () => {
    mockConvert.mockResolvedValue({
      html: '<p>article</p>',
      embeddedImages: 1,
      warnings: [],
    })
    registerWechatIPC(createGuard('trusted') as never)

    await expect(
      mockIpcMain.handlers.get('wechat:convert')?.(
        { sender: 'trusted' },
        { markdown: '# Article', documentPath: '/tmp/article.md' },
      ),
    ).resolves.toEqual({
      html: '<p>article</p>',
      embeddedImages: 1,
      warnings: [],
    })
    expect(mockConvert).toHaveBeenCalledWith('# Article', '/tmp/article.md')
  })

  it('rejects an untrusted sender before converting local images', () => {
    registerWechatIPC(createGuard('trusted') as never)

    expect(() =>
      mockIpcMain.handlers.get('wechat:convert')?.(
        { sender: 'other' },
        { markdown: '# Article', documentPath: '/tmp/article.md' },
      ),
    ).toThrow('untrusted')
    expect(mockConvert).not.toHaveBeenCalled()
  })
})

function createGuard(trustedSender: string) {
  return {
    assert: (event: { sender: string }) => {
      if (event.sender !== trustedSender) throw new Error('untrusted')
    },
    isTrusted: (event: { sender: string }) => event.sender === trustedSender,
  }
}

describe('个人微信查询权限', () => {
  beforeEach(() => {
    mockIpcMain.handlers.clear()
    registerWechatIPC(createGuard('trusted') as never)
  })

  it('blocks untrusted requests before component detection', () => {
    expect(() =>
      mockIpcMain.handlers.get('wechat:inbox')?.({ sender: 'other' }, { action: 'inspect' }),
    ).toThrow('untrusted')
  })

  it.each([
    { action: 'connect', browse: true, path: '/bin/sh' },
    { action: 'connect', browse: false },
    { action: 'connect', path: '/bin/sh' },
    { action: 'inspect', path: '/bin/sh' },
    { action: 'history', handle: 'ab7d4210-22f5-4f73-9350-123456789abc', id: '--help', offset: 0 },
    { action: 'history', handle: 'ab7d4210-22f5-4f73-9350-123456789abc', id: 'u', offset: -1 },
    { action: 'send' },
    { action: 'init' },
    { action: 'export' },
  ])('rejects invalid operations and argument injection', async (request) => {
    expect(
      await mockIpcMain.handlers.get('wechat:inbox')?.({ sender: 'trusted' }, request),
    ).toEqual({ kind: 'error', message: '微信查询参数无效' })
  })
})
