import {
  WebContentsView,
  type BrowserWindow,
  type NativeImage,
  type Rectangle,
  type Size,
  type WebContents,
} from 'electron'

function bitmap(image: NativeImage, width: number, height: number): Buffer {
  const size = image.getSize()
  const scaled =
    size.width === width && size.height === height
      ? image
      : image.resize({ width, height, quality: 'good' })
  const pixels = scaled.toBitmap()
  if (pixels.length !== width * height * 4) throw new Error('窗口像素尺寸不匹配')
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

function visibleLayers(
  win: BrowserWindow,
  area: Rectangle,
  exclude?: (view: WebContentsView) => boolean,
) {
  return win.contentView.children.flatMap((view) => {
    if (
      !(view instanceof WebContentsView) ||
      exclude?.(view) ||
      !view.getVisible() ||
      view.webContents.isDestroyed()
    )
      return []
    const bounds = view.getBounds()
    const x = Math.max(area.x, bounds.x)
    const y = Math.max(area.y, bounds.y)
    const width = Math.min(area.x + area.width, bounds.x + bounds.width) - x
    const height = Math.min(area.y + area.height, bounds.y + bounds.height) - y
    if (width <= 0 || height <= 0) return []
    return [
      {
        view,
        bounds,
        // capturePage takes DIP relative to the child, not to the containing window.
        source: { x: x - bounds.x, y: y - bounds.y, width, height },
        x: x - area.x,
        y: y - area.y,
      },
    ]
  })
}

type CaptureTarget =
  | { recordingSize: Size }
  | { region: Rectangle; canCapture: (contents: WebContents) => boolean }

/** Compose the renderer and its visible native children in window stacking order. */
export async function captureWindowPixels(
  win: BrowserWindow,
  target: CaptureTarget,
  exclude?: (view: WebContentsView) => boolean,
) {
  const bounds = win.getContentBounds()
  const region = 'region' in target ? target.region : undefined
  const area = region ?? { x: 0, y: 0, width: bounds.width, height: bounds.height }
  const layers = visibleLayers(win, area, exclude)
  if ('canCapture' in target && layers.some(({ view }) => !target.canCapture(view.webContents)))
    throw Error('项目应用不支持截图')
  const [base, ...images] = await Promise.all([
    win.webContents.capturePage(region),
    ...layers.map(({ view, source }) => view.webContents.capturePage(source)),
  ])
  if (base.isEmpty()) throw Error('窗口画面为空')
  if (region) {
    // Do not deliver a stale page after a native view was hidden, moved or replaced.
    const current = visibleLayers(win, area, exclude)
    if (
      current.length !== layers.length ||
      layers.some(({ view, bounds }, index) => {
        const next = current[index]
        return (
          view !== next.view ||
          bounds.x !== next.bounds.x ||
          bounds.y !== next.bounds.y ||
          bounds.width !== next.bounds.width ||
          bounds.height !== next.bounds.height
        )
      })
    )
      throw Error('截图区域已变化')
  }

  // Recordings fit a fixed encoder frame. Screenshots keep the captured physical pixels.
  const size = 'recordingSize' in target ? target.recordingSize : base.getSize()
  const scale = Math.min(
    size.width / Math.max(1, area.width),
    size.height / Math.max(1, area.height),
  )
  const width = region ? size.width : Math.max(1, Math.round(area.width * scale))
  const height = region ? size.height : Math.max(1, Math.round(area.height * scale))
  const x = Math.floor((size.width - width) / 2)
  const y = Math.floor((size.height - height) / 2)
  const pixels = bitmap(base, width, height)
  const output =
    width === size.width && height === size.height
      ? pixels
      : Buffer.alloc(size.width * size.height * 4)
  if (pixels !== output) paste(output, size, pixels, { x, y, width, height })
  const scaleX = width / area.width
  const scaleY = height / area.height
  for (const [index, layer] of layers.entries()) {
    if (!win.contentView.children.includes(layer.view) || !layer.view.getVisible()) continue
    const image = images[index]
    if (image.isEmpty()) throw Error('内嵌视图画面为空')
    const left = Math.round(layer.x * scaleX)
    const top = Math.round(layer.y * scaleY)
    const w = Math.round((layer.x + layer.source.width) * scaleX) - left
    const h = Math.round((layer.y + layer.source.height) * scaleY) - top
    if (w > 0 && h > 0)
      paste(output, size, bitmap(image, w, h), { x: x + left, y: y + top, width: w, height: h })
  }
  return { output, size, bounds, x, y, scale }
}
