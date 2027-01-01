/**
 * 运行期卡顿采样。
 *
 * 切换轨迹和卡死探测只抓"主进程停 3 秒 / 界面 8 秒无响应"这类彻底卡死；用户实际遇到的往往是
 * Agent 运行期间持续的几百毫秒级卡顿。这里按 10 秒窗口记录主进程事件循环延迟、各进程 CPU、
 * IPC 通道调用量与同步耗时、界面长帧及其脚本归因，并在卡顿时自动抓取主进程 CPU 采样。
 * 只记录通道名、函数名和脚本位置，不包含任何会话正文、参数或返回值。
 */

export const RUNTIME_LAG_WINDOW_MS = 10_000
/** 保留最近 15 分钟。 */
export const RUNTIME_LAG_MAX_WINDOWS = 90
export const RUNTIME_LAG_MAX_TOP = 8
/** 报告只逐行列出最近 5 分钟；更早的窗口仅保留卡顿的。采样本身仍保留 15 分钟。 */
export const RUNTIME_LAG_REPORT_RECENT_MS = 5 * 60_000
const REPORT_LAGGING_WINDOWS = 20
const REPORT_SLOW_CALLS = 15
const REPORT_PROCESS_WINDOWS = 5
/** 低于该占用的子进程窗口对排查没有帮助。 */
const REPORT_PROCESS_MIN_CPU = 1
export const RUNTIME_LAG_MAX_WORK = 12
export const RENDERER_WORK_STREAM_FLUSH = 'agent-stream:flush'
export const RENDERER_WORK_CONVERSATION_SNAPSHOT = 'conversation-save:snapshot'
export const RENDERER_WORK_SECTION_SERIALIZE_PREFIX = 'workspace-section:'
/** 主循环 p99 达到该值，或界面长帧阻塞达到下面的值，即视为卡顿窗口。 */
export const RUNTIME_LAG_LOOP_P99_MS = 100
export const RUNTIME_LAG_RENDERER_BLOCKING_MS = 200

export interface RuntimeLagChannelStat {
  channel: string
  count: number
  /** handler 同步执行时间：这段时间主进程无法处理其他任何事。 */
  syncMs: number
  maxSyncMs: number
  /** 含异步等待（磁盘、子进程、网络）的总耗时。 */
  totalMs: number
  maxTotalMs: number
}

export interface RuntimeLagSendStat {
  channel: string
  count: number
}

export interface RendererLagScriptStat {
  key: string
  count: number
  durationMs: number
  maxMs: number
}

/**
 * 界面自身记录的一类工作的耗时（流式事件写入并渲染、会话快照、状态序列化等）。长帧只能说明"卡了"，
 * 这里说明"卡在哪类工作上"。units 的含义随 key 而定（事件数、消息数、KB），见 rendererWorkLabel。
 */
export interface RendererWorkStat {
  key: string
  count: number
  totalMs: number
  maxMs: number
  units: number
  maxUnits: number
}

export interface RendererLagWindowInput {
  windowStart: number
  source: 'loaf' | 'longtask' | 'none'
  longFrameCount: number
  longFrameTotalMs: number
  longFrameMaxMs: number
  /** 长帧中超出 50ms 的部分之和，直接对应用户感受到的卡顿。 */
  blockingMs: number
  scriptMs: number
  /** 长帧中样式、布局与绘制的时间。 */
  renderMs: number
  topScripts: RendererLagScriptStat[]
  jsHeapMb: number | null
  /** 旧版本界面不上报，因此可缺省。 */
  work?: RendererWorkStat[]
}

export interface RuntimeLagCpu {
  main: number | null
  renderer: number | null
  gpu: number | null
  other: number | null
}

export interface LagTab {
  window: number
  main: boolean
  view: number
  otherWorkspace?: boolean
  navigation: number
  position: number | null
  active: boolean
}
export interface LagProcess {
  pid: number
  kind: 'Renderer' | 'Utility' | 'Other'
  cpu: number
  tabs: LagTab[]
  changed?: boolean
  omitted?: number
}

export interface RuntimeLagWindow {
  processes?: LagProcess[]
  remainingCpu?: number
  start: number
  durationMs: number
  loopDelay: { p50: number; p99: number; max: number }
  cpu: RuntimeLagCpu
  mainHeapMb: number
  loadAvg1m: number
  invokeCount: number
  invokeSyncMs: number
  invokes: RuntimeLagChannelStat[]
  sendCount: number
  sends: RuntimeLagSendStat[]
  agentStreamEvents: number
  renderer: RendererLagWindowInput | null
}

export interface RuntimeLagSlowCall {
  at: string
  kind: 'invoke' | 'listener'
  channel: string
  syncMs: number
  totalMs: number
}

export interface RuntimeLagProfileFrame {
  name: string
  selfMs: number
  percent: number
}

export interface RuntimeLagMainProfile {
  at: string
  trigger: string
  durationMs: number
  idlePercent: number
  top: RuntimeLagProfileFrame[]
}

export interface RuntimeLagRun {
  memoryChecks?: import('./workspace-memory').MemoryCheck[]
  startedAt: string
  appVersion: string
  pid: number
  windows: RuntimeLagWindow[]
  droppedWindows: number
  slowCalls: RuntimeLagSlowCall[]
  profiles: RuntimeLagMainProfile[]
  totals: {
    invokes: RuntimeLagChannelStat[]
    sends: RuntimeLagSendStat[]
    scripts: RendererLagScriptStat[]
    /** 旧版本持久化文件没有该字段。 */
    work?: RendererWorkStat[]
  }
}

export interface RuntimeLagReport {
  liveTabs?: LagTab[]
  current: RuntimeLagRun
  previous: RuntimeLagRun | null
}

const MAX_KEY_LENGTH = 200

function finiteNumber(value: unknown, field: string, max = 1e9): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`界面卡顿采样 ${field} 无效`)
  }
  return Math.min(Math.round(value * 10) / 10, max)
}

/** renderer 每个窗口上报一次，只接受有界数字和短字符串。 */
export function parseRendererLagWindowInput(value: unknown): RendererLagWindowInput {
  if (!value || typeof value !== 'object') throw new Error('界面卡顿采样无效')
  const input = value as Record<string, unknown>
  const source = input['source']
  if (source !== 'loaf' && source !== 'longtask' && source !== 'none') {
    throw new Error('界面卡顿采样 source 无效')
  }
  const rawScripts = input['topScripts']
  if (!Array.isArray(rawScripts)) throw new Error('界面卡顿采样 topScripts 无效')
  const topScripts = rawScripts.slice(0, RUNTIME_LAG_MAX_TOP).map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('界面卡顿采样脚本条目无效')
    const script = raw as Record<string, unknown>
    if (typeof script['key'] !== 'string') throw new Error('界面卡顿采样脚本 key 无效')
    return {
      key: script['key'].slice(0, MAX_KEY_LENGTH),
      count: finiteNumber(script['count'], 'count'),
      durationMs: finiteNumber(script['durationMs'], 'durationMs'),
      maxMs: finiteNumber(script['maxMs'], 'maxMs'),
    }
  })
  const jsHeapMb = input['jsHeapMb']
  const rawWork = input['work']
  if (rawWork !== undefined && !Array.isArray(rawWork)) throw new Error('界面卡顿采样 work 无效')
  const work = (rawWork ?? []).slice(0, RUNTIME_LAG_MAX_WORK).map((raw) => {
    if (!raw || typeof raw !== 'object') throw new Error('界面卡顿采样工作条目无效')
    const stat = raw as Record<string, unknown>
    if (typeof stat['key'] !== 'string') throw new Error('界面卡顿采样工作 key 无效')
    return {
      key: stat['key'].slice(0, MAX_KEY_LENGTH),
      count: finiteNumber(stat['count'], 'work.count'),
      totalMs: finiteNumber(stat['totalMs'], 'work.totalMs'),
      maxMs: finiteNumber(stat['maxMs'], 'work.maxMs'),
      units: finiteNumber(stat['units'], 'work.units'),
      maxUnits: finiteNumber(stat['maxUnits'], 'work.maxUnits'),
    }
  })
  return {
    windowStart: finiteNumber(input['windowStart'], 'windowStart', Number.MAX_SAFE_INTEGER),
    source,
    longFrameCount: finiteNumber(input['longFrameCount'], 'longFrameCount'),
    longFrameTotalMs: finiteNumber(input['longFrameTotalMs'], 'longFrameTotalMs'),
    longFrameMaxMs: finiteNumber(input['longFrameMaxMs'], 'longFrameMaxMs'),
    blockingMs: finiteNumber(input['blockingMs'], 'blockingMs'),
    scriptMs: finiteNumber(input['scriptMs'], 'scriptMs'),
    renderMs: finiteNumber(input['renderMs'], 'renderMs'),
    topScripts,
    jsHeapMb: jsHeapMb === null ? null : finiteNumber(jsHeapMb, 'jsHeapMb'),
    ...(work.length ? { work } : {}),
  }
}

/** 界面工作 key 的中文名和 units 单位；未知 key 原样显示。 */
export function rendererWorkLabel(key: string): { label: string; unit: string } {
  if (key === RENDERER_WORK_STREAM_FLUSH) return { label: '流式事件写入并渲染', unit: '事件' }
  if (key === RENDERER_WORK_CONVERSATION_SNAPSHOT) return { label: '会话保存快照', unit: '消息' }
  if (key.startsWith(RENDERER_WORK_SECTION_SERIALIZE_PREFIX)) {
    return {
      label: `状态序列化 ${key.slice(RENDERER_WORK_SECTION_SERIALIZE_PREFIX.length)}`,
      unit: 'KB',
    }
  }
  return { label: key, unit: '' }
}

export function isRuntimeLagWindowLagging(window: RuntimeLagWindow): boolean {
  return (
    window.loopDelay.p99 >= RUNTIME_LAG_LOOP_P99_MS ||
    (window.renderer?.blockingMs ?? 0) >= RUNTIME_LAG_RENDERER_BLOCKING_MS
  )
}

function ms(value: number): string {
  return `${Math.round(value)}`
}

function pct(value: number | null): string {
  return value === null ? '-' : `${Math.round(value)}`
}

function time(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(11, 19)
}

function cell(value: string): string {
  return value.replace(/\|/g, '/').replace(/\s+/g, ' ')
}

function formatWindowRow(window: RuntimeLagWindow): string {
  const renderer = window.renderer
  const topInvokes = [...window.invokes]
    .sort((a, b) => b.syncMs - a.syncMs)
    .slice(0, 2)
    .filter((item) => item.syncMs >= 1)
    .map((item) => `${item.channel}×${item.count} ${ms(item.syncMs)}ms`)
    .join('，')
  const topSends = window.sends
    .slice(0, 2)
    .map((item) => `${item.channel}×${item.count}`)
    .join('，')
  const frames = renderer
    ? `${renderer.longFrameCount}·${ms(renderer.blockingMs)}·${ms(renderer.longFrameMaxMs)}`
    : '-'
  const split = renderer ? `${ms(renderer.scriptMs)}/${ms(renderer.renderMs)}` : '-'
  const work = (renderer?.work ?? [])
    .filter((stat) => stat.totalMs >= 1)
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 2)
    .map((stat) => `${rendererWorkLabel(stat.key).label}×${stat.count} ${ms(stat.totalMs)}ms`)
    .join('，')
  return [
    '',
    `${time(window.start)}${isRuntimeLagWindowLagging(window) ? ' ⚠' : ''}`,
    `${ms(window.loopDelay.p99)}/${ms(window.loopDelay.max)}`,
    `${pct(window.cpu.main)}/${pct(window.cpu.renderer)}/${pct(window.cpu.gpu)}/${pct(window.cpu.other)}`,
    frames,
    split,
    String(window.agentStreamEvents),
    `${window.invokeCount}(${ms(window.invokeSyncMs)})`,
    String(window.sendCount),
    cell(topInvokes || '-'),
    cell(topSends || '-'),
    cell(work || '-'),
    '',
  ]
    .join(' | ')
    .trim()
}

const WINDOW_TABLE_HEADER = [
  '| 时间(UTC) | 主循环延迟 p99/最大 ms | CPU% 主/界面/GPU/其他 | 界面长帧 次·阻塞ms·最长ms | 长帧脚本/渲染 ms | Agent 流事件 | IPC 调用(同步ms) | 推送 | 主进程最耗时调用 | 推送最多 | 界面主要工作 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
]

function summarize(run: RuntimeLagRun): string[] {
  const lagging = run.windows.filter(isRuntimeLagWindowLagging)
  const withAgent = lagging.filter((window) => window.agentStreamEvents > 0).length
  const agentWindows = run.windows.filter((window) => window.agentStreamEvents > 0).length
  const worstLoop = run.windows.reduce((max, window) => Math.max(max, window.loopDelay.max), 0)
  const worstBlocking = run.windows.reduce(
    (max, window) => Math.max(max, window.renderer?.blockingMs ?? 0),
    0,
  )
  return [
    `- 启动时间：${run.startedAt} · 版本：${run.appVersion} · pid=${run.pid}`,
    `- 窗口数：${run.windows.length}（已滚出 ${run.droppedWindows}）；有 Agent 流事件的窗口：${agentWindows}`,
    `- 卡顿窗口（主循环 p99≥${RUNTIME_LAG_LOOP_P99_MS}ms 或界面阻塞≥${RUNTIME_LAG_RENDERER_BLOCKING_MS}ms）：${lagging.length}，其中有 Agent 流事件 ${withAgent}，无 Agent 流事件 ${lagging.length - withAgent}`,
    `- 最差主循环延迟：${ms(worstLoop)}ms；最差单窗口界面阻塞：${ms(worstBlocking)}ms`,
  ]
}

function formatInvokeTotals(stats: RuntimeLagChannelStat[], limit: number): string[] {
  if (stats.length === 0) return ['- 无记录']
  return [
    '| 通道 | 次数 | 同步总 ms | 同步最长 ms | 总耗时 ms | 最长总耗时 ms |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...stats]
      .sort((a, b) => b.syncMs - a.syncMs || b.count - a.count)
      .slice(0, limit)
      .map(
        (stat) =>
          `| ${cell(stat.channel)} | ${stat.count} | ${ms(stat.syncMs)} | ${ms(stat.maxSyncMs)} | ${ms(stat.totalMs)} | ${ms(stat.maxTotalMs)} |`,
      ),
  ]
}

function formatSendTotals(stats: RuntimeLagSendStat[], limit: number): string[] {
  if (stats.length === 0) return ['- 无记录']
  return [...stats]
    .sort((a, b) => b.count - a.count)
    .slice(0, limit)
    .map((stat) => `- ${stat.channel}：${stat.count}`)
}

function formatScriptTotals(stats: RendererLagScriptStat[], limit: number): string[] {
  if (stats.length === 0) return ['- 无长帧脚本记录']
  return [
    '| 脚本 | 次数 | 总 ms | 最长 ms |',
    '| --- | --- | --- | --- |',
    ...[...stats]
      .sort((a, b) => b.durationMs - a.durationMs)
      .slice(0, limit)
      .map(
        (stat) =>
          `| ${cell(stat.key)} | ${stat.count} | ${ms(stat.durationMs)} | ${ms(stat.maxMs)} |`,
      ),
  ]
}

function formatWorkTotals(stats: RendererWorkStat[] | undefined, limit: number): string[] {
  if (!stats?.length) return ['- 无记录（旧版本界面不上报）']
  return [
    '| 工作 | 次数 | 总 ms | 单次最长 ms | 累计量 | 单次最大量 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...[...stats]
      .sort((a, b) => b.totalMs - a.totalMs)
      .slice(0, limit)
      .map((stat) => {
        const { label, unit } = rendererWorkLabel(stat.key)
        return `| ${cell(label)} | ${stat.count} | ${ms(stat.totalMs)} | ${ms(stat.maxMs)} | ${ms(stat.units)}${unit} | ${ms(stat.maxUnits)}${unit} |`
      }),
  ]
}

function formatProfiles(profiles: RuntimeLagMainProfile[]): string[] {
  if (profiles.length === 0) return ['- 未触发（没有出现主循环明显卡顿）']
  return profiles.flatMap((profile) => [
    `- ${profile.at} · 触发：${profile.trigger} · 采样 ${ms(profile.durationMs)}ms · 空闲 ${Math.round(profile.idlePercent)}%`,
    ...profile.top.map(
      (frame) => `  - ${ms(frame.selfMs)}ms（${frame.percent.toFixed(1)}%）· ${frame.name}`,
    ),
  ])
}

function formatSlowCalls(calls: RuntimeLagSlowCall[]): string[] {
  if (calls.length === 0) return ['- 无']
  const shown = calls.slice(-REPORT_SLOW_CALLS)
  return [
    ...(shown.length < calls.length
      ? [`- 仅列最近 ${shown.length} 条，另有更早 ${calls.length - shown.length} 条`]
      : []),
    ...shown.map(
      (call) =>
        `- ${call.at} · ${call.kind} · ${call.channel} · 同步 ${ms(call.syncMs)}ms · 总 ${ms(call.totalMs)}ms`,
    ),
  ]
}

/** 最近 5 分钟全部列出，更早的只留卡顿窗口；已结束的运行只列卡顿窗口。 */
function reportWindows(run: RuntimeLagRun, onlyLagging: boolean): RuntimeLagWindow[] {
  const since = onlyLagging
    ? Infinity
    : (run.windows.at(-1)?.start ?? 0) - RUNTIME_LAG_REPORT_RECENT_MS
  const lagging = new Set(
    run.windows
      .filter((window) => window.start <= since && isRuntimeLagWindowLagging(window))
      .slice(-REPORT_LAGGING_WINDOWS),
  )
  return run.windows.filter((window) => window.start > since || lagging.has(window))
}

function formatTab(tab: LagTab, live?: LagTab[]) {
  const location = (t: LagTab) =>
    (t.main ? '主窗口' : '辅助窗口') +
    ' W' +
    t.window +
    (t.otherWorkspace ? ' 其他项目 ' : ' ') +
    (t.position ? '第 ' + t.position + ' 页' : '位置未知')
  const current = live?.find((t) => t.view === tab.view)
  const suffix = !live
    ? ''
    : !current
      ? ' · 已关闭或未关联'
      : current.navigation !== tab.navigation
        ? ' · 已换页'
        : current.position !== tab.position ||
            current.window !== tab.window ||
            current.otherWorkspace !== tab.otherWorkspace
          ? ' · 当前' + location(current)
          : ''
  return 'B' + tab.view + ' ' + location(tab) + (tab.active ? ' 前台' : ' 后台') + suffix
}
function formatProcesses(windows: RuntimeLagWindow[], live?: LagTab[]) {
  const ranked = windows
    .filter((w) => w.processes?.length && (w.cpu.other ?? 0) >= REPORT_PROCESS_MIN_CPU)
    .sort((a, b) => (b.cpu.other ?? 0) - (a.cpu.other ?? 0) || b.start - a.start)
  if (!ranked.length)
    return [
      windows.some((w) => w.processes)
        ? `- 无占用 ${REPORT_PROCESS_MIN_CPU}% 以上的子进程`
        : '- 无明细（旧记录、采样基线或指标不可用）',
    ]
  const lines = [
    '- 按其他进程 CPU 降序，单核为 100%。B 为浏览器视图编号。文件和模型预览共用工作台进程。',
  ]
  let budget = 4000
  for (const [index, w] of ranked.entries()) {
    if (index >= REPORT_PROCESS_WINDOWS) {
      lines.push('- 另有 ' + (ranked.length - index) + ' 个低占用窗口未展开')
      break
    }
    const block = ['- ' + time(w.start) + ' · 其他合计 ' + w.cpu.other + '%']
    for (const p of w.processes ?? []) {
      const targets =
        p.tabs.map((t) => formatTab(t, live)).join('，') ||
        (p.kind === 'Renderer' ? '未匹配到标签' : '无标签关联')
      block.push(
        '  - PID ' +
          p.pid +
          ' · ' +
          p.kind +
          ' · ' +
          p.cpu +
          '% · ' +
          (p.changed ? '窗口内归属变化，期末关联 · ' : '') +
          targets +
          (p.omitted ? ' 等 ' + (p.tabs.length + p.omitted) + ' 页' : '') +
          (p.tabs.length > 1 ? ' · 共享进程，仅计一次' : ''),
      )
    }
    if (w.remainingCpu) block.push('  - 其余进程 ' + w.remainingCpu + '%')
    budget -= block.join('\n').length
    if (budget < 0) {
      lines.push('- 另有 ' + (ranked.length - index) + ' 个低占用窗口未展开')
      break
    }
    lines.push(...block)
  }
  return lines
}

function formatRun(
  label: string,
  run: RuntimeLagRun,
  onlyLagging: boolean,
  live?: LagTab[],
): string[] {
  const windows = reportWindows(run, onlyLagging)
  return [
    `### ${label}`,
    ...summarize(run),
    '',
    onlyLagging ? '#### 卡顿窗口' : '#### 每 10 秒窗口（最近 5 分钟，更早的只列卡顿窗口 ⚠）',
    ...(windows.length === 0
      ? ['- 无']
      : [...WINDOW_TABLE_HEADER, ...windows.map(formatWindowRow)]),
    '',
    '#### 子进程 CPU 明细（UTC）',
    ...formatProcesses(windows, live),
    '',
    '#### 项目记忆检查（UTC）',
    ...(run.memoryChecks?.length
      ? run.memoryChecks.slice(-12).map(
          (m) =>
            '- ' +
            time(m.at) +
            ' · ' +
            (m.manual ? '手动' : '自动') +
            ' · ' +
            ({
              updated: '已更新',
              unchanged: '依据无变化',
              failed: '失败',
              cancelled: '已取消',
              protected: '保留锁定内容',
              empty: '没有可用依据',
            }[m.outcome] ?? '未知') +
            ' · 遍历目录 ' +
            m.directories +
            ' · 复读文件 ' +
            m.files +
            ' · 读取会话正文 ' +
            m.conversations +
            ' · 模型调用 ' +
            m.generations +
            ' · 采集 ' +
            m.readMs +
            'ms · 总 ' +
            m.totalMs +
            'ms',
        )
      : ['- 无记录']),
    '',
    '#### 主进程卡顿时的 CPU 采样（持续卡顿时自动抓取 8 秒，按自身耗时排序，← 后为调用者）',
    ...formatProfiles(run.profiles),
    '',
    '#### 阻塞主进程或异常慢的 IPC 处理',
    ...formatSlowCalls(run.slowCalls),
    '',
    '#### 主进程 IPC 调用排行（本次运行累计，按同步耗时）',
    ...formatInvokeTotals(run.totals.invokes, onlyLagging ? 5 : 10),
    '',
    '#### 主进程推送到界面排行（累计）',
    ...formatSendTotals(run.totals.sends, onlyLagging ? 5 : 10),
    '',
    '#### 界面长帧脚本排行（累计）',
    ...formatScriptTotals(run.totals.scripts, onlyLagging ? 5 : 10),
    '',
    '#### 界面主要工作量（累计，含不足 50ms 的短任务）',
    ...formatWorkTotals(run.totals.work, RUNTIME_LAG_MAX_WORK),
  ]
}

export function formatRuntimeLagReport(report: RuntimeLagReport): string {
  return [
    '- 说明：每 10 秒一个窗口，采样保留最近 15 分钟，汇总按全部窗口计算；CPU 为单核百分比（多核可超过 100）；主循环延迟反映主进程能否及时处理 IPC 与界面请求。',
    '',
    ...formatRun('本次运行', report.current, false, report.liveTabs),
    '',
    ...(report.previous
      ? formatRun('上一次运行（只列卡顿窗口）', report.previous, true)
      : ['### 上一次运行', '- 无记录']),
  ].join('\n')
}
