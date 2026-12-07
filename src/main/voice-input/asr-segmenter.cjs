'use strict'

// 按停顿把连续语音切成句子。只用能量阈值，不依赖额外模型：
// - 每 30 ms 一帧计算 RMS，噪声底随安静帧缓慢跟踪；
// - 帧能量高于 max(绝对下限, 噪声底 × 3) 记为有声；
// - 有声累计 ≥ 240 ms 之后，连续静音 ≥ 700 ms 即切出一句；
// - 单句最长 20 秒，超过就强制切开，保证识别耗时有界。
const RATE = 16000
const FRAME = 480
const MIN_SPEECH_FRAMES = 8
const END_SILENCE_FRAMES = 24
const MAX_SEGMENT_SAMPLES = RATE * 20
const LEAD_SAMPLES = RATE * 0.3
const ABS_FLOOR = 0.006

function createSegmenter() {
  let pending = new Float32Array(0)
  let current = []
  let currentLength = 0
  let lead = []
  let leadLength = 0
  let speechFrames = 0
  let silenceFrames = 0
  let noise = 0.003

  function concat(chunks, length) {
    const out = new Float32Array(length)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.length
    }
    return out
  }

  function cut() {
    const segment = speechFrames >= MIN_SPEECH_FRAMES ? concat(current, currentLength) : null
    current = []
    currentLength = 0
    speechFrames = 0
    silenceFrames = 0
    return segment
  }

  function frame(samples, out) {
    let sum = 0
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
    const rms = Math.sqrt(sum / samples.length)
    const voiced = rms > Math.max(ABS_FLOOR, noise * 3)
    if (!voiced) noise = noise * 0.95 + rms * 0.05

    if (currentLength === 0) {
      if (!voiced) {
        // 保留开口前 0.3 秒，避免切掉首字的起音。
        lead.push(samples)
        leadLength += samples.length
        while (leadLength - lead[0].length >= LEAD_SAMPLES) leadLength -= lead.shift().length
        return
      }
      current = lead
      currentLength = leadLength
      lead = []
      leadLength = 0
    }
    current.push(samples)
    currentLength += samples.length
    if (voiced) {
      speechFrames += 1
      silenceFrames = 0
    } else {
      silenceFrames += 1
    }
    if (
      (speechFrames >= MIN_SPEECH_FRAMES && silenceFrames >= END_SILENCE_FRAMES) ||
      currentLength + FRAME > MAX_SEGMENT_SAMPLES
    ) {
      const segment = cut()
      if (segment) out.push(segment)
    } else if (speechFrames < MIN_SPEECH_FRAMES && silenceFrames >= END_SILENCE_FRAMES) {
      // 只是一声咳嗽或敲键盘：丢弃。
      cut()
    }
  }

  return {
    push(samples) {
      const merged = new Float32Array(pending.length + samples.length)
      merged.set(pending)
      merged.set(samples, pending.length)
      const out = []
      let offset = 0
      for (; offset + FRAME <= merged.length; offset += FRAME)
        frame(merged.slice(offset, offset + FRAME), out)
      pending = merged.slice(offset)
      return out
    },
    flush() {
      if (pending.length) {
        current.push(pending)
        currentLength += pending.length
        pending = new Float32Array(0)
      }
      return cut()
    },
  }
}

module.exports = { createSegmenter }
