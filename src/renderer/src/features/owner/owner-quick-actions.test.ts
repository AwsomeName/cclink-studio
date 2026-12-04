import { describe, expect, it, vi } from 'vitest'

const calls: string[] = []
vi.mock('./research-work', () => {
  const rec = (name: string) => async () => {
    calls.push(name)
  }
  return {
    confirmAmendment: rec('confirmAmendment'),
    confirmResearch: rec('confirmResearch'),
    continueSameSources: rec('continueSameSources'),
    converse: rec('converse'),
    declineSkip: rec('declineSkip'),
    deliverPartial: rec('deliverPartial'),
    grantSkip: rec('grantSkip'),
    proposeSources: rec('proposeSources'),
    research: rec('research'),
    unfinishedWorker: () => false,
  }
})
vi.mock('./owner-workbench', () => ({ openOwnerAffair: () => calls.push('open') }))
vi.mock('./owner-view-store', () => ({
  useOwnerView: { getState: () => ({ open: () => calls.push('openFile') }) },
}))

const { affairAsk } = await import('./owner-quick-actions')
import type { Affair } from './affair'

const research = (over: Partial<NonNullable<Affair['research']>>) =>
  ({ plan: null, phase: 'reading', chat: [], log: [], docs: [], report: null, ...over }) as never
const base = (over: Partial<Affair>): Affair =>
  ({
    id: crypto.randomUUID(),
    title: '调研',
    goal: '调研',
    sources: [],
    confirmed: true,
    updated: 1,
    attempt: null,
    run: null,
    issue: '',
    result: null,
    method: null,
    ownerId: 'o',
    research: research({}),
    ...over,
  }) as Affair
const labels = (a: Affair, running = false) => affairAsk(a, running)?.actions.map((x) => x.label)

describe('what an affair needs from you, answered in place', () => {
  it('asks nothing while it runs or is paused', () => {
    expect(affairAsk(base({}), true)).toBeNull()
    expect(affairAsk(base({ paused: { at: 1, reason: '你暂停了' } }), false)).toBeNull()
  })

  it('confirms a drafted agreement in one click', async () => {
    const a = base({ confirmed: false, research: research({ phase: 'ready', plan: {} as never }) })
    const ask = affairAsk(a, false)!
    expect(ask.tone).toBe('red')
    expect(labels(a)).toEqual(['确认约定，开始', '先看约定'])
    calls.length = 0
    await ask.actions[0].run()
    expect(calls).toEqual(['confirmResearch'])
  })

  it('offers the block choices, keeping going online inside the affair', () => {
    const rounds = base({
      research: research({ phase: 'decide', block: { kind: 'rounds', gaps: [] } as never }),
    })
    expect(labels(rounds)).toEqual(['按原来源再查一轮', '按现有证据交付', '去拍板'])
    const web = base({
      research: research({
        phase: 'decide',
        block: {
          kind: 'sources',
          gaps: [],
          proposal: { repos: [], folders: [], web: true, why: 'x' },
        } as never,
      }),
    })
    expect(labels(web)).toEqual(['按现有证据交付', '去拍板'])
    expect(affairAsk(web, false)!.actions.find((x) => x.primary)?.label).toBe('去拍板')
  })

  it('lets you allow or drop a skipped file', () => {
    const skip = {
      id: crypto.randomUUID(),
      kind: 'file',
      path: '~/资料/去年定价复盘.md',
      why: 'timeout',
      at: 1,
      status: 'skipped',
    }
    const a = base({ research: research({ phase: 'decide', skips: [skip] as never }) })
    expect(affairAsk(a, false)!.detail).toBe('去年定价复盘.md')
    expect(labels(a)).toEqual(['允许读取', '不需要', '去看看'])
  })

  it('shows a delivery as gray news with its report', async () => {
    const a = base({
      research: research({ phase: 'done' }),
      directory: { reportFile: '调研报告.md', files: [], revision: 1 } as never,
    })
    const ask = affairAsk(a, false)!
    expect(ask.tone).toBe('gray')
    calls.length = 0
    await ask.actions[0].run()
    expect(calls).toEqual(['open', 'openFile'])
  })

  it('sends an interrupted run back to work', () => {
    const a = base({ research: research({ phase: 'reading' }) })
    expect(labels(a)).toEqual(['从这里继续', '去看看'])
  })
})
