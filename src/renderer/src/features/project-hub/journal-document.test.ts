import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JournalDay, JournalSource, JournalView } from '@shared/hub-journal'
import { useEditorStore } from '../../stores/editor-store'
import {
  applyJournalEvidence,
  applyPendingSynthesisDocument,
  journalReadBase,
  journalReadNotice,
} from './journal-document'

const path = '/hub/2026-12-25.md'
const base = '# 项目进度与计划\n\n## 新品\n\n暂缓开模。\n'
const edited = base + '\n整理期间手写的判断。\n'
const synthesized = base + '\n2026-12-25：调整零件。\n'

const source = (extra: Partial<JournalSource> = {}): JournalSource => ({
  repo: 'team/device',
  branch: 'main',
  head: 'a'.repeat(40),
  checked: 1,
  status: '无新提交',
  detail: '',
  commits: [],
  summary: '',
  projects: ['a'],
  ...extra,
})
const day = (extra: Partial<JournalDay> = {}): JournalDay => ({
  version: 1,
  date: '2026-12-25',
  revision: 1,
  saved: 1,
  nodes: [],
  history: [],
  sources: [source()],
  reports: [],
  ...extra,
})
const view = (extra: Partial<JournalView> = {}): JournalView => ({
  today: '2026-12-25',
  dates: ['2026-12-25'],
  day: day(),
  policy: { repos: ['team/device'], ai: true },
  markdownPath: path,
  markdown: base,
  ...extra,
})
const save = vi.fn(async (input: { content: string }) => ({
  status: 'saved',
  snapshot: { path, content: input.content, size: 1, modifiedAt: 2, hash: 'saved' },
}))
const show = (content: string, versionHash: string) =>
  useEditorStore.setState({
    files: {
      [path]: {
        sessionId: 1,
        savedContent: content,
        currentContent: content,
        dirty: false,
        loading: false,
        versionHash,
      },
    },
  })
const text = () => useEditorStore.getState().files[path].currentContent

beforeEach(() => {
  save.mockClear()
  vi.stubGlobal('document', { activeElement: null })
  vi.stubGlobal('window', { cclinkStudio: { fs: { saveTextDocument: save } } })
  show(base, 'v1')
})
afterEach(() => {
  vi.unstubAllGlobals()
  useEditorStore.setState({ files: {} })
})

it('writes the synthesized document when nothing changed', async () => {
  const before = view()
  const after = view({ synthesizedMarkdown: synthesized, synthesizedBase: base })
  const result = await applyJournalEvidence(
    before,
    after,
    () => true,
    journalReadBase(before, true),
  )
  expect(result.synthesisApplied).toBe(true)
  expect(text()).toBe(synthesized)
  expect(save).toHaveBeenCalledTimes(1)
})

it.each([true, false])(
  'never replaces text saved while the AI was working (still on the page: %s)',
  async (current) => {
    const before = view()
    const snapshot = journalReadBase(before, true)
    show(edited, 'v2')
    const after = view({
      markdown: edited,
      synthesizedMarkdown: synthesized,
      synthesizedBase: base,
    })
    const { pendingSynthesis } = await applyJournalEvidence(before, after, () => current, snapshot)
    expect(pendingSynthesis).toEqual({ markdown: synthesized, baseContent: base })
    const applied = await applyPendingSynthesisDocument(
      path,
      pendingSynthesis!.markdown,
      pendingSynthesis!.baseContent,
    )
    expect(applied).toMatchObject({ ok: false })
    expect(text()).toBe(edited)
    expect(save).not.toHaveBeenCalled()
  },
)

it('reports failures and new commits instead of claiming nothing is new', () => {
  const synthesis = { at: 2, status: 'failed' as const, detail: '未返回有效文档', repos: [] }
  const before = view()
  expect(journalReadNotice(before, view())).toMatchObject({
    failed: false,
    text: expect.stringContaining('暂无新增'),
  })
  expect(
    journalReadNotice(before, view({ day: day({ sources: [source({ head: 'b'.repeat(40) })] }) })),
  ).toMatchObject({ failed: false, text: expect.stringContaining('已读取新增提交') })
  expect(
    journalReadNotice(before, view({ day: day({ sources: [source({ status: '读取失败' })] }) })),
  ).toMatchObject({ failed: true, text: expect.stringContaining('读取失败') })
  const failed = view({ day: day({ synthesis }) })
  expect(journalReadNotice(before, failed)).toEqual({ failed: true, text: '未返回有效文档' })
  // The outcome of an earlier run is not reported again.
  expect(journalReadNotice(failed, failed).failed).toBe(false)
})
