import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it, expect, vi } from 'vitest'
import { insertReferenceAt, parseMessageParts } from '@shared/message-parts'
import { UserMessageText } from './pasted-text-cards'
import { snapshotMatches } from './reference-source'

it('renders read-only references without leaking the appendix or cutting an anchor', () => {
  vi.stubGlobal('React', React)
  try {
    const item = {
      kind: 'file-range' as const,
      label: 'notes',
      ref: {
        type: 'file-range' as const,
        path: '/p/notes',
        selectedText: 'SECRET',
        sourceSnapshot: 'SECRET',
        startLine: 2,
        endLine: 2,
        startColumn: 2,
        endColumn: 8,
      },
    }
    const value = insertReferenceAt('after', item, { start: 0, end: 0 }).value
    const render = (text: string) => renderToStaticMarkup(<UserMessageText text={text} />)
    const html = render(value)
    expect(html).toContain('reference-pill')
    expect(html).not.toMatch(/移除引用|SECRET|\[引用/)
    const long = insertReferenceAt('a'.repeat(4000), item, { start: 236, end: 236 }).value
    expect(render(long)).not.toMatch(/\[引用|SECRET/)
    const ref = parseMessageParts(value).refs[0]
    expect(snapshotMatches('one\r\n SECRET!', ref)).toBe(true)
    expect(snapshotMatches('new\none\n SECRET!', ref)).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})
