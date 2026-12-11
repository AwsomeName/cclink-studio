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
})
