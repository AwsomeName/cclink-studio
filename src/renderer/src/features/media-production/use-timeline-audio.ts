import { useLayoutEffect, useRef, useState } from 'react'

/** Follow the editor transport. The media element handles looping and natural EOF. */
export function useTimelineAudio({
  url,
  playing,
  seconds,
  muted,
  loop = false,
  volume = 1,
}: {
  url?: string
  playing: boolean
  seconds: number
  muted: boolean
  loop?: boolean
  volume?: number
}) {
  const ref = useRef<HTMLAudioElement>(null)
  const [error, setError] = useState('')
  const [duration, setDuration] = useState(0)

  useLayoutEffect(() => {
    const audio = ref.current
    setError('')
    setDuration(0)
    if (!audio) return
    const loaded = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) setDuration(audio.duration)
      else setError('无法读取音频时长')
    }
    const failed = () => setError('音频解码失败，请检查文件或格式')
    if (audio.readyState >= 1) loaded()
    audio.addEventListener('loadedmetadata', loaded)
    audio.addEventListener('error', failed)
    return () => {
      audio.removeEventListener('loadedmetadata', loaded)
      audio.removeEventListener('error', failed)
      audio.pause()
    }
  }, [url])

  useLayoutEffect(() => {
    const audio = ref.current
    if (!audio) return
    audio.muted = muted
    audio.volume = volume
    audio.loop = loop
  }, [url, muted, volume, loop])

  // Loading metadata late also enters here with the latest timeline position.
  const running = playing && duration > 0 && (loop || seconds < duration)
  useLayoutEffect(() => {
    const audio = ref.current
    if (!audio || !duration) return
    const target = loop ? seconds % duration : Math.min(seconds, duration)
    const drift = Math.abs(audio.currentTime - target)
    // Avoid seeking on each video frame or across a natural loop boundary.
    const offset = loop ? Math.min(drift, duration - drift) : drift
    if (drift && (!running || audio.paused || offset > 0.35)) audio.currentTime = target
  }, [seconds, duration, loop, running])

  useLayoutEffect(() => {
    const audio = ref.current
    if (!audio) return
    if (!running) {
      audio.pause()
      return
    }
    setError('')
    let current = true
    void audio.play().catch((reason: unknown) => {
      if (current && !(reason instanceof DOMException && reason.name === 'AbortError'))
        setError(reason instanceof Error ? reason.message : '音频播放失败')
    })
    return () => {
      current = false
    }
  }, [url, running])

  return { ref, error }
}
