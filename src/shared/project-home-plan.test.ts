import { it, expect } from 'vitest'
import { parseProjectHome } from './project-home-v2'
import { editStage, jobsToText, textToJobs, toggleJob } from './project-home-plan'

const raw =
  '\uFEFF' +
  `---
schema: studio-home/v2
project: demo
updated: 2026-12-23
---
# Demo
简介
## 未来规划
  ### 待排期 · 发布 · 当前

  - 旧写法\x20\x20
之间的段落
  - [X] 复核
  **验收**  完成\x20\x20
[文档](a.md)

### 待排期 · 后续
**验收** 稳定`.replaceAll('\n', '\r\n')
const stage = parseProjectHome(raw).plans[0]
it('changes just the marker, preserving the exact original for guarded undo', () => {
  const checked = toggleJob(raw, stage, stage.jobs[0], true)
  expect(checked).toBe(raw.replace('- 旧', '- [x] 旧'))
  expect(toggleJob(raw, stage, stage.jobs[1], false)).toBe(raw.replace('[X]', '[ ]'))
  expect(() => toggleJob(raw.replace('[X]', '[x]'), stage, stage.jobs[1], false)).toThrow('变化')
  expect(() => toggleJob(checked, stage, stage.jobs[0], false)).toThrow('变化')
  expect(() => toggleJob(raw, stage, { ...stage.jobs[0], line: stage.line }, true)).toThrow('变化')
  expect(() => editStage(raw.replace('发布', '修订'), stage, stage)).toThrow('变化')
})
it('uses slots and preserves unrelated bytes, indentation, trailing spaces, BOM and CRLF', () => {
  expect(editStage(raw, stage, stage)).toBe(raw)
  expect(
    editStage(raw, stage, {
      ...stage,
      date: '2028-02-29',
      acceptance: '  $& \n 检查 ',
      jobs: [...stage.jobs, { text: ' $& ', done: false }],
    }),
  ).toBe(
    raw
      .replace('待排期', '2028-02-29')
      .replace('复核', () => '复核\r\n  - [ ] $&')
      .replace('完成', () => '$& 检查'),
  )
  expect(editStage(raw, stage, { ...stage, jobs: stage.jobs.slice(0, 1) })).toBe(
    raw.replace('  - [X] 复核\r\n', ''),
  )
  expect(editStage(raw, stage, { ...stage, jobs: [...stage.jobs].reverse() })).toBe(
    raw.replace('- 旧写法  ', '- [x] 复核').replace('- [X] 复核', '- [ ] 旧写法'),
  )
})
it('inserts after an empty stage heading, keeping LF and the final newline', () => {
  const source = raw.replaceAll('\r', '') + '\n'
  const empty = parseProjectHome(source).plans[1]
  expect(editStage(source, empty, { ...empty, jobs: textToJobs('a\n\n- [x] b') })).toBe(
    source.replace('后续', '后续\n- [ ] a\n- [x] b'),
  )
})
it('rejects invalid drafts and round trips plain text', () => {
  for (const change of [
    { date: '2027-02-29' },
    { date: '' },
    { acceptance: ' \n ' },
    { jobs: [] },
    { jobs: [{ text: '  ', done: false }] },
  ])
    expect(() => editStage(raw, stage, { ...stage, ...change })).toThrow()
  const jobs = textToJobs(' a\n- [X] b\n- [ ] c\n\n- [x]无空格\n- [链接](a.md)')
  expect(jobs.map((j) => j.done)).toEqual([false, true, false, false, false])
  expect(textToJobs(jobsToText(jobs))).toEqual(jobs)
})
