import { EventEmitter } from 'node:events'
import { vi, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { WorkspaceSwitchTraceStore } from './workspace-switch-trace-store'

const createWorker = vi.hoisted(() => vi.fn())
vi.mock('node:worker_threads', () => ({ Worker: createWorker }))
describe('WorkspaceSwitchTraceStore', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'switch-trace-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it.each(['error', 'exit'])(
    'survives constructor failure and ignores stale %s events',
    async (event) => {
      vi.useFakeTimers()
      const worker = () =>
        Object.assign(new EventEmitter(), { unref: vi.fn(), terminate: vi.fn(async () => 0) })
      const old = worker(),
        next = worker()
      createWorker
        .mockImplementationOnce(() => {
          throw Error('worker unavailable')
        })
        .mockReturnValueOnce(old)
        .mockReturnValueOnce(next)
      const store = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 1 })
      try {
        store.startMainEventLoopWatchdog()
        expect(vi.getTimerCount()).toBe(0)
        store.startMainEventLoopWatchdog()
        expect(vi.getTimerCount()).toBe(1)
        await store.dispose()
        store.startMainEventLoopWatchdog()
        old.emit('exit', 0)
        expect(vi.getTimerCount()).toBe(1)
        next.emit(event, Error('failed'))
        expect(vi.getTimerCount()).toBe(0)
        expect(store['watchdog']).toBeNull()
      } finally {
        await store.dispose()
        vi.useRealTimers()
      }
    },
  )
  it('writes every record to disk synchronously so a forced quit keeps the last step', () => {
    const store = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1.0.0', pid: 10 })
    store.record('renderer', { switchId: 's1', stage: '恢复 Agent 会话', phase: 'begin' })
    const onDisk = JSON.parse(readFileSync(join(dir, 'workspace-switch-trace.json'), 'utf8'))
    expect(onDisk.entries).toHaveLength(1)
    expect(onDisk.entries[0]).toMatchObject({
      stage: '恢复 Agent 会话',
      phase: 'begin',
      source: 'renderer',
    })
  })

  it('archives the previous run together with its main-process stall on the next start', () => {
    const first = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1.0.0', pid: 10 })
    first.record('renderer', { switchId: 's1', stage: '恢复标签页', phase: 'begin' })
    writeFileSync(
      join(dir, 'main-event-loop-stall.json'),
      JSON.stringify({
        pid: 10,
        lastBeatAt: '2026-12-11T14:00:00.000Z',
        observedAt: '2026-12-11T14:00:30.000Z',
        stalledMs: 30_000,
        recovered: false,
      }),
    )

    const second = new WorkspaceSwitchTraceStore({
      userDataPath: dir,
      appVersion: '1.0.0',
      pid: 11,
    })
    const report = second.report()
    expect(report.current.entries).toEqual([])
    expect(report.previousRuns).toHaveLength(1)
    expect(report.previousRuns[0]?.pid).toBe(10)
    expect(report.previousRuns[0]?.entries[0]?.stage).toBe('恢复标签页')
    expect(report.previousRuns[0]?.mainStall?.stalledMs).toBe(30_000)
  })

  it('keeps the evidence when later runs are empty and caps archived runs', () => {
    const hung = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 1 })
    hung.record('renderer', { switchId: 's1', stage: '恢复标签页', phase: 'begin' })
    new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 2 })
    new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 3 })
    const afterEmpty = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 4 })
    expect(afterEmpty.report().previousRuns.map((run) => run.pid)).toEqual([1])

    for (const pid of [5, 6, 7, 8]) {
      const run = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid })
      run.record('renderer', { switchId: `s${pid}`, stage: '读取目标项目快照', phase: 'end' })
    }
    const latest = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 9 })
    expect(latest.report().previousRuns.map((run) => run.pid)).toEqual([8, 7, 6])
  })

  it('caps entries in the current run', () => {
    const store = new WorkspaceSwitchTraceStore({ userDataPath: dir, appVersion: '1', pid: 1 })
    for (let index = 0; index < 310; index += 1) {
      store.record('renderer', { switchId: 's', stage: `step-${index}`, phase: 'end' })
    }
    const report = store.report()
    expect(report.current.entries).toHaveLength(300)
    expect(report.current.droppedCount).toBe(10)
    expect(report.current.entries[0]?.stage).toBe('step-10')
  })
})
