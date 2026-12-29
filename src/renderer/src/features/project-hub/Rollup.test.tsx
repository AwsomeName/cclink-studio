// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import type { Rollup } from './use-project-rollup'
import { RollupStatusStrip, RollupActions } from './RollupStatusStrip'
import { RollupPendingCard } from './RollupPendingCard'
import { RollupSources } from './RollupSources'
import { diffLines } from '@shared/diary-change-report'
vi.stubGlobal('React', React)
vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
it('projects independent states, invokes actions and renders all pages of a candidate', () => {
  const div = document.createElement('div')
  const root = createRoot(div)
  const diff = diffLines('', Array.from({ length: 501 }, (_, i) => String(i)).join('\n'), true).diff
  const long = Array.from({ length: 6000 }, (_, i) => 'row' + i + ';').join('\n')
  const delta = diffLines(long, long.replace('row3000;', 'new;'), true)
  expect(delta).toMatchObject({ added: 1, removed: 1 })
  expect(delta.diff).toHaveLength(6001)
  const candidate = {
    id: 'pending',
    diff,
    mode: 'incremental',
    warnings: [],
    blocks: [{ id: 'a', projectId: 'a', images: [], text: '一条进展' }],
    branches: [],
  }
  const run = {
    state: 'idle',
    branches: [{ projectId: 'a', result: 'accepted' }],
    attempts: [],
    endedAt: 1,
  }
  const r = {
    view: {
      documentState: 'carried-over',
      state: { archive: 'pending', run, late: ['a'] },
      candidate,
      order: ['agy'],
      settings: { autoEnabled: false, preferredEngine: 'follow' },
    },
    start: vi.fn(),
    cancel: vi.fn(),
    archive: vi.fn(),
    save: vi.fn(),
    apply: vi.fn(),
    discard: vi.fn(),
  } as unknown as Rollup
  const open = vi.fn()
  function click(label: string) {
    const el = [...div.querySelectorAll('button')].find((x) => x.textContent?.includes(label))
    expect(el, label).toBeTruthy()
    act(() => el!.click())
  }
  for (const [state, label] of Object.entries({
    idle: '等待',
    collecting: '收集汇报',
    archiving: '归档中',
    synthesizing: '整理中',
    succeeded: '完成',
    partial: '部分完成',
    skipped: '已跳过',
    failed: '失败',
  })) {
    run.state = state
    act(() => root.render(<RollupStatusStrip rollup={r} open={open} />))
    expect(div.textContent).toContain(label)
    expect(div.textContent).toContain('仅顺延底稿')
  }
  click('重试推送')
  expect(r.archive).toHaveBeenCalled()
  run.endedAt = 0
  r.view!.documentState = 'pending-apply'
  act(() => root.render(<RollupStatusStrip rollup={r} open={open} />))
  click('取消运行')
  expect(r.cancel).toHaveBeenCalled()
  act(() => root.render(<RollupPendingCard rollup={r} candidate={r.view!.candidate!} />))
  click('继续查看')
  click('继续查看')
  expect(div.textContent).toContain('+ 500')
  click('按插入块')
  expect(div.textContent).toContain('一条进展')
  click('逐行对比')
  click('安全应用')
  click('放弃候选')
  expect(r.apply).toHaveBeenCalled()
  expect(r.discard).toHaveBeenCalled()
  act(() => root.render(<RollupActions rollup={r} open={open} />))
  click('按规则重写')
  expect(r.start).not.toHaveBeenCalled()
  click('确认重写并替换当天候选')
  expect(r.start).toHaveBeenCalledWith('rewrite')
  r.view!.candidate = undefined
  r.view!.documentState = 'synthesized'
  act(() =>
    root.render(
      <>
        <RollupActions rollup={r} open={open} />
        <RollupStatusStrip rollup={r} open={open} />
        <RollupSources rollup={r} focus="a" jump={open} />
      </>,
    ),
  )
  expect(div.textContent).toContain('已整理')
  expect(div.textContent).toContain('优先：本机 agy')
  expect(div.textContent).toContain('回执缺失')
  click('更新依据')
  expect(open).toHaveBeenCalled()
  click('增量整理')
  expect(r.start).toHaveBeenCalledWith('incremental')
  click('手动补录')
  expect(r.start).toHaveBeenCalledWith('late')
  act(() => div.querySelector('input')!.click())
  expect(r.save).toHaveBeenCalledWith({ autoEnabled: true })
  act(() => root.unmount())
})
