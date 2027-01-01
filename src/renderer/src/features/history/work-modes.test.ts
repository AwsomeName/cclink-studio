import { describe, expect, it } from 'vitest'
import {
  WORK_MODE_ENTRIES,
  DEFAULT_WORK_MODES,
  suggestWorkFor,
  workModeForMode,
  workModeForPanel,
} from './work-modes'
describe('工作模式 entries', () => {
  it('lists every 做法 once, named by what it does rather than how long it takes', () => {
    expect(WORK_MODE_ENTRIES.map((entry) => entry.label)).toEqual([
      '写作',
      '视频创作',
      '结构设计',
      '硬件生产',
    ])
    expect(new Set(WORK_MODE_ENTRIES.map((entry) => entry.mode)).size).toBe(4)
    expect(workModeForMode('publishing')).toBeNull()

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
