import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { transcriptLines } from './model-usage-import'

async function read(body: Buffer, size: number, start = 0) {
  const chunks: Buffer[] = []
  for (let at = 0; at < body.length; at += size) chunks.push(body.subarray(at, at + size))
  const result = []
  for await (const item of transcriptLines(Readable.from(chunks), start, true)) result.push(item)
  return result
}

describe('transcriptLines', () => {
  it('yields the same lines and byte offsets however the file is chunked', async () => {
    const body = Buffer.from('一二三\r\n\nlong long line\npart')
    const expected = [
      { line: '一二三', end: 111, partial: false },
      { line: '', end: 112, partial: false },
      { line: 'long long line', end: 127, partial: false },
      { line: 'part', end: 131, partial: true },
    ]
    for (let size = 1; size <= body.length; size += 1)
      expect(await read(body, size, 100)).toEqual(expected)
  })
})
