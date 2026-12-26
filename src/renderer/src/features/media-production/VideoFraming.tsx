import { useEffect, useRef, type RefObject } from 'react'
import {
  frameRegions,
  fullFrame,
  type VideoFrame,
  type VideoCue,
} from '@shared/media-production/video-creation'

export function ScreenPreview({
  video,
  frame,
  portrait,
  safe,
}: {
  video: RefObject<HTMLVideoElement | null>
  frame: VideoFrame
  portrait: boolean
  safe: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const w = portrait ? 1080 : 1920,
    h = portrait ? 1920 : 1080
  useEffect(() => {
    const source = video.current,
      ctx = canvas.current?.getContext('2d')
    if (!source || !ctx) return
    let id = 0
    const regions = frameRegions(frame, portrait)
    function paint() {
      if (!ctx || !source || !source.videoWidth || source.readyState < 2) return
      ctx.fillStyle = 'black'
      ctx.fillRect(0, 0, w, h)
      const sx = source.videoWidth / 100,
        sy = source.videoHeight / 100
      regions.forEach((b, i) => {
        const width = (b.right - b.left) * sx,
          height = (b.bottom - b.top) * sy
        const band = regions.length === 2 ? 880 : h - 128
        const scale = Math.min(w / width, band / height)
        const x = (w - width * scale) / 2,
          y = (band - height * scale) / 2 + i * 1040
        ctx.drawImage(
          source,
          b.left * sx,
          b.top * sy,
          width,
          height,
          x,
          y,
          width * scale,
          height * scale,
        )
        const m = frame.mask
        if (m) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(x, y, width * scale, height * scale)
          ctx.clip()
          ctx.fillRect(
            x + (m.left - b.left) * sx * scale,
            y + (m.top - b.top) * sy * scale,
            (m.right - m.left) * sx * scale,
            (m.bottom - m.top) * sy * scale,
          )
          ctx.restore()
        }
      })
    }
    const draw = () => {
      paint()
      id = source.requestVideoFrameCallback(draw)
    }
    source.addEventListener('seeked', paint)
    source.addEventListener('loadeddata', paint)
    source.addEventListener('canplay', paint)
    draw()
    return () => {
      source.cancelVideoFrameCallback(id)
      source.removeEventListener('seeked', paint)
      source.removeEventListener('loadeddata', paint)
      source.removeEventListener('canplay', paint)
    }
  }, [video, w, h, portrait, frame])
  return (
    <>
      <canvas ref={canvas} width={w} height={h} />
      {safe && portrait && <div className="video-safe">平台遮挡参考</div>}
    </>
  )
}

export function FrameControls({
  frame,
  set,
}: {
  frame?: VideoFrame
  set: (value?: VideoFrame) => void
}) {
  const f = frame ?? fullFrame
  const box = (key: 'box' | 'mask') => {
    const rect = f[key]
    if (!rect) return null
    return (['left', 'top', 'right', 'bottom'] as const).map((k, i) => (
      <label key={k}>
        {['左', '上', '右', '下'][i]} {rect[k]}%
        <input
          type="range"
          min={k === 'right' ? rect.left + 2 : k === 'bottom' ? rect.top + 2 : 0}
          max={k === 'left' ? rect.right - 2 : k === 'top' ? rect.bottom - 2 : 100}
          step="0.1"
          value={rect[k]}
          onChange={(e) => {
            const next = { ...rect, [k]: Number(e.target.value) }
            const split =
              key === 'box' && f.split && (next.left > f.split - 5 || next.right < f.split + 5)
                ? undefined
                : f.split
            set({ ...f, split, [key]: next })
          }}
        />
      </label>
    ))
  }
  return (
    <details className="video-settings">
      <summary>取景与隐私 · 原片百分比</summary>
      <div className="video-controls">
        <button onClick={() => set({ ...fullFrame, mask: f.mask })}>完整画面</button>
        <button
          disabled={f.box.right - f.box.left < 10}
          onClick={() => set({ ...f, split: f.split ? undefined : (f.box.left + f.box.right) / 2 })}
        >
          {f.split ? '取消上下分屏' : '竖屏上下分屏'}
        </button>
        <button
          onClick={() =>
            set({ ...f, mask: f.mask ? undefined : { left: 0, top: 0, right: 20, bottom: 100 } })
          }
        >
          {f.mask ? '移除遮挡' : '添加隐私遮挡'}
        </button>
      </div>
      <div className="video-fields">{box('box')}</div>
      {f.split !== undefined && (
        <label>
          工作区和对话分界 {f.split}%{' '}
          <input
            type="range"
            min={f.box.left + 5}
            max={f.box.right - 5}
            step="0.1"
            value={f.split}
            onChange={(e) => set({ ...f, split: Number(e.target.value) })}
          />
        </label>
      )}
      {f.mask && (
        <>
          <p>遮挡范围 · 所有片段生效</p>
          <div className="video-fields">{box('mask')}</div>
        </>
      )}
    </details>
  )
}

export function Evidence({
  cues,
  seek,
  change,
  locked,
}: {
  cues: VideoCue[]
  seek: (at: number) => void
  change: (next: VideoCue[]) => void
  locked: boolean
}) {
  const patch = (i: number, edit: Partial<VideoCue>) =>
    change(cues.map((c, j) => (j === i ? { ...c, checked: false, ...edit } : c)))
  return (
    <>
      {cues.map((cue, i) => (
        <div className="video-cue" key={i}>
          <button type="button" onClick={() => seek(cue.at)} title="定位原片证据">
            {cue.region} · {cue.at}s
          </button>
          <input
            disabled={locked}
            aria-label="字幕证据秒"
            type="number"
            min={0}
            step=".1"
            value={cue.at}
            onChange={(e) => {
              const raw = Number(e.target.value)
              if (!Number.isFinite(raw) || raw < 0) return
              patch(i, { at: Math.round(raw * 10) / 10 })
            }}
          />
          <input
            disabled={locked}
            maxLength={120}
            aria-label="证据字幕"
            value={cue.text}
            onChange={(e) => patch(i, { text: e.target.value })}
          />
          <button
            type="button"
            disabled={locked}
            aria-pressed={cue.checked}
            onClick={() => patch(i, { checked: !cue.checked })}
          >
            {cue.checked ? '已核对' : '待核对'}
          </button>
          <button
            type="button"
            disabled={locked}
            onClick={() => change(cues.filter((_, j) => j !== i))}
          >
            移除
          </button>
        </div>
      ))}
    </>
  )
}
