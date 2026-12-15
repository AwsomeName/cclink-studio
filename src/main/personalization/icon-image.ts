import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { promisify } from 'node:util'
import { nativeImage, type NativeImage } from 'electron'

const run = promisify(execFile)
const MAX_SOURCE_BYTES = 30 * 1024 * 1024
const MIN_SOURCE_SIDE = 64
const ICON_SIZE = 1024
/** macOS 图标网格：1024 画布里图形占 824，圆角约 185。 */
const TILE_SIZE = 824
const TILE_RADIUS = 185

/** Electron 只能直接解码 PNG/JPEG，其余格式先交给系统自带的 sips 转成 PNG。 */
const DIRECT_FORMATS = new Set(['.png', '.jpg', '.jpeg'])
export const ICON_SOURCE_EXTENSIONS =
  process.platform === 'darwin'
    ? ['png', 'jpg', 'jpeg', 'webp', 'heic', 'icns', 'tiff', 'tif', 'gif', 'bmp']
    : ['png', 'jpg', 'jpeg']

/** 把用户选的图片变成 1024×1024 的图标 PNG；原图只读，不改动。 */
export async function renderIconFromFile(sourcePath: string): Promise<Buffer> {
  const info = await stat(sourcePath)
  if (!info.isFile()) throw new Error('请选择一个图片文件')
  if (info.size > MAX_SOURCE_BYTES) throw new Error('图片超过 30 MB，请换一张小一些的')
  const image = await decode(sourcePath)
  const { width, height } = image.getSize()
  if (image.isEmpty() || !width || !height)
    throw new Error('无法读取这张图片，请换成 PNG 或 JPEG 再试')
  if (Math.min(width, height) < MIN_SOURCE_SIDE)
    throw new Error(`图片太小（${width}×${height}），短边至少需要 ${MIN_SOURCE_SIDE} 像素`)

  const opaque = cornersAreOpaque(image.toBitmap(), width, height)
  // 已带透明边缘的图（Logo、现成图标）完整保留；照片类不透明图裁成居中的圆角方块。
  const layer = opaque ? coverSquare(image, TILE_SIZE) : containSquare(image, ICON_SIZE)
  const size = layer.getSize()
  const bitmap = composeIconBitmap(layer.toBitmap(), size.width, size.height, opaque)
  return nativeImage.createFromBitmap(bitmap, { width: ICON_SIZE, height: ICON_SIZE }).toPNG()
}

async function decode(sourcePath: string): Promise<NativeImage> {
  if (DIRECT_FORMATS.has(extname(sourcePath).toLowerCase()) || process.platform !== 'darwin')
    return readImage(sourcePath)
  const directory = await mkdtemp(join(tmpdir(), 'cclink-icon-'))
  try {
    const converted = join(directory, 'icon.png')
    await run('/usr/bin/sips', ['-s', 'format', 'png', sourcePath, '--out', converted], {
      timeout: 20_000,
    }).catch(() => undefined)
    return await readImage(converted)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** 按内容解码；createFromPath 会把文件名里的 @2x 当成缩放倍率，尺寸就不对了。 */
async function readImage(path: string): Promise<NativeImage> {
  const content = await readFile(path).catch(() => null)
  return content ? nativeImage.createFromBuffer(content) : nativeImage.createEmpty()
}

function coverSquare(image: NativeImage, side: number): NativeImage {
  const { width, height } = image.getSize()
  const crop = Math.min(width, height)
  return image
    .crop({
      x: Math.floor((width - crop) / 2),
      y: Math.floor((height - crop) / 2),
      width: crop,
      height: crop,
    })
    .resize({ width: side, height: side, quality: 'best' })
}

function containSquare(image: NativeImage, side: number): NativeImage {
  const { width, height } = image.getSize()
  const scale = side / Math.max(width, height)
  return image.resize({
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    quality: 'best',
  })
}

/** 四角都不透明才视为“整幅图片”。位图为每像素 4 字节、alpha 在最后。 */
export function cornersAreOpaque(bitmap: Buffer, width: number, height: number): boolean {
  return [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ].every(([x, y]) => bitmap[(y * width + x) * 4 + 3] > 250)
}

/** 居中贴到透明画布上；rounded 时按圆角遮罩（预乘 alpha，四个通道同比缩放）。 */
export function composeIconBitmap(
  layer: Buffer,
  width: number,
  height: number,
  rounded: boolean,
  canvas = ICON_SIZE,
  radius = TILE_RADIUS,
): Buffer {
  const output = Buffer.alloc(canvas * canvas * 4)
  const left = Math.floor((canvas - width) / 2)
  const top = Math.floor((canvas - height) / 2)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const coverage = rounded ? roundedCoverage(x, y, width, height, radius) : 1
      if (coverage === 0) continue
      const from = (y * width + x) * 4
      const to = ((y + top) * canvas + x + left) * 4
      for (let channel = 0; channel < 4; channel++)
        output[to + channel] = Math.round(layer[from + channel] * coverage)
    }
  }
  return output
}

function roundedCoverage(
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): number {
  const dx = Math.max(radius - (x + 0.5), x + 0.5 - (width - radius), 0)
  const dy = Math.max(radius - (y + 0.5), y + 0.5 - (height - radius), 0)
  if (dx === 0 || dy === 0) return 1
  return Math.min(1, Math.max(0, radius - Math.hypot(dx, dy) + 0.5))
}
