import { clipboard } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { MAX_PASTE_FILES } from '../../shared/local-open'

// Electron exposes pasteboard contents but not NSPasteboard.changeCount. Read only
// the generation, asynchronously, without opening another app or copying any contents.
const run = promisify(execFile)
export async function pasteboardRevision(): Promise<number | null> {
  try {
    const { stdout } = await run(
      '/usr/bin/osascript',
      [
        '-l',
        'JavaScript',
        '-e',
        "ObjC.import('AppKit'); Number($.NSPasteboard.generalPasteboard.changeCount)",
      ],
      { timeout: 2000, maxBuffer: 128 },
    )
    return /^\d+$/.test(stdout.trim()) ? Number(stdout.trim()) : null
  } catch {
    return null
  }
}

export async function fileCopyRevision() {
  if (process.platform !== 'darwin') return 0
  const revision = await pasteboardRevision()
  if (revision === null) throw Error('无法确认剪贴板状态，请重试')
  return revision
}

// Writes real file URLs, so Finder and the chat composer accept the same copy as the file tree.
// The path travels as an argument and is never part of the script.
const fileWriter = `
ObjC.import('AppKit')
function run(argv){
 const board = $.NSPasteboard.generalPasteboard
 board.clearContents
 if (!board.writeObjects($([$.NSURL.fileURLWithPath(argv[0])]))) throw Error('write failed')
 return Number(board.changeCount)
}
`

export async function writeFileClipboard(path: string): Promise<number> {
  if (process.platform !== 'darwin') return 0
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', fileWriter, path], {
    timeout: 3000,
    maxBuffer: 1024,
  }).catch(() => {
    throw Error('写入系统剪贴板失败，请重新复制')
  })
  if (!/^\d+$/.test(stdout.trim())) throw Error('无法确认剪贴板状态，请重试')
  return Number(stdout.trim())
}

// Read only explicit file URLs, never paths inferred from plain text. Electron's
// single-format clipboard API does not enumerate all items of a Finder selection.
const finderItems = `
ObjC.import('AppKit')
const board = $.NSPasteboard.generalPasteboard
const revision = Number(board.changeCount)
const items = board.pasteboardItems
const urls = []
for(let i=0; i<Number(items.count) && urls.length<=${MAX_PASTE_FILES}; i++){
 const url = ObjC.unwrap(items.objectAtIndex(i).stringForType('public.file-url'))
 if (!url) continue
 // Finder writes file reference URLs (file:///.file/id=...). Only Foundation can
 // turn them into a path; Node treats the id as a missing file.
 const file = $.NSURL.URLWithString(url).filePathURL
 urls.push(file.isNil() ? url : ObjC.unwrap(file.absoluteString))
}
JSON.stringify({revision,urls})
`

export type ClipboardSource = { paths: string[] } | { png: Buffer } | null

export async function readFileClipboard(internalRevision?: number): Promise<ClipboardSource> {
  if (process.platform === 'darwin') {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', finderItems], {
      timeout: 3000,
      maxBuffer: 1024 * 1024,
    }).catch(() => {
      throw Error('读取 Finder 文件列表失败，请重新复制')
    })
    const { revision, urls } = z
      .object({ revision: z.number().int(), urls: z.array(z.string()) })
      .parse(JSON.parse(stdout))
    if (internalRevision === revision) return null
    if (urls.length > MAX_PASTE_FILES) throw Error(`一次最多粘贴 ${MAX_PASTE_FILES} 个文件`)
    if (urls.length) return { paths: [...new Set(urls.map((url) => fileURLToPath(url)))] }
    if (clipboard.availableFormats().some((f) => f.startsWith('image/'))) {
      const image = clipboard.readImage()
      if (!image.isEmpty()) {
        if ((await fileCopyRevision()) !== revision) throw Error('剪贴板已变化，请重新粘贴')
        const { width, height } = image.getSize()
        if (width * height > 32000000) throw Error('截图过大，请截取重点')
        return { png: image.toPNG() }
      }
    }
  } else if (internalRevision !== undefined) return null
  throw Error('剪贴板里没有可粘贴的文件或截图')
}
