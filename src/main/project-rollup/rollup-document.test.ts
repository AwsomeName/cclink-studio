import { it, expect } from 'vitest'
import { catalog, mergeBlocks, undoWrite } from './rollup-document'
import type { InsertBlock } from '../../shared/project-rollup'
const base = [
  '# 判断',
  '手写' + '字'.repeat(100000),
  '~~~',
  '## app',
  '~~~',
  '## 组',
  '| 事项 | 进展记录 | 计划 |',
  '|---|---|---|',
  '| app | 暂缓\\|保留 | 不动 |',
  '## 二',
  '### app',
  '不要删除',
].join('\r\n')
const item = catalog(base).find((i) => i.title === 'app' && i.table)!
const block: InsertBlock = {
  id: 'app',
  projectId: 'app',
  reportDate: '2026-12-30',
  reportBlob: 'v1',
  target: { kind: 'item', key: item.key },
  text: '新增|进展',
  images: [],
  evidenceRefs: [],
}
it('preserves every unrelated byte and remains idempotent on repeated blobs', () => {
  expect(catalog(base).filter((i) => i.title === 'app')).toHaveLength(2)
  const first = mergeBlocks(base, [block], [], '2026-12-30')
  expect(first.text).toBe(base.replace('暂缓', '2026-12-30：新增\\|进展（report/app）<br>暂缓'))
  expect(mergeBlocks(first.text, [block], [], '2026-12-30').text).toBe(first.text)
  expect(
    mergeBlocks(first.text.replace('<br>', '手改<br>'), [block], first.consumed, '2026-12-30')
      .conflict,
  ).toBe(true)
  const again = mergeBlocks(first.text, [block], first.consumed, '2026-12-30')
  expect(again.text).toBe(first.text)
  expect(
    mergeBlocks(first.text, [{ ...block, text: '新' }], first.consumed, '2026-12-30').text,
  ).toBe(first.text.replace('新增\\|进展', '新'))
  expect(mergeBlocks(base, [block], first.consumed, '2026-12-30').conflict).toBe(true)
  expect(
    mergeBlocks(first.text.replace('新增', '手改'), [block], first.consumed, '2026-12-30').conflict,
  ).toBe(true)
})
it('returns an entry to the user when its target disappears', () => {
  const next = mergeBlocks('我的判断', [block], [], '2026-12-30')
  expect(next.text).toBe('我的判断')
  expect(next.unplaced).toEqual([block])
})
it('adds rows to the right group, creating a table only where none exists', () => {
  const add = (title: string, group: string, id: string): InsertBlock => ({
    ...block,
    id,
    projectId: id,
    plan: '下一步',
    target: { kind: 'new', group, title },
  })
  const { text } = mergeBlocks(
    base,
    [add('新|项', '组', 'a'), add('研究', '二', 'b'), add('研究', '二', 'c')],
    [],
    '2026-12-30',
  )
  expect(text).toContain(
    '| app | 暂缓\\|保留 | 不动 |\r\n| 新\\|项 | 2026-12-30：新增\\|进展（report/a） | 下一步（来源：a） |\r\n## 二',
  )
  expect(text).toContain('不要删除\r\n\r\n| 事项 | 进展记录 | 计划 |')
  expect(text.match(/\| 研究 \|/g)).toHaveLength(1)
  expect(text.replace(/\r\n/g, '')).not.toContain('\n')
})
it('undoes one write line by line around later edits', () => {
  const before = 'a\n| 甲 | — |\n| 乙 | — |\nz\n'
  const after = 'a\n| 甲 | 1 |\n| 乙 | 2 |\n| 丙 | 3 |\nz\n'
  expect(undoWrite(before, after, after)).toEqual({ text: before, kept: [] })
  expect(undoWrite(before, after, after.replace('| 乙 | 2 |', '| 乙 | 改 |') + '尾\n')).toEqual({
    text: 'a\n| 甲 | — |\n| 乙 | 改 |\nz\n尾\n',
    kept: ['乙'],
  })
  expect(undoWrite(before, after, after.replace('| 丙 | 3 |', '| 丙 | 3 |\n手写')).text).toBe(
    'a\n| 甲 | — |\n| 乙 | — |\n手写\nz\n',
  )
})

it('normalizes model decorations and escapes ordinary progress safely in the table', async () => {
  const { synthesis } = await import('./rollup-synthesis')
  const request = synthesis('进展带日期', base, [], {
    projectId: 'app',
    reportDate: block.reportDate,
    images: [],
    body: '汇报',
    file: { path: 'reports/app/d.md', blob: 'v1', read: async () => Buffer.alloc(0) },
  })
  const encode = (text: string) => JSON.stringify({ entries: [{ target: item.key, text }] })
  expect(request.prompt).toContain('优先于规则文件中的格式描述')
  const raw = encode(
    '2026-12-30：冷启动 <100ms | 修复 List<String> 解析，接口 https://a.b 上线，完成 report/foo 分支推送 [文档](http://a.b) <script>（report/app）',
  )
  expect(request.validate(raw)).toBe(true)
  const result = mergeBlocks(base, request.parse(raw).blocks, [], block.reportDate).consumed[0]
    .inserted
  expect(result).toBe(
    '2026-12-30：冷启动 <100ms \\| 修复 List\\<String> 解析，接口 ［链接］ 上线，完成 foo 分支推送 文档 \\<script>（report/app）',
  )
  for (const invalid of [
    '{',
    '{}',
    encode('2026-12-30：'),
    encode('password=DoNotSend123456'),
    encode('https://user:password@a.b'),
  ])
    expect(() => request.parse(invalid)).toThrow()
})
