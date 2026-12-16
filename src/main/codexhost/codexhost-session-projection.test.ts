import { expect, it } from 'vitest'
import { projectSnapshot } from './codexhost-session-projection'

it('projects times, reasoning summaries and named steps, never raw reasoning', () => {
  const { turns } = projectSnapshot(
    {
      turnsPage: {
        data: [
          {
            id: 't',
            status: 'completed',
            startedAt: 1_700_000_000,
            items: [
              { id: 'r', type: 'reasoning', summary: ['short'], content: ['raw secret'] },
              { id: 'empty', type: 'reasoning', summary: [], content: ['raw secret'] },
              { id: 'w', type: 'webSearch', query: 'q' },
              { id: 'm', type: 'mcpToolCall', tool: 'read', status: 'failed' },
              { id: 'x', type: 'somethingNew' },
            ],
          },
        ],
      },
    },
    { reasons: new Map(), stopping: new Set() },
  )
  expect(turns).toEqual([
    {
      id: 't',
      state: 'completed',
      startedAt: 1_700_000_000_000,
      items: [
        { kind: 'reasoning', id: 'r', text: 'short' },
        { kind: 'other', id: 'w', label: '联网搜索', detail: 'q' },
        { kind: 'other', id: 'm', label: '调用工具', detail: 'read', status: 'failed' },
        { kind: 'other', id: 'x', label: 'somethingNew' },
      ],
    },
  ])
})
