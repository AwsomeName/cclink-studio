import { describe, expect, it } from 'vitest'
import type { Affair } from './affair'
import { freshResearch } from './research-model'
import { affairSteps } from './affair-plan'
import {
  agreementVersion,
  flowLanes,
  flowSteps,
  focusStep,
  lifecycleStage,
  logKind,
} from './affair-flow'

const base = (patch: Partial<Affair> = {}, research = {}): Affair => ({
  id: '11111111-1111-4111-8111-111111111111',
  title: 't',
  goal: 'g',
  sources: [],
  confirmed: false,
  updated: 0,
  attempt: null,
  run: null,
  issue: '',
  result: null,
  method: null,
  research: { ...freshResearch(), ...research },
  directory: { path: '/x', revision: 1, files: [] },
  ...patch,
})
const plan = { scope: 's', output: 'o', repos: ['lowRISC/ibex'] }

describe('agreement and flow', () => {
  it('draws a draft agreement with a planned step between Owner and delivery', () => {
    const a = base({}, { plan, phase: 'ready' })
    const flow = flowSteps(a, affairSteps(a, { active: false }))
    expect(flow.map((s) => [s.key, s.lane, s.planned])).toEqual([
      ['owner', 'owner', false],
      ['planned-read', 'w:?', true],
      ['deliver', 'studio', true],
    ])
    expect(flowLanes(a, flow).map((l) => l.label)).toEqual(['Owner', '执行', 'Studio'])
    expect(agreementVersion(a)).toEqual({ current: 0, draft: 1 })
    expect(lifecycleStage(a)).toBe(1)
    expect(focusStep(flow)?.key).toBe('owner')
  })

  it('marks Owner additions, puts each session in its own lane and counts versions', () => {
    const a = base(
      { confirmed: true },
      {
        plan,
        phase: 'reading',
        amendments: [{ at: 1, kind: 'sources', text: '增加来源' }],
        proposal: { kind: 'sources', plan, why: 'w', at: 2 },
        workers: [
          { key: 'a', purpose: 'p', reason: 'r', openedAt: 0, agent: 'codex' },
          { key: 'b', purpose: 'p', reason: 'r', openedAt: 0 },
        ],
        decisions: [
          { kind: 'read', reason: '先读', worker: 'a', workerReturned: true },
          { kind: 'more', reason: '缺 SII 证据', worker: 'b' },
        ],
      },
    )
    const flow = flowSteps(a, affairSteps(a, { active: true }))
    expect(flow.map((s) => [s.lane, s.origin])).toEqual([
      ['owner', 'agreed'],
      ['w:a', 'agreed'],
      ['w:b', 'added'],
      ['studio', 'agreed'],
    ])
    expect(flow[2].reason).toBe('缺 SII 证据')
    expect(flowLanes(a, flow).map((l) => l.label + ' ' + l.sub)).toEqual([
      'Owner 未记录',
      '执行 A Codex',
      '执行 B p',
      'Studio 读取 · 核验，不用模型',
    ])
    expect(agreementVersion(a)).toEqual({ current: 2, draft: 3 })
    expect(focusStep(flow)?.key).toBe('d1')
    expect(focusStep(flow, ['deliver'])?.key).toBe('deliver')
    expect(lifecycleStage(a)).toBe(2)
  })

  it('shows an added step in its withdraw window, and a withdrawn one as never run', () => {
    const d = { kind: 'more' as const, reason: '缺 SII', worker: 'a' }
    const held = base(
      { confirmed: true },
      { plan, phase: 'reading', decisions: [{ ...d, holdUntil: 9 }] },
    )
    const [, step] = flowSteps(held, affairSteps(held, { active: true }))
    expect(step).toMatchObject({
      state: 'todo',
      holdUntil: 9,
      note: '派出前可撤回',
      origin: 'added',
    })
    expect(step.run).toBeUndefined()
    // After an interruption the window has no timer; the step is not drawn as held.
    const [, stale] = flowSteps(held, affairSteps(held, { active: false }))
    expect(stale.holdUntil).toBeUndefined()
    const gone = base(
      { confirmed: true },
      { plan, phase: 'checking', decisions: [{ ...d, withdrawn: true }] },
    )
    const [, out] = flowSteps(gone, affairSteps(gone, { active: true }))
    expect(out).toMatchObject({ state: 'skip', stateLabel: '已撤回', note: '你已撤回，未派出' })
    expect(focusStep([out])).toBeUndefined()
  })

  it('reaches done only when the deliverable is saved', () => {
    const done = base({ confirmed: true }, { plan, phase: 'done' })
    expect(lifecycleStage(done)).toBe(4)
    expect(
      lifecycleStage({ ...done, directory: { path: '/x', revision: 1, files: [], error: 'e' } }),
    ).toBe(3)
  })

  it('classifies record lines for the filters', () => {
    expect(logKind('你确认约定修订 v2：增加来源')).toBe('agree')
    expect(logKind('你允许读取 notes.md（仅本事务、只读）')).toBe('wait')
    expect(logKind('notes.md 读取失败：权限不足')).toBe('fail')
    expect(logKind('执行会话 A 已接收本轮委托')).toBe('flow')
  })
})
