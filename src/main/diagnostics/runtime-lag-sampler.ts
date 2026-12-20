import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { rename, writeFile } from 'node:fs/promises'
import { Session } from 'node:inspector'
import { cpus, loadavg } from 'node:os'
import { basename, join } from 'node:path'
import { monitorEventLoopDelay, performance, type IntervalHistogram } from 'node:perf_hooks'
import type { BrowserWindow } from 'electron'
import {
  RUNTIME_LAG_MAX_TOP,
  RUNTIME_LAG_MAX_WINDOWS,
  RUNTIME_LAG_WINDOW_MS,
  type LagProcess,
  type LagTab,
  type RuntimeLagWindow,
  type RendererLagScriptStat,
  type RendererWorkStat,
  type RendererLagWindowInput,
  type RuntimeLagChannelStat,
  type RuntimeLagCpu,
  type RuntimeLagProfileFrame,
  type RuntimeLagReport,
  type RuntimeLagRun,
  type RuntimeLagSendStat,
} from '../../shared/runtime-lag'

const CURRENT_FILE = 'runtime-lag.json'
const PREVIOUS_FILE = 'runtime-lag.previous.json'
const AGENT_STREAM_CHANNEL = 'agent:stream'
const MAX_TOTAL_KEYS = 300
const MAX_SLOW_CALLS = 40
/** 同步执行超过该值说明它把主进程整个堵住了。 */
const SLOW_SYNC_MS = 50
/** 总耗时超过该值的调用，界面那一侧会等得很明显。 */
const SLOW_TOTAL_MS = 2_000
/**
 * 只在持续卡顿时抓 CPU 采样：采样发生在窗口结束之后，单次尖峰早已过去，抓到的只会是空闲；
 * 持续卡顿时 p99 才会升高，下一个窗口大概率还在卡。
 */
const PROFILE_TRIGGER_P99_MS = 100
const PROFILE_DURATION_MS = 8_000
const PROFILE_COOLDOWN_MS = 120_000
const MAX_PROFILES = 6
const PROFILE_TOP = 15

export interface AppProcessMetric {
  creationTime?: number
  pid: number
  type: string
  cpu: { percentCPUUsage: number }
}

interface SamplerOptions {
  userDataPath: string
  appVersion: string
  pid?: number
  now?: () => number
  getAppMetrics?: () => AppProcessMetric[]
  /** Electron 的 percentCPUUsage 已除以逻辑核数；乘回去得到单核百分比。 */
  cpuCount?: number
  /** 测试里关闭真实计时器、事件循环直方图和 CPU 采样。 */
  live?: boolean
}

type MutableChannelStat = RuntimeLagChannelStat

function emptyRun(appVersion: string, pid: number, startedAt: string): RuntimeLagRun {
  return {
    startedAt,
    appVersion,
    pid,
    windows: [],
    droppedWindows: 0,
    slowCalls: [],
    profiles: [],
    totals: { invokes: [], sends: [], scripts: [] },
  }
}

function readRun(filePath: string): RuntimeLagRun | null {
  try {
    const value = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<RuntimeLagRun>
    if (typeof value.startedAt !== 'string' || !Array.isArray(value.windows)) return null
    return value as RuntimeLagRun
  } catch {
    return null
  }
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

function bumpChannel(
  map: Map<string, MutableChannelStat>,
  channel: string,
  syncMs: number,
  totalMs: number,
): void {
  let stat = map.get(channel)
  if (!stat) {
    if (map.size >= MAX_TOTAL_KEYS) return
    stat = { channel, count: 0, syncMs: 0, maxSyncMs: 0, totalMs: 0, maxTotalMs: 0 }
    map.set(channel, stat)
  }
  stat.count += 1
  stat.syncMs += syncMs
  stat.maxSyncMs = Math.max(stat.maxSyncMs, syncMs)
  stat.totalMs += totalMs
  stat.maxTotalMs = Math.max(stat.maxTotalMs, totalMs)
}

function roundChannel(stat: RuntimeLagChannelStat): RuntimeLagChannelStat {
  return {
    ...stat,
    syncMs: round(stat.syncMs),
    maxSyncMs: round(stat.maxSyncMs),
    totalMs: round(stat.totalMs),
    maxTotalMs: round(stat.maxTotalMs),
  }
}

/**
 * 主进程运行期卡顿采样：唯一 owner 是主进程诊断模块，renderer 只上报自己的长帧统计。
 * 每个窗口结束时异步落盘，强制退出后下次启动仍能看到上一次运行的卡顿窗口。
 */
export class RuntimeLagSampler {
  private readonly currentPath: string
  private readonly now: () => number
  private readonly getAppMetrics: (() => AppProcessMetric[]) | null
  private readonly live: boolean
  private readonly cpuCount: number
  private metricsPrimed = false
  private readonly run: RuntimeLagRun
  private readonly previous: RuntimeLagRun | null
  private readonly windowInvokes = new Map<string, MutableChannelStat>()
  private readonly windowSends = new Map<string, number>()
  private readonly totalInvokes = new Map<string, MutableChannelStat>()
  private readonly totalSends = new Map<string, number>()
  private readonly totalScripts = new Map<string, RendererLagScriptStat>()
  private readonly totalWork = new Map<string, RendererWorkStat>()
  private readonly pendingRenderer = new Map<number, RendererLagWindowInput>()
  private histogram: IntervalHistogram | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private windowStart: number
  private cpuMark = process.cpuUsage()
  private rendererPid: () => number | null = () => null
  private profiling = false
  private lastProfileAt = 0
  private writing: Promise<void> | null = null
  private dirty = false

  constructor(options: SamplerOptions) {
    this.currentPath = join(options.userDataPath, CURRENT_FILE)
    this.now = options.now ?? Date.now
    this.getAppMetrics = options.getAppMetrics ?? null
    this.live = options.live ?? true
    this.cpuCount = Math.max(1, options.cpuCount ?? cpus().length)
    try {
      mkdirSync(options.userDataPath, { recursive: true })
    } catch {
      // 落盘失败只影响跨重启证据，内存中的采样照常可读。
    }
    this.previous = this.archivePrevious(join(options.userDataPath, PREVIOUS_FILE))
    this.run = emptyRun(
      options.appVersion,
      options.pid ?? process.pid,
      new Date(this.now()).toISOString(),
    )
    this.windowStart = this.alignedStart(this.now())
  }

  start(): void {
    if (!this.live || this.histogram) return
    try {
      this.histogram = monitorEventLoopDelay({ resolution: 10 })
      this.histogram.enable()
    } catch (error) {
      console.warn('[RuntimeLag] 事件循环延迟采样未启动:', error)
    }
    this.scheduleTick()
  }

  private tabSource: () => { pid: number; tab: LagTab }[] = () => []
  private lastOwners = new Map<number, string>()
  private readTabs() {
    try {
      return this.tabSource()
    } catch {
      return undefined
    }
  }
  /** 主窗口的推送全部计数。每个采样窗口重新读取 renderer PID 以处理进程重启。 */
  attachMainWindow(
    window: BrowserWindow,
    tabs: () => { pid: number; tab: LagTab }[] = () => [],
  ): void {
    this.tabSource = tabs
    const contents = window.webContents
    this.rendererPid = () => {
      try {
        return window.isDestroyed() ? null : contents.getOSProcessId()
      } catch {
        return null
      }
    }
    const originalSend = contents.send.bind(contents)
    contents.send = (channel: string, ...args: unknown[]) => {
      this.recordSend(channel)
      originalSend(channel, ...args)
    }
  }

  recordCall(kind: 'invoke' | 'listener', channel: string, syncMs: number, totalMs: number): void {
    bumpChannel(this.windowInvokes, channel, syncMs, totalMs)
    bumpChannel(this.totalInvokes, channel, syncMs, totalMs)
    if (syncMs >= SLOW_SYNC_MS || totalMs >= SLOW_TOTAL_MS) {
      this.run.slowCalls.push({
        at: new Date(this.now()).toISOString(),
        kind,
        channel,
        syncMs: round(syncMs),
        totalMs: round(totalMs),
      })
      if (this.run.slowCalls.length > MAX_SLOW_CALLS) this.run.slowCalls.shift()
    }
  }

  recordSend(channel: string): void {
    this.windowSends.set(channel, (this.windowSends.get(channel) ?? 0) + 1)
    if (this.totalSends.has(channel) || this.totalSends.size < MAX_TOTAL_KEYS) {
      this.totalSends.set(channel, (this.totalSends.get(channel) ?? 0) + 1)
    }
  }

  recordRendererWindow(input: RendererLagWindowInput): void {
    for (const script of input.topScripts) {
      const total = this.totalScripts.get(script.key)
      if (total) {
        total.count += script.count
        total.durationMs = round(total.durationMs + script.durationMs)
        total.maxMs = Math.max(total.maxMs, script.maxMs)
      } else if (this.totalScripts.size < MAX_TOTAL_KEYS) {
        this.totalScripts.set(script.key, { ...script })
      }
    }
    for (const stat of input.work ?? []) {
      const total = this.totalWork.get(stat.key)
      if (total) {
        total.count += stat.count
        total.totalMs = round(total.totalMs + stat.totalMs)
        total.maxMs = Math.max(total.maxMs, stat.maxMs)
        total.units = round(total.units + stat.units)
        total.maxUnits = Math.max(total.maxUnits, stat.maxUnits)
      } else if (this.totalWork.size < MAX_TOTAL_KEYS) {
        this.totalWork.set(stat.key, { ...stat })
      }
    }
    const closed = this.run.windows.find((window) => window.start === input.windowStart)
    if (closed) {
      closed.renderer = input
      this.persist()
      return
    }
    this.pendingRenderer.set(input.windowStart, input)
    for (const start of this.pendingRenderer.keys()) {
      if (this.pendingRenderer.size <= 6) break
      this.pendingRenderer.delete(start)
    }
  }

  /** 结束当前窗口；计时器调用，测试也直接调用。 */
  closeWindow(): void {
    const now = this.now()
    const durationMs = Math.max(1, now - this.windowStart)
    const histogram = this.histogram
    const loopDelay =
      histogram && histogram.count > 0
        ? {
            p50: round(histogram.percentile(50) / 1e6),
            p99: round(histogram.percentile(99) / 1e6),
            max: round(histogram.max / 1e6),
          }
        : { p50: 0, p99: 0, max: 0 }
    histogram?.reset()

    const invokes = [...this.windowInvokes.values()]
    const sends = [...this.windowSends.entries()]
      .map(([channel, count]): RuntimeLagSendStat => ({ channel, count }))
      .sort((a, b) => b.count - a.count)
    const start = this.windowStart
    this.run.windows.push({
      start,
      durationMs,
      loopDelay,
      ...this.sampleCpu(durationMs),
      mainHeapMb: round(process.memoryUsage().heapUsed / 1024 / 1024),
      loadAvg1m: round(loadavg()[0] ?? 0),
      invokeCount: invokes.reduce((sum, stat) => sum + stat.count, 0),
      invokeSyncMs: round(invokes.reduce((sum, stat) => sum + stat.syncMs, 0)),
      invokes: invokes
        .sort((a, b) => b.syncMs - a.syncMs || b.count - a.count)
        .slice(0, RUNTIME_LAG_MAX_TOP)
        .map(roundChannel),
      sendCount: sends.reduce((sum, stat) => sum + stat.count, 0),
      sends: sends.slice(0, RUNTIME_LAG_MAX_TOP),
      agentStreamEvents: this.windowSends.get(AGENT_STREAM_CHANNEL) ?? 0,
      renderer: this.pendingRenderer.get(start) ?? null,
    })
    this.pendingRenderer.delete(start)
    const overflow = this.run.windows.length - RUNTIME_LAG_MAX_WINDOWS
    if (overflow > 0) {
      this.run.windows.splice(0, overflow)
      this.run.droppedWindows += overflow
    }
    this.windowInvokes.clear()
    this.windowSends.clear()
    this.windowStart = this.alignedStart(now)

    if (this.live && loopDelay.p99 >= PROFILE_TRIGGER_P99_MS) {
      void this.captureProfile(`主循环 p99=${loopDelay.p99}ms 最大=${loopDelay.max}ms`)
    }
    this.persist()
  }

  recordMemoryCheck(check: import('../../shared/workspace-memory').MemoryCheck) {
    const checks = (this.run.memoryChecks ??= [])
    checks.push({ ...check })
    if (checks.length > 30) checks.shift()
  }

  report(): RuntimeLagReport {
    return {
      current: this.snapshot(),
      previous: this.previous,
      liveTabs: this.readTabs()
        ?.map((item) => item.tab)
        .slice(0, 512),
    }
  }

  dispose(): void {
    this.tabSource = () => []
    this.lastOwners.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.histogram?.disable()
    this.histogram = null
  }

  private snapshot(): RuntimeLagRun {
    return {
      ...this.run,
      windows: [...this.run.windows],
      slowCalls: [...this.run.slowCalls],
      profiles: [...this.run.profiles],
      totals: {
        invokes: [...this.totalInvokes.values()].map(roundChannel),
        sends: [...this.totalSends.entries()].map(([channel, count]) => ({ channel, count })),
        scripts: [...this.totalScripts.values()],
        work: [...this.totalWork.values()],
      },
    }
  }

  private alignedStart(now: number): number {
    return Math.floor(now / RUNTIME_LAG_WINDOW_MS) * RUNTIME_LAG_WINDOW_MS
  }

  private scheduleTick(): void {
    const now = this.now()
    const delay = this.alignedStart(now) + RUNTIME_LAG_WINDOW_MS - now + 5
    this.timer = setTimeout(() => {
      try {
        this.closeWindow()
      } catch (error) {
        console.warn('[RuntimeLag] 窗口采样失败:', error)
      }
      this.scheduleTick()
    }, delay)
    this.timer.unref?.()
  }

  private sampleCpu(
    durationMs: number,
  ): Pick<RuntimeLagWindow, 'cpu' | 'processes' | 'remainingCpu'> {
    const usage = process.cpuUsage(this.cpuMark)
    this.cpuMark = process.cpuUsage()
    // 主进程用自身计数（含 worker 与 libuv 线程），不依赖 Electron 的跨进程采样。
    const main = round(((usage.user + usage.system) / 1000 / durationMs) * 100)
    const unavailable = { cpu: { main, renderer: null, gpu: null, other: null } }
    if (!this.getAppMetrics) return unavailable
    try {
      const metrics = this.getAppMetrics()
      // getAppMetrics 返回的是"距上次调用"的占用；第一次调用只建立基线。
      const owners = new Map<number, LagTab[]>()
      for (const { pid, tab } of this.readTabs() ?? []) {
        const group = owners.get(pid) ?? []
        group.push(tab)
        owners.set(pid, group)
      }
      const previous = this.lastOwners
      this.lastOwners = new Map(
        metrics.map((m) => [
          m.pid,
          JSON.stringify([m.creationTime, owners.get(m.pid)?.map((t) => [t.view, t.navigation])]),
        ]),
      )
      if (!metrics.length || !this.metricsPrimed) {
        this.metricsPrimed = metrics.length > 0
        return unavailable
      }
      const processes: LagProcess[] = []
      const seen = new Set<number>()
      const rendererPid = this.rendererPid()
      const cpu: RuntimeLagCpu = { main, renderer: null, gpu: null, other: 0 }
      for (const metric of metrics) {
        if (seen.has(metric.pid)) continue
        seen.add(metric.pid)
        const value = round(metric.cpu.percentCPUUsage * this.cpuCount)
        if (metric.type === 'Browser') continue
        if (metric.pid === rendererPid) cpu.renderer = round(value)
        else if (metric.type === 'GPU') cpu.gpu = round(value)
        else {
          cpu.other = round((cpu.other ?? 0) + value)
          if (value <= 0) continue
          const tabs = owners.get(metric.pid) ?? []
          const kind =
            metric.type === 'Tab' || metric.type === 'Renderer'
              ? 'Renderer'
              : metric.type === 'Utility'
                ? 'Utility'
                : 'Other'
          processes.push({
            pid: metric.pid,
            kind,
            cpu: value,
            tabs: tabs.slice(0, 8),
            omitted: Math.max(0, tabs.length - 8),
            changed:
              previous.has(metric.pid) &&
              previous.get(metric.pid) !== this.lastOwners.get(metric.pid),
          })
        }
      }
      processes.sort((a, b) => b.cpu - a.cpu)
      const top = processes.slice(0, RUNTIME_LAG_MAX_TOP)
      return {
        cpu,
        processes: top,
        remainingCpu: round(processes.slice(top.length).reduce((n, p) => n + p.cpu, 0)),
      }
    } catch {
      this.metricsPrimed = false
      return unavailable
    }
  }

  /** 主进程卡顿时抓一段 CPU 采样，回答"主进程那几百毫秒在干什么"。 */
  private async captureProfile(trigger: string): Promise<void> {
    const now = this.now()
    if (
      this.profiling ||
      this.run.profiles.length >= MAX_PROFILES ||
      now - this.lastProfileAt < PROFILE_COOLDOWN_MS
    ) {
      return
    }
    this.profiling = true
    this.lastProfileAt = now
    const session = new Session()
    const post = <T>(method: string, params?: object): Promise<T> =>
      new Promise((resolve, reject) => {
        session.post(method, params ?? {}, (error, result) =>
          error ? reject(error) : resolve(result as T),
        )
      })
    try {
      session.connect()
      await post('Profiler.enable')
      await post('Profiler.setSamplingInterval', { interval: 1000 })
      const started = performance.now()
      await post('Profiler.start')
      await new Promise((resolve) => setTimeout(resolve, PROFILE_DURATION_MS).unref?.())
      const { profile } = await post<{ profile: CpuProfile }>('Profiler.stop')
      this.run.profiles.push({
        at: new Date(now).toISOString(),
        trigger,
        durationMs: round(performance.now() - started),
        ...summarizeCpuProfile(profile),
      })
      this.persist()
    } catch (error) {
      console.warn('[RuntimeLag] 主进程 CPU 采样失败:', error)
    } finally {
      try {
        session.disconnect()
      } catch {
        // 会话已断开。
      }
      this.profiling = false
    }
  }

  private archivePrevious(previousPath: string): RuntimeLagRun | null {
    const last = readRun(this.currentPath)
    if (last && last.windows.length > 0) {
      try {
        writeFileSync(previousPath, JSON.stringify(last))
      } catch (error) {
        console.warn('[RuntimeLag] 上次运行采样归档失败:', error)
      }
      return last
    }
    return readRun(previousPath)
  }

  /** 等待正在进行的落盘结束（测试与退出前使用）。 */
  async whenPersisted(): Promise<void> {
    while (this.writing) await this.writing
  }

  private persist(): void {
    if (this.writing) {
      this.dirty = true
      return
    }
    const tmp = `${this.currentPath}.tmp`
    this.writing = writeFile(tmp, JSON.stringify(this.snapshot()))
      .then(() => rename(tmp, this.currentPath))
      .catch((error: unknown) => console.warn('[RuntimeLag] 采样落盘失败:', error))
      .finally(() => {
        this.writing = null
        if (this.dirty) {
          this.dirty = false
          this.persist()
        }
      })
  }
}

interface CpuProfileNode {
  id: number
  callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number }
  hitCount?: number
  children?: number[]
}

export interface CpuProfile {
  nodes: CpuProfileNode[]
  startTime: number
  endTime: number
}

function frameName(node: CpuProfileNode): string {
  const frame = node.callFrame
  const location = frame.url
    ? ` ${basename(frame.url)}:${frame.lineNumber + 1}:${frame.columnNumber + 1}`
    : ''
  return `${frame.functionName || '(anonymous)'}${location}`
}

/**
 * 按"自身函数 ← 调用者 ← 再上一层"聚合自身耗时：只看自身函数常常落在 JSON.stringify、
 * 定时器调度这类公共入口上，带两层调用者才能看出是哪段业务代码。idle 单独给百分比。
 */
export function summarizeCpuProfile(profile: CpuProfile): {
  idlePercent: number
  top: RuntimeLagProfileFrame[]
} {
  const totalHits = profile.nodes.reduce((sum, node) => sum + (node.hitCount ?? 0), 0)
  const durationMs = Math.max(0, (profile.endTime - profile.startTime) / 1000)
  if (totalHits === 0) return { idlePercent: 100, top: [] }
  const msPerHit = durationMs / totalHits
  const byId = new Map(profile.nodes.map((node) => [node.id, node]))
  const parentOf = new Map<number, CpuProfileNode>()
  for (const node of profile.nodes) {
    for (const child of node.children ?? []) parentOf.set(child, node)
  }
  let idleHits = 0
  const byStack = new Map<string, number>()
  for (const node of profile.nodes) {
    const hits = node.hitCount ?? 0
    if (hits === 0) continue
    if (node.callFrame.functionName === '(idle)') {
      idleHits += hits
      continue
    }
    const names = [frameName(node)]
    let parent = parentOf.get(node.id)
    while (parent && names.length < 3 && parent.callFrame.functionName !== '(root)') {
      names.push(frameName(byId.get(parent.id) ?? parent))
      parent = parentOf.get(parent.id)
    }
    const key = names.join(' ← ')
    byStack.set(key, (byStack.get(key) ?? 0) + hits)
  }
  const top = [...byStack.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, PROFILE_TOP)
    .map(([name, hits]) => ({
      name,
      selfMs: round(hits * msPerHit),
      percent: round((hits / totalHits) * 100),
    }))
  return { idlePercent: round((idleHits / totalHits) * 100), top }
}

let activeSampler: RuntimeLagSampler | null = null

export function initRuntimeLagSampler(options: SamplerOptions): RuntimeLagSampler {
  activeSampler ??= new RuntimeLagSampler(options)
  activeSampler.start()
  return activeSampler
}

export function getRuntimeLagSampler(): RuntimeLagSampler | null {
  return activeSampler
}

export function disposeRuntimeLagSampler(): void {
  activeSampler?.dispose()
  activeSampler = null
}
