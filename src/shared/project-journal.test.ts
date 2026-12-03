import { describe, expect, it } from 'vitest'
import {
  AGENT_BLOCK_END,
  AGENT_BLOCK_START,
  appendJournalDone,
  hasAgentBlock,
  isJournalPath,
  journalDoneItems,
  journalTemplate,
  upsertAgentBlock,
} from './project-journal'

describe('project journal', () => {
  it('accepts only day files in the journal folder', () => {
    expect(isJournalPath('.cclink-studio/shared/journal/2026-12-02.md')).toBe(true)
    expect(isJournalPath('.cclink-studio/shared/journal/notes.md')).toBe(false)
    expect(isJournalPath('.cclink-studio/shared/journal/2026-12-02.md.bak')).toBe(false)
    expect(isJournalPath('.cclink-studio/journal/2026-12-02.md')).toBe(false)
  })

  it('appends to 今天做了什么 and keeps the other sections', () => {
    const once = appendJournalDone(journalTemplate('2026-12-02'), '更新 BOM')
    const twice = appendJournalDone(once, '修 DRC\n两处')
    expect(journalDoneItems(twice)).toEqual(['更新 BOM', '修 DRC 两处'])
    expect(twice).toContain('## 项目进度与计划')
    expect(twice.indexOf('- 修 DRC 两处')).toBeLessThan(twice.indexOf('## 项目进度与计划'))
    expect(twice).toMatch(/- 修 DRC 两处\n\n## 项目进度与计划/)
  })

  it('adds the section when a journal lacks it', () => {
    const next = appendJournalDone('# 2026-12-02\n\n## 问题与决定\n', '新建工程')
    expect(journalDoneItems(next)).toEqual(['新建工程'])
    expect(next.indexOf('## 今天做了什么')).toBeLessThan(next.indexOf('## 问题与决定'))
  })

  it('writes the agent block once and replaces it in place', () => {
    const first = upsertAgentBlock('# 项目\n\n规则 A\n')
    expect(hasAgentBlock(first)).toBe(true)
    expect(first.startsWith('# 项目\n\n规则 A\n\n' + AGENT_BLOCK_START)).toBe(true)
    const edited = first.replace('## 项目日志', '## 旧标题') + '\n尾部\n'
    const second = upsertAgentBlock(edited)
    expect(second.split(AGENT_BLOCK_START)).toHaveLength(2)
    expect(second).toContain('## 项目日志')
    expect(second).not.toContain('## 旧标题')
    expect(second.endsWith('尾部\n')).toBe(true)
    expect(second.indexOf(AGENT_BLOCK_END)).toBeGreaterThan(0)
    expect(upsertAgentBlock('')).toBe(first.slice('# 项目\n\n规则 A\n\n'.length))
  })
})

describe('new day template', () => {
  it('carries the newest progress table forward and nothing else', () => {
    const previous = [
      '# 2026-12-01',
      '',
      '## 今天做了什么',
      '',
      '- 旧提交',
      '',
      '## 项目进度与计划',
      '',
      '### 硬件',
      '',
      '| 事项 | 目标 | 进展 | 计划 |',
      '| --- | --- | --- | --- |',
      '| 主板 | 投板 | Layout | Gerber |',
      '',
      '## 问题与决定',
      '',
      '- 旧问题',
    ].join('\n')
    const next = journalTemplate('2026-12-02', previous)
    expect(next).toContain('# 2026-12-02')
    expect(next).toContain('### 硬件\n\n| 事项 | 目标 | 进展 | 计划 |')
    expect(next).not.toContain('旧提交')
    expect(next).not.toContain('旧问题')
    expect(journalDoneItems(next)).toEqual([])
  })
})
