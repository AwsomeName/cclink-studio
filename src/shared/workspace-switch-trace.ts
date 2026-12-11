/**
 * 项目切换与卡顿轨迹。
 *
 * 切换项目时界面整体卡死只能强制退出，内存日志会随进程一起丢失。这里定义一份由主进程
 * 落盘的有界轨迹：renderer 在每个切换步骤开始/结束时上报，主进程补充窗口无响应、
 * 主进程事件循环停顿等事实。下次启动后，框架诊断日志能读到"上次运行最后停在哪一步"。
 */

export type WorkspaceSwitchTraceSource = 'renderer' | 'main' | 'watchdog'

export interface WorkspaceSwitchTraceEntry {
  at: string
  source: WorkspaceSwitchTraceSource
  /** 同一次切换的标识；主进程事件没有切换归属时为 null。 */
  switchId: string | null
  stage: string
  /** begin/end/fail/timeout/event 区分步骤开始、完成、失败、超时与独立事件。 */
  phase: 'begin' | 'end' | 'fail' | 'timeout' | 'event'
  elapsedMs?: number
  detail?: string
}

export interface WorkspaceSwitchTraceRun {
  startedAt: string
  appVersion: string
  pid: number
  entries: WorkspaceSwitchTraceEntry[]
  droppedCount: number
  /** 归档时补上的该次运行主进程停顿记录。 */
  mainStall?: MainEventLoopStallRecord | null
}

/** 主进程事件循环停顿：由独立 worker 线程在主线程被阻塞时写入。 */
export interface MainEventLoopStallRecord {
  pid: number
  /** 主线程最后一次心跳时间。 */
  lastBeatAt: string
  /** watchdog 最近一次确认仍在停顿的时间。 */
  observedAt: string
  stalledMs: number
  /** 停顿是否已结束；强制退出时停在 false。 */
  recovered: boolean
}

export interface WorkspaceSwitchTraceReport {
  current: WorkspaceSwitchTraceRun
  /** 最近几次已结束的运行，新的在前；强制退出前的记录也在这里。 */
  previousRuns: WorkspaceSwitchTraceRun[]
}

export const WORKSPACE_SWITCH_TRACE_MAX_ENTRIES = 300
export const WORKSPACE_SWITCH_TRACE_MAX_PREVIOUS_RUNS = 3
const MAX_STAGE_LENGTH = 80
const MAX_DETAIL_LENGTH = 600
const PHASES = new Set<WorkspaceSwitchTraceEntry['phase']>([
  'begin',
  'end',
  'fail',
  'timeout',
  'event',
])

export type WorkspaceSwitchTraceInput = Pick<
  WorkspaceSwitchTraceEntry,
  'switchId' | 'stage' | 'phase' | 'elapsedMs' | 'detail'
>

/** renderer 上报的单条记录只接受有界字符串和有限数字。 */
export function parseWorkspaceSwitchTraceInput(value: unknown): WorkspaceSwitchTraceInput {
  if (!value || typeof value !== 'object') throw new Error('切换轨迹记录无效')
  const candidate = value as Record<string, unknown>
  const switchId = candidate['switchId']
  const stage = candidate['stage']
  const phase = candidate['phase']
  const elapsedMs = candidate['elapsedMs']
  const detail = candidate['detail']
  if (switchId !== null && (typeof switchId !== 'string' || switchId.length > 64)) {
    throw new Error('切换轨迹 switchId 无效')
  }
  if (typeof stage !== 'string' || stage.length === 0) throw new Error('切换轨迹 stage 无效')
  if (typeof phase !== 'string' || !PHASES.has(phase as WorkspaceSwitchTraceEntry['phase'])) {
    throw new Error('切换轨迹 phase 无效')
  }
  if (elapsedMs !== undefined && (typeof elapsedMs !== 'number' || !Number.isFinite(elapsedMs))) {
    throw new Error('切换轨迹 elapsedMs 无效')
  }
  if (detail !== undefined && typeof detail !== 'string') throw new Error('切换轨迹 detail 无效')
  return {
    switchId,
    stage: stage.slice(0, MAX_STAGE_LENGTH),
    phase: phase as WorkspaceSwitchTraceEntry['phase'],
    ...(elapsedMs === undefined ? {} : { elapsedMs: Math.max(0, Math.round(elapsedMs)) }),
    ...(detail === undefined ? {} : { detail: detail.slice(0, MAX_DETAIL_LENGTH) }),
  }
}

function formatEntry(entry: WorkspaceSwitchTraceEntry): string {
  const elapsed = entry.elapsedMs === undefined ? '' : ` · ${entry.elapsedMs}ms`
  const id = entry.switchId ? ` · #${entry.switchId}` : ''
  const detail = entry.detail ? ` · ${entry.detail}` : ''
  return `- ${entry.at} · ${entry.source} · ${entry.phase} · ${entry.stage}${elapsed}${id}${detail}`
}

/** 同一次切换只有 begin 没有 end/fail/timeout 的步骤，就是卡住的位置。 */
export function findUnfinishedSwitchStages(
  entries: readonly WorkspaceSwitchTraceEntry[],
): string[] {
  const open = new Map<string, WorkspaceSwitchTraceEntry>()
  for (const entry of entries) {
    if (entry.source !== 'renderer' || !entry.switchId) continue
    const key = `${entry.switchId}\u0000${entry.stage}`
    if (entry.phase === 'begin') open.set(key, entry)
    else if (entry.phase !== 'event') open.delete(key)
  }
  return [...open.values()].map(
    (entry) => `${entry.stage}（#${entry.switchId}，开始于 ${entry.at}）`,
  )
}

function formatStall(stall: MainEventLoopStallRecord | null | undefined): string {
  if (!stall) return '无'
  return (
    `最后心跳=${stall.lastBeatAt} 观察到=${stall.observedAt} 停顿=${stall.stalledMs}ms ` +
    (stall.recovered ? '已恢复' : '未恢复（进程在停顿中退出）')
  )
}

function formatRun(label: string, run: WorkspaceSwitchTraceRun, limit: number): string[] {
  const unfinished = findUnfinishedSwitchStages(run.entries)
  const shown = run.entries.slice(-limit)
  return [
    `### ${label}`,
    `- 启动时间：${run.startedAt} · 版本：${run.appVersion} · pid=${run.pid}`,
    `- 主进程停顿：${formatStall(run.mainStall)}`,
    `- 记录数：${run.entries.length}（显示最后 ${shown.length} 条，已丢弃 ${run.droppedCount}）`,
    `- 未完成的切换步骤：${unfinished.length === 0 ? '无' : unfinished.join('；')}`,
    ...(shown.length === 0 ? ['- 无切换记录'] : shown.map(formatEntry)),
  ]
}

export function formatWorkspaceSwitchTraceReport(report: WorkspaceSwitchTraceReport): string {
  return [
    ...formatRun('本次运行', report.current, 60),
    ...report.previousRuns.flatMap((run, index) => [
      '',
      ...formatRun(
        index === 0 ? '上一次运行（含强制退出前的最后记录）' : `更早第 ${index + 1} 次运行`,
        run,
        60,
      ),
    ]),
    ...(report.previousRuns.length === 0 ? ['', '### 之前的运行', '- 无记录'] : []),
  ].join('\n')
}
