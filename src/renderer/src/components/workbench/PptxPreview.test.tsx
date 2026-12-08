import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { startPptxFrame } from './pptx-frame-session'
import { PptxPreview } from './PptxPreview'

afterEach(() => vi.unstubAllGlobals())

it('renders slides in an opaque sandbox and keeps fallback text out of the initial view', () => {
  vi.stubGlobal('React', React)
  const html = renderToStaticMarkup(<PptxPreview bytes={new Uint8Array()}>文字降级</PptxPreview>)
  expect(html).toContain('sandbox="allow-scripts"')
  expect(html).toContain('正在加载幻灯片版式')
  expect(html).not.toContain('文字降级')
})

const open = vi.hoisted(() => vi.fn())
vi.mock('@aiden0z/pptx-renderer/browser', () => ({
  PptxViewer: { open },
  RECOMMENDED_ZIP_LIMITS: { maxEntries: 10000 },
}))

async function loadFrame() {
  vi.resetModules()
  open.mockReset()
  const frame = new EventTarget()
  const handshake = vi.fn()
  vi.stubGlobal('window', frame)
  vi.stubGlobal('document', { getElementById: () => ({}) })
  vi.stubGlobal('location', { hash: '#document-session' })
  vi.stubGlobal('parent', { postMessage: handshake })
  await import('./pptx-frame')
  expect(handshake).toHaveBeenCalledWith({ type: 'pptx-ready', session: 'document-session' }, '*', [
    expect.anything(),
  ])
  const port: MessagePort = handshake.mock.calls[0][2][0]
  return { frame, port }
}

it('only opens bytes on the document port and disposes a late viewer', async () => {
  const { frame, port } = await loadFrame()
  const destroy = vi.fn()
  let finish!: () => void
  open.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ destroy })
      }),
  )
  frame.dispatchEvent(Object.assign(new Event('message'), { data: new ArrayBuffer(3) }))
  expect(open).not.toHaveBeenCalled()
  port.postMessage(new ArrayBuffer(3))
  port.postMessage(new ArrayBuffer(3))
  await vi.waitFor(() => expect(open).toHaveBeenCalledOnce())
  const options = open.mock.calls[0][2]
  expect(options).toMatchObject({
    externalMedia: 'block',
    pdfjs: false,
    fitMode: 'contain',
    listOptions: { windowed: true },
    zipLimits: { maxEntries: 10000 },
  })
  frame.dispatchEvent(new Event('pagehide'))
  expect(options.signal.aborted).toBe(true)
  finish()
  await vi.waitFor(() => expect(destroy).toHaveBeenCalledOnce())
  port.close()
})

it('acknowledges open and destroys the mounted viewer on pagehide', async () => {
  const { frame, port } = await loadFrame()
  const destroy = vi.fn()
  open.mockResolvedValueOnce({ slideCount: 1, destroy })
  const reply = new Promise((resolve) => {
    port.onmessage = (event) => resolve(event.data)
  })
  port.postMessage(new ArrayBuffer(1))
  await expect(reply).resolves.toEqual({ type: 'pptx-open' })
  frame.dispatchEvent(new Event('pagehide'))
  expect(destroy).toHaveBeenCalledOnce()
  port.close()
})

it('reports parse errors on the document port for text fallback', async () => {
  const { frame, port } = await loadFrame()
  open.mockRejectedValueOnce(new Error('invalid archive'))
  const reply = new Promise((resolve) => {
    port.onmessage = (event) => resolve(event.data)
  })
  port.postMessage(new ArrayBuffer(1))
  await expect(reply).resolves.toEqual({ type: 'pptx-error', reason: 'invalid archive' })
  frame.dispatchEvent(new Event('pagehide'))
  port.close()
})

it('reports a failed slide without failing the whole preview', async () => {
  const { frame, port } = await loadFrame()
  open.mockImplementationOnce(async (_buffer, _container, options) => {
    options.onSlideError(1, new Error('bad chart'))
    return { slideCount: 3, destroy: vi.fn() }
  })
  const replies: unknown[] = []
  const done = new Promise<void>((resolve) => {
    port.onmessage = (event) => {
      replies.push(event.data)
      if (replies.length === 2) resolve()
    }
  })
  port.postMessage(new ArrayBuffer(1))
  await done
  expect(replies).toEqual([{ type: 'pptx-slide-error', index: 1 }, { type: 'pptx-open' }])
  frame.dispatchEvent(new Event('pagehide'))
  port.close()
})

it('binds the transfer to the current opaque document and cancels its startup timeout', () => {
  vi.useFakeTimers()
  try {
    const host = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
    vi.stubGlobal('window', host)
    vi.stubGlobal('document', {
      baseURI: 'file:///Applications/Studio/resources/app.asar/out/renderer/index.html',
    })
    const element = { contentWindow: {}, src: '' } as HTMLIFrameElement
    const fail = vi.fn()
    const bytes = new Uint8Array([3])
    const slideFailed = vi.fn()
    const stop = startPptxFrame(element, bytes, vi.fn(), fail, slideFailed)
    const url = new URL(element.src)
    expect(url.pathname).toBe(
      '/Applications/Studio/resources/app.asar/out/renderer/pptx-preview.html',
    )
    const session = url.hash.slice(1)
    const port = {
      postMessage: vi.fn(),
      close: vi.fn(),
      onmessage: null as null | ((event: { data: unknown }) => void),
    }
    const handshake = (source: unknown, origin: string, token: string) => {
      host.dispatchEvent(
        Object.assign(new Event('message'), {
          data: { type: 'pptx-ready', session: token },
          source,
          origin,
          ports: [port],
        }),
      )
    }
    handshake({}, 'null', session)
    handshake(element.contentWindow, 'file://', session)
    handshake(element.contentWindow, 'null', 'stale')
    expect(port.postMessage).not.toHaveBeenCalled()
    handshake(element.contentWindow, 'null', session)
    handshake(element.contentWindow, 'null', session)
    expect(port.postMessage).toHaveBeenCalledOnce()
    expect(port.postMessage.mock.calls[0][0]).not.toBe(bytes.buffer)
    port.onmessage?.({ data: { type: 'pptx-slide-error', index: 2 } })
    port.onmessage?.({ data: { type: 'pptx-slide-error', index: -1 } })
    expect(slideFailed).toHaveBeenCalledExactlyOnceWith(2)
    expect(fail).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30001)
    expect(fail).not.toHaveBeenCalled()
    stop()
    expect(port.close).toHaveBeenCalledOnce()
    startPptxFrame(element, bytes, vi.fn(), fail)
    vi.advanceTimersByTime(30001)
    expect(fail).toHaveBeenCalledOnce()
    handshake(element.contentWindow, 'null', new URL(element.src).hash.slice(1))
    expect(port.postMessage).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
  }
})
