import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { analyzeRecording, extractSheet, motion, candidates } from './recording-analysis'
import { applyCut } from '../mcp/modules/video/recording-tools'
import { assembleVoice } from './video-voiceover'
import { createSrt } from './media-render-service'
import { fullFrame } from '../../shared/media-production/video-creation'
import type { MediaProject } from '../../shared/media-production/media-project-types'

describe('recording cuts', () => {
  const source = { id: randomUUID(), path: '/example.mp4' }
  const p = {
    source,
    revision: 2,
    assets: [source],
    scenes: [
      {
        id: randomUUID(),
        assetId: source.id,
        clip: { start: 6, locked: true },
        durationSeconds: 2,
        subtitle: '锁定',
      },
    ],
    brief: { brand: { callToAction: '' } },
    video: { kind: 'footage', sourceSeconds: 15 },
  } as unknown as MediaProject
  const part = {
    start: 1,
    end: 5,
    reason: '按下按钮后出现结果',
    cues: [{ at: 3, text: '剩余 3 项', region: '检查栏' }],
  }
  const proposal = { projectDir: 'demo', revision: 2, summary: '移除等待', segments: [part] }
  const seen = new Set([2, 3, 4])
  it('requires observed evidence, avoids locks, bounds cuts and remaps source seconds', () => {
    expect(() => applyCut(p, proposal, new Set([3]))).toThrow('前后')
    expect(() => applyCut(p, { ...proposal, revision: 1 }, seen)).toThrow('更新')
    expect(() => applyCut(p, { ...proposal, segments: [{ ...part, end: 7 }] }, seen)).toThrow(
      '锁定',
    )
    expect(() => applyCut(p, { ...proposal, segments: [{ ...part, end: 16 }] }, seen)).toThrow(
      '越界',
    )
    const next = applyCut(p, proposal, seen)
    expect(next.scenes[1].id).toBe(p.scenes[0].id)
    expect(next.versions?.[0].scenes).toEqual(p.scenes)
    expect(createSrt(next)).toContain('00:00:02,000 --> 00:00:04,000\n剩余 3 项')
  })
  it('reports an omitted confirmation on recut and records intentional omissions', () => {
    const old = {
      ...p,
      scenes: [
        {
          ...p.scenes[0],
          clip: {
            ...p.scenes[0].clip!,
            locked: false,
            cues: [{ at: 7, region: '画面' as const, text: '点击确认', checked: false }],
          },
        },
      ],
    }
    expect(() => applyCut(old, proposal, seen)).toThrow('点击确认')
    expect(
      applyCut(old, { ...proposal, omitReason: '用户要求仅展示前半段' }, seen).video?.summary,
    ).toContain('仅展示前半段')
  })
  it('distinguishes input from canvas movement and keeps separated peaks', () => {
    const a = Buffer.alloc(320 * 180),
      b = Buffer.from(a)
    expect(motion(a, b, 0, fullFrame)).toEqual([])
    for (let y = 154; y < 170; y++) b.fill(180, 320 * y + 243, 320 * y + 286)
    const ev = motion(a, b, 3, fullFrame)
    expect(ev.map((e) => e.region)).toEqual(['输入区'])
    expect(candidates([...ev, ...motion(b, a, 15, fullFrame)], 20).windows).toHaveLength(2)
  })
  it('joins local narration chunks with silence on the scene time grid', async () => {
    const part = Buffer.alloc(44 + 2400)
    part.write('RIFF')
    part.writeUInt32LE(24000, 24)
    part.writeUInt16LE(1, 22)
    part.writeUInt16LE(16, 34)
    const { wav, durations } = await assembleVoice(['首段', '第二段'], async (s) =>
      Array(s.length).fill(part),
    )
    expect(durations).toEqual([0.3, 0.4])
    expect(wav.readUInt32LE(40)).toBe(33600)
    expect(wav.length).toBe(33644)
    await expect(assembleVoice(['a'], async () => [Buffer.alloc(44)])).rejects.toThrow('格式')
  })
  it.runIf(!!process.env.STUDIO_TEST_RECORDING)(
    'decodes actual local media and returns a contact sheet',
    async () => {
      const file = process.env.STUDIO_TEST_RECORDING!
      const exe = process.env.CCLINK_MEDIA_FFMPEG_SMOKE || 'ffmpeg'
      const { footageDuration } = await import('./video-start')
      const seconds = await footageDuration(file, exe)
      const scan = await analyzeRecording(exe, file, seconds)
      console.log(JSON.stringify(scan))
      expect(scan.events.length).toBeGreaterThan(0)
      const png = await extractSheet(
        exe,
        file,
        scan.events.slice(0, 6).map((e) => e.at),
      )
      expect(png.startsWith('iVBOR')).toBe(true)
    },
    150000,
  )
})
