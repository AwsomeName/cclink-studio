import { rollupObject } from './rollup-json'
import { expect, it, vi } from 'vitest'
import type { RollupRun } from '../../shared/project-rollup'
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
function setup(base: string) {
  const controller = new AbortController()
  const invoke = vi.fn(async (slot: string, data: { markdown?: string; outline?: unknown[] }) => {
    if (slot === 'agy') throw Error('timeout')
    return JSON.stringify(
      data.outline
        ? { order: data.outline.map((_, i) => i) }
        : { markdown: data.markdown?.replaceAll('重复进展', '验证完成') },
    )
  })
  const run = { attempts: [] } as unknown as RollupRun
  const start = () =>
    rewrite({
      base,
      run,
      signal: controller.signal,
      rules: '按进展排序',
      order: ['agy', 'codex', 'claude-local'],
      progress: async () => {},
      generate: (req) => {
        expect(req.timeoutMs).toBe(300_000)
        return runText(
          req,
          async () => {},
          async (slot) => ({
            text: await invoke(slot, JSON.parse(req.prompt.split('\n').at(-1)!)),
          }),
        )
      },
    })
  return { start, invoke, controller }
}
it('uses one whole-document call up to the threshold and never sends sensitive sources', async () => {
  const { start, invoke } = setup((before + '\n').padEnd(10_000, '实'))
  expect((await start()).markdown).toContain('验证完成')
  expect(invoke.mock.calls.map(([s]) => s)).toEqual(['agy', 'codex'])
  const secret = setup(before + '\npassword=ThisIsFake12345')
  await expect(secret.start()).rejects.toThrow('敏感')
  expect(secret.invoke).not.toHaveBeenCalled()
})
it('splits a long table on rows, preserves original failed blocks and only switches once', async () => {
  const body =
    intro +
    '## 项目\n' +
    header +
    '|产品|重复进展|计划|\n'.repeat(4800) +
    '## 尾部\n' +
    header +
    '|产品|重复进展|发布|\n'
  const { start, invoke } = setup(body)
  invoke
    .mockRejectedValueOnce(Error())
    .mockResolvedValueOnce('{"order":[0,2,1]}')
    .mockResolvedValueOnce(JSON.stringify({ markdown: intro }))
    .mockResolvedValueOnce('{"markdown":"删掉计划"}')
  const result = await start()
  expect(result.markdown).toContain('重复进展|发布')
  expect(result.markdown.indexOf('尾部')).toBeLessThan(result.markdown.indexOf('## 项目'))
  expect(result.warnings).toHaveLength(1)
  expect(result.markdown.match(/验证完成/g)).toHaveLength(4800)
  expect(
    invoke.mock.calls
      .slice(1)
      .every(([slot, data]) => slot === 'codex' && (data.markdown?.length ?? 0) <= 10_000),
  ).toBe(true)
})
it('refuses all-failed candidates and propagates cancellation', async () => {
  const bad = setup(before)
  bad.invoke.mockResolvedValue('{}')
  await expect(bad.start()).rejects.toThrow('全部')
  const cancelled = setup(before)
  cancelled.invoke.mockImplementationOnce(async () => {
    cancelled.controller.abort()
    return '{}'
  })
  await expect(cancelled.start()).rejects.toThrow()
  expect(cancelled.invoke).toHaveBeenCalledTimes(1)
})

it('reads a unique response wrapped in prose with braces in strings', async () => {
  const { start, invoke } = setup(before)
  invoke.mockResolvedValueOnce('说明\n' + JSON.stringify({ markdown: before }) + '\n以上为整理结果')
  expect((await start()).markdown).toBe(before)
  expect(rollupObject('说明 {"text":"} {","nested":{"key":1}} 后记')).toMatchObject({ text: '} {' })
  for (const text of ['{} {}', '{"a":', '[{}]', '{{}', '{} {', '{} }', '说明'])
    expect(() => rollupObject(text)).toThrow()
})

it('lets long documents place pending items into their destination section', async () => {
  const large =
    intro +
    '## 其他\n' +
    '内容'.repeat(4700) +
    '\n\n## 产品\n' +
    header +
    '|应用|开始|下一步|\n\n## 待归类进展\n- 进展'.padEnd(680, ' ')
  const { start, invoke } = setup(large)
  const result = await start()
  expect(result.warnings).toEqual([])
  expect(
    invoke.mock.calls.some(
      ([, data]) => data.markdown?.includes('## 产品') && data.markdown.includes('## 待归类进展'),
    ),
  ).toBe(true)
})
