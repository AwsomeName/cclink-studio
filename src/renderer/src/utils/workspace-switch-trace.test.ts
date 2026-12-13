import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceSwitchTraceInput } from '@shared/workspace-switch-trace'
import {
  beginWorkspaceSwitchTrace,
  endWorkspaceSwitchTrace,
  traceSwitchStep,
  traceSwitchSyncStep,
  WorkspaceSwitchStepTimeoutError,
} from './workspace-switch-trace'

describe('workspace switch trace (renderer)', () => {
  const recordSwitchTrace = vi.fn((_input: WorkspaceSwitchTraceInput) => Promise.resolve())

  beforeEach(() => {
    recordSwitchTrace.mockClear()
    vi.stubGlobal('window', { cclinkStudio: { diagnostics: { recordSwitchTrace } } })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('sends begin before running a step and end after it', async () => {
    const id = beginWorkspaceSwitchTrace('切换本地项目', '/p')
    const seen: string[] = []
    await traceSwitchStep('读取目标项目快照', async () => {
      seen.push(recordSwitchTrace.mock.calls.at(-1)?.[0]?.phase ?? '')
      return 1
    })
    traceSwitchSyncStep('恢复标签页', () => undefined)
    endWorkspaceSwitchTrace(id, 'succeeded')
    expect(seen).toEqual(['begin'])
    const phases = recordSwitchTrace.mock.calls.map(([input]) => `${input.phase}:${input.stage}`)
    expect(phases).toEqual([
      'event:开始切换本地项目',
      'begin:读取目标项目快照',
      'end:读取目标项目快照',
      'begin:恢复标签页',
      'end:恢复标签页',
      'event:结束：succeeded',
    ])
    expect(new Set(recordSwitchTrace.mock.calls.map(([input]) => input.switchId))).toEqual(
      new Set([id]),
    )
  })

  it('gives up on a step that never returns instead of waiting forever', async () => {
    vi.useFakeTimers()
    const id = beginWorkspaceSwitchTrace('切换本地项目', '/p')
    const pending = traceSwitchStep('主进程提交当前项目', () => new Promise<never>(() => {}), {
      timeoutMs: 1_000,
    })
    const assertion = expect(pending).rejects.toBeInstanceOf(WorkspaceSwitchStepTimeoutError)
    await vi.advanceTimersByTimeAsync(1_000)
    await assertion
    endWorkspaceSwitchTrace(id, 'failed')
    expect(recordSwitchTrace.mock.calls.map(([input]) => input.phase)).toContain('timeout')
  })

  it('records nothing and adds no limit outside a switch', async () => {
    await expect(traceSwitchStep('x', () => Promise.resolve(2))).resolves.toBe(2)
    expect(recordSwitchTrace).not.toHaveBeenCalled()
  })
})
