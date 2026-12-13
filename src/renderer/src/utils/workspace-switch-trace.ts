import type {
  WorkspaceSwitchTraceEntry,
  WorkspaceSwitchTraceInput,
} from '@shared/workspace-switch-trace'

/**
 * 项目切换的分步轨迹与等待上限。
 *
 * 每个步骤开始前先把 begin 发给主进程落盘：如果随后界面整体卡死只能强制退出，
 * 下次启动的框架诊断日志能看到哪一步只有开始没有结束。等待主进程的步骤带上限，
 * 超时就放弃这次切换并提示，不再无限等待。
 */

export const WORKSPACE_SWITCH_STEP_TIMEOUT_MS = 20_000
const SLOW_STEP_LOG_MS = 500
const STALL_CHECK_INTERVAL_MS = 1_000
const STALL_REPORT_MS = 3_000

export class WorkspaceSwitchStepTimeoutError extends Error {
  constructor(
    readonly stage: string,
    readonly timeoutMs: number,
  ) {
    super(
      `切换项目在「${stage}」步骤超过 ${Math.round(timeoutMs / 1000)} 秒没有完成，已取消这次切换`,
    )
    this.name = 'WorkspaceSwitchStepTimeoutError'
  }
}

let switchSequence = 0
let activeSwitchId: string | null = null
let activeStage: string | null = null

function send(input: WorkspaceSwitchTraceInput): void {
  try {
    const record = window.cclinkStudio?.diagnostics?.recordSwitchTrace
    if (record) void record(input).catch(() => undefined)
  } catch {
    // 诊断上报失败不能影响切换本身。
  }
}

function emit(
  phase: WorkspaceSwitchTraceEntry['phase'],
  stage: string,
  extra: { elapsedMs?: number; detail?: string } = {},
  switchId: string | null = activeSwitchId,
): void {
  send({ switchId, stage, phase, ...extra })
}

/** 开始一次切换的轨迹；返回值交给 endWorkspaceSwitchTrace。 */
export function beginWorkspaceSwitchTrace(kind: string, target: string | null): string {
  switchSequence += 1
  activeSwitchId = `${Date.now().toString(36)}-${switchSequence}`
  activeStage = null
  emit('event', `开始${kind}`, target ? { detail: target } : {})
  console.log('[WorkspaceSwitch] 开始', { kind, target, switchId: activeSwitchId })
  return activeSwitchId
}

export function endWorkspaceSwitchTrace(
  switchId: string,
  outcome: 'succeeded' | 'failed' | 'cancelled',
  detail?: string,
): void {
  if (activeSwitchId !== switchId) return
  emit('event', `结束：${outcome}`, detail ? { detail } : {})
  console.log('[WorkspaceSwitch] 结束', { switchId, outcome, detail })
  activeSwitchId = null
  activeStage = null
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function finish(stage: string, startedAt: number, switchId: string): void {
  const elapsedMs = Math.round(performance.now() - startedAt)
  emit('end', stage, { elapsedMs }, switchId)
  if (elapsedMs >= SLOW_STEP_LOG_MS) {
    console.warn('[WorkspaceSwitch] 步骤较慢', { stage, elapsedMs, switchId })
  }
}

/**
 * 执行一个异步切换步骤。timeoutMs 为 null 时只记录不设上限（用于本身已有兜底的步骤）。
 * 超时后底层请求仍可能稍后完成，调用方负责放弃这次切换。
 */
export async function traceSwitchStep<T>(
  stage: string,
  run: () => Promise<T>,
  options: { timeoutMs?: number | null } = {},
): Promise<T> {
  const switchId = activeSwitchId
  if (!switchId) return run()
  const timeoutMs =
    options.timeoutMs === undefined ? WORKSPACE_SWITCH_STEP_TIMEOUT_MS : options.timeoutMs
  const startedAt = performance.now()
  activeStage = stage
  emit('begin', stage, {}, switchId)
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    const operation = run()
    const result =
      timeoutMs === null
        ? await operation
        : await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
              timer = setTimeout(
                () => reject(new WorkspaceSwitchStepTimeoutError(stage, timeoutMs)),
                timeoutMs,
              )
            }),
          ])
    finish(stage, startedAt, switchId)
    return result
  } catch (error) {
    const elapsedMs = Math.round(performance.now() - startedAt)
    if (error instanceof WorkspaceSwitchStepTimeoutError) {
      emit('timeout', stage, { elapsedMs }, switchId)
      console.error('[WorkspaceSwitch] 步骤超时', { stage, elapsedMs, switchId })
    } else {
      emit('fail', stage, { elapsedMs, detail: describe(error) }, switchId)
    }
    throw error
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** 同步步骤：卡死发生在这里时只会留下 begin。 */
export function traceSwitchSyncStep<T>(stage: string, run: () => T): T {
  const switchId = activeSwitchId
  if (!switchId) return run()
  const startedAt = performance.now()
  activeStage = stage
  emit('begin', stage, {}, switchId)
  try {
    const result = run()
    finish(stage, startedAt, switchId)
    return result
  } catch (error) {
    emit(
      'fail',
      stage,
      { elapsedMs: Math.round(performance.now() - startedAt), detail: describe(error) },
      switchId,
    )
    throw error
  }
}

/**
 * 记录 React 把切换结果画出来的时刻；界面渲染卡死时轨迹停在这一步。
 * 不阻塞切换本身：窗口在后台时 requestAnimationFrame 不会触发。
 */
export function traceSwitchPaint(): void {
  if (!activeSwitchId || typeof requestAnimationFrame !== 'function') return
  void traceSwitchStep(
    '等待界面首帧',
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => setTimeout(resolve, 0))
      }),
    { timeoutMs: null },
  )
}

let stallDetectorInstalled = false

/**
 * 界面主线程卡顿检测：定时器迟到超过阈值说明主线程被占住。卡顿结束后才能上报，
 * 永久卡死由主进程 unresponsive 事件兜底。
 */
export function installRendererStallDetector(): void {
  if (stallDetectorInstalled) return
  stallDetectorInstalled = true
  let last = performance.now()
  // A hidden page's timers are throttled to about one a minute, so lateness there measures
  // Chromium's throttling, not a busy main thread: restart the clock whenever visibility changes.
  document.addEventListener('visibilitychange', () => {
    last = performance.now()
  })
  setInterval(() => {
    const now = performance.now()
    const lateMs = Math.round(now - last - STALL_CHECK_INTERVAL_MS)
    last = now
    if (document.visibilityState === 'hidden' || lateMs < STALL_REPORT_MS) return
    const detail = activeStage ? `卡顿时所在步骤：${activeStage}` : '当前没有进行中的项目切换'
    send({
      switchId: activeSwitchId,
      stage: '界面主线程卡顿',
      phase: 'event',
      elapsedMs: lateMs,
      detail,
    })
    console.warn('[WorkspaceSwitch] 界面主线程卡顿', { lateMs, stage: activeStage })
  }, STALL_CHECK_INTERVAL_MS)
}
