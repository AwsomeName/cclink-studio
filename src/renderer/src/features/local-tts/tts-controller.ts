import { create } from 'zustand'
import type { TtsControl, TtsSnapshot, TtsStartInput } from '@shared/local-tts'

export const useTtsStore = create<{
  snapshot: TtsSnapshot | null
  open: boolean
  error: string | null
}>(() => ({
  snapshot: null,
  open: false,
  error: null,
}))
let audio: HTMLAudioElement | null = null
let objectUrl: string | null = null
let loadedKey: string | null = null
let loadingKey: string | null = null
let transportEpoch = 0
let consumers = 0
let timer: ReturnType<typeof setTimeout> | null = null
let unsubscribe: (() => void) | undefined
let retries = 0
let queued = false
let readFailed = false
let commandEpoch = 0
let pendingCommand: number | null = null
let readEpoch = 0
let requested = 0
let accepted = 0
let inFlight = 0
let pendingRead: { promise: Promise<void>; resolve: (next?: Promise<void>) => void } | undefined
const api = () => window.cclinkStudio.localTts

function releaseAudio(): void {
  transportEpoch++
  if (audio) {
    audio.onplaying = null
    audio.onpause = null
    audio.onended = null
    audio.onerror = null
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
  }
  audio = null
  loadedKey = null
  loadingKey = null
  if (objectUrl) URL.revokeObjectURL(objectUrl)
  objectUrl = null
}

async function applyTransport(snapshot: TtsSnapshot): Promise<void> {
  if (pendingCommand !== null || !consumers) return
  if (
    !snapshot.audioKey ||
    ['stopped', 'ended', 'failed', 'idle', 'needs-model'].includes(snapshot.phase)
  ) {
    releaseAudio()
    return
  }
  const key = snapshot.audioKey
  if (loadedKey !== key) {
    if (loadingKey === key) return
    releaseAudio()
    loadingKey = key
    const epoch = transportEpoch
    const clip = await api().audio(key)
    if (epoch !== transportEpoch) return
    loadingKey = null
    if (pendingCommand !== null || !consumers || useTtsStore.getState().snapshot?.audioKey !== key)
      return
    if (!clip) return
    if (clip.base64.length > 12_000_000) throw new Error('音频数据超出限制')
    const bytes = Uint8Array.from(atob(clip.base64), (c) => c.charCodeAt(0))
    objectUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }))
    const element = new Audio(objectUrl)
    audio = element
    loadedKey = key
    const report = (event: 'playing' | 'paused' | 'ended' | 'error') => {
      if (audio !== element || !snapshot.sessionId) return
      void api()
        .report({ sessionId: snapshot.sessionId, audioKey: key, event })
        .then(refreshTts)
        .catch(showError)
    }
    element.onplaying = () => {
      if (!useTtsStore.getState().snapshot?.wantPlaying) {
        element.pause()
        return
      }
      report('playing')
    }
    element.onpause = () => {
      if (!element.ended) report('paused')
    }
    element.onended = () => report('ended')
    element.onerror = () => report('error')
  }
  if (!audio) return
  snapshot = useTtsStore.getState().snapshot ?? snapshot
  audio.volume = snapshot.volume
  audio.playbackRate = snapshot.rate
  audio.preservesPitch = true
  if (snapshot.wantPlaying) {
    if (audio.paused && !audio.ended)
      void audio.play().catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return
        if (loadedKey === key && snapshot.sessionId && useTtsStore.getState().snapshot?.wantPlaying)
          void api()
            .report({ sessionId: snapshot.sessionId, audioKey: key, event: 'error' })
            .then(refreshTts)
            .catch(showError)
      })
  } else {
    audio.pause()
    if (snapshot.phase === 'playing' && snapshot.sessionId)
      await api().report({ sessionId: snapshot.sessionId, audioKey: key, event: 'paused' })
  }
}

function showError(error: unknown): void {
  readFailed = false
  useTtsStore.setState({
    error: error instanceof Error ? error.message : '朗读操作失败',
    open: true,
  })
}

async function readSnapshot(epoch: number, sequence: number): Promise<void> {
  const snapshot = await api().getSnapshot()
  if (epoch !== readEpoch || sequence <= accepted || !consumers) return
  const previous = useTtsStore.getState().snapshot
  if (previous && snapshot.revision < previous.revision) return
  accepted = sequence
  const needsAttention =
    ['needs-model', 'failed'].includes(snapshot.phase) &&
    (previous?.phase !== snapshot.phase || previous?.sessionId !== snapshot.sessionId)
  useTtsStore.setState({
    snapshot,
    ...(readFailed ? { error: null } : {}),
    ...(needsAttention ? { open: true } : {}),
  })
  readFailed = false
  // A slow audio request must not block a stop or segment change.
  const transport = applyTransport(snapshot)
  // A newer snapshot may still share the same in-flight clip.
  const clipEpoch = transportEpoch
  void transport.then(
    () => {
      if (epoch === readEpoch && sequence === accepted) retries = 0
    },
    (error) => {
      if (
        clipEpoch === transportEpoch &&
        snapshot.audioKey === useTtsStore.getState().snapshot?.audioKey
      ) {
        releaseAudio()
        retryRead(error)
      }
    },
  )
}

function resetReads() {
  readEpoch++
  pendingRead?.resolve()
  pendingRead = undefined
  resetRetries()
}

function resetRetries() {
  queued = false
  retries = 0
  if (timer) clearTimeout(timer)
  timer = null
}

function retryRead(error: unknown) {
  if (!consumers) return
  readFailed = true
  useTtsStore.setState({ error: error instanceof Error ? error.message : '朗读服务暂不可用' })
  if (!timer && retries < 2)
    timer = setTimeout(() => {
      timer = null
      void readCurrent()
    }, ++retries * 500)
}

function readCurrent(): Promise<void> {
  // Keep one shared follow-up for a burst while both IPC reads are outstanding.
  if (inFlight >= 2) {
    if (!pendingRead) {
      let resolve!: (next?: Promise<void>) => void
      const promise = new Promise<void>((done) => {
        resolve = done
      })
      pendingRead = { promise, resolve }
    }
    return pendingRead.promise
  }
  const epoch = readEpoch
  const sequence = ++requested
  inFlight++
  return readSnapshot(epoch, sequence)
    .catch((error) => {
      if (epoch !== readEpoch || sequence <= accepted) return
      releaseAudio()
      retryRead(error)
    })
    .finally(() => {
      inFlight--
      if (pendingRead) {
        const pending = pendingRead
        pendingRead = undefined
        pending.resolve(readCurrent())
      }
    })
}

export function refreshTts(): Promise<void> {
  if (!consumers) return Promise.resolve()
  resetRetries()
  return readCurrent()
}

// A new signal renews retries without invalidating valid in-flight progress.
function changed() {
  if (!consumers || queued) return
  resetRetries()
  queued = true
  const epoch = readEpoch
  queueMicrotask(() => {
    if (epoch !== readEpoch || !queued) return
    queued = false
    void readCurrent()
  })
}

function visibilityChanged() {
  if (!document.hidden) void refreshTts()
}

export function attachTtsTransport(): () => void {
  if (++consumers === 1) {
    useTtsStore.setState({ snapshot: null, error: null })
    unsubscribe = api().onChanged(changed)
    document.addEventListener('visibilitychange', visibilityChanged)
    void refreshTts()
  }
  let attached = true
  return () => {
    if (!attached) return
    attached = false
    if (--consumers) return
    unsubscribe?.()
    unsubscribe = undefined
    document.removeEventListener('visibilitychange', visibilityChanged)
    commandEpoch++
    pendingCommand = null
    resetReads()
    releaseAudio()
  }
}

function beginCommand() {
  // A pre-command clip must not start while the post-command snapshot is pending.
  if (loadingKey) releaseAudio()
  resetReads()
  pendingCommand = ++commandEpoch
  return pendingCommand
}

// Commands supersede outstanding reads, including a hung pre-command request.
async function settleCommand(command: number): Promise<void> {
  if (pendingCommand !== command) return
  resetReads()
  pendingCommand = null
  await refreshTts()
}

export async function startTts(input: TtsStartInput): Promise<void> {
  const command = beginCommand()
  releaseAudio()
  useTtsStore.setState({ error: null })
  try {
    const result = await api().start(input)
    if (!result.ok && result.error.code !== 'CANCELLED') throw new Error(result.error.message)
  } catch (error) {
    if (command === commandEpoch) showError(error)
  } finally {
    await settleCommand(command)
  }
}

export async function controlTts(action: TtsControl['action'], value?: number): Promise<void> {
  const snapshot = useTtsStore.getState().snapshot
  const command = beginCommand()
  if (['stop', 'seek', 'voice'].includes(action)) releaseAudio()
  else if (action === 'pause') audio?.pause()
  try {
    const result = await api().control({ sessionId: snapshot?.sessionId ?? null, action, value })
    if (!result.ok) throw new Error(result.error.message)
    if (command === commandEpoch) useTtsStore.setState({ error: null })
  } catch (error) {
    if (command === commandEpoch) showError(error)
  } finally {
    await settleCommand(command)
  }
}

export async function installTts(): Promise<void> {
  try {
    const result = await api().install()
    if (!result.ok) throw new Error(result.error.message)
    useTtsStore.setState({ error: null })
    await refreshTts()
  } catch (error) {
    showError(error)
  }
}
