import { deriveAffairPresentation } from '@shared/owner/affair-presentation'
import { describe, expect, it, vi } from 'vitest'

const calls: string[] = []
const { sendDraft, discuss } = vi.hoisted(() => ({ sendDraft: vi.fn(), discuss: vi.fn() }))
vi.mock('./research-work', () => {
  const rec = (name: string) => async () => {
    calls.push(name)
  }
  return {
    confirmAmendment: rec('confirmAmendment'),
    confirmResearch: rec('confirmResearch'),
    continueSameSources: rec('continueSameSources'),
    converse: sendDraft,
    declineSkip: rec('declineSkip'),
    deliverPartial: rec('deliverPartial'),
    grantSkip: rec('grantSkip'),
    proposeSources: rec('proposeSources'),
    research: rec('research'),
    unfinishedWorker: () => false,
  }
})
vi.mock('./owner-workbench', () => ({
  openOwnerAffair: () => calls.push('open'),
  discussAffair: discuss,
}))
vi.mock('./owner-view-store', () => ({
  useOwnerView: { getState: () => ({ open: () => calls.push('openFile'), showSection: () => {} }) },
}))

const { affairAsk: askWithView } = await import('./owner-quick-actions')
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
const affairAsk = (a: Affair, running: boolean) =>
  askWithView(a, deriveAffairPresentation(a, { now: 1, runtimeBusy: running }))
const labels = (a: Affair, running = false) => affairAsk(a, running)?.actions.map((x) => x.label)

describe('what an affair needs from you, answered in place', () => {
  it('asks nothing while it runs or is paused', () => {
    expect(affairAsk(base({}), true)).toBeNull()
    expect(affairAsk(base({ paused: { at: 1, reason: '你暂停了' } }), false)).toBeNull()
  })

  it('starts drafting with the original goal for an empty history and mounts a clarification without sending', async () => {
    const a = base({
      confirmed: false,
      goal: '比较两个项目',
      research: research({ phase: 'draft' }),
    })
    await affairAsk(a, false)!.actions[0].run()
    expect(sendDraft).toHaveBeenLastCalledWith(a.id, a.goal)
    a.research!.chat = [{ who: '你', text: a.goal, answer: '你希望对比哪两个项目？' }]
    await affairAsk(a, false)!.actions[0].run()
    expect(discuss).toHaveBeenLastCalledWith(a.id)
    await affairAsk(a, false)!.actions[1].run()
    expect(sendDraft).toHaveBeenLastCalledWith(a.id, '请根据我的要求生成调研约定草稿。')
  })
  it('confirms a drafted agreement in one click', async () => {
    const a = base({
      confirmed: false,
      research: research({
        phase: 'ready',
        plan: { scope: 's', output: 'o', repos: ['org/repo'] },
      }),
    })
    const ask = affairAsk(a, false)!
    expect(ask.tone).toBe('red')
    expect(labels(a)).toEqual(['确认约定并开始', '去主聊天修改'])
    calls.length = 0
    await ask.actions[0].run()
    expect(calls).toEqual(['confirmResearch'])
  })

  it('offers a scoped source proposal or partial delivery', () => {
    const rounds = base({
      research: research({ phase: 'decide', block: { kind: 'rounds', gaps: [] } as never }),
    })
    expect(labels(rounds)).toEqual(['按原来源再查一轮', '按现有证据先交付'])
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
    expect(labels(web)).toEqual(['补充来源并继续', '按现有证据先交付'])
    expect(affairAsk(web, false)!.actions.find((x) => x.primary)?.label).toBe('补充来源并继续')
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
    expect(affairAsk(a, false)!.detail).toContain('~/资料/去年定价复盘.md')
    expect(labels(a)).toEqual(['允许读取并补查', '不需要'])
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
    expect(labels(a)).toEqual(['从断点继续'])
  })
})
