import { describe, expect, it } from 'vitest'
import {
  appendLongtermRun,
  describeLongtermSchedule,
  newLongtermBody,
  parseLongtermFile,
  serializeLongterm,
  type LongtermProperties,
} from './longterm-task-file'

const properties: LongtermProperties = {
  cclink: 'longterm/1',
  id: '8b30a1e2-1f6b-4c1a-9a51-6f3f2a0c9d11',
  title: '主板资料周检',
  duty: '确认主板 BOM 和坐标一致',
  resources: [{ path: '主板', access: 'read' }],
  schedule: { kind: 'weekly', time: '09:00', weekdays: [1], timezone: 'Asia/Shanghai' },
  rules: ['只报告，不直接改'],
  on_issue: 'notify',
  scheduled_task: null,
  created: '2026-12-01T09:00:00+08:00',
}

describe('long-term task file', () => {
  it('round-trips properties and appends run lines in 运行记录', () => {
    const body = appendLongtermRun(newLongtermBody(), '2026-12-01 09:00 新建')
    const text = serializeLongterm(
      properties,
      appendLongtermRun(body, '2026-12-01 09:05 手动运行 · 完成'),
    )
    const parsed = parseLongtermFile(text)
    if (!parsed.ok) throw new Error(parsed.error.message)
    expect(parsed.document.properties).toEqual(properties)
    expect(parsed.document.runs.map((run) => run.text)).toEqual([
      '2026-12-01 09:00 新建',
      '2026-12-01 09:05 手动运行 · 完成',
    ])
    expect(describeLongtermSchedule(properties.schedule)).toBe('每周一 09:00')
  })

  it('keeps long-term tasks read-only and points at the broken line', () => {
    const writable = serializeLongterm(properties, newLongtermBody()).replace(
      'access: read',
      'access: write',
    )
    const parsed = parseLongtermFile(writable)
    expect(parsed.ok).toBe(false)
    if (parsed.ok) return
    expect(parsed.error.message).toContain('resources')
    expect(parsed.error.line).toBeGreaterThan(1)
  })
})
