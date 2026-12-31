import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BrowserAudioActivity } from './browser-audio-activity'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('ignores a short blip', () => {
  const changed = vi.fn()
  const audio = new BrowserAudioActivity(changed)
  audio.update('a', true)
  vi.advanceTimersByTime(300)
  audio.update('a', false)
  vi.advanceTimersByTime(5_000)
  expect(audio.isPlaying('a')).toBe(false)
  expect(changed).not.toHaveBeenCalled()
})

it('keeps playing across a short gap and clears two seconds after sound stops', () => {
  const changed = vi.fn()
  const audio = new BrowserAudioActivity(changed)
  audio.update('a', true)
  vi.advanceTimersByTime(400)
  expect(audio.isPlaying('a')).toBe(true)
  audio.update('a', false)
  vi.advanceTimersByTime(1_500)
  audio.update('a', true)
  vi.advanceTimersByTime(5_000)
  expect(audio.isPlaying('a')).toBe(true)
  expect(changed).toHaveBeenCalledTimes(1)
  audio.update('a', false)
  vi.advanceTimersByTime(1_999)
  expect(audio.isPlaying('a')).toBe(true)
  vi.advanceTimersByTime(1)
  expect(audio.isPlaying('a')).toBe(false)
  expect(changed).toHaveBeenCalledTimes(2)
})

it('drops a closed tab without a late change', () => {
  const changed = vi.fn()
  const audio = new BrowserAudioActivity(changed)
  audio.update('a', true)
  audio.remove('a')
  vi.advanceTimersByTime(5_000)
  expect(audio.isPlaying('a')).toBe(false)
  expect(changed).not.toHaveBeenCalled()
})
