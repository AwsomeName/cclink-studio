import { expect, it, vi } from 'vitest'
import { candidates } from './ReminderForm'

vi.mock('./reminder-navigation', () => ({}))

it('extracts only the start of each slot in a Markdown reply', () => {
  expect(
    candidates(
      [
        '| 时间 | 安排 | 时长 |',
        '| --- | --- | --- |',
        '| **09:00–10:30** | 🔴 深度开发 | 1.5 小时 |',
        '| 10:30–10:45 | 起身活动、喝水 | 15 分钟 |',
        '| 24:05 | 无效时间 |',
      ].join('\n'),
    ),
  ).toEqual([
    { id: '1', rule: '09:00', text: '🔴 深度开发' },
    { id: '2', rule: '10:30', text: '起身活动、喝水' },
  ])
})
