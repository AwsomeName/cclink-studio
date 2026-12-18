import { expect, it } from 'vitest'
import { homeTarget, parseStudioHome } from './studio-home-document'
it('keeps work, evidence and acceptance together when sorting and moving undated stages last', () => {
  const home = parseStudioHome(
    '# Studio\n\n介绍\n\n## 开发计划\n\n> 排期建议\n\n### 待排期 · 以后\n\n- 设计\n\n### 2027-04-01 · 春天\n\n### 2026-12-31 · 首页 · 当前\n\n- 读取\n- 刷新\n\n**验收** 修改并保存\n\n[依据](docs/a.md) · [资料](b.md)\n\n## 项目待办\n\n- [录屏](test.md) · 核对时长\n\n## 快捷入口\n\n- 启动 · \x60pnpm dev\x60',
  )
  expect(home.warnings).toEqual([])
  expect(home.stages.map((s) => s.name)).toEqual(['首页', '春天', '以后'])
  expect(home.stages[0]).toMatchObject({
    current: true,
    work: ['读取', '刷新'],
    acceptance: '修改并保存',
    links: [{ target: 'docs/a.md' }, { target: 'b.md' }],
  })
  expect(home.groups.get('项目待办')?.[0].text).toBe('核对时长')
  expect(home.groups.get('快捷入口')?.[0].command).toBe('pnpm dev')
})
it('reports malformed documents without guessing a date or routing unsafe links', () => {
  const doc = parseStudioHome(
    '## 开发计划\n\n### 2026-02-30 · A · 当前\n\n### 待排期 · B · 当前\n\n## 未知\n\n- [坏链接](../secret)',
  )
  expect(doc.warnings.length).toBeGreaterThanOrEqual(5)
  expect(doc.stages[0].date).toBe('')
  for (const raw of [
    'javascript:run',
    'data:text/html,a',
    'https://user:pw@host/',
    '%2e%2e%2fsecret',
    '//host',
    '..\\secret',
    '/tmp/x',
  ])
    expect(homeTarget(raw)).toBeUndefined()
  expect(homeTarget('docs/%E7%9B%AE%E5%BD%95.md')).toBe('docs/目录.md')
})
