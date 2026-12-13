import {
  RUNTIME_LAG_MAX_TOP,
  RUNTIME_LAG_WINDOW_MS,
  type RendererLagScriptStat,
  type RendererLagWindowInput,
} from '@shared/runtime-lag'
import { drainRendererWork } from './renderer-work-stats'

/** Long Animation Frame 条目里本采样用到的字段（Chromium 123+）。 */
export interface LongFrameScriptLike {
  duration: number
  invoker?: string
  invokerType?: string
  sourceURL?: string
  sourceFunctionName?: string
  sourceCharPosition?: number
}

export interface LongFrameLike {
  startTime: number
  duration: number
  blockingDuration?: number
  renderStart?: number
  scripts?: readonly LongFrameScriptLike[]
}

const LONG_FRAME_THRESHOLD_MS = 50
const MAX_SCRIPT_KEYS = 200

function fileName(url: string): string {
  const clean = url.split(/[?#]/)[0] ?? ''
  return clean.slice(clean.lastIndexOf('/') + 1) || clean
}

/** 脚本归因只保留调用入口、函数名和文件内位置，可用同版本 sourcemap 反查。 */
export function longFrameScriptKey(script: LongFrameScriptLike): string {
  const invoker = [script.invokerType, script.invoker].filter(Boolean).join(':') || 'unknown'
  const fn = script.sourceFunctionName ? ` ${script.sourceFunctionName}` : ''
  const source = script.sourceURL
    ? ` @${fileName(script.sourceURL)}:${script.sourceCharPosition ?? -1}`
    : ''
  return `${invoker}${fn}${source}`.slice(0, 200)
}

/** 一个 10 秒窗口内的界面长帧累加器；纯数据结构，方便单测。 */
export class RendererLagAccumulator {
  private count = 0
  private total = 0
  private max = 0
  private blocking = 0
  private script = 0
  private render = 0
  private readonly scripts = new Map<string, RendererLagScriptStat>()

  constructor(private readonly source: RendererLagWindowInput['source']) {}

  add(frame: LongFrameLike): void {
    this.count += 1
    this.total += frame.duration
    this.max = Math.max(this.max, frame.duration)
    this.blocking += frame.blockingDuration ?? Math.max(0, frame.duration - LONG_FRAME_THRESHOLD_MS)
    if (frame.renderStart && frame.renderStart > 0) {
      this.render += Math.max(0, frame.startTime + frame.duration - frame.renderStart)
    }
    for (const script of frame.scripts ?? []) {
      this.script += script.duration
      const key = longFrameScriptKey(script)
      const stat = this.scripts.get(key)
      if (stat) {
        stat.count += 1
        stat.durationMs += script.duration
        stat.maxMs = Math.max(stat.maxMs, script.duration)
      } else if (this.scripts.size < MAX_SCRIPT_KEYS) {
        this.scripts.set(key, {
          key,
          count: 1,
          durationMs: script.duration,
          maxMs: script.duration,
        })
      }
    }
  }

  flush(
    windowStart: number,
    jsHeapMb: number | null,
    work: RendererLagWindowInput['work'] = [],
  ): RendererLagWindowInput {
    const round = (value: number): number => Math.round(value * 10) / 10
    const result: RendererLagWindowInput = {
      windowStart,
      source: this.source,
      longFrameCount: this.count,
      longFrameTotalMs: round(this.total),
      longFrameMaxMs: round(this.max),
      blockingMs: round(this.blocking),
      scriptMs: round(this.script),
      renderMs: round(this.render),
      topScripts: [...this.scripts.values()]
        .sort((a, b) => b.durationMs - a.durationMs)
        .slice(0, RUNTIME_LAG_MAX_TOP)
        .map((stat) => ({ ...stat, durationMs: round(stat.durationMs), maxMs: round(stat.maxMs) })),
      jsHeapMb,
      ...(work.length ? { work } : {}),
    }
    this.count = 0
    this.total = 0
    this.max = 0
    this.blocking = 0
    this.script = 0
    this.render = 0
    this.scripts.clear()
    return result
  }
}

function readJsHeapMb(): number | null {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize?: number } }).memory
  const used = memory?.usedJSHeapSize
  return typeof used === 'number' ? Math.round((used / 1024 / 1024) * 10) / 10 : null
}

let installed = false

/**
 * 界面长帧采样：按与主进程对齐的 10 秒窗口上报。只用 PerformanceObserver，
 * 不挂 requestAnimationFrame 循环，空闲时不增加任何渲染工作。
 */
export function installRendererLagSampler(): void {
  if (installed) return
  const report = window.cclinkStudio?.diagnostics?.reportRendererLag
  if (typeof report !== 'function' || typeof PerformanceObserver === 'undefined') return
  installed = true

  const supported = PerformanceObserver.supportedEntryTypes ?? []
  const source: RendererLagWindowInput['source'] = supported.includes('long-animation-frame')
    ? 'loaf'
    : supported.includes('longtask')
      ? 'longtask'
      : 'none'
  const accumulator = new RendererLagAccumulator(source)
  if (source !== 'none') {
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) accumulator.add(entry as unknown as LongFrameLike)
      }).observe({ type: source === 'loaf' ? 'long-animation-frame' : 'longtask' })
    } catch {
      // 观察失败时仍上报内存，长帧字段保持 0。
    }
  }

  let windowStart = Math.floor(Date.now() / RUNTIME_LAG_WINDOW_MS) * RUNTIME_LAG_WINDOW_MS
  const tick = (): void => {
    const input = accumulator.flush(windowStart, readJsHeapMb(), drainRendererWork())
    windowStart = Math.floor(Date.now() / RUNTIME_LAG_WINDOW_MS) * RUNTIME_LAG_WINDOW_MS
    void report(input).catch(() => undefined)
    schedule()
  }
  const schedule = (): void => {
    const now = Date.now()
    const next = Math.floor(now / RUNTIME_LAG_WINDOW_MS) * RUNTIME_LAG_WINDOW_MS
    // 比主进程晚一点触发，让主进程先关闭同一窗口；晚到的数据主进程会补进已关闭的窗口。
    setTimeout(tick, next + RUNTIME_LAG_WINDOW_MS - now + 50)
  }
  schedule()
}
