import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import type { VideoFrame, VideoCue } from '../../shared/media-production/video-creation'
import { fullFrame } from '../../shared/media-production/video-creation'

const W = 320,
  H = 180
const regions = ['工作区', '检查栏', '对话', '输入区'] as const
type Region = VideoCue['region']
type Event = { at: number; region: Region; score: number; review: boolean }
const round = (v: number) => Math.round(v * 10) / 10
const input = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,matroska,webm,avi,mpegts,flv',
]
const common = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-xerror']
export function detectColumns(gray: Buffer) {
  // A pane divider extends over most rows, unlike text, a pointer or an isolated toolbar.
  function edge(a: number, b: number, fallback: number) {
    let best = fallback,
      score = 0
    for (let x = Math.floor(W * a); x < W * b; x++) {
      let row = 0
      for (let y = 12; y < H - 9; y++) {
        const i = y * W + x
        row += Math.min(12, Math.abs(gray[i] - gray[i - 1]))
      }
      if (row > score) {
        score = row
        best = x / W
      }
    }
    return score > 420 ? round(best * 100) : fallback * 100
  }
  return { left: edge(0.08, 0.29, 0.16), split: edge(0.56, 0.86, 0.68) }
}

export function motion(previous: Buffer, current: Buffer, at: number, frame: VideoFrame): Event[] {
  const count = [0, 0, 0, 0],
    area = [0, 0, 0, 0]
  const { left, right, top, bottom } = frame.box
  const nx = ((frame.split ?? 68) * W) / 100
  for (let y = Math.ceil((top * H) / 100); y < (bottom * H) / 100; y++)
    for (let x = Math.ceil((left * W) / 100); x < (right * W) / 100; x++) {
      const r = (x < nx ? 0 : 2) + (y > (H * (top + (bottom - top) * 0.8)) / 100 ? 1 : 0)
      const i = y * W + x
      area[r]++
      if (Math.abs(previous[i] - current[i]) > 16) count[r]++
    }
  const scores = count.map((n, i) => round((100 * n) / Math.max(1, area[i])))
  return regions.flatMap((region, i) =>
    scores[i] >= [0.35, 0.55, 1, 0.4][i]
      ? [
          {
            at,
            region,
            score: scores[i],
            review: scores[0] > 28 || scores.filter((v) => v > 15).length >= 3,
          },
        ]
      : [],
  )
}

export function candidates(events: Event[], seconds: number, target?: number) {
  const selected: Event[] = []
  const weight = (e: Event) =>
    Math.log1p(e.score) * (e.region === '对话' ? 0.4 : e.region === '输入区' ? 1.6 : 1)
  const ordered = events.slice().sort((a, b) => weight(b) - weight(a))
  // First represent activity across the recording, then fill with distinct local peaks.
  const span = Math.max(4, seconds / 18)
  for (const gap of [span, 1.6]) {
    for (const e of ordered) {
      if (selected.length >= 48) break
      if (selected.every((x) => Math.abs(x.at - e.at) >= gap)) selected.push(e)
    }
  }
  const windows: { start: number; end: number }[] = []
  let budget = target ?? seconds
  for (const e of selected) {
    if (budget < 0.5) break
    const len = Math.min(budget, e.region === '对话' ? 3 : 5)
    const start = Math.max(0, round(e.at - len * 0.44))
    const end = Math.min(seconds, round(e.at + len * 0.56))
    const next = { start, end }
    for (let i = windows.length - 1; i >= 0; i--) {
      const w = windows[i]
      if (next.start > w.end || next.end < w.start) continue
      next.start = Math.min(next.start, w.start)
      next.end = Math.max(next.end, w.end)
      windows.splice(i, 1)
      budget += w.end - w.start
    }
    windows.push(next)
    budget -= next.end - next.start
  }
  return {
    events: selected.sort((a, b) => a.at - b.at),
    windows: windows.sort((a, b) => a.start - b.start),
  }
}

// No raw frames, paths, prompts or keystrokes are stored in the optional capture track.
export async function readCaptureTrack(path: string, seconds: number) {
  const handle = await open(
    path.replace(/\.[^.]+$/, '.studio-rec.jsonl'),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null)
  if (!handle) return []
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 1024 * 1024) return []
    return (await handle.readFile('utf8'))
      .trim()
      .split('\n')
      .flatMap((line) => {
        const row = JSON.parse(line)
        if (
          typeof row.at !== 'number' ||
          row.at < 0 ||
          row.at >= seconds ||
          !['click', 'confirm', 'switch'].includes(row.kind)
        )
          return []
        return [{ at: round(row.at), kind: String(row.kind) }]
      })
      .slice(0, 500)
  } catch {
    return []
  } finally {
    await handle.close()
  }
}

export async function analyzeRecording(
  exe: string,
  path: string,
  seconds: number,
  framing?: VideoFrame,
  target?: number,
) {
  const fps = Math.min(10, 18000 / seconds)
  const proc = spawn(
    exe,
    [
      ...common,
      ...input,
      '-i',
      path,
      '-an',
      '-vf',
      'fps=' + fps + ',scale=320:180:flags=area,format=gray',
      '-frames:v',
      '18000',
      '-f',
      'rawvideo',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], timeout: 120000 },
  )
  const done = new Promise<boolean>((resolve) => {
    proc.once('error', () => resolve(false))
    proc.once('close', (code) => resolve(code === 0))
  })
  let partial = Buffer.alloc(0) as Buffer,
    previous: Buffer | undefined
  let n = 0,
    frame = framing
  // Retain small, persistent changes to status text even when the main canvas is still.
  const changes: { at: number; score: number }[] = []
  let anchor: Buffer | undefined
  const peaks = new Map<string, Event>()
  try {
    for await (const chunk of proc.stdout) {
      partial = Buffer.concat([partial, chunk])
      while (partial.length >= W * H) {
        const current = partial.subarray(0, W * H)
        partial = partial.subarray(W * H)
        if (!frame) {
          const { left, split } = detectColumns(current)
          frame = { split, box: { left, right: 100, top: 5, bottom: 98 } }
        }
        const at = round(n / fps)
        if (!anchor || n % Math.max(1, Math.round(fps / 2)) === 0) {
          const x0 = Math.floor((frame.box.left * W) / 100)
          const x1 = Math.floor(((frame.split ?? frame.box.right) * W) / 100)
          const bottom = Math.floor((frame.box.bottom * H) / 100)
          if (anchor) {
            let score = 0
            for (let y = Math.max(0, bottom - 6); y < bottom; y++)
              for (let x = x0; x < x1; x++) {
                const d = Math.abs(anchor[y * W + x] - current[y * W + x])
                if (d > 8) score += Math.min(d, 48)
              }
            if (score > 0) changes.push({ at, score })
          }
          anchor = Buffer.from(current)
        }
        if (previous)
          for (const e of motion(previous, current, round(n / fps), frame)) {
            const key = e.region + Math.floor(e.at)
            if ((peaks.get(key)?.score ?? 0) < e.score) peaks.set(key, e)
          }
        n++
        previous = current
      }
    }
    if (!(await done) || !n || n / fps + 2 / fps < seconds)
      throw Error('录屏解码失败或时长不匹配，未修改时间线')
  } finally {
    if (proc.exitCode === null) proc.kill()
  }
  const readoutTimes = [round(Math.min(1, seconds / 4)), round(Math.max(0, seconds - 2))]
  // Sample across the whole recording, then supplement with local peaks.
  for (let i = 1; i < 8; i++) readoutTimes.push(round((i * seconds) / 8))
  for (const e of changes.sort((a, b) => b.score - a.score)) {
    const at = round(e.at + 0.5)
    if (readoutTimes.length >= 24) break
    if (at < seconds && readoutTimes.every((t) => Math.abs(t - at) > 2)) readoutTimes.push(at)
  }
  return {
    readoutTimes: [...new Set(readoutTimes.filter((t) => t < seconds))].sort((a, b) => a - b),
    fps,
    frames: n,
    suggestedFrame: frame,
    ...candidates([...peaks.values()], seconds, target),
  }
}

export function cropFilter(box: VideoFrame['box']) {
  return (
    'crop=iw*' +
    (box.right - box.left) / 100 +
    ':ih*' +
    (box.bottom - box.top) / 100 +
    ':iw*' +
    box.left / 100 +
    ':ih*' +
    box.top / 100
  )
}
export async function extractSheet(exe: string, path: string, times: number[], frame = fullFrame) {
  const args = [...common]
  const strip = frame.box.bottom - frame.box.top <= 15 && frame.box.right - frame.box.left >= 32
  const columns = strip || times.length <= 2 ? 1 : 2
  const width = strip ? 1400 : times.length === 1 ? 1680 : times.length <= 2 ? 1100 : 720
  const height = strip ? 280 : Math.round(width * 0.65)
  const filters: string[] = []
  const mask = frame.mask
  const hide = mask
    ? 'drawbox=x=iw*' +
      mask.left / 100 +
      ':y=ih*' +
      mask.top / 100 +
      ':w=iw*' +
      (mask.right - mask.left) / 100 +
      ':h=ih*' +
      (mask.bottom - mask.top) / 100 +
      ':color=black:t=fill,'
    : ''
  times.forEach((t, i) => {
    args.push(...input, '-threads', '1', '-ss', String(t), '-i', path)
    filters.push(
      '[' +
        i +
        ':v]trim=end_frame=1,setpts=PTS-STARTPTS,' +
        hide +
        cropFilter(frame.box) +
        ',scale=' +
        width +
        ':' +
        height +
        ':force_original_aspect_ratio=decrease,pad=' +
        width +
        ':' +
        height +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1[v' +
        i +
        ']',
    )
  })
  if (times.length > 1) {
    const layout = times
      .map((_, i) => (i % columns) * width + '_' + Math.floor(i / columns) * height)
      .join('|')
    filters.push(
      times.map((_, i) => '[v' + i + ']').join('') +
        'xstack=inputs=' +
        times.length +
        ':layout=' +
        layout +
        ':fill=black[sheet]',
    )
  }
  const { stdout } = await promisify(execFile)(
    exe,
    [
      ...args,
      '-filter_complex',
      filters.join(';'),
      '-map',
      times.length === 1 ? '[v0]' : '[sheet]',
      '-frames:v',
      '1',
      '-f',
      'image2pipe',
      '-c:v',
      'png',
      'pipe:1',
    ],
    { encoding: 'buffer', timeout: 30000, maxBuffer: 15 * 1024 * 1024 },
  ).catch(() => {
    throw Error('抽帧失败，请检查视频解码器与原片时刻')
  })
  if (!stdout.length) throw Error('未取到画面，请将时间点稍向前移')
  return stdout.toString('base64')
}
