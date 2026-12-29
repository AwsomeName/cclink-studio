import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { constants, inflateSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pasteboardRevision } from '../fs/file-clipboard'
import { desktopIpc } from '../../shared/ipc/remote-desktop'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
import { createDesktopRuntime } from './desktop-runtime'

const { handlers, board, createConnection, app } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  board: {
    revision: 1,
    availableFormats: vi.fn(() => ['text/plain']),
    text: '本机 🎯\r\n第二行\n',
    readBuffer: vi.fn((_type: string) => Buffer.alloc(0)),
    readText: vi.fn((): string => board.text),
    writeText: vi.fn((text: string) => {
      board.text = text
      board.revision++
    }),
    readImage: vi.fn(() => ({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 2 }),
      toPNG: () => Buffer.from('png'),
    })),
  },
  createConnection: vi.fn(),
  app: { getPath: vi.fn() },
}))
vi.mock('electron', () => ({
  app,
  clipboard: board,
  nativeImage: {
    createFromBuffer: (bytes: Buffer) => ({
      isEmpty: () => false,
      getSize: () => ({ width: 2, height: 2 }),
      toPNG: () => bytes,
    }),
  },
  ipcMain: { handle: handlers.set.bind(handlers), removeHandler: handlers.delete.bind(handlers) },
}))
vi.mock('node:net', () => ({ createConnection }))
vi.mock('../fs/file-clipboard', () => ({
  pasteboardRevision: vi.fn(async (): Promise<number | null> => board.revision),
}))

const sessionId = '12345678-1234-4123-8123-123456789012'
const wc = Object.assign(new EventEmitter(), { id: 7, isFocused: () => true })
const invoke = (contract: { channel: string }, ...args: unknown[]) =>
  handlers.get(contract.channel)!({ sender: wc }, ...args)
const gesture = (code: string) =>
  wc.emit('before-input-event', {}, { type: 'keyDown', meta: true, code })
const paste = (supported = true) => {
  gesture('KeyV')
  return invoke(desktopIpc.pasteImage, sessionId, supported)
}
const socket = Object.assign(new EventEmitter(), {
  setNoDelay: vi.fn(),
  setTimeout: vi.fn(),
  destroy: vi.fn(),
  end: vi.fn(),
  write: vi.fn((_packet: Buffer, done?: (error?: Error) => void) => done?.()),
  async *[Symbol.asyncIterator]() {
    yield Buffer.from('RFB 003.889\n')
  },
})
let directory: string
let service: ReturnType<typeof createDesktopRuntime>
let activeTabId: string

beforeEach(async () => {
  vi.resetAllMocks()
  board.text = '本机 🎯\r\n第二行\n'
  board.revision = 1
  directory = await mkdtemp(join(tmpdir(), 'studio-desktop-'))
  app.getPath.mockReturnValue(directory)
  createConnection.mockReturnValue(socket)
  activeTabId = 'tab'
  const desktopTarget = { deviceId: '' }
  service = createDesktopRuntime({
    mainWindow: { webContents: wc },
    trustedRendererGuard: { assert: vi.fn(), isTrusted: () => true },
    workbenchTabModel: {
      getProjection: () => ({
        activeTabId,
        tabs: [{ id: 'tab', type: 'remote-desktop', desktopTarget }],
      }),
    },
  } as unknown as CclinkStudioRuntimeState)
  await service.start!()
  const device = (await invoke(desktopIpc.saveDevice, {
    id: null,
    name: 'fixture',
    host: 'desktop.invalid',
    port: 5900,
  })) as { id: string }
  desktopTarget.deviceId = device.id
  await invoke(desktopIpc.open, {
    sessionId,
    deviceId: device.id,
    tabId: 'tab',
    workspaceKey: null,
    ownerKey: null,
  })
  await invoke(desktopIpc.read, sessionId)
})

afterEach(async () => {
  vi.useRealTimers()
  await service.stop!()
  socket.removeAllListeners()
  await rm(directory, { recursive: true, force: true })
})

function unpack() {
  const packet = socket.write.mock.calls[0][0]
  expect(packet.subarray(0, 8)).toEqual(Buffer.from([31, 0, 0, 0, 0, 0, 0, 0]))
  expect(packet.readUInt32BE(12)).toBe(packet.length - 16)
  const raw = inflateSync(packet.subarray(16), { finishFlush: constants.Z_SYNC_FLUSH })
  expect(raw.length).toBe(packet.readUInt32BE(8))
  expect(raw.readUInt32BE(0)).toBe(1)
  const end = 8 + raw.readUInt32BE(4)
  expect(raw.subarray(end, end + 8)).toEqual(Buffer.alloc(8))
  expect(raw.readUInt32BE(end + 8)).toBe(raw.length - end - 12)
  return { uti: raw.toString('ascii', 8, end), bytes: raw.subarray(end + 12) }
}

describe('Mac paste IPC', () => {
  it('writes exact UTF-8 bytes and keeps the busy slot through the callback', async () => {
    socket.write.mockImplementationOnce(() => {})
    let settled = false
    const pending = Promise.resolve(paste()).finally(() => {
      settled = true
    })
    await vi.waitFor(() => expect(socket.write).toHaveBeenCalledOnce())
    expect(unpack()).toEqual({
      uti: 'public.utf8-plain-text',
      bytes: Buffer.from('本机 🎯\r\n第二行\n'),
    })
    expect(await paste()).toBe('cancelled')
    expect(settled).toBe(false)
    socket.write.mock.calls[0][1]!()
    expect(await pending).toBe('sent-text')
  })
  it('prefers PNG over text', async () => {
    board.availableFormats.mockReturnValueOnce(['text/plain', 'image/png'])
    expect(await paste()).toBe('sent')
    expect(board.readText).not.toHaveBeenCalled()
    expect(unpack()).toEqual({ uti: 'public.png', bytes: Buffer.from('png') })
  })
  it('keeps empty and file pastes remote, including Finder text representations', async () => {
    for (const formats of [[], ['public.file-url', 'text/plain'], ['text/uri-list']]) {
      board.availableFormats.mockReturnValueOnce(formats)
      expect(await paste()).toBe('no-image')
    }
    expect(board.readText).not.toHaveBeenCalled()
    board.readText.mockReturnValueOnce('')
    expect(await paste()).toBe('no-image')
    expect(socket.write).not.toHaveBeenCalled()
  })
  it('rejects unsupported servers, malformed and oversize text without a write', async () => {
    expect(await paste(false)).toBe('unsupported')
    for (const text of ['\ud800', 'a\udfff']) {
      board.readText.mockReturnValueOnce(text)
      expect(await paste()).toBe('invalid-text')
    }
    board.readText.mockReturnValueOnce('a'.repeat(1048577))
    expect(await paste()).toBe('too-large')
    expect(socket.write).not.toHaveBeenCalled()
    board.readText.mockReturnValueOnce('中'.repeat(1048576))
    expect(await paste()).toBe('sent-text')
    expect(unpack().bytes.length).toBe(3 * 1048576)
  })
  it.each([false, true])(
    'keeps remote paste local when the clipboard changes after the gesture (written=%s)',
    async (written) => {
      gesture('KeyC')
      expect(await invoke(desktopIpc.copyText, sessionId, 1, null)).toBe(true)
      if (written) expect(await invoke(desktopIpc.copyText, sessionId, 1, 'remote')).toBe(true)
      const pending = paste()
      board.text = 'later'
      board.revision++
      expect(await pending).toBe('no-image')
      expect(socket.write).not.toHaveBeenCalled()
      expect(await paste()).toBe('sent-text')
      expect(unpack().bytes).toEqual(Buffer.from('later'))
      expect(pasteboardRevision).toHaveBeenCalledTimes(written ? 2 : 1)
    },
  )
  it('sends new text after a missing initial revision prevents writeback', async () => {
    vi.mocked(pasteboardRevision).mockResolvedValueOnce(null)
    gesture('KeyC')
    await invoke(desktopIpc.copyText, sessionId, 1, null)
    expect(await invoke(desktopIpc.copyText, sessionId, 1, 'remote')).toBe(false)
    expect(board.writeText).not.toHaveBeenCalled()
    expect(await paste()).toBe('no-image')
    board.text = 'local'
    board.revision++
    expect(await paste()).toBe('sent-text')
    expect(unpack().bytes).toEqual(Buffer.from('local'))
    expect(pasteboardRevision).toHaveBeenCalledOnce()
  })
  it('keeps identical copies remote and sends a screenshot immediately after writeback', async () => {
    gesture('KeyC')
    await invoke(desktopIpc.copyText, sessionId, 1, null)
    expect(await invoke(desktopIpc.copyText, sessionId, 1, 'remote')).toBe(true)
    board.revision++
    expect(await paste(false)).toBe('no-image')
    expect(socket.write).not.toHaveBeenCalled()
    board.availableFormats.mockReturnValue(['image/png', 'text/plain'])
    expect(await paste()).toBe('sent')
    expect(unpack()).toEqual({ uti: 'public.png', bytes: Buffer.from('png') })
  })
  it.each(['public.png', 'public.tiff'])(
    'compares raw %s without decoding unchanged images and sends a changed snapshot',
    async (type) => {
      board.availableFormats.mockReturnValue([type])
      board.readBuffer.mockImplementation((f) => Buffer.from(f === type ? 'image' : ''))
      gesture('KeyC')
      await invoke(desktopIpc.copyText, sessionId, 1, null)
      expect(await paste()).toBe('no-image')
      expect(board.readImage).not.toHaveBeenCalled()
      expect(socket.write).not.toHaveBeenCalled()
      board.readBuffer.mockImplementation((f) => Buffer.from(f === type ? 'new' : ''))
      const pending = paste()
      expect(board.readImage).toHaveBeenCalledTimes(type === 'public.tiff' ? 1 : 0)
      expect(await pending).toBe('sent')
      expect(unpack().bytes).toEqual(Buffer.from(type === 'public.tiff' ? 'png' : 'new'))
    },
  )
  it.each([
    ['text', 'text'],
    ['text', 'image'],
    ['image', 'text'],
  ])('pins the %s snapshot before a later %s copy', async (initial, later) => {
    gesture('KeyC')
    await invoke(desktopIpc.copyText, sessionId, 1, null)
    await invoke(desktopIpc.copyText, sessionId, 1, 'remote')
    board.availableFormats.mockClear()
    board.readText.mockClear()
    board.text = 'first'
    board.revision++
    if (initial === 'image') board.availableFormats.mockReturnValue(['image/png'])
    const pending = paste()
    expect(initial === 'image' ? board.readImage : board.readText).toHaveBeenCalledOnce()
    board.text = 'second'
    board.revision++
    board.availableFormats.mockReturnValue(later === 'image' ? ['image/png'] : ['text/plain'])
    expect(await pending).toBe(initial === 'image' ? 'sent' : 'sent-text')
    expect(unpack().bytes).toEqual(Buffer.from(initial === 'image' ? 'png' : 'first'))
    expect(board.availableFormats).toHaveBeenCalledOnce()
    expect(board.readImage.mock.calls.length + board.readText.mock.calls.length).toBe(1)
  })
  it('requires a gesture and current tab, cancels on blur and reports failed writes', async () => {
    expect(await invoke(desktopIpc.pasteImage, sessionId, true)).toBe('cancelled')
    activeTabId = 'other'
    expect(await paste()).toBe('cancelled')
    activeTabId = 'tab'
    const pending = paste()
    wc.emit('blur')
    expect(await pending).toBe('cancelled')
    expect(socket.write).not.toHaveBeenCalled()
    socket.write.mockImplementationOnce((_packet, done) => done!(new Error('fixture')))
    expect(await paste()).toBe('failed')
  })
  it.each([true, false])('drains key releases before destroy (finishes=%s)', async (finishes) => {
    vi.useFakeTimers()
    await invoke(desktopIpc.write, sessionId, new Uint8Array([4, 0, 0, 0, 0, 0, 255, 225]))
    await invoke(desktopIpc.close, sessionId)
    expect(socket.write).toHaveBeenCalledBefore(socket.end)
    expect(socket.destroy).not.toHaveBeenCalled()
    if (finishes) socket.end.mock.calls[0][0]()
    else vi.advanceTimersByTime(1000)
    expect(socket.destroy).toHaveBeenCalledOnce()
  })
})
