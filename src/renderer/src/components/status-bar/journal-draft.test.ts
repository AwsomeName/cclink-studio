import { describe, expect, it } from 'vitest'
import { buildDraftPrompt, parseJournalDraft, type JournalRow } from './journal-draft'

const rows: JournalRow[] = [
  {
    group: '硬件',
    name: '主板 v2 改版',
    goal: '12/10 投板',
    progress: 'Layout 已完成',
    plan: '出 Gerber',
  },
  { group: '硬件', name: 'FPC 走线', goal: '', progress: '等结构', plan: '' },
]

describe('journal draft', () => {
  it('asks for a ticketed JSON reply with only the given data', () => {
    const prompt = buildDraftPrompt('t-1', {
      project: 'air-app',
      message: '更新 BOM',
      files: [{ path: 'hardware/bom.md', status: 'M' }],
      diffs: [{ path: 'hardware/bom.md', text: '+| C12 | 10uF |' }],
      rows,
    })
    expect(prompt).toContain('"ticket":"t-1"')
    expect(prompt).toContain('不要调用任何工具')
    expect(prompt).toContain('"commitMessage":"更新 BOM"')
    expect(prompt).toContain('主板 v2 改版')
    expect(prompt).not.toContain('出 Gerber')
  })

  it('keeps only real, changed rows from the reply for this ticket', () => {
    const reply = JSON.stringify({
      ticket: 't-1',
      done: '  更新 BOM：补 C12\n位号 ',
      updates: [
        { group: '硬件', name: '主板 v2 改版', progress: 'Layout 已完成，BOM 已补 C12' },
        { group: '硬件', name: '主板v2改版', progress: '重复' },
        { group: '硬件', name: 'FPC 走线', progress: '等结构' },
        { group: '软件', name: '不存在', progress: 'x' },
      ],
    })
    const draft = parseJournalDraft(['```json\n' + reply + '\n```'], 't-1', rows)
    expect(draft).toEqual({
      done: '更新 BOM：补 C12 位号',
      updates: [
        {
          group: '硬件',
          name: '主板 v2 改版',
          before: 'Layout 已完成',
          progress: 'Layout 已完成，BOM 已补 C12',
        },
      ],
    })
  })

  it('ignores replies to other tickets and non-JSON text', () => {
    const old = JSON.stringify({ ticket: 'old', done: '旧的', updates: [] })
    expect(parseJournalDraft([old, '好的，我来起草'], 't-2', rows)).toBeNull()
    const wrapped = '结果如下：' + JSON.stringify({ ticket: 't-2', done: '新的' }) + ' 完成'
    expect(parseJournalDraft([wrapped], 't-2', rows)).toEqual({ done: '新的', updates: [] })
  })
})
