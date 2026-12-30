import type { SurfaceRect } from './surface-rect'
import { defineIpcCall } from './ipc/contract'

export const VOICE_BAR_ON_MODES = ['quiet', 'announce'] as const
export const VOICE_BAR_MODES = ['off', ...VOICE_BAR_ON_MODES] as const
export const VOICE_BAR_SIZES = ['compact', 'relaxed'] as const
export type VoiceBarMode = (typeof VOICE_BAR_MODES)[number]
export type VoiceBarSize = (typeof VOICE_BAR_SIZES)[number]
export type VoiceBarPosition =
  | { mode: 'anchored' }
  | { mode: 'free'; xRatio: number; yRatio: number }
export type VoiceBarCommand =
  | { type: 'set-mode'; mode: VoiceBarMode }
  | { type: 'toggle' | 'talk' | 'reset-position' | 'return-focus' }
  | { type: 'drag'; stage: 'start' | 'move' | 'end' | 'cancel' }
export interface VoiceBarSnapshot {
  revision: number
  mode: VoiceBarMode
  size: VoiceBarSize
  theme: 'light' | 'dark'
  suppressed: boolean
  /** null 表示待命时没有临时提示。 */
  line: string | null
  error: 'save' | 'view' | null
}
export interface VoiceBarLayoutReport {
  center: SurfaceRect
  composerTop: number | null
  topbarBottom: number
  theme: 'light' | 'dark'
  occluders: SurfaceRect[]
}
export const voiceBarIpc = {
  getSnapshot: defineIpcCall<[], VoiceBarSnapshot>('voice-bar:snapshot'),
  command: defineIpcCall<[VoiceBarCommand], void>('voice-bar:command'),
  layout: defineIpcCall<[VoiceBarLayoutReport | null], void>('voice-bar:layout'),
}
export const voiceBarIpcEvents = { changed: 'voice-bar:changed' } as const
export interface VoiceBarApi {
  getSnapshot(): Promise<VoiceBarSnapshot>
  command(command: VoiceBarCommand): Promise<void>
  onChanged(callback: () => void): () => void
}
export interface VoiceBarHostApi extends VoiceBarApi {
  layout(report: VoiceBarLayoutReport | null): Promise<void>
}
