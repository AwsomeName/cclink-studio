import { defineIpcCall } from './ipc/contract'
import type { RuntimeResourceStatus } from './ipc/runtime-components'

/** 识别模型：X-ASR zh-en 离线 int8（见 docs/design/voice-input-2026-12-06/slice0-probe.md）。 */
export const VOICE_MODEL_ID = 'xasr-zh-en-model'
export const VOICE_SAMPLE_RATE = 16_000
/** 单次推送的 PCM 上限：1 秒 16-bit 单声道。renderer 约每 100 ms 推一次。 */
export const VOICE_MAX_CHUNK_BYTES = VOICE_SAMPLE_RATE * 2
/** 单次语音输入的时长上限。 */
export const VOICE_MAX_SESSION_MS = 180_000

export type VoiceMicrophoneAccess =
  | 'granted'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown'

export interface VoiceError {
  code: string
  message: string
}

export interface VoiceStatus {
  resource: RuntimeResourceStatus | null
  microphone: VoiceMicrophoneAccess
  /** 是否有进行中的会话（任一输入框）。 */
  activeSessionId: string | null
}

export interface VoiceSegment {
  seq: number
  text: string
}

export type VoiceStartResult = { ok: true; sessionId: string } | { ok: false; error: VoiceError }

export type VoicePushResult =
  | {
      ok: true
      /** 本次调用之前尚未交给 renderer 的已识别句子，按 seq 递增。 */
      segments: VoiceSegment[]
      engine: 'loading' | 'ready'
      /** 非致命提示，例如某一句识别失败。 */
      warning?: string
    }
  | { ok: false; error: VoiceError; segments: VoiceSegment[] }

export type VoiceFinishResult =
  | { ok: true; segments: VoiceSegment[]; warning?: string }
  | { ok: false; error: VoiceError; segments: VoiceSegment[] }

export type VoiceResult = { ok: true } | { ok: false; error: VoiceError }

export const voiceInputIpc = {
  status: defineIpcCall<[], VoiceStatus>('voice-input:status'),
  install: defineIpcCall<[], VoiceResult>('voice-input:install'),
  start: defineIpcCall<[], VoiceStartResult>('voice-input:start'),
  push: defineIpcCall<[sessionId: string, seq: number, pcm: Uint8Array], VoicePushResult>(
    'voice-input:push',
  ),
  finish: defineIpcCall<[sessionId: string], VoiceFinishResult>('voice-input:finish'),
  cancel: defineIpcCall<[sessionId: string], VoiceResult>('voice-input:cancel'),
  openMicrophoneSettings: defineIpcCall<[], VoiceResult>('voice-input:open-microphone-settings'),
} as const

export interface VoiceInputApi {
  status(): Promise<VoiceStatus>
  install(): Promise<VoiceResult>
  start(): Promise<VoiceStartResult>
  push(sessionId: string, seq: number, pcm: Uint8Array): Promise<VoicePushResult>
  finish(sessionId: string): Promise<VoiceFinishResult>
  cancel(sessionId: string): Promise<VoiceResult>
  openMicrophoneSettings(): Promise<VoiceResult>
}
