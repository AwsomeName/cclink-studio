import { it, expect, vi } from 'vitest'
import { reviewChat } from './review-chat'
import {
  freshReview,
  type ModeRules,
  type ReviewPrompt,
} from '../../shared/work-task/custom-review'
const rules: ModeRules = {
  name: '选型',
  kind: 'quote',
  priority: 'days',
  group: false,
  output: '采购建议',
  instructions: '',
  fields: [{ name: '备注', required: false }],
  price: 100,
  days: 10,
}
const base: ReviewPrompt = {
  root: '/local/project',
  history: [],
  request: '创建选型模式',
  context: { kind: 'customize', rules: null },
}
const work: ReviewPrompt = {
  ...base,
  request: '推荐一家',
  context: {
    kind: 'work',
    review: freshReview({
      mode: { id: crypto.randomUUID(), version: 2, rules },
      source: '粘贴',
      request: '',
      rows: [
        { name: 'A', category: '', price: 78, days: 11 },
        { name: 'B', category: '', price: 85, days: 8 },
      ],
    }),
  },
}
it('sends only the selected scope and accepts a typed mode', async () => {
  const generate = vi.fn(async (_prompt: string) => JSON.stringify({ reply: '按交期筛选', rules }))
  expect((await reviewChat(base, generate)).rules).toEqual(rules)
  expect(generate.mock.calls[0][0]).not.toContain('/local/project')
  await expect(reviewChat({ ...base, request: '如果改了会怎样？' }, generate)).rejects.toThrow(
    '保留',
  )
  await expect(reviewChat(work, generate)).rejects.toThrow('保留')
})
it('rejects executable data, invalid JSON and ineligible recommendations', async () => {
  const reply = (row: number) => async () =>
    JSON.stringify({ reply: '推荐', suggestion: { row, note: '按时' } })
  expect((await reviewChat(work, reply(1))).suggestion?.row).toBe(1)
  for (const index of [0, 2]) await expect(reviewChat(work, reply(index))).rejects.toThrow('范围')
  await expect(reviewChat(base, reply(1))).rejects.toThrow('范围')
  for (const raw of [
    'maybe',
    JSON.stringify({ reply: '好', rules: { ...rules, script: 'return 0' } }),
  ])
    await expect(reviewChat(base, async () => raw)).rejects.toThrow('格式')
})
