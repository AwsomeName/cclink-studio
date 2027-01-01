import { EventEmitter } from 'node:events'
import { describe, it, expect, vi } from 'vitest'
import { browserIpcContracts, browserTaskIpcContracts } from '../../shared/ipc/browser-contract'
import {
  PageScreenshots,
  pageAddress,
  checkShotSize,
  sharePageAddress,
} from './browser-page-actions'
import { clipboard, dialog, shell } from 'electron'
vi.mock('electron', () => ({
  clipboard: { writeImage: vi.fn() },
  nativeImage: {
    createFromBuffer: () => ({
      isEmpty: () => false,
      toDataURL: () => 'data:image/png;base64,test',
    }),
  },
  dialog: { showMessageBox: vi.fn() },
  shell: { openExternal: vi.fn() },
}))
describe('web page actions', () => {
  it.each([
    'file:///tmp/f',
    'javascript:alert(1)',
    'data:text/plain,hi',
    'http://a:b@example.com',
    'about:blank',
    'bad input',
  ])('refuses private or non-web target %s', (url) => expect(() => pageAddress(url)).toThrow())
  it.each([
    '?token=test',
    '#access_token=test',
    '?code=123',
    '/oauth/callback',
    '?sessionId=test',
    '?session_id=test',
    '?client_secret=test',
    '?id_token_hint=test',
    '#/logout?id_token_hint=test',
    '#access_token=test&next=/home?view=1',
    '#/account?code=test&next=/home?view=1',
  ])('does not hand a sensitive address to another application %s', (part) =>
    expect(() => pageAddress('https://example.com' + part, true)).toThrow(),
  )
  it('allows a token type without any credential value', () => {
    const url = 'https://example.org/?token_type=Bearer'
    expect(pageAddress(url, true).href).toBe(url)
  })
  it('preserves ordinary hash routes with a nested return path', () => {
    const url = 'https://example.org/#/family?next=/home?view=1&lang=zh'
    expect(pageAddress(url, true).href).toBe(url)
  })
  it('preserves the full committed address for explicit copy', () =>
    expect(pageAddress('https://example.com/?q=a#b').href).toBe('https://example.com/?q=a#b'))
  it('checks consent and rechecks document identity', async () => {
    const parent = {} as Electron.BrowserWindow
    const address = 'https://example.com/'
    vi.mocked(dialog.showMessageBox)
      .mockResolvedValueOnce({ response: 0, checkboxChecked: false })
      .mockResolvedValue({ response: 1, checkboxChecked: false })
    await sharePageAddress(parent, address, true, () => true)
    await expect(sharePageAddress(parent, address, true, () => false)).rejects.toThrow('变化')
    expect(shell.openExternal).not.toHaveBeenCalled()
    await sharePageAddress(parent, address, true, () => true)
    expect(shell.openExternal).toHaveBeenCalledWith(address)
  })
  it('limits both edges and actual pixel count', () => {
    expect(() => checkShotSize(1200, 16384)).not.toThrow()
    for (const [w, h] of [
      [0, 10],
      [120, 16385],
      [5000, 6500],
      [NaN, 40],
    ])
      expect(() => checkShotSize(w, h)).toThrow()
  })
  it('requires a fresh single-use preview token for the same tab and document', async () => {
    const png = Buffer.alloc(24)
    png.writeUInt32BE(480, 16)
    png.writeUInt32BE(320, 20)
    const wc = {
      capturePage: async () => ({ isEmpty: () => false, toPNG: () => png }),
    } as unknown as Electron.WebContents
    const win = {} as Electron.BrowserWindow
    const shots = new PageScreenshots()
    let valid = true
    const capture = () => shots.preview('tab', wc, win, 'visible', () => valid)
    const first = await capture()
    await expect(shots.output('other', first.token, 'copy', win, null)).rejects.toThrow('失效')
    valid = false
    await expect(shots.output('tab', first.token, 'copy', win, null)).rejects.toThrow('变化')
    valid = true
    const second = await capture()
    await shots.output('tab', second.token, 'discard', win, null)
    await expect(shots.output('tab', second.token, 'copy', win, null)).rejects.toThrow('失效')
    const third = await capture()
    await shots.output('tab', third.token, 'copy', win, null)
    await expect(shots.output('tab', third.token, 'copy', win, null)).rejects.toThrow('失效')
    expect(clipboard.writeImage).toHaveBeenCalledOnce()
  })
  it('never takes over an active debugger to capture a full page', async () => {
    const cdp = Object.assign(new EventEmitter(), {
      isAttached: () => true,
      detach: vi.fn(),
      attach: vi.fn(),
    })
    const wc = { debugger: cdp, isDestroyed: () => false } as unknown as Electron.WebContents
    const shots = new PageScreenshots()
    const result = shots.preview('tab', wc, {} as Electron.BrowserWindow, 'full', () => true)
    cdp.emit('detach')
    await expect(result).rejects.toThrow('调试')
    expect(cdp.detach).not.toHaveBeenCalled()
    expect(cdp.attach).not.toHaveBeenCalled()
    expect(cdp.listenerCount('detach')).toBe(0)
  })
  it('accepts only a site origin as the optional resume confirmation', () => {
    expect(() =>
      browserTaskIpcContracts.resume.parseArgs(['task', 'https://example.org']),
    ).not.toThrow()
    expect(() =>
      browserTaskIpcContracts.resume.parseArgs(['task', 'https://example.org/private']),
    ).toThrow()
    expect(() => browserTaskIpcContracts.resume.parseArgs(['task', 'file:///'])).toThrow()
  })
  it('rejects arbitrary URLs, paths, and extra IPC arguments', () => {
    expect(() =>
      browserIpcContracts.pageAction.parseArgs(['a', 'open-external', 'https://evil.example']),
    ).toThrow()
    expect(() => browserIpcContracts.previewScreenshot.parseArgs(['a', 'desktop'])).toThrow()
    expect(() =>
      browserIpcContracts.outputScreenshot.parseArgs(['a', '/tmp/output', 'save']),
    ).toThrow()
  })
})
