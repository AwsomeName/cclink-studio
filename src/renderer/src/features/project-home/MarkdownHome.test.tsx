// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MarkdownHome } from './MarkdownHome'
import { homeLayout } from './home-layout'

it('keeps inline formatting and the same bounded link actions in tables, cards, tasks and timelines', async () => {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const el = document.createElement('div')
  const root = createRoot(el)
  const open = vi.fn()
  const rules =
    '| 页签 | 小节 | 内容 | 显示为 |\n| --- | --- | --- | --- |\n| 计划 | * | 表格 | 卡片 |'
  const body = [
    '# 主页',
    '## 计划',
    '| 文档 | 图示 |',
    '| --- | --- |',
    '| [**说明**](docs/说明.md) | <img src="outside"> |',
    '',
    '- [ ] [清单](todo.md)',
    '',
    '### 日期',
    '',
    '- 2027-01-01 · [交付](release.md)',
  ].join('\n')
  try {
    for (const rule of [undefined, rules]) {
      const layout = homeLayout(rule, body)
      await act(async () => root.render(<MarkdownHome open={open} layout={layout} />))
      expect(el.querySelector(rule ? '.ph-cards strong' : 'table strong')?.textContent).toBe('说明')
      expect(el.querySelector('img, a[href]')).toBeNull()
      for (const button of el.querySelectorAll<HTMLButtonElement>('button[data-target]'))
        button.click()
      expect(open.mock.calls).toEqual([['docs/说明.md'], ['todo.md'], ['release.md']])
      open.mockClear()
    }
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
