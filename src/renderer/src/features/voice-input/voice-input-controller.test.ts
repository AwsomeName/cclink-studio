import { afterEach, describe, expect, it, vi } from 'vitest'
import type { VoiceInputApi } from '@shared/voice-input'
import {
  cancelVoiceInput,
  registerVoiceInputTarget,
  releaseVoiceOwner,
  setVoiceInputPreferences,
  setVoiceInputTestHooks,
  toggleVoiceInput,
  toggleVoiceInputByShortcut,
  touchVoiceInputTarget,
  useVoiceInputStore,
  VOICE_SILENCE_TIMEOUT_MS,
  type VoiceInputTarget,
} from './voice-input-controller'
import type { MicCaptureHandlers } from './mic-capture'
import { useTtsStore } from '../local-tts/tts-controller'
import { attachVoiceTtsExclusion } from './voice-tts-exclusion'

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

function target(owner: string, opts: { focused?: boolean; available?: boolean } = {}) {
  const t: VoiceInputTarget & { focus: ReturnType<typeof vi.fn> } = {
    owner,
    sink: { insert: vi.fn(() => ({ inserted: true, truncated: false })) },
    available: () => opts.available ?? true,
    focused: () => opts.focused ?? false,
    focus: vi.fn(),
  }
  return t
}

const cleanups: Array<() => void> = []
afterEach(async () => {
  cancelVoiceInput()
  await new Promise((r) => setTimeout(r, 0))
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.useRealTimers()
  setVoiceInputPreferences(() => ({ deviceId: '', silenceTimeoutMs: VOICE_SILENCE_TIMEOUT_MS }))
  setVoiceInputTestHooks({})
  useVoiceInputStore.setState({ owner: null, phase: 'idle', notice: null })
})

describe('voice input controller', () => {
  it('preserves late speech for copying even when the same textarea survives A → B → A', async () => {
    const { useWorkspaceStore } = await import('../../stores/workspace-store')
    const before = useWorkspaceStore.getState()
    const box = target('same')
    setVoiceInputTestHooks({ api: fakeApi('原项目内容'), capture: async () => ({ stop: vi.fn() }) })
    try {
      await toggleVoiceInput(box.owner, box.sink)
      useWorkspaceStore.setState({ generation: before.generation + 2 })
      await toggleVoiceInput(box.owner, box.sink)
      expect(box.sink.insert).not.toHaveBeenCalled()
      expect(useVoiceInputStore.getState().notice).toMatchObject({
        action: 'copy',
        text: '原项目内容',
      })
    } finally {
      useWorkspaceStore.setState(before)
    }
  })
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

describe('voice input shortcut', () => {
  it('records into the focused box first, otherwise the most recently used one', async () => {
    setVoiceInputTestHooks({ api: fakeApi('x'), capture: async () => ({ stop: vi.fn() }) })
    const older = target('older')
    const recent = target('recent')
    const hidden = target('hidden', { available: false })
    cleanups.push(registerVoiceInputTarget(older), registerVoiceInputTarget(recent))
    cleanups.push(registerVoiceInputTarget(hidden))
    touchVoiceInputTarget('older')
    await new Promise((r) => setTimeout(r, 2))
    touchVoiceInputTarget('recent')
    touchVoiceInputTarget('hidden')
    const open = vi.fn()
    await toggleVoiceInputByShortcut(open)
    expect(useVoiceInputStore.getState().owner).toBe('recent')
    expect(recent.focus).toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()

    // 再按一次：完成，不开新会话。
    await toggleVoiceInputByShortcut(open)
    expect(useVoiceInputStore.getState().phase).toBe('idle')

    const focused = target('focused', { focused: true })
    cleanups.push(registerVoiceInputTarget(focused))
    await toggleVoiceInputByShortcut(open)
    expect(useVoiceInputStore.getState().owner).toBe('focused')
    expect(focused.focus).not.toHaveBeenCalled()
  })

  it('opens the Agent composer when no box is on screen', async () => {
    setVoiceInputTestHooks({ api: fakeApi('x'), capture: async () => ({ stop: vi.fn() }) })
    const later = target('agent-composer')
    const open = vi.fn(() => cleanups.push(registerVoiceInputTarget(later)))
    await toggleVoiceInputByShortcut(open, async () => undefined)
    expect(open).toHaveBeenCalledOnce()
    expect(useVoiceInputStore.getState().owner).toBe('agent-composer')
  })
})

describe('voice input silence timeout', () => {
  it('finishes by itself after a minute without speech', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const api = fakeApi('最后')
    let handlers: MicCaptureHandlers | null = null
    setVoiceInputTestHooks({
      api,
      capture: async (h) => {
        handlers = h
        return { stop: vi.fn() }
      },
    })
    await toggleVoiceInput('box-s', { insert: vi.fn(() => ({ inserted: true, truncated: false })) })
    const h = handlers as unknown as MicCaptureHandlers
    vi.setSystemTime(Date.now() + VOICE_SILENCE_TIMEOUT_MS - 5000)
    h.onLevel(0.5)
    h.onChunk(new Uint8Array(3200))
    vi.setSystemTime(Date.now() + VOICE_SILENCE_TIMEOUT_MS - 1000)
    h.onChunk(new Uint8Array(3200))
    expect(api.finish).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + 2000)
    h.onChunk(new Uint8Array(3200))
    await vi.waitFor(() => expect(useVoiceInputStore.getState().phase).toBe('idle'))
    expect(api.finish).toHaveBeenCalled()
    expect(useVoiceInputStore.getState().notice?.message).toContain('没有听到说话')
  })
})

describe('voice input and read-aloud', () => {
  it('pauses read-aloud when the mic opens, and leaves idle TTS alone', async () => {
    setVoiceInputTestHooks({ api: fakeApi('x'), capture: async () => ({ stop: vi.fn() }) })
    const pause = vi.fn()
    cleanups.push(attachVoiceTtsExclusion(pause))
    useTtsStore.setState({ snapshot: { phase: 'playing' } as never })
    await toggleVoiceInput('box-t', { insert: vi.fn() })
    expect(pause).toHaveBeenCalledOnce()
    releaseVoiceOwner('box-t')
    await vi.waitFor(() => expect(useVoiceInputStore.getState().phase).toBe('idle'))
    useTtsStore.setState({ snapshot: { phase: 'paused' } as never })
    await toggleVoiceInput('box-t', { insert: vi.fn() })
    expect(pause).toHaveBeenCalledOnce()
    releaseVoiceOwner('box-t')
    await vi.waitFor(() => expect(useVoiceInputStore.getState().phase).toBe('idle'))
    useTtsStore.setState({ snapshot: null })
  })
})

describe('voice input preferences', () => {
  it('opens the chosen device and says so when it had to fall back', async () => {
    const capture = vi.fn(async () => ({ stop: vi.fn(), fellBack: true }))
    setVoiceInputTestHooks({ api: fakeApi('x'), capture })
    setVoiceInputPreferences(() => ({ deviceId: 'usb-mic', silenceTimeoutMs: 60_000 }))
    await toggleVoiceInput('box-p', { insert: vi.fn() })
    expect(capture).toHaveBeenCalledWith(expect.anything(), { deviceId: 'usb-mic' })
    expect(useVoiceInputStore.getState().phase).toBe('listening')
    expect(useVoiceInputStore.getState().notice?.message).toContain('系统默认麦克风')
  })

  it('never auto-finishes when the silence timeout is off', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const api = fakeApi('x')
    let handlers: MicCaptureHandlers | null = null
    setVoiceInputTestHooks({
      api,
      capture: async (h) => {
        handlers = h
        return { stop: vi.fn() }
      },
    })
    setVoiceInputPreferences(() => ({ deviceId: '', silenceTimeoutMs: 0 }))
    await toggleVoiceInput('box-q', { insert: vi.fn() })
    vi.setSystemTime(Date.now() + 10 * 60_000)
    ;(handlers as unknown as MicCaptureHandlers).onChunk(new Uint8Array(3200))
    await new Promise((r) => setTimeout(r, 0))
    expect(api.finish).not.toHaveBeenCalled()
    expect(useVoiceInputStore.getState().phase).toBe('listening')
  })

  it('uses the configured timeout in the message', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const api = fakeApi('x')
    let handlers: MicCaptureHandlers | null = null
    setVoiceInputTestHooks({
      api,
      capture: async (h) => {
        handlers = h
        return { stop: vi.fn() }
      },
    })
    setVoiceInputPreferences(() => ({ deviceId: '', silenceTimeoutMs: 30_000 }))
    await toggleVoiceInput('box-r', {
      insert: vi.fn(() => ({ inserted: true, truncated: false })),
    })
    vi.setSystemTime(Date.now() + 31_000)
    ;(handlers as unknown as MicCaptureHandlers).onChunk(new Uint8Array(3200))
    await vi.waitFor(() => expect(useVoiceInputStore.getState().phase).toBe('idle'))
    expect(useVoiceInputStore.getState().notice?.message).toContain('30 秒')
  })

  it('counts silence from when the mic actually opened, not from the permission prompt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const api = fakeApi('x')
    let handlers: MicCaptureHandlers | null = null
    let open: () => void = () => undefined
    setVoiceInputTestHooks({
      api,
      capture: (h) =>
        new Promise((resolve) => {
          handlers = h
          open = () => resolve({ stop: vi.fn() })
        }),
    })
    setVoiceInputPreferences(() => ({ deviceId: '', silenceTimeoutMs: 30_000 }))
    const starting = toggleVoiceInput('box-u', { insert: vi.fn() })
    await vi.waitFor(() => expect(handlers).not.toBeNull())
    // 用户在系统授权弹窗上犹豫了 45 秒。
    vi.setSystemTime(Date.now() + 45_000)
    open()
    await starting
    ;(handlers as unknown as MicCaptureHandlers).onChunk(new Uint8Array(3200))
    await new Promise((r) => setTimeout(r, 0))
    expect(api.finish).not.toHaveBeenCalled()
    expect(useVoiceInputStore.getState().phase).toBe('listening')
  })
})
