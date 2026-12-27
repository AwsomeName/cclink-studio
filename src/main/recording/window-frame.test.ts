import { screen, WebContentsView, type BrowserWindow, type Rectangle, type Size } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { captureWindowPixels } from '../workbench/window-composite'
import { captureWindow, frameSize } from './window-frame'

vi.mock('electron', () => ({
  WebContentsView: class {},
  screen: { getCursorScreenPoint: vi.fn(() => ({ x: 102, y: 202 })) },
}))

function image(value: number, size: Size) {
  return {
    isEmpty: () => false,
    getSize: () => size,
    toBitmap: () => Buffer.alloc(size.width * size.height * 4, value),
    resize: (target: Size) => image(value, target),
  }
}

const region = { x: 2, y: 1, width: 4, height: 3 }
function fixture() {
  const bounds = { x: 100, y: 200, width: 8, height: 6 }
  const children: WebContentsView[] = []
  const capturePage = vi.fn(async (rect: Rectangle = bounds) =>
    image(1, { width: rect.width * 2, height: rect.height * 2 }),
  )
  const win = {
    getContentBounds: () => bounds,
    isFocused: () => true,
    webContents: { capturePage },
    contentView: { children },
  } as unknown as BrowserWindow
  function add(bounds: Rectangle, value: number) {
    const getVisible = vi.fn(() => true)
    const getBounds = vi.fn(() => bounds)
    const capture = vi.fn(async (rect: Rectangle) => image(value, rect))
    const view = Object.assign(new WebContentsView(), {
      webContents: { isDestroyed: () => false, capturePage: capture },
      getBounds,
      getVisible,
    })
    children.push(view)
    return { getVisible, getBounds, capture }
  }
  return { win, capturePage, add, children }
}

describe('window layers shared by recording and active Tab screenshots', () => {
  it('crops each native guest in its own coordinates, retaining physical pixels and stacking order', async () => {
    const { win, add, capturePage } = fixture()
    const guest = add({ x: 0, y: 0, width: 5, height: 3 }, 2)
    const front = add({ x: 4, y: 2, width: 4, height: 4 }, 3)
    const outside = add({ x: 6, y: 1, width: 1, height: 1 }, 4)
    const hidden = add(region, 5)
    hidden.getVisible.mockReturnValue(false)
    const { size, output } = await captureWindowPixels(win, { region, canCapture: () => true })
    expect(capturePage).toHaveBeenCalledExactlyOnceWith(region)
    expect(guest.capture).toHaveBeenCalledExactlyOnceWith({ x: 2, y: 1, width: 3, height: 2 })
    expect(front.capture).toHaveBeenCalledExactlyOnceWith({ x: 0, y: 0, width: 2, height: 2 })
    expect(outside.capture).not.toHaveBeenCalled()
    expect(hidden.capture).not.toHaveBeenCalled()
    expect(size).toEqual({ width: 8, height: 6 })
    const rows = Array.from({ length: 6 }, (_, y) =>
      Array.from({ length: 8 }, (_, x) => output[4 * (y * 8 + x)]).join(''),
    )
    expect(rows).toEqual(['22222211', '22222211', '22223333', '22223333', '11113333', '11113333'])
    expect(screen.getCursorScreenPoint).not.toHaveBeenCalled()
  })

  it.each(['hide', 'move', 'detach'] as const)(
    'rejects a stale screenshot during a view %s',
    async (change) => {
      const { win, add, children } = fixture()
      const layer = add(region, 2)
      const pending = captureWindowPixels(win, { region, canCapture: () => true })
      if (change === 'hide') layer.getVisible.mockReturnValue(false)
      else if (change === 'move') layer.getBounds.mockReturnValue({ ...region, x: 1 })
      else children.pop()
      await expect(pending).rejects.toThrow('截图区域已变化')
    },
  )

  it('keeps the recording size cap, letterboxing, visible guests and pointer overlay', async () => {
    expect(frameSize({ width: 3840, height: 2160 })).toEqual({ width: 1920, height: 1080 })
    const { win, add } = fixture()
    const guest = add({ x: 0, y: 0, width: 4, height: 6 }, 2)
    const hidden = add(region, 3)
    hidden.getVisible.mockReturnValue(false)
    const frame = await captureWindow(win, { width: 8, height: 10 })
    expect(guest.capture).toHaveBeenCalledOnce()
    expect(hidden.capture).not.toHaveBeenCalled()
    expect(frame).toHaveLength(8 * 10 * 4)
    expect(frame[0]).toBe(0)
    expect(frame[4 * 8 * 2]).toBe(2)
    expect(frame[4 * (8 * 2 + 7)]).toBe(1)
    expect(frame.readUInt32LE(4 * (8 * 4 + 2))).toBe(0xff101010)
  })
})
