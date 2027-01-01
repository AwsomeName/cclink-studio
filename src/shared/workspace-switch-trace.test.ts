import { describe, expect, it } from 'vitest'
import {
  findUnfinishedSwitchStages,
  formatWorkspaceSwitchTraceReport,
  parseWorkspaceSwitchTraceInput,
  type WorkspaceSwitchTraceEntry,
} from './workspace-switch-trace'

function entry(partial: Partial<WorkspaceSwitchTraceEntry>): WorkspaceSwitchTraceEntry {
  return {
    at: '2026-12-11T14:00:00.000Z',
    source: 'renderer',
    switchId: 's1',
    stage: '读取目标项目快照',
    phase: 'begin',
    ...partial,
  }
}

describe('workspace switch trace', () => {
  it('bounds renderer input and rejects malformed records', () => {
    const parsed = parseWorkspaceSwitchTraceInput({
      switchId: 's1',
      stage: 'x'.repeat(200),
      phase: 'end',
      elapsedMs: 12.6,
      detail: 'y'.repeat(2_000),
    })
    expect(parsed.stage).toHaveLength(80)
    expect(parsed.detail).toHaveLength(600)
    expect(parsed.elapsedMs).toBe(13)
    expect(() =>
      parseWorkspaceSwitchTraceInput({ switchId: 's1', stage: 'a', phase: 'x' }),
    ).toThrow()
    expect(() => parseWorkspaceSwitchTraceInput(null)).toThrow()
    expect(() =>
      parseWorkspaceSwitchTraceInput({ switchId: 's1', stage: 'a', phase: 'end', elapsedMs: NaN }),
    ).toThrow()
  })

  it('reports the step that began but never finished as the hang point', () => {
    const entries = [
      entry({ stage: '保存当前项目现场', phase: 'begin' }),
      entry({ stage: '保存当前项目现场', phase: 'end', elapsedMs: 30 }),
      entry({ stage: '恢复 Agent 会话', phase: 'begin', at: '2026-12-11T14:00:01.000Z' }),
      entry({ source: 'main', switchId: null, stage: '主窗口界面无响应', phase: 'event' }),
    ]
    expect(findUnfinishedSwitchStages(entries)).toEqual([
      '恢复 Agent 会话（#s1，开始于 2026-12-11T14:00:01.000Z）',
    ])
  })

  it('formats the current run and the archived previous run', () => {
    const text = formatWorkspaceSwitchTraceReport({
      current: {
        startedAt: '2026-12-11T14:21:46.000Z',
        appVersion: '0.2.73',
        pid: 2,
        entries: [],
        droppedCount: 0,
        mainStall: null,
      },
      previousRuns: [
        {
          startedAt: '2026-12-10T23:27:35.000Z',
          appVersion: '0.2.73',
          pid: 1,
          entries: [entry({ stage: '恢复标签页' })],
          droppedCount: 0,
          mainStall: {
            pid: 1,
            lastBeatAt: '2026-12-11T14:10:00.000Z',
            observedAt: '2026-12-11T14:12:00.000Z',
            stalledMs: 120_000,
            recovered: false,
          },
        },
      ],
    })
    expect(text).toContain('### 本次运行')
    expect(text).toContain('### 上一次运行（含强制退出前的最后记录）')
    expect(text).toContain('未完成的切换步骤：恢复标签页')
    expect(text).toContain('停顿=120000ms 未恢复（进程在停顿中退出）')
  })

  it('只列近期结果，保留未完成步骤；正常的更早运行不展开', () => {
    const run = (entries: WorkspaceSwitchTraceEntry[]) => ({
      startedAt: '2026-12-11T10:00:00.000Z',
      appVersion: 'test',
      pid: 1,
      entries,
      droppedCount: 0,
      mainStall: null,
    })
    const done = (stage: string, at: string) => [
      entry({ stage, at }),
      entry({ stage, at, phase: 'end', elapsedMs: 5 }),
    ]
    const text = formatWorkspaceSwitchTraceReport(
      {
        current: run([
          ...done('很久以前', '2026-12-11T12:00:00.000Z'),
          ...done('刚才', '2026-12-11T13:59:00.000Z'),
          entry({ stage: '卡住', at: '2026-12-11T13:59:30.000Z' }),
        ]),
        previousRuns: [
          run(done('上次', '2026-12-10T12:00:00.000Z')),
          run(done('更早正常', '2026-12-09T12:00:00.000Z')),
          run([entry({ stage: '更早卡住', at: '2026-12-08T12:00:00.000Z' })]),
        ],
      },
      Date.parse('2026-12-11T14:00:00.000Z'),
    )
    expect(text).not.toContain('很久以前')
    expect(text).not.toContain('begin · 刚才')
    expect(text).toContain('end · 刚才')
    expect(text).toContain('begin · 卡住')
    expect(text).toContain('end · 上次')
    expect(text).not.toContain('更早正常')
    expect(text).toContain('begin · 更早卡住')
  })
})
