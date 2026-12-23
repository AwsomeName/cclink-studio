// @vitest-environment jsdom
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { parseProjectHome } from '@shared/project-home-v2'
import { ProjectHome } from './ProjectHome'
import { StageTimeline, useStageSelection } from './StageTimeline'

const sample = `---
schema: studio-home/v2
project: test
updated: 2026-12-23
---
# 样例

图纸审核与发布。

## 项目概览

## 未来规划

### 待排期 · 发布
- 核对版本
**验收** 下载成品
[记录](docs/proof.md)

### 2026-12-25 · 检查 · 当前
- 核对图纸
- 复测
**验收** 对照实物
`

const open = vi.fn()
function renderHome(raw: string, editable = false) {
  return (
    <ProjectHome
      doc={parseProjectHome(raw)}
      raw={raw}
      open={open}
      source={vi.fn()}
      origin="样例"
      saveDate={editable ? vi.fn() : undefined}
    />
  )
}

function setup() {
  vi.stubGlobal('React', React)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  const render = (node: React.ReactNode) => act(async () => root.render(node))
  const button = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!
  const click = (selector: string) => act(async () => button(selector).click())
  return { el, root, render, button, click }
}
let ui: ReturnType<typeof setup>
afterEach(async () => {
  await act(async () => ui.root.unmount())
  ui.el.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each([true, false])(
  'preserves the selected plan and full text across tabs and reloads (editable %s)',
  async (editable) => {
    ui = setup()
    const { el, render, click, button } = ui
    await render(renderHome(sample, editable))
    expect([...el.querySelectorAll('.ph-tasks > span')].map((n) => n.textContent)).toEqual([
      '核对图纸',
      '复测',
      '核对版本',
    ])
    expect(el.querySelector('.ph-jobs')?.textContent).toContain('核对图纸')
    expect(!!el.querySelector('.ph-foot button')).toBe(editable)
    await click('.ph-time li:last-child button')
    await click('.ph-expand')
    await click('.ph-nav button:last-child')
    expect(button('.ph-expand').getAttribute('aria-expanded')).toBe('true')
    expect(el.querySelector('.ph-jobs')).toBeNull()
    expect(el.querySelector('.ph-box')?.textContent).toContain('下载成品')
    await click('.ph-box .ph-link')
    expect(open).toHaveBeenCalledWith('docs/proof.md')
    await render(renderHome(sample.replace('待排期', '2026-12-24'), editable))
    expect(button('.ph-time li:first-child button').getAttribute('aria-pressed')).toBe('true')
    expect(button('.ph-time li:last-child button').getAttribute('aria-current')).toBe('step')
    await click('.ph-expand')
    expect(el.querySelector('.ph-jobs')?.textContent).toBe('核对版本')
    await render(renderHome(sample.slice(0, sample.indexOf('### 待排期')), editable))
    expect(el.querySelector('.ph-time, .ph-expand, .ph-foot')).toBeNull()
  },
)

it('keeps repeated legacy names distinct and follows keyboard focus', async () => {
  ui = setup()
  const stages = ['初稿', '修订'].map((task) => ({
    name: '审阅',
    date: '',
    current: false,
    work: [task],
  }))
  function Legacy() {
    return <StageTimeline selection={useStageSelection(stages)} />
  }
  await ui.render(<Legacy />)
  const first = ui.button('.sh-stages button')
  const last = ui.button('.sh-stages li:last-child button')
  expect(first.textContent).toContain('待排期')
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  expect(document.activeElement).toBe(last)
  expect(last.getAttribute('aria-pressed')).toBe('true')
  expect(last.textContent).toContain('修订')
})
