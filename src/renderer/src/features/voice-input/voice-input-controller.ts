import { create } from 'zustand'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  type WorkspaceTarget,
} from '../../stores/workspace-store'
import type { RuntimeResourceStatus } from '@shared/ipc/runtime-components'
import type { VoiceInputApi, VoiceSegment } from '@shared/voice-input'
import {
  MicCaptureError,
  startMicCapture,
  type MicCapture,
  type MicCaptureHandlers,
} from './mic-capture'

/** 语音文字要插到哪里。由输入框提供；renderer 不保存识别状态，只保存“插到哪”。 */
export interface VoiceInputSink {
  /** 返回 false 表示输入框已经不在了（被关闭）。 */
  insert(text: string): { inserted: boolean; truncated: boolean }
}

export type VoiceNoticeAction = 'install' | 'settings' | 'copy'

export interface VoiceNotice {
  owner: string
  tone: 'info' | 'error'
  message: string
  action?: VoiceNoticeAction
  /** action 为 copy 时要复制的文字。 */
  text?: string
}

export interface VoiceInputState {
  owner: string | null
  phase: 'idle' | 'starting' | 'listening' | 'finishing'
  engineReady: boolean
  startedAt: number
  level: number
  notice: VoiceNotice | null
  resource: RuntimeResourceStatus | null
}

export const useVoiceInputStore = create<VoiceInputState>(() => ({
  owner: null,
  phase: 'idle',
  engineReady: false,
  startedAt: 0,
  level: 0,
  notice: null,
  resource: null,
}))

const MODEL_SIZE_HINT = '约 130 MiB'
/** 一直没听到说话就自动结束，免得忘了关麦。默认 60 秒，设置页可改，0＝关闭。 */
export const VOICE_SILENCE_TIMEOUT_MS = 60_000

export interface VoiceInputPreferences {
  deviceId: string
  silenceTimeoutMs: number
}

let preferences: () => VoiceInputPreferences = () => ({
  deviceId: '',
  silenceTimeoutMs: VOICE_SILENCE_TIMEOUT_MS,
})

/** 由设置层注入（避免控制器直接依赖设置存储）；每次开麦、每块音频时现读。 */
export function setVoiceInputPreferences(source: () => VoiceInputPreferences): void {
  preferences = source
}

function silenceTimeoutMs(): number {
  const value = preferences().silenceTimeoutMs
  return Number.isFinite(value) && value > 0 ? Math.min(value, 600_000) : 0
}
/** 电平（rms×8，0–1）高于此值算有人在说话。 */
const VOICED_LEVEL = 0.08

/** 能接收语音文字的输入框。快捷键按“当前焦点 → 最近用过”选择目标。 */
export interface VoiceInputTarget {
  owner: string
  sink: VoiceInputSink
  /** 输入框还在页面上、可编辑。 */
  available(): boolean
  focused(): boolean
  focus(): void
}

const targets = new Map<string, { target: VoiceInputTarget; usedAt: number }>()

export function registerVoiceInputTarget(target: VoiceInputTarget): () => void {
  targets.set(target.owner, { target, usedAt: targets.get(target.owner)?.usedAt ?? 0 })
  return () => {
    if (targets.get(target.owner)?.target === target) targets.delete(target.owner)
  }
}

export function touchVoiceInputTarget(owner: string): void {
  const entry = targets.get(owner)
  if (entry) entry.usedAt = Date.now()
}

function pickTarget(): VoiceInputTarget | null {
  let best: { target: VoiceInputTarget; usedAt: number } | null = null
  for (const entry of targets.values()) {
    if (!entry.target.available()) continue
    if (entry.target.focused()) return entry.target
    if (!best || entry.usedAt > best.usedAt) best = entry
  }
  return best?.target ?? null
}

interface Active {
  target: WorkspaceTarget
  owner: string
  sessionId: string
  sink: VoiceInputSink
  capture: MicCapture | null
  seq: number
  chain: Promise<void>
  ended: boolean
  orphan: string
  lastVoiceAt: number
}

let active: Active | null = null
let installPoll: ReturnType<typeof setInterval> | null = null
let apiOverride: VoiceInputApi | null = null
type CaptureStarter = (
  handlers: MicCaptureHandlers,
  options?: { deviceId?: string },
) => Promise<MicCapture & { fellBack?: boolean }>
let captureOverride: CaptureStarter | null = null

function api(): VoiceInputApi {
  return apiOverride ?? window.cclinkStudio.voiceInput
}

/** 测试注入。 */
export function setVoiceInputTestHooks(hooks: {
  api?: VoiceInputApi | null
  capture?: CaptureStarter | null
}): void {
  apiOverride = hooks.api ?? null
  captureOverride = hooks.capture ?? null
}

function notify(notice: VoiceNotice | null): void {
  useVoiceInputStore.setState({ notice })
}

export function dismissVoiceNotice(owner: string): void {
  if (useVoiceInputStore.getState().notice?.owner === owner) notify(null)
}

function deliver(current: Active, segments: VoiceSegment[]): void {
  for (const segment of segments) {
    if (!isWorkspaceTargetCurrent(current.target)) {
      current.orphan += segment.text
      continue
    }
    const result = current.sink.insert(segment.text)
    if (!result.inserted) current.orphan += segment.text
    else if (result.truncated)
      notify({
        owner: current.owner,
        tone: 'error',
        message: '输入框已达字数上限，超出部分没有插入。',
      })
  }
}

function teardown(current: Active): void {
  current.ended = true
  current.capture?.stop()
  current.capture = null
  if (active === current) active = null
  useVoiceInputStore.setState({ owner: null, phase: 'idle', engineReady: false, level: 0 })
  if (current.orphan)
    notify({
      owner: current.owner,
      tone: 'info',
      message: '原输入框已关闭，识别结果没有插入。',
      action: 'copy',
      text: current.orphan,
    })
}

function handleChunk(current: Active, pcm: Uint8Array): void {
  if (current.ended) return
  const timeout = silenceTimeoutMs()
  if (
    timeout > 0 &&
    current.capture &&
    useVoiceInputStore.getState().phase === 'listening' &&
    Date.now() - current.lastVoiceAt >= timeout
  ) {
    notify({
      owner: current.owner,
      tone: 'info',
      message: `${Math.round(timeout / 1000)} 秒没有听到说话，已自动结束录音。`,
    })
    void finishVoiceInput()
    return
  }
  const seq = current.seq++
  current.chain = current.chain.then(async () => {
    if (current.ended) return
    const result = await api().push(current.sessionId, seq, pcm)
    if (result.segments.length) current.lastVoiceAt = Date.now()
    deliver(current, result.segments)
    if (current.ended) return
    if (result.ok) {
      if (result.engine === 'ready' && !useVoiceInputStore.getState().engineReady)
        useVoiceInputStore.setState({ engineReady: true })
      if (result.warning) notify({ owner: current.owner, tone: 'info', message: result.warning })
      return
    }
    if (result.error.code === 'MAX_DURATION') {
      notify({ owner: current.owner, tone: 'info', message: '已达单次 3 分钟上限，文字已插入。' })
      void finishVoiceInput()
      return
    }
    if (result.error.code !== 'STALE_SESSION')
      notify({ owner: current.owner, tone: 'error', message: result.error.message })
    teardown(current)
  })
  current.chain = current.chain.catch(() => {
    if (current.ended) return
    notify({
      owner: current.owner,
      tone: 'error',
      message: '语音输入连接中断，已输入的内容不受影响。',
    })
    void api()
      .cancel(current.sessionId)
      .catch(() => undefined)
    teardown(current)
  })
}

/** 点麦克风：没在录就开始，正在给这个输入框录就结束。 */
export async function toggleVoiceInput(owner: string, sink: VoiceInputSink): Promise<void> {
  if (active?.owner === owner) {
    await finishVoiceInput()
    return
  }
  if (useVoiceInputStore.getState().phase === 'starting') return
  // 正在给别的输入框录：先把那边落完字，再给这个输入框开麦（不串台）。
  const target = captureActiveWorkspaceTarget()
  if (active) await finishVoiceInput()
  if (isWorkspaceTargetCurrent(target)) await startVoiceInput(owner, sink, target)
}

async function startVoiceInput(
  owner: string,
  sink: VoiceInputSink,
  target: WorkspaceTarget,
): Promise<void> {
  notify(null)
  useVoiceInputStore.setState({ owner, phase: 'starting', engineReady: false, level: 0 })
  const reset = () => useVoiceInputStore.setState({ owner: null, phase: 'idle', level: 0 })
  let started
  try {
    started = await api().start()
  } catch {
    reset()
    notify({ owner, tone: 'error', message: '语音输入服务暂不可用，请重试。' })
    return
  }
  if (!started.ok) {
    reset()
    if (started.error.code === 'NEEDS_MODEL') {
      await refreshVoiceResource()
      notify({
        owner,
        tone: 'info',
        message: `首次使用需要下载本地语音识别模型（${MODEL_SIZE_HINT}）。录音只在本机识别，不上传，免登录可用。`,
        action: 'install',
      })
    } else notify({ owner, tone: 'error', message: started.error.message })
    return
  }
  if (!isWorkspaceTargetCurrent(target)) {
    reset()
    await api()
      .cancel(started.sessionId)
      .catch(() => undefined)
    return
  }
  const current: Active = {
    target,
    owner,
    sessionId: started.sessionId,
    sink,
    capture: null,
    seq: 0,
    chain: Promise.resolve(),
    ended: false,
    orphan: '',
    lastVoiceAt: Date.now(),
  }
  active = current
  try {
    const capture = await (captureOverride ?? startMicCapture)(
      {
        onChunk: (pcm) => handleChunk(current, pcm),
        onLevel: (level) => {
          if (current.ended) return
          if (level >= VOICED_LEVEL) current.lastVoiceAt = Date.now()
          useVoiceInputStore.setState({ level })
        },
      },
      { deviceId: preferences().deviceId },
    )
    if (current.ended) {
      capture.stop()
      return
    }
    current.capture = capture
    // 从麦克风真正打开算起：用户在系统授权弹窗上停留再久，也不会一开就被判成没说话。
    current.lastVoiceAt = Date.now()
    if (capture.fellBack)
      notify({
        owner,
        tone: 'info',
        message: '设置里选的麦克风现在不可用，这次改用系统默认麦克风。',
      })
  } catch (error) {
    void api()
      .cancel(current.sessionId)
      .catch(() => undefined)
    teardown(current)
    const capture = error instanceof MicCaptureError ? error : null
    notify({
      owner,
      tone: 'error',
      message: capture?.message ?? '麦克风启动失败，请重试。',
      ...(capture?.kind === 'denied' ? { action: 'settings' as const } : {}),
    })
    return
  }
  useVoiceInputStore.setState({ phase: 'listening', startedAt: Date.now() })
}

/** 完成：立即关麦，等最后一句识别完落字。永不发送。 */
export async function finishVoiceInput(): Promise<void> {
  const current = active
  if (!current || current.ended) return
  useVoiceInputStore.setState({ phase: 'finishing', level: 0 })
  current.capture?.stop()
  current.capture = null
  await current.chain
  if (current.ended) return
  try {
    const result = await api().finish(current.sessionId)
    deliver(current, result.segments)
    if (!result.ok) {
      if (result.error.code !== 'STALE_SESSION')
        notify({ owner: current.owner, tone: 'error', message: result.error.message })
    } else if (result.warning)
      notify({ owner: current.owner, tone: 'info', message: result.warning })
  } catch {
    notify({
      owner: current.owner,
      tone: 'error',
      message: '最后一句识别失败，已输入的内容不受影响。',
    })
  }
  teardown(current)
}

/**
 * 快捷键：正在录就完成；否则给当前聚焦（或最近用过）的输入框开麦。
 * 页面上没有可用输入框时，先打开 Agent 对话并聚焦它的输入框。
 */
export async function toggleVoiceInputByShortcut(
  openComposer: () => void,
  waitFrame: () => Promise<void> = () => new Promise((r) => requestAnimationFrame(() => r())),
): Promise<void> {
  if (active && !active.ended) {
    if (useVoiceInputStore.getState().phase === 'listening') await finishVoiceInput()
    return
  }
  const workspace = captureActiveWorkspaceTarget()
  let target = pickTarget()
  if (!target) {
    openComposer()
    for (let i = 0; i < 10 && !target; i++) {
      await waitFrame()
      if (!isWorkspaceTargetCurrent(workspace)) return
      target = pickTarget()
    }
  }
  if (!target) return
  if (!target.focused()) target.focus()
  touchVoiceInputTarget(target.owner)
  await toggleVoiceInput(target.owner, target.sink)
}

/**
 * 录音所属的输入框被卸载（切换会话、布局重排、关闭面板）：立即关麦。
 * 还在打开麦克风就直接取消；已经在听就按「完成」处理，插不进去的文字经底栏提示复制。
 */
export function releaseVoiceOwner(owner: string): void {
  const current = active
  if (!current || current.ended || current.owner !== owner) return
  if (useVoiceInputStore.getState().phase === 'starting') {
    teardown(current)
    void api()
      .cancel(current.sessionId)
      .catch(() => undefined)
    return
  }
  void finishVoiceInput()
}

/** 取消：立即关麦，丢弃还没识别的音频；已经落进输入框的句子保留。 */
export function cancelVoiceInput(): void {
  const current = active
  if (!current || current.ended) return
  teardown(current)
  void api()
    .cancel(current.sessionId)
    .catch(() => undefined)
  notify({ owner: current.owner, tone: 'info', message: '已取消当前语音输入。' })
}

export async function refreshVoiceResource(): Promise<RuntimeResourceStatus | null> {
  const status = await api().status()
  useVoiceInputStore.setState({ resource: status.resource })
  return status.resource
}

export async function installVoiceModel(owner: string): Promise<void> {
  const result = await api().install()
  if (!result.ok) {
    notify({ owner, tone: 'error', message: result.error.message })
    return
  }
  if (installPoll) clearInterval(installPoll)
  const startedAt = Date.now()
  let seenBusy = false
  const poll = async () => {
    const resource = await refreshVoiceResource().catch(() => null)
    const busy =
      resource && ['checking', 'downloading', 'verifying', 'installing'].includes(resource.phase)
    if (busy) {
      seenBusy = true
      return
    }
    // 安装是后台启动的：刚点完时状态可能还没变成下载中。
    if (!seenBusy && resource?.health !== 'healthy' && Date.now() - startedAt < 5_000) return
    if (installPoll) clearInterval(installPoll)
    installPoll = null
    if (resource?.health === 'healthy')
      // 安装完成后不自动开麦，避免突然打开麦克风。
      notify({ owner, tone: 'info', message: '语音模型已就绪，点击麦克风开始。' })
    else
      notify({
        owner,
        tone: 'error',
        message: resource?.failure?.message ?? '语音模型安装失败，请重试。',
        action: 'install',
      })
  }
  notify({ owner, tone: 'info', message: '正在下载本地语音识别模型…' })
  installPoll = setInterval(() => void poll(), 800)
  await poll()
}

export function openMicrophoneSettings(): void {
  void api()
    .openMicrophoneSettings()
    .catch(() => undefined)
}
