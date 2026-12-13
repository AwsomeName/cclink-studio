import { describe, expect, it } from 'vitest'
import { compactOwnerDispatchText } from './dispatch-record'

const instructions = '你是本事务 Owner。依据目标和约定的交付物，自行判断下一步。'
const tail = '只输出 JSON 对象，附上顶层字段 ticket="t-1"。'
function dispatch(planChars: number): string {
  const plan = JSON.stringify({
    goal: '对比 Ibex 和 PicoRV32',
    plan: { notes: 'x'.repeat(planChars) },
  })
  return [instructions, plan, tail].join('\n')
}

describe('compactOwnerDispatchText', () => {
  it('keeps ordinary dispatches unchanged', () => {
    const text = [instructions, JSON.stringify({ goal: '短目标' }), tail].join('\n')
    expect(compactOwnerDispatchText(text)).toBe(text)
  })

  it('keeps the instructions and goal but not the bulk plan', () => {
    const text = dispatch(120_000)
    const kept = compactOwnerDispatchText(text)
    expect(kept).toContain(instructions)
    expect(kept).toContain(tail)
    expect(kept).toContain('交办目标：对比 Ibex 和 PicoRV32')
    expect(kept).toMatch(/交办上下文 JSON 共 [\d,]+ 字，已发送给 Agent，会话中不保存/)
    expect(kept).not.toContain('xxxxxxxx')
  })

  it('stays the same size however large the plan grows', () => {
    const small = compactOwnerDispatchText(dispatch(20_000)).length
    const huge = compactOwnerDispatchText(dispatch(2_000_000)).length
    expect(Math.abs(huge - small)).toBeLessThan(10)
    expect(huge).toBeLessThan(1000)
  })

  it('cuts long non-JSON lines and caps the whole message', () => {
    const kept = compactOwnerDispatchText(['开头', 'y'.repeat(50_000)].join('\n'))
    expect(kept.startsWith('开头\n' + 'y'.repeat(2000) + '…〔另有 48,000 字')).toBe(true)
    const many = compactOwnerDispatchText(
      Array.from({ length: 40 }, () => 'z'.repeat(1900)).join('\n'),
    )
    expect(many.length).toBeLessThan(8100)
  })
})
