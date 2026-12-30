// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import type { Rollup } from './use-project-rollup'
import { RollupStatusStrip, RollupActions } from './RollupStatusStrip'
import { RollupPendingCard } from './RollupPendingCard'
import { RollupSources } from './RollupSources'
import { diffLines } from '@shared/diary-change-report'
vi.mock('./journal-document', () => ({ saveJournalDocument: vi.fn(async () => true) }))
vi.mock('../../stores/editor-store', () => ({
  useEditorStore: { getState: () => ({ files: {} }) },
}))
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
  const distant = long.replace('row1;', 'new;\ninserted;').replace('row5998;', 'end;')
  const full = diffLines(long, distant, true)
  expect(full).toMatchObject({ added: 3, removed: 2 })
  for (const [omit, original] of [
    ['+', long],
    ['-', distant],
  ]) {
    expect(
      full.diff
        .filter((line) => line[0] !== omit)
        .map((line) => line.slice(2))
        .join('\n'),
    ).toBe(original)
  }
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
  const navigation = { openSettings: open, returnToDocument: open }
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
    act(() => root.render(<RollupStatusStrip {...navigation} rollup={r} open={open} />))
    expect(div.textContent).toContain(label)
    expect(div.textContent).toContain('仅顺延底稿')
  }
  click('重试推送')
  expect(r.archive).toHaveBeenCalled()
  run.endedAt = 0
  r.view!.documentState = 'pending-apply'
  act(() => root.render(<RollupStatusStrip {...navigation} rollup={r} open={open} />))
  click('取消运行')
  expect(r.cancel).toHaveBeenCalled()
  act(() => root.render(<RollupPendingCard rollup={r} candidate={r.view!.candidate!} />))
  expect(div.textContent).toContain('+501 新增 / -0 删除')
  expect(div.textContent).toContain('+ 500')
  click('按插入块')
  expect(div.textContent).toContain('一条进展')
  click('逐行对比')
  click('安全应用')
  click('放弃候选')
  expect(r.apply).toHaveBeenCalled()
  expect(r.discard).toHaveBeenCalled()
  act(() =>
    root.render(
      <RollupPendingCard rollup={r} candidate={{ ...r.view!.candidate!, diff: delta.diff }} />,
    ),
  )
  expect(div.textContent).toContain('+1 新增 / -1 删除')
  expect(div.textContent).toContain('row2997;')
  expect(div.textContent).not.toContain('row2996;')
  expect(div.textContent).toContain('row3003;')
  expect(div.textContent).not.toContain('row3004;')
  expect(div.textContent).toContain('+ new;')
  click('展开全部')
  expect(div.textContent).toContain('row5999;')
  expect(div.querySelectorAll('[data-op]')).toHaveLength(6001)
  act(() =>
    root.render(
      <RollupPendingCard
        rollup={r}
        candidate={{ ...r.view!.candidate!, previewError: '预览异常', diff: [] }}
      />,
    ),
  )
  click('安全应用')
  click('放弃候选')
  expect(r.apply).toHaveBeenCalledTimes(1)
  expect(r.discard).toHaveBeenCalledTimes(2)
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
        <RollupStatusStrip {...navigation} rollup={r} open={open} />
        <RollupSources {...navigation} rollup={r} focus="a" jump={open} />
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

it('retries failed status reads, saves both files before leaving settings and exposes recovery actions', async () => {
  const { useProjectRollup } = await import('./use-project-rollup')
  const rootElement = document.createElement('div')
  const root = createRoot(rootElement)
  const day = '2026-12-30'
  const journal = {
    today: day,
    markdownPath: 'today.md',
    rulesPath: 'rules.md',
  } as import('@shared/hub-journal').JournalView
  const view = {
    date: day,
    documentState: 'carried-over',
    settings: { autoEnabled: false, preferredEngine: 'follow' },
    order: [],
    state: {
      archive: 'not-applicable',
      late: [],
      run: {
        date: day,
        state: 'failed',
        endedAt: 1,
        attempts: [],
        branches: [],
        reason: { message: '未连接', next: 'open-settings' },
      },
    },
  }
  let changed: (event: { source: string }) => void = () => {}
  const api = {
    onRollupChanged: (callback: typeof changed) => {
      changed = callback
      return () => {}
    },
    getView: vi
      .fn()
      .mockRejectedValueOnce(
        Error("Error invoking remote method 'projectRollup:getView': Error: 读取失败"),
      )
      .mockImplementation(async () => structuredClone(view)),
    run: vi.fn(async () => {
      view.state.run.state = 'collecting'
      view.state.run.endedAt = 0
      changed({ source: 'hub' })
      return 'id'
    }),
  }
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { projectRollup: api },
  })
  const openSettings = vi.fn(),
    returnToDocument = vi.fn()
  const navigation = { openSettings, returnToDocument }
  function Harness({ panel = false }: { panel?: boolean }) {
    const rollup = useProjectRollup('hub', journal)
    return panel ? (
      <RollupSources {...navigation} rollup={rollup} focus="" jump={vi.fn()} />
    ) : (
      <>
        <RollupActions rollup={rollup} open={vi.fn()} />
        <RollupStatusStrip {...navigation} rollup={rollup} />
      </>
    )
  }
  const click = async (label: string) => {
    const button = [...rootElement.querySelectorAll('button')].find((x) => x.textContent === label)
    expect(button, label).toBeTruthy()
    await act(async () => button!.click())
  }
  const refresh = async () => act(async () => changed({ source: 'hub' }))
  try {
    await act(async () => root.render(<Harness />))
    expect(rootElement.querySelector('[role="alert"]')?.textContent).toBe('读取失败')
    await click('重新读取')
    expect(api.getView).toHaveBeenLastCalledWith({ source: 'hub', checkReports: true })
    expect(rootElement.querySelectorAll('button:disabled')).toHaveLength(0)
    await click('数据来源')
    expect(openSettings).toHaveBeenCalled()
    view.state.run.reason.next = 'open-document'
    await refresh()
    await click('返回正文')
    expect(returnToDocument).toHaveBeenCalledTimes(1)
    returnToDocument.mockClear()
    await act(async () => root.render(<Harness panel />))
    const { saveJournalDocument } = await import('./journal-document')
    vi.mocked(saveJournalDocument).mockResolvedValueOnce(false)
    await click('立即增量整理')
    expect(api.run).not.toHaveBeenCalled()
    expect(returnToDocument).not.toHaveBeenCalled()
    vi.mocked(saveJournalDocument).mockClear()
    await click('立即增量整理')
    expect(vi.mocked(saveJournalDocument).mock.calls).toEqual([['today.md'], ['rules.md']])
    expect(api.run).toHaveBeenCalledTimes(1)
    expect(returnToDocument).toHaveBeenCalledTimes(1)
    expect(rootElement.textContent).toContain('返回正文查看')
    await act(async () => root.render(<Harness />))
    expect(rootElement.textContent).toContain('取消运行')
    expect(api.getView).toHaveBeenLastCalledWith({ source: 'hub', checkReports: false })
    view.state.run.date = '2026-12-29'
    view.state.run.endedAt = 1
    view.state.run.state = 'succeeded'
    await refresh()
    expect(rootElement.textContent).toContain('等待')
    expect(rootElement.textContent).not.toContain('完成')
    view.state.run.date = day
    view.state.run.reason.next = 'retry'
    view.documentState = 'unprocessed'
    Object.assign(view.state, { late: ['app'] })
    await refresh()
    expect(rootElement.textContent).toContain('还有 1 份汇报未整理')
    expect(rootElement.textContent).not.toContain('已整理')
    await click('增量整理剩余汇报')
    expect(api.run).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'incremental' }))
    view.state.run.endedAt = 1
    await refresh()
    await click('重新整理')
    expect(api.run).toHaveBeenCalledTimes(3)
  } finally {
    act(() => root.unmount())
    Reflect.deleteProperty(window, 'cclinkStudio')
  }
})
