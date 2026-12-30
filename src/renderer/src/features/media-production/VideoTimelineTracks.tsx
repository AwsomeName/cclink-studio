import {
  FinderButton,
  openVideoFile,
  videoFileMenu,
  type VideoFileTarget,
} from './video-file-actions'
import { useEffect, useRef } from 'react'
import type {
  MediaProjectAsset,
  MediaProjectScene,
} from '@shared/media-production/media-project-types'
import type { VideoOutlineChapter } from '@shared/media-production/video-creation'

function formatClock(seconds: number): string {
  const safe = Math.max(0, seconds)
  const mins = Math.floor(safe / 60)
  const secs = safe - mins * 60
  return `${String(mins).padStart(2, '0')}:${secs < 10 ? '0' : ''}${secs.toFixed(1)}`
}

function WaveformCanvas({
  variant,
  segments = [],
  totalSeconds,
  muted,
}: {
  variant: 'voice' | 'bgm'
  segments?: { start: number; duration: number; kind: 'original' | 'tts' | 'silent' }[]
  totalSeconds: number
  muted: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const draw = () => {
      const width = Math.max(240, Math.round(canvas.clientWidth || 640))
      const height = Math.max(24, Math.round(canvas.clientHeight || 28))
      const dpr = window.devicePixelRatio || 1
      canvas.width = width * dpr
      canvas.height = height * dpr
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)

      const mid = height / 2
      ctx.strokeStyle = 'rgba(255,255,255,0.08)'
      ctx.beginPath()
      ctx.moveTo(0, mid)
      ctx.lineTo(width, mid)
      ctx.stroke()

      if (totalSeconds <= 0 || muted) {
        return
      }

      const barWidth = 3
      const gap = 2
      const step = barWidth + gap
      const bars = Math.floor(width / step)

      for (let i = 0; i < bars; i++) {
        const ratio = (i + 0.5) / bars
        const at = ratio * totalSeconds
        const seed = Math.abs(
          Math.sin(i * 12.9898 + (variant === 'voice' ? 1.7 : 4.3)) * 43758.5453,
        )
        const energy = seed - Math.floor(seed)

        if (variant === 'voice') {
          const seg = segments.find((s) => at >= s.start && at <= s.start + s.duration)
          if (!seg || seg.kind === 'silent') continue
          const amp = (0.28 + energy * 0.65) * (height * 0.44)
          ctx.fillStyle = seg.kind === 'original' ? '#34d399' : '#38bdf8'
          ctx.fillRect(i * step, mid - amp, barWidth, amp * 2)
        } else {
          const fade = totalSeconds - at < 2 ? Math.max(0.15, (totalSeconds - at) / 2) : 1
          const amp = (0.2 + energy * 0.65) * (height * 0.42) * 0.85 * fade
          ctx.fillStyle = 'rgba(139, 92, 246, 0.9)'
          ctx.fillRect(i * step, mid - amp, barWidth, amp * 2)
        }
      }
    }
    draw()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => draw())
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [variant, segments, totalSeconds, muted])

  return <canvas ref={canvasRef} className="vtl-waveform" />
}

export function VideoTimelineTracks({
  scenes,
  assets,
  chapters,
  selectedIndex,
  globalTime,
  totalSeconds,
  playing,
  hasNarrationAudio,
  hasBgm,
  bgmLabel,
  bgmNotice,
  bgmTarget,
  voiceMuted,
  bgmMuted,
  reviewCountForScene,
  onTogglePlay,
  onSeekGlobal,
  onSelectScene,
  onToggleLock,
  onSplit,
  canSplit,
  onToggleClipAudio,
  onToggleVoiceTrackMute,
  onToggleBgmTrackMute,
  onOpenOutline,
  onOpenInspector,
  inspectorOpen,
}: {
  scenes: MediaProjectScene[]
  assets: MediaProjectAsset[]
  chapters: VideoOutlineChapter[]
  selectedIndex: number
  globalTime: number
  totalSeconds: number
  playing: boolean
  hasNarrationAudio: boolean
  hasBgm: boolean
  bgmLabel: string
  bgmNotice?: string
  bgmTarget: VideoFileTarget
  voiceMuted: boolean
  bgmMuted: boolean
  reviewCountForScene: (scene: MediaProjectScene) => number
  onTogglePlay: () => void
  onSeekGlobal: (seconds: number) => void
  onSelectScene: (index: number) => void
  onToggleLock: () => void
  onSplit: () => void
  canSplit: boolean
  onToggleClipAudio: () => void
  onToggleVoiceTrackMute: () => void
  onToggleBgmTrackMute: () => void
  onOpenOutline: () => void
  onOpenInspector: () => void
  inspectorOpen: boolean
}): React.ReactElement {
  const safeTotal = Math.max(totalSeconds, 0.1)
  const playheadPercent = Math.min(100, Math.max(0, (globalTime / safeTotal) * 100))
  const currentScene = scenes[selectedIndex]
  const currentLocked = Boolean(currentScene?.clip?.locked)
  const currentAudioMuted = Boolean(currentScene?.clip?.audioMuted)

  const videoAssets = assets.filter((a) => a.kind === 'video')
  const assetBadge = (assetId?: string | null) => {
    if (!assetId || videoAssets.length <= 1) return null
    const idx = videoAssets.findIndex((a) => a.id === assetId)
    if (idx === -1) return null
    return String.fromCharCode(65 + (idx % 26))
  }

  let runningStart = 0
  const sceneSpans = scenes.map((scene, idx) => {
    const start = runningStart
    runningStart += scene.durationSeconds
    const asset = assets.find((a) => a.id === scene.assetId)
    const hasOriginalAudio = asset?.kind === 'video' && !scene.clip?.audioMuted
    const hasVoice = hasNarrationAudio || Boolean(scene.narration.trim())
    return {
      scene,
      idx,
      start,
      duration: scene.durationSeconds,
      widthPct: (scene.durationSeconds / safeTotal) * 100,
      audioKind: hasNarrationAudio
        ? ('tts' as const)
        : hasOriginalAudio
          ? ('original' as const)
          : hasVoice
            ? ('tts' as const)
            : ('silent' as const),
    }
  })

  const effectiveChapters = (() => {
    if (chapters.length === 0) {
      return sceneSpans.map((span, idx) => ({
        id: span.scene.id,
        title: `第 ${idx + 1} 段 · ${span.scene.subtitle || span.scene.visualDescription || '片段'}`,
        widthPct: span.widthPct,
        firstSceneIdx: idx,
      }))
    }
    const coveredSceneIds = new Set(chapters.flatMap((ch) => ch.sceneIds ?? []))
    const orphanDuration = sceneSpans
      .filter((s) => !coveredSceneIds.has(s.scene.id))
      .reduce((acc, s) => acc + s.duration, 0)
    const raw = chapters.map((ch, idx) => {
      const matched = sceneSpans.filter((s) => ch.sceneIds?.includes(s.scene.id))
      const baseDur = matched.reduce((acc, item) => acc + item.duration, 0)
      const extraDur = idx === chapters.length - 1 ? orphanDuration : 0
      return {
        id: ch.id,
        title: ch.title,
        dur: baseDur + extraDur,
        firstSceneIdx: matched[0]?.idx ?? Math.min(idx, Math.max(0, scenes.length - 1)),
      }
    })
    const sumDur = raw.reduce((acc, item) => acc + item.dur, 0)
    return raw.map((item) => ({
      id: item.id,
      title: item.title,
      widthPct: sumDur > 0 ? (item.dur / sumDur) * 100 : 100 / raw.length,
      firstSceneIdx: item.firstSceneIdx,
    }))
  })()

  const tickCount = 5
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => (safeTotal * i) / tickCount)

  return (
    <section className="vtl-root" aria-label="多轨时间轴">
      <div className="vtl-transport">
        <div className="vtl-transport-left">
          <button
            type="button"
            className="vtl-play-btn"
            onClick={onTogglePlay}
            aria-label={playing ? '暂停' : '播放'}
          >
            {playing ? '⏸ 暂停' : '▶ 播放'}
          </button>
          <span className="vtl-clock">
            {formatClock(globalTime)} / {formatClock(totalSeconds)}
          </span>
          <input
            type="range"
            className="vtl-scrubber"
            aria-label="全片播放进度"
            min={0}
            max={totalSeconds || 0.1}
            step={0.1}
            value={Math.min(globalTime, totalSeconds || 0.1)}
            onChange={(e) => onSeekGlobal(Number(e.target.value))}
          />
        </div>
        <div className="vtl-transport-right">
          {currentScene && (
            <>
              <span className="vtl-current-tag">
                第 {selectedIndex + 1} 段 · {currentScene.durationSeconds}s
              </span>
              <button
                type="button"
                aria-pressed={currentLocked}
                onClick={onToggleLock}
                title="锁定后 AI 重剪将保留本段"
              >
                {currentLocked ? '🔒 已锁' : '🔓 锁定'}
              </button>
              <button type="button" disabled={!canSplit} onClick={onSplit} title="在当前播放点分割">
                ✂ 分割
              </button>
              <button
                type="button"
                aria-pressed={!currentAudioMuted}
                onClick={onToggleClipAudio}
                title="切换当前片段原声开关"
              >
                {currentAudioMuted ? '🔇 静音' : '🔊 原声'}
              </button>
              <button
                type="button"
                aria-pressed={inspectorOpen}
                onClick={onOpenInspector}
                title="展开或收起当前片段微调与字幕证据"
              >
                {inspectorOpen ? '收起参数' : '片段微调'}
              </button>
            </>
          )}
        </div>
      </div>

      <div className="vtl-tracks-shell">
        <div className="vtl-tracks-grid">
          {/* 时间标尺 */}
          <div className="vtl-row vtl-ruler-row">
            <div className="vtl-track-head">时间标尺</div>
            <div
              className="vtl-track-lane vtl-ruler-lane"
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
                onSeekGlobal(Math.round(ratio * totalSeconds * 10) / 10)
              }}
            >
              {ticks.map((tick, idx) => (
                <span key={idx} className="vtl-tick">
                  {formatClock(tick)}
                </span>
              ))}
              <div className="vtl-playhead-cap" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>

          {/* 纲 · 章节轨 */}
          <div className="vtl-row">
            <div className="vtl-track-head">
              <span>纲 · 章节</span>
              <button type="button" className="vtl-head-link" onClick={onOpenOutline}>
                编辑
              </button>
            </div>
            <div className="vtl-track-lane vtl-chapters-lane">
              {effectiveChapters.map((ch) => (
                <button
                  key={ch.id}
                  type="button"
                  className="vtl-chapter-pill"
                  style={{ flex: `${Math.max(0.1, ch.widthPct)} 0 0%` }}
                  title={ch.title}
                  onClick={() => onSelectScene(ch.firstSceneIdx)}
                >
                  {ch.title}
                </button>
              ))}
              <div className="vtl-playhead-line" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>

          {/* V1 · 视频轨 */}
          <div className="vtl-row">
            <div className="vtl-track-head">
              <span>V1 · 视频</span>
              <small>{scenes.length} 段</small>
            </div>
            <div className="vtl-track-lane vtl-video-lane">
              {sceneSpans.map(({ scene, idx, widthPct }) => {
                const badge = assetBadge(scene.assetId)
                const hasWarn = reviewCountForScene(scene) > 0
                const empty = !scene.assetId
                return (
                  <button
                    key={scene.id}
                    type="button"
                    className={`vtl-clip-card ${idx === selectedIndex ? 'selected' : ''} ${
                      empty ? 'empty-slot' : ''
                    }`}
                    style={{ flex: `${Math.max(0.1, widthPct)} 0 0%` }}
                    onClick={() => onSelectScene(idx)}
                  >
                    <div className="vtl-clip-top">
                      <span>
                        #{idx + 1} {scene.durationSeconds}s
                      </span>
                      <span className="vtl-clip-badges">
                        {badge && <em className={`vtl-src-badge src-${badge}`}>{badge}</em>}
                        {scene.clip?.locked && <span title="已锁定">🔒</span>}
                        {hasWarn && <span title="画面突变，请检查切屏">⚠</span>}
                        {empty && <em className="vtl-empty-badge">待补画面</em>}
                      </span>
                    </div>
                    <div className="vtl-clip-sub">
                      {scene.clip?.cues?.[0]?.text ||
                        scene.subtitle ||
                        scene.visualDescription ||
                        '未命名片段'}
                    </div>
                  </button>
                )
              })}
              <div className="vtl-playhead-line" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>

          {/* T1 · 字幕轨 */}
          <div className="vtl-row">
            <div className="vtl-track-head">
              <span>T1 · 字幕</span>
              <small>SRT</small>
            </div>
            <div className="vtl-track-lane vtl-caption-lane">
              {sceneSpans.map(({ scene, idx, widthPct }) => {
                const text = scene.clip?.cues?.[0]?.text || scene.subtitle
                const hasChecked = scene.clip?.cues?.some((c) => c.checked)
                return (
                  <button
                    key={scene.id}
                    type="button"
                    className={`vtl-caption-pill ${idx === selectedIndex ? 'selected' : ''}`}
                    style={{ flex: `${Math.max(0.1, widthPct)} 0 0%` }}
                    title={text || '无字幕'}
                    onClick={() => onSelectScene(idx)}
                  >
                    {hasChecked ? '✓ ' : ''}
                    {text || '（无字幕）'}
                  </button>
                )
              })}
              <div className="vtl-playhead-line" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>

          {/* A1 · 原声/旁白音轨 */}
          <div className="vtl-row">
            <div className="vtl-track-head">
              <span>A1 · 原声/旁白</span>
              <button
                type="button"
                className="vtl-head-icon"
                aria-pressed={!voiceMuted}
                title={voiceMuted ? '取消静音' : '静音原声/旁白轨'}
                onClick={onToggleVoiceTrackMute}
              >
                {voiceMuted ? '🔇' : '🔊'}
              </button>
            </div>
            <div className="vtl-track-lane vtl-audio-lane">
              <WaveformCanvas
                variant="voice"
                segments={sceneSpans.map((s) => ({
                  start: s.start,
                  duration: s.duration,
                  kind: s.audioKind,
                }))}
                totalSeconds={totalSeconds}
                muted={voiceMuted}
              />
              <span className="vtl-audio-chip">
                {voiceMuted
                  ? '原声/旁白已静音'
                  : hasNarrationAudio
                    ? 'Kokoro 本地旁白'
                    : '视频原声轨'}
              </span>
              <div className="vtl-playhead-line" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>

          {/* A2 · 背景配乐音轨 */}
          <div className="vtl-row vtl-bgm" {...videoFileMenu(bgmTarget)}>
            <div className="vtl-track-head">
              <span>A2 · 背景配乐</span>
              <button
                type="button"
                className="vtl-head-icon"
                title={bgmTarget.finderOnly.disabledReason || '在 Tab 中打开'}
                aria-label="在 Tab 中打开"
                disabled={!!bgmTarget.finderOnly.disabledReason}
                onClick={() => void openVideoFile(bgmTarget)}
              >
                ▷
              </button>
              <FinderButton target={bgmTarget} className="vtl-head-icon" />
              <button
                type="button"
                className="vtl-head-icon"
                aria-pressed={hasBgm && !bgmMuted}
                title={bgmMuted ? '开启配乐轨' : '静音配乐轨'}
                onClick={onToggleBgmTrackMute}
              >
                {!hasBgm || bgmMuted ? '🔇' : '🎵'}
              </button>
            </div>
            <div className="vtl-track-lane vtl-audio-lane" title={bgmNotice || bgmLabel}>
              <WaveformCanvas
                variant="bgm"
                totalSeconds={totalSeconds}
                muted={!hasBgm || bgmMuted}
              />
              <span className="vtl-audio-chip">
                {bgmNotice ||
                  (!hasBgm
                    ? '未配置配乐（可在左栏编辑控制开启）'
                    : bgmMuted
                      ? `${bgmLabel} · 已静音`
                      : `${bgmLabel} · 循环播放`)}
              </span>
              <div className="vtl-playhead-line" style={{ left: `${playheadPercent}%` }} />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
