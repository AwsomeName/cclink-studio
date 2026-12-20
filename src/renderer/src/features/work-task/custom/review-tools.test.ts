import { it, expect } from 'vitest'
import {
  template,
  sample,
  makeInput,
  parseRequirements,
  limits,
  parseRows,
  localEdit,
} from './review-tools'
import {
  freshReview,
  ranked,
  missing,
  reviewReport,
  changeLimits,
} from '@shared/work-task/custom-review'
const rules = template('quote')
const input = () =>
  makeInput({ id: crypto.randomUUID(), version: 1, rules }, sample(rules), '粘贴', '')
it('ranks without choosing, removes stale choices and requires manual recheck', () => {
  const r = freshReview(input())
  expect(ranked(r)).toEqual([0, 1])
  expect(missing(r)).toContain('至少')
  r.progress.items[0].picked = true
  r.progress.items[0].notes[0] = '已核对'
  const n = changeLimits(r, 90, 8)
  expect(ranked(n)).toEqual([1])
  expect(n.progress.items[0].picked).toBe(false)
  expect(r.progress.items[0].picked).toBe(true)
  const again = changeLimits(n, 90, 10)
  again.progress.items[0].picked = true
  expect(missing(again)).toContain('重新核对')
  const none = changeLimits(again, 60, 8)
  expect(missing(none)).toContain('原因')
  none.progress.empty = '都超出预算'
  expect(missing(none)).toBe('')
  expect(reviewReport('比选', none)).toContain('都超出预算')
})
it('parses prices and deadlines without prefix matches or silent partial input', () => {
  expect(parseRows('华南，1,000，6', rules)[0].price).toBe(1000)
  for (const s of ['A,10元abc,3', 'B，100，2.5', 'B，10，0', 'C，1,00，3', 'D,12e3,5'])
    expect(() => parseRows(s, rules)).toThrow()
  expect(
    localEdit('创建『供应商比选』，比较报价和交期，用散点图标出入围厂家，最后生成比选报告'),
  ).toEqual(rules)
  expect(parseRequirements('交期不得超过 7 天，需提供发票')).toEqual({
    result: { days: 7 },
    notes: '需提供发票',
  })
  for (const value of ['预算 10 天', '交期 20 元', '单价 3 天'])
    expect(() => limits(value)).toThrow('单位不匹配')
  expect(limits('交期不得超过 7 天')).toEqual({ days: 7 })
  expect(() => limits('预算 100 元，预算 90 元')).toThrow()
})
it('creates arbitrary review modes and edits exact fields without changing old rules', () => {
  const old = localEdit('创建「周会复盘」，按类别分组，导出行动清单')!
  const next = localEdit('新增字段「负责人」，必填', old)!
  expect(next.fields[1]).toEqual({ name: '负责人', required: true })
  expect(old.fields).toHaveLength(1)
  expect(localEdit('负责人改成选填', next)?.fields[1].required).toBe(false)
  expect(() => localEdit('人改成选填', next)).toThrow()
  expect(localEdit('如果预算改成 10 元呢？', rules)).toBeNull()
})
