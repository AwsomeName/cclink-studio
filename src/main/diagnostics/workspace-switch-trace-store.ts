import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  WORKSPACE_SWITCH_TRACE_MAX_ENTRIES,
  WORKSPACE_SWITCH_TRACE_MAX_PREVIOUS_RUNS,
  type MainEventLoopStallRecord,
  type WorkspaceSwitchTraceEntry,
  type WorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceReport,
  type WorkspaceSwitchTraceRun,
  type WorkspaceSwitchTraceSource,
} from '../../shared/workspace-switch-trace'

const TRACE_FILE = 'workspace-switch-trace.json'
const PREVIOUS_RUNS_FILE = 'workspace-switch-trace.previous.json'
const STALL_FILE = 'main-event-loop-stall.json'
const MAX_MAIN_DETAIL_LENGTH = 4_000
const HEARTBEAT_INTERVAL_MS = 500
const STALL_THRESHOLD_MS = 3_000

/**
 * 主线程被阻塞时它自己无法写任何东西，所以由独立 worker 观察共享心跳并落盘。
 * worker 只读心跳、只写一个小 JSON 文件，不访问其他状态。
 */
const WATCHDOG_SOURCE = `
const { workerData } = require('node:worker_threads')
const { writeFileSync, renameSync } = require('node:fs')
const beat = new BigInt64Array(workerData.buffer)
let episode = null
function write(record) {
  try {
    const tmp = workerData.filePath + '.tmp'
    writeFileSync(tmp, JSON.stringify(record))
    renameSync(tmp, workerData.filePath)
  } catch {}
}
setInterval(() => {
  const last = Number(Atomics.load(beat, 0))
  const now = Date.now()
  const stalledMs = now - last
  if (stalledMs >= workerData.thresholdMs) {
    episode = { pid: workerData.pid, lastBeatAt: new Date(last).toISOString(),
      observedAt: new Date(now).toISOString(), stalledMs, recovered: false }
    write(episode)
  } else if (episode) {
    write({ ...episode, recovered: true })
    episode = null
  }
}, 1000)
`

interface TraceStoreOptions {
  userDataPath: string
  appVersion: string
  pid?: number
  now?: () => Date
}

function readJson(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8')) as unknown
  } catch {
    return null
  }
}

function isRun(value: unknown): value is WorkspaceSwitchTraceRun {
  if (!value || typeof value !== 'object') return false
  const run = value as Partial<WorkspaceSwitchTraceRun>
  return typeof run.startedAt === 'string' && Array.isArray(run.entries)
}

function isStall(value: unknown): value is MainEventLoopStallRecord {
  if (!value || typeof value !== 'object') return false
  const stall = value as Partial<MainEventLoopStallRecord>
  return typeof stall.lastBeatAt === 'string' && typeof stall.stalledMs === 'number'
}

export class WorkspaceSwitchTraceStore {
  private readonly traceFilePath: string
  private readonly stallFilePath: string
  private readonly now: () => Date
  private readonly pid: number
  private readonly previousRuns: WorkspaceSwitchTraceRun[]
  private readonly current: WorkspaceSwitchTraceRun
  private watchdog: Worker | null = null
  private heartbeat: ReturnType<typeof setInterval> | null = null

  constructor(options: TraceStoreOptions) {
    this.traceFilePath = join(options.userDataPath, TRACE_FILE)
    this.stallFilePath = join(options.userDataPath, STALL_FILE)
    this.now = options.now ?? (() => new Date())
    this.pid = options.pid ?? process.pid
    this.previousRuns = this.archivePreviousRun(join(options.userDataPath, PREVIOUS_RUNS_FILE))
    this.current = {
      startedAt: this.now().toISOString(),
      appVersion: options.appVersion,
      pid: this.pid,
      entries: [],
      droppedCount: 0,
    }
    this.persist()
  }

  record(source: WorkspaceSwitchTraceSource, input: WorkspaceSwitchTraceInput): void {
    const entry: WorkspaceSwitchTraceEntry = {
      at: this.now().toISOString(),
      source,
      switchId: input.switchId,
      stage: input.stage,
      phase: input.phase,
      ...(input.elapsedMs === undefined ? {} : { elapsedMs: input.elapsedMs }),
      ...(input.detail === undefined
        ? {}
        : { detail: input.detail.slice(0, MAX_MAIN_DETAIL_LENGTH) }),
    }
    this.current.entries.push(entry)
    const overflow = this.current.entries.length - WORKSPACE_SWITCH_TRACE_MAX_ENTRIES
    if (overflow > 0) {
      this.current.entries.splice(0, overflow)
      this.current.droppedCount += overflow
    }
    this.persist()
  }

  report(): WorkspaceSwitchTraceReport {
    const stall = readJson(this.stallFilePath)
    return {
      current: {
        ...this.current,
        entries: [...this.current.entries],
        mainStall: isStall(stall) && stall.pid === this.pid ? stall : null,
      },
      previousRuns: this.previousRuns,
    }
  }

  /** 上次运行的轨迹连同它的主进程停顿记录归档，保留最近几次，避免连续重启冲掉证据。 */
  private archivePreviousRun(previousRunsPath: string): WorkspaceSwitchTraceRun[] {
    const stored = readJson(previousRunsPath)
    const runs = Array.isArray(stored) ? stored.filter(isRun) : []
    const last = readJson(this.traceFilePath)
    const stall = readJson(this.stallFilePath)
    rmSync(this.stallFilePath, { force: true })
    const lastStall = isRun(last) && isStall(stall) && stall.pid === last.pid ? stall : null
    // 没有任何记录、也没有停顿的运行不归档，避免几次空启动把卡死证据挤掉。
    if (!isRun(last) || (last.entries.length === 0 && !lastStall)) {
      return runs.slice(0, WORKSPACE_SWITCH_TRACE_MAX_PREVIOUS_RUNS)
    }
    const archived = [{ ...last, mainStall: lastStall }, ...runs].slice(
      0,
      WORKSPACE_SWITCH_TRACE_MAX_PREVIOUS_RUNS,
    )
    try {
      writeFileSync(previousRunsPath, JSON.stringify(archived))
    } catch (error) {
      console.warn('[SwitchTrace] 上次运行轨迹归档失败:', error)
    }
    return archived
  }

  /** 启动主线程停顿观察；worker 失败只降级为没有停顿记录。 */
  startMainEventLoopWatchdog(): void {
    if (this.watchdog) return
    try {
      const buffer = new SharedArrayBuffer(BigInt64Array.BYTES_PER_ELEMENT)
      const beat = new BigInt64Array(buffer)
      Atomics.store(beat, 0, BigInt(Date.now()))
      const worker = new Worker(WATCHDOG_SOURCE, {
        eval: true,
        workerData: {
          buffer,
          filePath: this.stallFilePath,
          pid: this.pid,
          thresholdMs: STALL_THRESHOLD_MS,
        },
      })
      this.watchdog = worker
      const release = () => {
        if (this.watchdog !== worker) return
        if (this.heartbeat) clearInterval(this.heartbeat)
        this.heartbeat = null
        this.watchdog = null
      }
      worker.on('exit', release)
      worker.on('error', (error) => {
        release()
        console.warn('[SwitchTrace] 主进程停顿观察线程异常:', error)
      })
      worker.unref()
      this.heartbeat = setInterval(() => {
        Atomics.store(beat, 0, BigInt(Date.now()))
      }, HEARTBEAT_INTERVAL_MS)
      this.heartbeat.unref?.()
    } catch (error) {
      void this.dispose()
      console.warn('[SwitchTrace] 主进程停顿观察未启动:', error)
    }
  }

  async dispose(): Promise<void> {
    if (this.heartbeat) clearInterval(this.heartbeat)
    this.heartbeat = null
    const watchdog = this.watchdog
    this.watchdog = null
    await watchdog?.terminate().catch(() => undefined)
  }

  private persist(): void {
    try {
      mkdirSync(dirname(this.traceFilePath), { recursive: true })
      const tmp = `${this.traceFilePath}.tmp`
      // 同步写：renderer 随后可能整体卡死、用户强制退出，异步写会丢最后一步。
      writeFileSync(tmp, JSON.stringify(this.current))
      renameSync(tmp, this.traceFilePath)
    } catch (error) {
      console.warn('[SwitchTrace] 切换轨迹写入失败:', error)
    }
  }
}

let activeStore: WorkspaceSwitchTraceStore | null = null

/** 主进程启动早期调用一次；之后窗口事件和 IPC 共用同一份轨迹。 */
export function initWorkspaceSwitchTrace(options: TraceStoreOptions): WorkspaceSwitchTraceStore {
  activeStore ??= new WorkspaceSwitchTraceStore(options)
  activeStore.startMainEventLoopWatchdog()
  return activeStore
}

export function getWorkspaceSwitchTrace(): WorkspaceSwitchTraceStore | null {
  return activeStore
}
