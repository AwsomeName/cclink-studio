import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VoiceInputApi } from '@shared/voice-input'
import {
  releaseVoiceOwner,
  setVoiceInputTestHooks,
  toggleVoiceInput,
  useVoiceInputStore,
} from './voice-input-controller'

const SESSION = '11111111-1111-4111-8111-111111111111'

function fakeApi(lastSentence: string): VoiceInputApi {
  return {
    status: vi.fn(),
    install: vi.fn(),
    start: vi.fn(async () => ({ ok: true as const, sessionId: SESSION })),
    push: vi.fn(async () => ({ ok: true as const, segments: [], engine: 'ready' as const })),
    finish: vi.fn(async () => ({ ok: true as const, segments: [{ seq: 0, text: lastSentence }] })),
    cancel: vi.fn(async () => ({ ok: true as const })),
    openMicrophoneSettings: vi.fn(),
  } as unknown as VoiceInputApi
}

afterEach(() => {
  setVoiceInputTestHooks({})
  useVoiceInputStore.setState({ owner: null, phase: 'idle', notice: null })
})

describe('voice input controller', () => {
  it('stops the mic when the owning box unmounts and offers the text from the status bar', async () => {
    const api = fakeApi('还没插入的一句')
    const stop = vi.fn()
    setVoiceInputTestHooks({ api, capture: async () => ({ stop }) })
    const insert = vi.fn(() => ({ inserted: false, truncated: false }))
    await toggleVoiceInput('box-a', { insert })
    expect(useVoiceInputStore.getState().phase).toBe('listening')

    releaseVoiceOwner('other-box')
    expect(stop).not.toHaveBeenCalled()

    releaseVoiceOwner('box-a')
    expect(stop).toHaveBeenCalled()
    await vi.waitFor(() => expect(useVoiceInputStore.getState().phase).toBe('idle'))
    expect(api.finish).toHaveBeenCalledWith(SESSION)
    expect(useVoiceInputStore.getState().notice).toMatchObject({
      action: 'copy',
      text: '还没插入的一句',
    })
  })

  it('cancels instead of finishing while the mic is still opening', async () => {
    const api = fakeApi('x')
    let resolveCapture: (value: { stop(): void }) => void = () => undefined
    const stop = vi.fn()
    setVoiceInputTestHooks({
      api,
      capture: () => new Promise((resolve) => (resolveCapture = resolve)),
    })
    const starting = toggleVoiceInput('box-b', { insert: vi.fn() })
    await vi.waitFor(() => expect(api.start).toHaveBeenCalled())
    releaseVoiceOwner('box-b')
    expect(api.cancel).toHaveBeenCalledWith(SESSION)
    resolveCapture({ stop })
    await starting
    expect(stop).toHaveBeenCalled()
    expect(useVoiceInputStore.getState().phase).toBe('idle')
    expect(api.finish).not.toHaveBeenCalled()
  })
})
