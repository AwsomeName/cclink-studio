import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeResourceStatus } from '../../shared/ipc/runtime-components'
import type { AsrEngine, AsrEngineEvents } from './asr-engine'
import { VoiceInputService } from './voice-input-service'

class FakeEngine implements AsrEngine {
  ready = false
  disposed = false
  messages: Array<{ type: string; session: string | null; bytes?: number }> = []
  constructor(readonly events: AsrEngineEvents) {}
  reset(session: string | null): void {
    this.messages.push({ type: 'reset', session })
  }
  audio(session: string, pcm: Uint8Array): void {
    this.messages.push({ type: 'audio', session, bytes: pcm.byteLength })
  }
  flush(session: string): void {
    this.messages.push({ type: 'flush', session })
  }
  dispose(): void {
    this.disposed = true
    this.events.onExit()
  }
}

const healthy = { health: 'healthy' } as RuntimeResourceStatus
const chunk = (bytes = 3200) => new Uint8Array(bytes)

function setup(resource: RuntimeResourceStatus | null = healthy) {
  const engines: FakeEngine[] = []
  const install = vi.fn(async () => ({ success: true }))
  const service = new VoiceInputService({
    resource: () => resource,
    install,
    microphone: () => 'granted',
    createEngine: async (events) => {
      const engine = new FakeEngine(events)
      engines.push(engine)
      return engine
    },
    idleMs: 1000,
    finishTimeoutMs: 2000,
  })
  return { service, engines, install }
}

async function started(service: VoiceInputService): Promise<string> {
  const result = await service.start()
  if (!result.ok) throw new Error(result.error.message)
  return result.sessionId
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('VoiceInputService', () => {
  it('asks for the model before starting and does not spawn an engine', async () => {
    const { service, engines } = setup({ health: 'not-installed' } as RuntimeResourceStatus)
    const result = await service.start()
    expect(result).toMatchObject({ ok: false, error: { code: 'NEEDS_MODEL' } })
    expect(engines).toHaveLength(0)
    expect(service.status().activeSessionId).toBeNull()
  })

  it('forwards ordered audio and hands recognised sentences back once', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    const engine = engines[0]
    expect(engine.messages[0]).toEqual({ type: 'reset', session: id })
    expect(service.push(id, 0, chunk())).toMatchObject({
      ok: true,
      segments: [],
      engine: 'loading',
    })
    engine.ready = true
    engine.events.onSegment(id, '帮我看一下 BrowserManager， 先给结论。')
    engine.events.onSegment(id, '   ')
    const pushed = service.push(id, 1, chunk())
    expect(pushed).toEqual({
      ok: true,
      segments: [{ seq: 0, text: '帮我看一下 BrowserManager，先给结论。' }],
      engine: 'ready',
    })
    expect(service.push(id, 2, chunk())).toMatchObject({ ok: true, segments: [] })
    expect(engine.messages.filter((m) => m.type === 'audio')).toHaveLength(3)
  })

  it('rejects out-of-order and stale pushes without forwarding audio', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    expect(service.push(id, 1, chunk())).toMatchObject({
      ok: false,
      error: { code: 'OUT_OF_ORDER' },
    })
    expect(service.push('00000000-0000-4000-8000-000000000000', 0, chunk())).toMatchObject({
      ok: false,
      error: { code: 'STALE_SESSION' },
    })
    expect(engines[0].messages.filter((m) => m.type === 'audio')).toHaveLength(0)
  })

  it('ignores sentences that belong to an older session', async () => {
    const { service, engines } = setup()
    const first = await started(service)
    const second = await started(service)
    engines[0].events.onSegment(first, '旧会话的话')
    expect(service.push(second, 0, chunk())).toMatchObject({ ok: true, segments: [] })
    expect(service.push(first, 0, chunk())).toMatchObject({ error: { code: 'STALE_SESSION' } })
    expect(engines).toHaveLength(1)
  })

  it('finish waits for the last sentence, then ends the session', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    service.push(id, 0, chunk())
    const finishing = service.finish(id)
    const engine = engines[0]
    expect(engine.messages.at(-1)).toEqual({ type: 'flush', session: id })
    engine.events.onSegment(id, '最后一句。')
    engine.events.onFlushed(id)
    await expect(finishing).resolves.toEqual({
      ok: true,
      segments: [{ seq: 0, text: '最后一句。' }],
    })
    expect(service.status().activeSessionId).toBeNull()
  })

  it('finish reports a timeout but still returns what was recognised', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    const finishing = service.finish(id)
    engines[0].events.onSegment(id, '已经识别的')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(finishing).resolves.toMatchObject({
      ok: false,
      error: { code: 'FINISH_TIMEOUT' },
      segments: [{ text: '已经识别的' }],
    })
  })

  it('a single failed sentence is a warning; an engine failure ends the session', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    const engine = engines[0]
    engine.events.onError(id, 'RECOGNITION_FAILED', '这一句识别失败')
    expect(service.push(id, 0, chunk())).toMatchObject({ ok: true, warning: '这一句识别失败' })
    expect(service.push(id, 1, chunk())).not.toHaveProperty('warning')
    engine.events.onSegment(id, '保住这句')
    engine.events.onError(null, 'ENGINE_EXITED', '本地语音进程意外退出，请重试')
    expect(service.push(id, 2, chunk())).toMatchObject({
      ok: false,
      error: { code: 'ENGINE_EXITED' },
      segments: [{ text: '保住这句' }],
    })
    expect(service.status().activeSessionId).toBeNull()
  })

  it('stops accepting audio past the 3 minute cap', async () => {
    const { service } = setup()
    const id = await started(service)
    let seq = 0
    for (; seq < 180; seq++) expect(service.push(id, seq, chunk(32_000)).ok).toBe(true)
    expect(service.push(id, seq, chunk(2))).toMatchObject({
      ok: false,
      error: { code: 'MAX_DURATION' },
    })
  })

  it('cancel and interrupt end the session and tell the engine to drop audio', async () => {
    const { service, engines } = setup()
    const id = await started(service)
    service.interrupt()
    expect(engines[0].messages.at(-1)).toEqual({ type: 'reset', session: null })
    expect(service.status().activeSessionId).toBeNull()
    expect(service.cancel(id)).toEqual({ ok: true })
  })

  it('unloads the engine after the idle period and reuses it while busy', async () => {
    const { service, engines } = setup()
    const first = await started(service)
    service.cancel(first)
    await vi.advanceTimersByTimeAsync(500)
    await started(service)
    expect(engines).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(engines[0].disposed).toBe(false)
    service.interrupt()
    await vi.advanceTimersByTimeAsync(1000)
    expect(engines[0].disposed).toBe(true)
    await started(service)
    expect(engines).toHaveLength(2)
  })

  it('install is fire-and-forget and not re-entered', () => {
    const { service, install } = setup({ health: 'not-installed' } as RuntimeResourceStatus)
    expect(service.install()).toEqual({ ok: true })
    expect(service.install()).toEqual({ ok: true })
    expect(install).toHaveBeenCalledTimes(1)
  })
})
