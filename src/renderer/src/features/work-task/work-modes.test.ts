import { describe, expect, it } from 'vitest'
import type { WorkTaskListItemDto } from '@shared/ipc/work-task'
import {
  WORK_MODE_ENTRIES,
  belongsToMode,
  countWorkByMode,
  creatableWorkModes,
  DEFAULT_WORK_MODES,
  suggestWorkFor,
  workModeForMode,
  workModeForPanel,
} from './work-modes'

const item = (
  mode: WorkTaskListItemDto['mode'],
  status: WorkTaskListItemDto['status'],
): WorkTaskListItemDto => ({
  path: `/p/${mode}-${status}.work.md`,
  relativePath: `${mode}-${status}.work.md`,
  title: 'x',
  status,
  mode,
  id: null,
  error: null,
})

describe('工作模式 entries', () => {
  it('counts waiting work separately for each recipe, regardless of its displayed name', () => {
    const a = { id: 'a', version: 1, name: '样机评审', picked: 0 }
    const counts = countWorkByMode([
      { ...item('custom', 'waiting'), customMode: a },
      { ...item('custom', 'done'), customMode: a },
      { ...item('custom', 'draft'), customMode: { ...a, name: '测试复盘' } },
      { ...item('custom', 'running'), customMode: { ...a, id: 'b' } },
    ])
    expect(counts['custom:a']).toEqual({ open: 2, waiting: 1 })
    expect(counts['custom:b']).toEqual({ open: 1, waiting: 0 })
    expect(counts.custom).toEqual({ open: 3, waiting: 1 })
  })

  it('lists every 做法 once, named by what it does rather than how long it takes', () => {
    expect(WORK_MODE_ENTRIES.map((entry) => entry.label)).toEqual([
      '写作',
      '视频创作',
      '结构设计',
      '硬件生产',
    ])
    expect(new Set(WORK_MODE_ENTRIES.map((entry) => entry.mode)).size).toBe(4)
    expect(workModeForMode('publishing')).toBeNull()
    expect(creatableWorkModes).not.toContain('publishing')
    for (const entry of WORK_MODE_ENTRIES) {
      expect(entry.label).not.toMatch(/短|长期|任务/)
      expect(workModeForPanel(entry.panel)).toBe(entry)
      expect(workModeForMode(entry.mode)).toBe(entry)
    }
    expect(workModeForPanel('scheduled-tasks')).toBeNull()
  })

  it('keeps board checks available outside the default menu for every project type', () => {
    expect(DEFAULT_WORK_MODES.map(({ label }) => label)).toEqual(['写作', '视频创作', '结构设计'])
    expect(workModeForPanel('production')?.mode).toBe('board-check')
  })

  it('counts unfinished and waiting work per 做法; unreadable files count under 写作', () => {
    const counts = countWorkByMode([
      item('ai-video', 'running'),
      item('ai-video', 'waiting'),
      item('ai-video', 'done'),
      item('publishing', 'dropped'),
      item(null, null),
    ])
    expect(counts['ai-video']).toEqual({ open: 2, waiting: 1 })
    expect(counts.publishing).toEqual({ open: 0, waiting: 0 })
    expect(counts.writing).toEqual({ open: 1, waiting: 0 })
    expect(belongsToMode(item(null, null), 'writing')).toBe(true)
    expect(belongsToMode(item('part-edit', 'draft'), 'writing')).toBe(false)
  })
})

describe('suggestWorkFor', () => {
  const base = { directory: false, isPart: false, isVideo: false, children: [] as string[] }
  it('maps part and video folders to their 做法', () => {
    expect(
      suggestWorkFor({ ...base, relative: 'parts/壳', directory: true, isPart: true }).mode,
    ).toBe('part-edit')
    expect(
      suggestWorkFor({ ...base, relative: 'video/宣传片', directory: true, isVideo: true }).mode,
    ).toBe('ai-video')
  })

  it('checks a board only when the folder or file is a board production file', () => {
    expect(
      suggestWorkFor({
        ...base,
        relative: 'hw/v2',
        directory: true,
        children: ['top.GTL', 'x.md'],
      }),
    ).toEqual({
      mode: 'board-check',
      resources: [
        { path: 'hw/v2', access: 'read' },
        { path: 'hw/v2/检查报告.md', access: 'write' },
      ],
    })
    expect(suggestWorkFor({ ...base, relative: 'hw/v2/主板_BOM.xlsx' })).toEqual({
      mode: 'board-check',
      resources: [
        { path: 'hw/v2', access: 'read' },
        { path: 'hw/v2/检查报告.md', access: 'write' },
      ],
    })
    expect(
      suggestWorkFor({
        ...base,
        relative: 'boards/主板',
        directory: true,
        children: ['Hardware', '生产文件V2'],
      }).mode,
    ).toBe('board-check')
    // A plain folder is no longer assumed to be a board.
    expect(
      suggestWorkFor({ ...base, relative: 'docs', directory: true, children: ['a.md'] }).mode,
    ).toBe('writing')
  })

  it('writes Markdown in place and only reads other files', () => {
    expect(suggestWorkFor({ ...base, relative: '需求.md' }).resources).toEqual([
      { path: '需求.md', access: 'write' },
    ])
    expect(suggestWorkFor({ ...base, relative: 'logo.png' }).resources).toEqual([
      { path: 'logo.png', access: 'read' },
    ])
  })
})
