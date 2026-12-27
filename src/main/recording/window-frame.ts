import { screen, type BrowserWindow, type Size } from 'electron'
import { captureWindowPixels } from '../workbench/window-composite'

/** Lock the encoder dimensions once. Later resizes fit inside this rectangle without stretching. */
export function frameSize({ width, height }: Size): Size {
  const scale = Math.min(1, 1920 / width, 1080 / height)
  const even = (n: number) => Math.max(2, 2 * Math.floor((n * scale) / 2))
  return { width: even(width), height: even(height) }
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
  const pointer = win.isFocused() ? screen.getCursorScreenPoint() : null
  const { output, bounds, x, y, scale } = await captureWindowPixels(win, { recordingSize: size })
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
