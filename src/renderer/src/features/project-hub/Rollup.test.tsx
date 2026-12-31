// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { it, expect, vi } from 'vitest'
import type { Rollup } from './use-project-rollup'
import { RollupStatusStrip, RollupUpdateButton } from './RollupStatusStrip'
import { RollupChanges } from './RollupChanges'
import { RollupPendingCard } from './RollupPendingCard'
import { RollupSources } from './RollupSources'
import { diffLines } from '@shared/diary-change-report'
vi.mock('./journal-document', () => ({
  saveJournalDocument: vi.fn(async () => true),
  flashJournalRows: vi.fn(),
}))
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
  const r = {
    view: { state: { archive: 'pending', late: ['a'] }, candidate },
    name: (id: string) => id,
    apply: vi.fn(),
    discard: vi.fn(),
  } as unknown as Rollup
  function click(label: string) {
    const el = [...div.querySelectorAll('button')].find((x) => x.textContent?.includes(label))
    expect(el, label).toBeTruthy()
    act(() => el!.click())
  }
  act(() => root.render(<RollupPendingCard rollup={r} candidate={r.view!.candidate!} />))
  expect(div.textContent).toContain('+501 新增 / -0 删除')
  expect(div.textContent).toContain('+ 500')
  click('按条目查看')
  expect(div.textContent).toContain('一条进展')
  click('逐行对比')
  click('写入正文')
  click('不写入')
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
  click('写入正文')
  click('不写入')
  expect(r.apply).toHaveBeenCalledTimes(1)
  expect(r.discard).toHaveBeenCalledTimes(2)
  act(() => root.unmount())
})

const day = '2026-12-31'
const at = Date.parse(day + 'T11:32:00')
function mount(view: object, props: Partial<Rollup> = {}) {
  const div = document.createElement('div')
  const root = createRoot(div)
  const r = {
    view: {
      date: day,
      settings: { autoEnabled: false, preferredEngine: 'follow' },
      order: ['agy'],
      undecided: [],
      groups: ['产品', '研究'],
      ...view,
      state: { archive: 'archived', late: [], ...(view as { state?: object }).state },
    },
    name: (id: string) => (id === 'app' ? '手机端' : id),
    ...Object.fromEntries(
      ['start', 'cancel', 'undo', 'adoptPlan', 'place', 'archive', 'save'].map((k) => [k, vi.fn()]),
    ),
    ...props,
  } as unknown as Rollup
  const nav = { openSettings: vi.fn(), openChanges: vi.fn(), jump: vi.fn() }
  act(() =>
    root.render(
      <>
        <RollupUpdateButton rollup={r} />
        <RollupStatusStrip rollup={r} {...nav} changesOpen={false} />
        <RollupChanges rollup={r} jump={nav.jump} close={vi.fn()} />
        <RollupSources rollup={r} focus="app" jump={nav.jump} />
      </>,
    ),
  )
  return {
    r,
    nav,
    div,
    status: () => div.querySelector('.ru-status')?.textContent,
    click(label: string) {
      const el = [...div.querySelectorAll('button')].find((x) => x.textContent === label)
      expect(el, label).toBeTruthy()
      act(() => el!.click())
    },
    unmount: () => act(() => root.unmount()),
  }
}
const run = (values: object) => ({
  id: 'run',
  date: day,
  trigger: 'manual',
  state: 'succeeded',
  startedAt: at - 1000,
  endedAt: at,
  attempts: [],
  branches: [],
  ...values,
})
const entry = { id: 'e', projectId: 'app', group: '产品', title: '外壳', text: '打样' }
const last = { date: day, at, runId: 'run', entries: [entry] }

it('offers one visible update action with the number of new reports', () => {
  const ui = mount({
    state: { late: ['app', 'b'] },
    last: { ...last, date: '2026-12-30', at: at - 86400000 },
  })
  expect(ui.status()).toBe('上次更新 12-30 11:32 · 2 份新汇报待写入')
  ui.click('更新汇总 · 2 份新汇报')
  expect(ui.r.start).toHaveBeenCalledWith('incremental')
  expect(ui.div.textContent).not.toMatch(/增量整理|手动补录|顺延底稿|按规则重写|撤销/)
  act(() => ui.div.querySelector<HTMLInputElement>('[role=switch]')!.click())
  expect(ui.r.save).toHaveBeenCalledWith({ autoEnabled: true })
  ui.unmount()
})
it('shows progress and lets the user cancel', () => {
  const ui = mount(
    {
      state: {
        run: run({ endedAt: undefined, state: 'synthesizing', step: '正在整理 3/6 · 业务云' }),
      },
    },
    { running: true, busy: true },
  )
  expect(ui.status()).toBe('正在整理 3/6 · 业务云')
  ui.click('取消')
  expect(ui.r.cancel).toHaveBeenCalled()
  ui.unmount()
})
it('summarizes a finished update, its changes, plan advice and undo', () => {
  const ui = mount({
    last: { ...last, entries: [{ ...entry, plan: { text: '装配', state: 'suggested' } }] },
    state: {
      run: run({
        branches: [{ projectId: 'quiet', result: 'accepted', skipped: true, reason: '未见新提交' }],
      }),
    },
  })
  expect(ui.status()).toBe('11:32 已更新 · 1 个项目写入，1 个无实质进展')
  expect(ui.div.textContent).toContain('quiet：未见新提交')
  ui.click('查看改动')
  expect(ui.nav.openChanges).toHaveBeenCalled()
  ui.click('外壳')
  expect(ui.nav.jump).toHaveBeenCalledWith('外壳')
  ui.click('加入计划')
  expect(ui.r.adoptPlan).toHaveBeenCalledWith('e')
  ui.click('撤销')
  expect(ui.r.undo).toHaveBeenCalled()
  ui.unmount()
})
it('names a failed project and retries only that one', () => {
  const ui = mount({
    last: { ...last, entries: [{ ...entry, projectId: 'b' }] },
    state: {
      late: ['app'],
      run: run({
        state: 'partial',
        reason: { code: 'partial', message: '成功 1 份，失败 1 份', next: 'retry' },
        branches: [
          { projectId: 'app', result: 'accepted', synthesisFailed: true, reason: '生成超时' },
        ],
      }),
    },
  })
  expect(ui.status()).toBe('1 个项目已写入，手机端 整理失败（生成超时）')
  ui.click('重试 手机端')
  expect(ui.r.start).toHaveBeenCalledWith('incremental', ['app'])
  ui.unmount()
})
it('explains failures, empty checks and undo in plain words', () => {
  let ui = mount({
    state: {
      run: run({
        state: 'failed',
        reason: { code: 'fetch', message: 'GitHub 认证失效', next: 'open-settings' },
      }),
    },
  })
  expect(ui.status()).toBe('GitHub 认证失效，正文未改')
  ui.click('重试')
  expect(ui.r.start).toHaveBeenCalledWith('incremental')
  ui.click('数据来源')
  expect(ui.nav.openSettings).toHaveBeenCalled()
  ui.unmount()
  ui = mount({ state: { run: run({ state: 'skipped', step: '没有新汇报' }) } })
  expect(ui.status()).toBe('11:32 已检查 · 没有新汇报，正文未改')
  ui.unmount()
  ui = mount({
    last: { ...last, undone: true, kept: ['外壳'] },
    state: { late: ['app'], run: run({ endedAt: at + 5 }) },
  })
  expect(ui.status()).toBe('已撤销本次写入 · 1 份新汇报待写入。你改过的「外壳」没有动')
  expect(ui.div.textContent).not.toContain('查看改动')
  ui.unmount()
})
it('lets the user pick a group for an entry nobody could place', () => {
  const ui = mount({
    undecided: [{ id: 'u', projectId: 'app', title: '新方向', text: '调整', suggested: '研究' }],
  })
  ui.click('写入')
  expect(ui.r.place).toHaveBeenCalledWith('u', '研究', true)
  ui.click('不写入')
  expect(ui.r.place).toHaveBeenLastCalledWith('u')
  ui.unmount()
})

it('retries failed status reads and saves both files before every write', async () => {
  const { useProjectRollup } = await import('./use-project-rollup')
  const { saveJournalDocument } = await import('./journal-document')
  const div = document.createElement('div')
  const root = createRoot(div)
  const journal = {
    today: day,
    markdownPath: 'today.md',
    rulesPath: 'rules.md',
  } as import('@shared/hub-journal').JournalView
  const view = {
    date: day,
    settings: { autoEnabled: false, preferredEngine: 'follow' },
    order: [],
    undecided: [],
    groups: [],
    last,
    state: { archive: 'not-applicable', late: ['app'] },
  }
  const api = {
    onRollupChanged: () => () => {},
    getView: vi
      .fn()
      .mockRejectedValueOnce(
        Error("Error invoking remote method 'projectRollup:getView': Error: 读取失败"),
      )
      .mockResolvedValue(view),
    run: vi.fn(async () => 'id'),
    undo: vi.fn(async () => {}),
  }
  Object.defineProperty(window, 'cclinkStudio', {
    configurable: true,
    value: { projectRollup: api },
  })
  let current!: Rollup
  function Harness() {
    current = useProjectRollup('hub', journal, undefined, new Map([['app', '手机端']]))
    return (
      <RollupStatusStrip
        rollup={current}
        openSettings={vi.fn()}
        openChanges={vi.fn()}
        changesOpen={false}
      />
    )
  }
  try {
    await act(async () => root.render(<Harness />))
    expect(div.querySelector('[role="alert"]')?.textContent).toBe('读取失败')
    await act(async () =>
      [...div.querySelectorAll('button')].find((b) => b.textContent === '重新读取')!.click(),
    )
    expect(api.getView).toHaveBeenLastCalledWith({ source: 'hub', checkReports: true })
    expect(current.name('app')).toBe('手机端')
    vi.mocked(saveJournalDocument).mockResolvedValueOnce(false)
    await act(async () => void (await current.start('incremental')))
    expect(api.run).not.toHaveBeenCalled()
    expect(div.textContent).toContain('保存冲突')
    vi.mocked(saveJournalDocument).mockClear()
    await act(async () => void (await current.start('incremental', ['app'])))
    expect(vi.mocked(saveJournalDocument).mock.calls).toEqual([['today.md'], ['rules.md']])
    expect(api.run).toHaveBeenCalledWith({
      source: 'hub',
      kind: 'incremental',
      projectIds: ['app'],
    })
    await act(async () => void (await current.undo()))
    expect(api.undo).toHaveBeenCalledWith({ source: 'hub', runId: 'run' })
  } finally {
    act(() => root.unmount())
    Reflect.deleteProperty(window, 'cclinkStudio')
  }
})

it('attributes fallback to the correct report even if a later result used the preferred slot', () => {
  const branches = [3, 1, 2, 6, 4, 5].map((number) => ({
    projectId: 'p' + number,
    result: 'accepted',
    executions: [
      {
        number,
        date: day,
        engine: { slot: number === 3 ? 'codex' : 'agy', ms: 20 },
        attempts:
          number === 3
            ? [
                { slot: 'agy', outcome: 'skipped', reason: '未就绪' },
                { slot: 'codex', outcome: 'used' },
              ]
            : [{ slot: 'agy', outcome: 'used' }],
      },
    ],
  }))
  const ui = mount({
    state: {
      run: run({
        branches,
        trigger: 'replay',
        engine: { slot: 'agy' },
        step: '已写入核对后的内容',
      }),
    },
    last,
  })
  expect(ui.div.querySelector('.ru-strip')?.textContent).toContain(
    '第 3 份汇报回退到本机 Codex，其余 5 份使用本机 agy',
  )
  expect(ui.div.querySelector('.ru-sources')?.textContent).toContain('本机 agy 未就绪')
  expect(ui.div.querySelector('.ru-strip')?.textContent).not.toContain('未就绪')
  ui.unmount()
})
