import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { readFileClipboard, writeFileClipboard } from './file-clipboard'

const { run, clipboard } = vi.hoisted(() => ({
  run: vi.fn(),
  clipboard: { availableFormats: vi.fn(), readImage: vi.fn() },
}))
vi.mock('electron', () => ({ clipboard }))
vi.mock('node:child_process', async () => {
  const { promisify } = await import('node:util')
  return { execFile: Object.assign(vi.fn(), { [promisify.custom]: run }) }
})

beforeEach(() => {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  clipboard.availableFormats.mockReturnValue(['text/plain'])
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
function pasteboard(revision: number, urls: string[] = []) {
  run.mockResolvedValueOnce({ stdout: JSON.stringify({ revision, urls }) })
}

it('never falls back to an old internal file after a plain text copy', async () => {
  pasteboard(8)
  expect(await readFileClipboard(8)).toBeNull()
  pasteboard(9)
  await expect(readFileClipboard(8)).rejects.toThrow('没有可粘贴')
  expect(clipboard.readImage).not.toHaveBeenCalled()
})
it('uses every distinct file URL in preference to the image preview and rejects oversize batches', async () => {
  clipboard.availableFormats.mockReturnValue(['image/png'])
  const first = 'file:///tmp/test%20file.pdf'
  pasteboard(9, [first, first, 'file:///tmp/2.png'])
  expect(await readFileClipboard(8)).toEqual({ paths: ['/tmp/test file.pdf', '/tmp/2.png'] })
  expect(clipboard.readImage).not.toHaveBeenCalled()
  pasteboard(10, Array(21).fill(first))
  await expect(readFileClipboard()).rejects.toThrow('最多')
})
it('accepts a standalone screenshot only while the clipboard revision stays current', async () => {
  clipboard.availableFormats.mockReturnValue(['image/png'])
  const png = Buffer.from('png')
  clipboard.readImage.mockReturnValue({
    isEmpty: () => false,
    getSize: () => ({ width: 1, height: 1 }),
    toPNG: () => png,
  })
  pasteboard(10)
  run.mockResolvedValueOnce({ stdout: '10' })
  expect(await readFileClipboard()).toEqual({ png })
  pasteboard(11)
  run.mockResolvedValueOnce({ stdout: '12' })
  await expect(readFileClipboard()).rejects.toThrow('已变化')
})
it('passes the copied path as an argument and returns the written revision', async () => {
  run.mockResolvedValueOnce({ stdout: '13\n' })
  const path = '/tmp/测试 a#b";.zip'
  expect(await writeFileClipboard(path)).toBe(13)
  const args = run.mock.calls[0]![1] as string[]
  expect(args.at(-1)).toBe(path)
  expect(args.at(-2)).not.toContain(path)
  run.mockRejectedValueOnce(Error('denied'))
  await expect(writeFileClipboard(path)).rejects.toThrow('写入系统剪贴板失败')
})
