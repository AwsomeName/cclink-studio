import { expect, it, vi } from 'vitest'
import type { RollupRun } from '../../shared/project-rollup'
import { weekStart } from './rollup-synthesis'
import { runText } from '../agent/text-runtime'
import { rewrite, preservesRewrite } from './rollup-rewrite'
const header = '|事项|进展记录|计划|\n|---|---|---|\n'
const a = '## 甲\n' + header + '|产品|完成 ![图](../../assets/a.png)（report/product）|测试|\n'
const b = '## 乙\n' + header + '|产品|重复进展|发布|\n'
const intro = '# 文档\n手写 [计划](doc.md)\n'
const before = intro + a + b
it('allows a new week, new plans, regrouping and changed captions but protects images and structure', () => {
  const old = before + '\n## 本周重点（12 月 21 日起）\n### 开发计划\n- 过期\n## 待归类进展\n- 资料'
  const after =
    '# 决策\n## 本周重点（12 月 28 日起）\n### 开发计划\n- 试用新方案\n## 产品\n' +
    header +
    '|上线|合并资料 ![新说明](../../assets/a.png)|试用|'
  expect(preservesRewrite(old, after)).toBe(true)
  for (const bad of [
    '',
    '   ',
    after.replace('a.png', 'b.png'),
    after.replace('|试用|', '|'),
    after.replace('|---|---|---|', ''),
    after + '\n~~~\n未闭合',
    after + '\npassword=ThisIsFake12345',
  ]) {
    expect(preservesRewrite(old, bad), bad).toBe(false)
  }
  expect(preservesRewrite(old, after.replace('![新说明]', '[新说明]'))).toBe(false)
  expect(preservesRewrite('# 图\n<img src="a.jpg">', '# 图\n无')).toBe(false)
  expect(preservesRewrite('# 图\n![图][a]\n\n[a]: a.jpg', '# 图\n![图](a.jpg)')).toBe(true)
})
const response = (markdown: string) => JSON.stringify({ markdown, sources: [], review: [] })
function setup(base: string, answer: string) {
  const controller = new AbortController()
  const invoke = vi.fn(async (slot: string) => {
    if (slot === 'agy') throw Error('timeout')
    return answer
  })
  const start = () =>
    rewrite({
      base,
      rules: '按规则编写',
      signal: controller.signal,
      order: ['agy', 'codex', 'claude-local'],
      run: { date: '2027-01-01', attempts: [] } as unknown as RollupRun,
      materials: { profiles: [], reports: [], pending: [] },
      generate: (req) => {
        expect(req.timeoutMs).toBe(300_000)
        const data = JSON.parse(req.prompt.split('\n').at(-1)!)
        expect(data.markdown).toBe(base)
        expect(data.weekStart).toBe('2026-12-28')
        if (data.candidate)
          return Promise.resolve({
            text: '{"issues":[]}',
            engine: { slot: 'codex', ms: 1 },
            attempts: [],
          })
        return runText(
          req,
          async () => {},
          async (slot) => ({ text: await invoke(slot) }),
        )
      },
    })
  return { invoke, start, controller }
}
it('reads even a long single row and distant legacy entries together, accepting semantic compression', async () => {
  const full = before + '长'.repeat(60000) + '\n## 待归类进展\n原始材料'
  const after = intro + '## 已整合\n新计划 ![新图注](../../assets/a.png)'
  const { invoke, start } = setup(full, '说明\n' + response(after) + '\n完毕')
  expect((await start()).markdown.trim()).toBe(after)
  expect(invoke.mock.calls.map(([s]) => s)).toEqual(['agy', 'codex'])
  expect(weekStart('2027-01-04')).toBe('2027-01-04')
})
it('does not send secrets or retry cancellations', async () => {
  const secret = setup(before + 'password=DoNotSend1234', '{}')
  await expect(secret.start()).rejects.toThrow('敏感')
  expect(secret.invoke).not.toHaveBeenCalled()
  const cancel = setup(before, '{}')
  cancel.invoke.mockImplementationOnce(async () => {
    cancel.controller.abort()
    return '{}'
  })
  await expect(cancel.start()).rejects.toThrow()
  expect(cancel.invoke).toHaveBeenCalledTimes(1)
})
it.each([
  '（report/app）',
  '\n## 待归类进展',
  '![图](https://invalid/new.png)',
  'password=DoNotSend1234',
])('rejects unsafe or unfinished full documents: %s', async (bad) => {
  const { start } = setup(intro, response(intro + bad))
  await expect(start()).rejects.toThrow()
})
