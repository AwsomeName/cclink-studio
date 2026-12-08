import { describe, expect, it } from 'vitest'
import { processRecordText } from './affair-process-record'

describe('read-only affair process records', () => {
  it('keeps structured worker calls and receipts between their accompanying text blocks', () => {
    const text = processRecordText({
      rawText: '开始结束',
      content: [
        { type: 'text', text: '开始' },
        { type: 'tool_use', id: 'one', name: 'read_file', input: { name: '报告' } },
        { type: 'tool_result', tool_use_id: 'one', content: '读取回执' },
        { type: 'text', text: '结束' },
      ],
    })
    expect(text).toMatch(/开始[\s\S]*read_file[\s\S]*读取回执[\s\S]*结束/)
    expect(processRecordText({ rawText: '旧版纯文本', content: [] })).toBe('旧版纯文本')
  })
})
