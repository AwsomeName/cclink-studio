import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import { parseProjectHome, homeTabs } from '@shared/project-home-v2'
import { homeLayout } from './home-layout'

const sample = readFileSync('docs/design/studio-home-v2-2026-12-21/STUDIO_HOME.md', 'utf8')
const table = '| 主题 | 数量 |\n| --- | --- |\n| 新闻 | 2 |'
const header = '| 页签 | 小节 | 内容 | 显示为 |\n| --- | --- | --- | --- |\n'
it('preserves all modules when reordering the overview and follows custom tab order', () => {
  const d = parseProjectHome(sample)
  const layout = homeLayout(undefined, d)
  expect(layout.pages.map((p) => p.label)).toEqual(homeTabs)
  const reordered = parseProjectHome(
    sample.replace('## 项目概览', '## 最新消息\n\n新闻\n\n## 项目概览'),
  )
  const changed = homeLayout(header + '| 项目概览 | 开发计划 | 概览模块 | 侧栏 |', reordered)
  expect(changed.warnings).toEqual([])
  expect(changed.pages.map((p) => p.label)).toEqual(['最新消息', ...homeTabs])
  expect(changed.columns.侧栏).toEqual(['开发计划', ...layout.columns.侧栏])
  expect(changed.columns.主栏).toEqual(layout.columns.主栏.filter((m) => m !== '开发计划'))
})
it('keeps custom Markdown outside v2 business parsing and original line references intact', () => {
  const raw = sample.replace(
    '## 研发进度',
    '## 发布会\n\n### 内容\n\n' + table + '\n\n```md\n## 研发进度\n```\n\n## 研发进度',
  )
  const d = parseProjectHome(raw)
  expect(d.pages[1].name).toBe('发布会')
  expect(d.pages).toHaveLength(9)
  expect(d.work.map((w) => w.status)).toEqual(parseProjectHome(sample).work.map((w) => w.status))
  expect(raw.split('\n')[d.plans[0].line - 1]).toBe(d.plans[0].heading)
  expect(homeLayout(header + '| 发布会 | 内容 | 表格 | 卡片 |', d).pages[1].blocks?.[1].view).toBe(
    '卡片',
  )
  expect(() => parseProjectHome(raw.replace('| ID | 工作项 |', '| ID | 标题 |'))).toThrow('表头')
})
it('matches specific rules, ignores unsupported rows, and handles duplicated or nested headings', () => {
  const raw = '# 测试\n> ## 引用\n\n## 文章\n### 数量\n' + table + '\n\n## 文章\n\n' + table
  const text =
    header + '| 文章 | 数量 | 表格 | 卡片 |\n| * | * | 表格 | 表格 |\n| * | * | 表格 | 地图 |'
  const { pages, warnings } = homeLayout(text, raw)
  expect(pages.map((p) => p.label)).toEqual(['文章', '文章 (2)'])
  expect(pages[0].blocks?.[1].view).toBe('卡片')
  expect(pages[1].blocks?.[0].view).toBe('表格')
  expect(warnings[0]).toContain('第 5 行')
})
it('renders untrusted text passively and avoids guessing dates or task states', () => {
  const { intro } = homeLayout(
    undefined,
    '<iframe src="outside"></iframe>\n\n![图](https://example.com) [文](docs/guide.md)\n\n- 2027-02-29 · 无效\n\n+ [x] 一\n+ 二',
  )
  const html = intro.map((b) => b.html).join('')
  expect(html).not.toMatch(/<iframe|<img| href=/)
  expect(html).toContain('data-target="docs/guide.md"')
  expect(intro.slice(-2).map((b) => b.view)).toEqual(['列表', '列表'])
})
