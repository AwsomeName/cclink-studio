import { describe, expect, it } from 'vitest'
import { applyAmendment, proposalProblem, revisable } from './amendment'
import type { Research } from './research'

const plan = { scope: '表达研究', output: '简报', repos: ['a/b'] }
const block = {
  kind: 'sources' as const,
  reason: '仓库里没有 SII 定义',
  outcomes: [],
  gaps: [{ text: 'SII 定义', why: '要查文献', required: true }],
  at: 1,
}
const stopped = (patch: Partial<Research> = {}): Research => ({
  plan,
  phase: 'decide',
  chat: [],
  log: [],
  docs: [],
  report: null,
  block,
  ...patch,
})

describe('agreement revisions', () => {
  it('is only possible after Owner stopped or delivered with gaps', () => {
    expect(revisable(stopped())).toBe(true)
    expect(revisable(stopped({ block: undefined }))).toBe(false)
    expect(revisable(stopped({ phase: 'checking' }))).toBe(false)
    expect(
      revisable(
        stopped({
          phase: 'done',
          block: undefined,
          report: {
            conclusion: 'x',
            items: [{ repo: 'a/b', finding: 'f', quote: '原文一句话' }],
            gaps: block.gaps,
          },
        }),
      ),
    ).toBe(true)
  })

  it('keeps every agreed source and lets a sources revision only add sources', () => {
    const at = 2
    expect(proposalProblem(stopped())).toContain('没有等待确认')
    const dropped = { kind: 'goal' as const, plan: { ...plan, repos: ['c/d'] }, why: 'x', at }
    expect(proposalProblem(stopped({ proposal: dropped }))).toContain('不能去掉')
    const reworded = {
      kind: 'sources' as const,
      plan: { ...plan, scope: '缩小', web: { limit: 20 } },
      why: 'x',
      at,
    }
    expect(proposalProblem(stopped({ proposal: reworded }))).toContain('不能改范围')
    const nothing = { kind: 'sources' as const, plan, why: 'x', at }
    expect(proposalProblem(stopped({ proposal: nothing }))).toContain('没有增加')
    const lower = { kind: 'sources' as const, plan: { ...plan, web: { limit: 5 } }, why: 'x', at }
    expect(
      proposalProblem(stopped({ plan: { ...plan, web: { limit: 20 } }, proposal: lower })),
    ).toContain('联网次数')
  })

  it('applies a revision once, keeping the evidence and recording what it fills', () => {
    const r = stopped({
      proposal: { kind: 'sources', plan: { ...plan, web: { limit: 20 } }, why: '查文献', at: 2 },
    })
    applyAmendment(r, 3)
    expect(r.plan?.web).toEqual({ limit: 20 })
    expect(r.phase).toBe('checking')
    expect(r.block).toBeUndefined()
    expect(r.amendments).toEqual([
      { at: 3, kind: 'sources', text: '增加来源：公开网页 · 最多 20 次；只补：SII 定义' },
    ])
    expect(r.log.at(-1)).toBe('你确认约定修订 v2：增加来源：公开网页 · 最多 20 次；只补：SII 定义')
    expect(() => applyAmendment(r, 4)).toThrow('没有等待确认')
  })
})
