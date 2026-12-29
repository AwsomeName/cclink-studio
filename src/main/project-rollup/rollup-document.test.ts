import { it, expect } from 'vitest'
import { catalog, mergeBlocks } from './rollup-document'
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
it('uses a fixed fallback when a target disappears', () => {
  const next = mergeBlocks('我的判断', [block], [], '2026-12-30')
  expect(next.text).toContain('## 待归类进展')
  expect(next.conflict).toBe(true)
})
