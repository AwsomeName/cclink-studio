import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeLagSampler, summarizeCpuProfile } from './runtime-lag-sampler'
import { RUNTIME_LAG_MAX_WINDOWS, formatRuntimeLagReport } from '../../shared/runtime-lag'

const WINDOW = 10_000

describe('RuntimeLagSampler', () => {
  let dir: string
  let clock: number
  const samplers: RuntimeLagSampler[] = []

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'runtime-lag-'))
    clock = 1_800_000_000_000
  })
  afterEach(async () => {
    await Promise.all(samplers.splice(0).map((sampler) => sampler.whenPersisted()))
    rmSync(dir, { recursive: true, force: true })
  })

  function create(
    metrics?: () => { pid: number; type: string; cpu: { percentCPUUsage: number } }[],
  ) {
    const sampler = new RuntimeLagSampler({
      userDataPath: dir,
      appVersion: 'test',
      pid: 7,
      now: () => clock,
      live: false,
      cpuCount: 2,
      ...(metrics ? { getAppMetrics: metrics } : {}),
    })
    samplers.push(sampler)
    return sampler
  }

  it('把 IPC 调用、推送与 Agent 流事件计入当前窗口，并按通道累计', () => {
    const sampler = create()
    sampler.recordCall('invoke', 'fs:readDir', 12, 40)
    sampler.recordCall('invoke', 'fs:readDir', 8, 30)
    sampler.recordCall('invoke', 'git:getSnapshot', 80, 900)
    for (let i = 0; i < 5; i += 1) sampler.recordSend('agent:stream')
    sampler.recordSend('fs:watchDirChanged')
    clock += WINDOW
    sampler.closeWindow()

    const run = sampler.report().current
    expect(run.windows).toHaveLength(1)
    const window = run.windows[0]!
    expect(window.invokeCount).toBe(3)
    expect(window.invokeSyncMs).toBe(100)
    expect(window.invokes[0]).toMatchObject({ channel: 'git:getSnapshot', syncMs: 80 })
    expect(window.agentStreamEvents).toBe(5)
    expect(window.sends[0]).toEqual({ channel: 'agent:stream', count: 5 })
    expect(run.totals.invokes.find((s) => s.channel === 'fs:readDir')).toMatchObject({
      count: 2,
      syncMs: 20,
      maxSyncMs: 12,
      totalMs: 70,
    })
    // 只有同步 ≥50ms 或总耗时 ≥2s 才进入慢调用列表。
    expect(run.slowCalls).toEqual([
      expect.objectContaining({ channel: 'git:getSnapshot', syncMs: 80, totalMs: 900 }),
    ])

    clock += WINDOW
    sampler.closeWindow()
    expect(sampler.report().current.windows[1]).toMatchObject({ invokeCount: 0, sendCount: 0 })
  })

  it('界面上报无论早到还是晚到都合并进同一时间窗口', () => {
    const sampler = create()
    const start = Math.floor(clock / WINDOW) * WINDOW
    const renderer = {
      windowStart: start,
      source: 'loaf' as const,
      longFrameCount: 3,
      longFrameTotalMs: 600,
      longFrameMaxMs: 300,
      blockingMs: 450,
      scriptMs: 500,
      renderMs: 80,
      topScripts: [
        { key: 'TimerHandler:setTimeout @index.js:12', count: 2, durationMs: 400, maxMs: 250 },
      ],
      jsHeapMb: 120,
    }
    sampler.recordRendererWindow(renderer)
    clock += WINDOW
    sampler.closeWindow()
    expect(sampler.report().current.windows[0]?.renderer).toEqual(renderer)

    sampler.recordRendererWindow({ ...renderer, windowStart: start + WINDOW })
    clock += WINDOW
    sampler.closeWindow()
    sampler.recordRendererWindow({ ...renderer, windowStart: start + WINDOW * 2, blockingMs: 10 })
    const windows = sampler.report().current.windows
    expect(windows[1]?.renderer?.blockingMs).toBe(450)
    expect(sampler.report().current.totals.scripts[0]).toMatchObject({ count: 6, durationMs: 1200 })
  })

  it('按进程拆分 CPU：主窗口界面、GPU 与其他换算成单核百分比，首个窗口只建基线', () => {
    const sampler = create(() => [
      { pid: 1, type: 'Browser', cpu: { percentCPUUsage: 95 } },
      { pid: 2, type: 'Tab', cpu: { percentCPUUsage: 30 } },
      { pid: 3, type: 'GPU', cpu: { percentCPUUsage: 12 } },
      { pid: 4, type: 'Utility', cpu: { percentCPUUsage: 4 } },
      { pid: 5, type: 'Tab', cpu: { percentCPUUsage: 6 } },
    ])
    sampler.attachMainWindow({
      isDestroyed: () => false,
      webContents: { getOSProcessId: () => 2, send: vi.fn() },
    } as never)
    clock += WINDOW
    sampler.closeWindow()
    clock += WINDOW
    sampler.closeWindow()
    const [first, second] = sampler.report().current.windows
    expect(first?.cpu).toMatchObject({ renderer: null, gpu: null, other: null })
    expect(second?.cpu).toMatchObject({ renderer: 60, gpu: 24, other: 20 })
    expect(typeof second?.cpu.main).toBe('number')
  })

  it('attributes once per PID, keeps original and live positions separate and handles navigation and closure', async () => {
    const sampler = create(() =>
      [4, 4, 5].map((pid) => ({
        pid,
        type: pid === 4 ? 'Tab' : 'Utility',
        cpu: { percentCPUUsage: pid === 4 ? 106 : 12 },
      })),
    )
    let tabs = [11, 12].map((view, index) => ({
      pid: 4,
      tab: {
        window: 1,
        main: true,
        view,
        navigation: 2,
        position: 3 + index,
        active: false,
        otherWorkspace: index === 1,
      },
    }))
    sampler.attachMainWindow(
      {
        isDestroyed: () => false,
        webContents: { getOSProcessId: () => 2, send: vi.fn() },
      } as never,
      () => tabs,
    )
    for (let i = 0; i < 2; i++) {
      clock += WINDOW
      sampler.closeWindow()
    }
    const w = sampler.report().current.windows[1]!
    expect(w.cpu.other).toBe(236)
    expect(w.processes).toHaveLength(2)
    expect(w.processes![0]).toMatchObject({ cpu: 212, changed: false })
    tabs = [{ pid: 4, tab: { ...tabs[0]!.tab, position: 5 } }]
    const text = formatRuntimeLagReport(sampler.report())
    expect(text).toContain('共享进程，仅计一次')
    expect(text).toContain('第 3 页 后台 · 当前主窗口 W1 第 5 页')
    expect(text).toContain('其他项目 第 4 页 后台 · 已关闭或未关联')
    tabs[0]!.tab.navigation++
    expect(formatRuntimeLagReport(sampler.report())).toContain('已换页')
    clock += WINDOW
    sampler.closeWindow()
    expect(sampler.report().current.windows.at(-1)?.processes?.[0]?.changed).toBe(true)
    await sampler.whenPersisted()
    expect(readFileSync(join(dir, 'runtime-lag.json'), 'utf8')).not.toContain('liveTabs')
  })

  it('主窗口推送经过计数后仍原样送达', () => {
    const sampler = create()
    const send = vi.fn()
    const window = { isDestroyed: () => false, webContents: { getOSProcessId: () => 2, send } }
    sampler.attachMainWindow(window as never)
    window.webContents.send('agent:stream', { a: 1 }, 2)
    expect(send).toHaveBeenCalledWith('agent:stream', { a: 1 }, 2)
    clock += WINDOW
    sampler.closeWindow()
    expect(sampler.report().current.windows[0]?.agentStreamEvents).toBe(1)
  })

  it('只保留最近的窗口，并在下次启动时把上一次运行作为 previous 读回', async () => {
    const sampler = create()
    for (let i = 0; i < RUNTIME_LAG_MAX_WINDOWS + 5; i += 1) {
      clock += WINDOW
      sampler.closeWindow()
    }
    const run = sampler.report().current
    expect(run.windows).toHaveLength(RUNTIME_LAG_MAX_WINDOWS)
    expect(run.droppedWindows).toBe(5)
    await sampler.whenPersisted()
    const stored = JSON.parse(readFileSync(join(dir, 'runtime-lag.json'), 'utf8'))
    expect(stored.windows).toHaveLength(RUNTIME_LAG_MAX_WINDOWS)

    const next = create()
    expect(next.report().previous?.pid).toBe(7)
    expect(next.report().previous?.windows).toHaveLength(RUNTIME_LAG_MAX_WINDOWS)
  })

  it('损坏的落盘文件不影响启动', () => {
    writeFileSync(join(dir, 'runtime-lag.json'), '{broken')
    expect(create().report().previous).toBeNull()
  })

  it('报告标出卡顿窗口，并区分是否有 Agent 流事件', () => {
    const sampler = create()
    sampler.recordSend('agent:stream')
    clock += WINDOW
    sampler.closeWindow()
    const report = sampler.report()
    report.current.windows[0]!.loopDelay = { p50: 20, p99: 340, max: 900 }
    const text = formatRuntimeLagReport(report)
    expect(text).toContain(
      '卡顿窗口（主循环 p99≥100ms 或界面阻塞≥200ms）：1，其中有 Agent 流事件 1，无 Agent 流事件 0',
    )
    expect(text).toContain('340/900')
    expect(text).toContain('⚠')
    expect(text).toContain('### 上一次运行')
  })

  it('报告只逐行列出最近 5 分钟和更早的卡顿窗口', () => {
    const sampler = create()
    for (let i = 0; i < RUNTIME_LAG_MAX_WINDOWS; i += 1) {
      clock += WINDOW
      sampler.closeWindow()
    }
    const report = sampler.report()
    report.current.windows[3]!.loopDelay = { p50: 20, p99: 340, max: 900 }
    const rows = formatRuntimeLagReport(report).match(/^\| \d\d:\d\d:\d\d.*$/gm)
    expect(rows).toHaveLength(31)
    expect(rows?.[0]).toContain('⚠')
  })

  it('累计界面工作量并在报告里给出中文归因', () => {
    const sampler = create()
    const start = Math.floor(clock / WINDOW) * WINDOW
    const work = [
      {
        key: 'agent-stream:flush',
        count: 300,
        totalMs: 2400,
        maxMs: 90,
        units: 9000,
        maxUnits: 80,
      },
      {
        key: 'conversation-save:snapshot',
        count: 10,
        totalMs: 300,
        maxMs: 40,
        units: 5000,
        maxUnits: 500,
      },
    ]
    sampler.recordRendererWindow({
      windowStart: start,
      source: 'loaf',
      longFrameCount: 0,
      longFrameTotalMs: 0,
      longFrameMaxMs: 0,
      blockingMs: 0,
      scriptMs: 0,
      renderMs: 0,
      topScripts: [],
      jsHeapMb: null,
      work,
    })
    sampler.recordRendererWindow({
      windowStart: start + WINDOW,
      source: 'loaf',
      longFrameCount: 0,
      longFrameTotalMs: 0,
      longFrameMaxMs: 0,
      blockingMs: 0,
      scriptMs: 0,
      renderMs: 0,
      topScripts: [],
      jsHeapMb: null,
      work: [work[0]!],
    })
    clock += WINDOW
    sampler.closeWindow()
    const report = sampler.report()
    expect(report.current.totals.work?.[0]).toMatchObject({
      key: 'agent-stream:flush',
      count: 600,
      totalMs: 4800,
      maxUnits: 80,
    })
    const text = formatRuntimeLagReport(report)
    expect(text).toContain('流式事件写入并渲染×300 2400ms')
    expect(text).toContain('| 流式事件写入并渲染 | 600 | 4800 | 90 | 18000事件 | 80事件 |')
    expect(text).toContain('| 会话保存快照 | 10 | 300 | 40 | 5000消息 | 500消息 |')
  })
})

describe('summarizeCpuProfile', () => {
  const frame = (functionName: string, line = -1) => ({
    functionName,
    url: line >= 0 ? 'file:///app/out/main/index.js' : '',
    lineNumber: line,
    columnNumber: line >= 0 ? 4 : -1,
  })

  it('按自身函数加两层调用者聚合耗时，idle 单独计算', () => {
    const summary = summarizeCpuProfile({
      startTime: 0,
      endTime: 1_000_000,
      nodes: [
        { id: 1, callFrame: frame('(root)'), children: [2, 3, 6] },
        { id: 2, callFrame: frame('(idle)'), hitCount: 500 },
        { id: 3, callFrame: frame('refreshSnapshot', 99), children: [4] },
        { id: 4, callFrame: frame('walk', 9), hitCount: 300, children: [5] },
        { id: 5, callFrame: frame('stringify'), hitCount: 100 },
        { id: 6, callFrame: frame('(garbage collector)'), hitCount: 100 },
      ],
    })
    expect(summary.idlePercent).toBe(50)
    expect(summary.top[0]).toEqual({
      name: 'walk index.js:10:5 ← refreshSnapshot index.js:100:5',
      selfMs: 300,
      percent: 30,
    })
    expect(summary.top.map((item) => item.name)).toContain(
      'stringify ← walk index.js:10:5 ← refreshSnapshot index.js:100:5',
    )
    expect(summary.top.map((item) => item.name)).toContain('(garbage collector)')
  })
})
