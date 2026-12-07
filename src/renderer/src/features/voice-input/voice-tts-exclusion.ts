import { controlTts, useTtsStore } from '../local-tts/tts-controller'
import { useVoiceInputStore } from './voice-input-controller'

const SPEAKING = new Set(['loading', 'generating', 'playing'])

/**
 * 开麦时暂停本地朗读：避免朗读声被录进去，也避免一边听一边说。
 * 朗读停在暂停状态，由用户自己决定是否继续；两边各自仍是自己状态的唯一所有者。
 */
export function attachVoiceTtsExclusion(
  pause: () => void = () => void controlTts('pause'),
): () => void {
  return useVoiceInputStore.subscribe((state, previous) => {
    if (state.phase !== 'starting' || previous.phase !== 'idle') return
    const phase = useTtsStore.getState().snapshot?.phase
    if (phase && SPEAKING.has(phase)) pause()
  })
}
