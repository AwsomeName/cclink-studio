import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { createSegmenter } = require('./asr-segmenter.cjs') as {
  createSegmenter(): { push(samples: Float32Array): Float32Array[]; flush(): Float32Array | null }
}

const RATE = 16000
function tone(seconds: number, amplitude = 0.2): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < out.length; i++) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE)
  return out
}
function silence(seconds: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE))
  for (let i = 0; i < out.length; i++) out[i] = (Math.random() - 0.5) * 0.002
  return out
}
/** 按 100 ms 一块喂入，模拟 renderer 推送。 */
function feed(
  segmenter: ReturnType<typeof createSegmenter>,
  ...parts: Float32Array[]
): Float32Array[] {
  const out: Float32Array[] = []
  for (const part of parts)
    for (let i = 0; i < part.length; i += 1600)
      out.push(...segmenter.push(part.subarray(i, i + 1600)))
  return out
}

describe('asr segmenter', () => {
  it('produces nothing for silence', () => {
    const segmenter = createSegmenter()
    expect(feed(segmenter, silence(3))).toEqual([])
    expect(segmenter.flush()).toBeNull()
  })

  it('cuts a sentence after a pause and keeps a little lead-in', () => {
    const segmenter = createSegmenter()
    const segments = feed(segmenter, silence(1), tone(1.5), silence(1))
    expect(segments).toHaveLength(1)
    // 1.5 s speech + up to 0.3 s lead-in + ~0.7 s trailing silence
    expect(segments[0].length / RATE).toBeGreaterThan(1.9)
    expect(segments[0].length / RATE).toBeLessThan(2.7)
  })

  it('splits two sentences separated by a pause', () => {
    const segmenter = createSegmenter()
    expect(feed(segmenter, tone(1), silence(1), tone(1), silence(1))).toHaveLength(2)
  })

  it('does not cut on a short breath inside a sentence', () => {
    const segmenter = createSegmenter()
    expect(feed(segmenter, tone(1), silence(0.3), tone(1), silence(1))).toHaveLength(1)
  })

  it('drops a click or cough too short to be speech', () => {
    const segmenter = createSegmenter()
    expect(feed(segmenter, silence(0.5), tone(0.1), silence(1.5))).toEqual([])
  })

  it('flush returns the sentence still being spoken', () => {
    const segmenter = createSegmenter()
    expect(feed(segmenter, tone(1.2))).toEqual([])
    const rest = segmenter.flush()
    expect(rest?.length).toBeGreaterThan(RATE)
    expect(segmenter.flush()).toBeNull()
  })

  it('force-cuts very long continuous speech so decoding stays bounded', () => {
    const segmenter = createSegmenter()
    const segments = feed(segmenter, tone(45))
    expect(segments.length).toBe(2)
    for (const segment of segments) expect(segment.length).toBeLessThanOrEqual(RATE * 20)
  })
})
