import {
  screen,
  WebContentsView,
  type BrowserWindow,
  type NativeImage,
  type Rectangle,
  type Size,
} from 'electron'

/** Lock the encoder dimensions once. Later resizes fit inside this rectangle without stretching. */
export function frameSize({ width, height }: Size): Size {
  const scale = Math.min(1, 1920 / width, 1080 / height)
  const even = (n: number) => Math.max(2, 2 * Math.floor((n * scale) / 2))
  return { width: even(width), height: even(height) }
}

function bitmap(image: NativeImage, width: number, height: number): Buffer {
  const size = image.getSize()
  const scaled =
    size.width === width && size.height === height
      ? image
      : image.resize({ width, height, quality: 'good' })
  const pixels = scaled.toBitmap()
  if (pixels.length !== width * height * 4) throw new Error('录屏像素尺寸不匹配')
  return pixels
}

/** Blit only the intersection with the output, including partially offscreen native views. */
function paste(output: Buffer, size: Size, pixels: Buffer, rect: Rectangle): void {
  const left = Math.max(0, -rect.x)
  const right = Math.min(rect.width, size.width - rect.x)
  if (right <= left) return
  for (let row = Math.max(0, -rect.y); row < Math.min(rect.height, size.height - rect.y); row++) {
    const start = row * rect.width
    pixels.copy(
      output,
      4 * ((row + rect.y) * size.width + rect.x + left),
      4 * (start + left),
      4 * (start + right),
    )
  }
}

// capturePage omits the OS pointer. Paint a small high-contrast arrow only over the focused window.
const cursor = [
  '#',
  '##',
  '#.#',
  '#..#',
  '#...#',
  '#....#',
  '#.....#',
  '#......#',
  '#.......#',
  '#........#',
  '#.........#',
  '#.....######',
  '#..#..#',
  '#.# #..#',
  '##  #..#',
  '#    #..#',
  '     #..#',
  '      ##',
]
function drawCursor(output: Buffer, size: Size, x: number, y: number): void {
  cursor.forEach((line, row) => {
    if (y + row < 0 || y + row >= size.height) return
    for (let i = 0; i < line.length && x + i < size.width; i++) {
      if (x + i < 0 || line[i] === ' ') continue
      output.writeUInt32LE(
        line[i] === '#' ? 0xff101010 : 0xffffffff,
        4 * ((y + row) * size.width + x + i),
      )
    }
  })
}

export async function captureWindow(win: BrowserWindow, size: Size): Promise<Buffer> {
  const bounds = win.getContentBounds()
  const scale = Math.min(
    size.width / Math.max(1, bounds.width),
    size.height / Math.max(1, bounds.height),
  )
  const width = Math.max(1, Math.round(bounds.width * scale))
  const height = Math.max(1, Math.round(bounds.height * scale))
  const x = Math.floor((size.width - width) / 2)
  const y = Math.floor((size.height - height) / 2)
  const pointer = win.isFocused() ? screen.getCursorScreenPoint() : null
  // Browser and personal-space content is mounted above the workbench in separate WebContentsViews.
  const views = win.contentView.children.filter(
    (v): v is WebContentsView =>
      v instanceof WebContentsView && v.getVisible() && !v.webContents.isDestroyed(),
  )
  const [base, ...layers] = await Promise.all([
    win.webContents.capturePage(),
    ...views.map(async (view) => {
      const rect = view.getBounds()
      if (
        !rect.width ||
        !rect.height ||
        rect.x >= bounds.width ||
        rect.y >= bounds.height ||
        rect.x + rect.width <= 0 ||
        rect.y + rect.height <= 0
      )
        return null
      const image = await view.webContents.capturePage()
      return { view, rect, image }
    }),
  ])
  if (base.isEmpty()) throw new Error('窗口画面为空')
  const pixels = bitmap(base, width, height)
  const output =
    width === size.width && height === size.height
      ? pixels
      : Buffer.alloc(size.width * size.height * 4)
  if (pixels !== output) paste(output, size, pixels, { x, y, width, height })
  for (const layer of layers) {
    if (!layer || !win.contentView.children.includes(layer.view) || !layer.view.getVisible())
      continue
    if (layer.image.isEmpty()) throw new Error('内嵌视图画面为空')
    const rect = {
      x: x + Math.round(layer.rect.x * scale),
      y: y + Math.round(layer.rect.y * scale),
      width: Math.max(1, Math.round(layer.rect.width * scale)),
      height: Math.max(1, Math.round(layer.rect.height * scale)),
    }
    paste(output, size, bitmap(layer.image, rect.width, rect.height), rect)
  }
  if (
    pointer &&
    pointer.x >= bounds.x &&
    pointer.x < bounds.x + bounds.width &&
    pointer.y >= bounds.y &&
    pointer.y < bounds.y + bounds.height
  )
    drawCursor(
      output,
      size,
      x + Math.round((pointer.x - bounds.x) * scale),
      y + Math.round((pointer.y - bounds.y) * scale),
    )
  return output
}
