import { RUNTIME_LAG_MAX_WORK, type RendererWorkStat } from '@shared/runtime-lag'

/** 每个窗口最多保留的 key 数；key 来自固定词表加少量 section 名，正常远低于该值。 */
const MAX_KEYS = 64

const stats = new Map<string, RendererWorkStat>()

/**
 * 记录界面一次自身工作的耗时。只记 key、耗时和数量，不记内容。
 * 由卡顿采样每 10 秒取走一次（drainRendererWork）。
 */
export function recordRendererWork(key: string, durationMs: number, units = 0): void {
  if (!Number.isFinite(durationMs) || durationMs < 0) return
  const safeUnits = Number.isFinite(units) && units > 0 ? units : 0
  const stat = stats.get(key)
  if (stat) {
    stat.count += 1
    stat.totalMs += durationMs
    stat.maxMs = Math.max(stat.maxMs, durationMs)
    stat.units += safeUnits
    stat.maxUnits = Math.max(stat.maxUnits, safeUnits)
    return
  }
  if (stats.size >= MAX_KEYS) return
  stats.set(key, {
    key,
    count: 1,
    totalMs: durationMs,
    maxMs: durationMs,
    units: safeUnits,
    maxUnits: safeUnits,
  })
}

/** 取走本窗口的统计并清零，按总耗时排序。 */
export function drainRendererWork(): RendererWorkStat[] {
  const round = (value: number): number => Math.round(value * 10) / 10
  const result = [...stats.values()]
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, RUNTIME_LAG_MAX_WORK)
    .map((stat) => ({
      ...stat,
      totalMs: round(stat.totalMs),
      maxMs: round(stat.maxMs),
      units: round(stat.units),
      maxUnits: round(stat.maxUnits),
    }))
  stats.clear()
  return result
}
