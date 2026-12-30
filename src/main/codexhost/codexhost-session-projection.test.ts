import { expect, it } from 'vitest'
import { withMessageParts } from '../../shared/message-parts'
import { projectSnapshot, userRequest, withTerminalContext } from './codexhost-session-projection'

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

it('keeps an empty failed turn between its Host neighbours after newer replies', () => {
  const error = { message: 'External Harness failed during execution' }
  const data = [
    { id: 't6', status: 'inProgress', startedAt: 6 },
    { id: 't5', status: 'completed', startedAt: 5 },
    { id: 't4', status: 'completed', startedAt: 4 },
    { id: 't3', status: 'failed', startedAt: null, error, items: [] },
    { id: 't2', status: 'completed', startedAt: 2 },
    { id: 't1', status: 'completed', startedAt: null },
  ]
  const { turns } = projectSnapshot(
    { turnsPage: { data }, activeTurnId: 't6' },
    { reasons: new Map(), stopping: new Set(), snapshotTurnCount: 5 },
  )
  expect(turns.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6'])
  expect(turns[2]).toMatchObject({ state: 'failed', error: error.message, items: [] })
})

it('keeps the latest undated failure last', () => {
  const data = [
    { id: 'latest', status: 'failed', startedAt: null },
    { id: 'previous', status: 'completed', startedAt: 1 },
  ]
  const { turns } = projectSnapshot(
    { turnsPage: { data } },
    { reasons: new Map(), stopping: new Set() },
  )
  expect(turns.at(-1)).toMatchObject({ id: 'latest', state: 'failed' })
})

it('keeps a new active turn without a start time after an undated failure', () => {
  const data = [
    { id: 'live', status: 'inProgress' },
    { id: 'failed', status: 'failed', startedAt: null },
    { id: 'first', status: 'completed', startedAt: 1 },
  ]
  const { turns } = projectSnapshot(
    { turnsPage: { data }, activeTurnId: 'live' },
    { reasons: new Map(), stopping: new Set() },
  )
  expect(turns.at(-1)).toMatchObject({ id: 'live', state: 'running' })
})

it('preserves consecutive undated turns while sorting dated turns by start time', () => {
  const data = [
    { id: 't5', startedAt: 5 },
    { id: 't4', startedAt: null },
    { id: 't3', startedAt: null },
    { id: 't1', startedAt: 1 },
    { id: 't2', startedAt: 2 },
  ]
  const { turns } = projectSnapshot(
    { turnsPage: { data } },
    { reasons: new Map(), stopping: new Set() },
  )
  expect(turns.map((t) => t.id)).toEqual(['t1', 't2', 't3', 't4', 't5'])
})

it('only permits replay after a typed Host hard limit on a complete, untouched user turn', () => {
  const user = { type: 'userMessage', id: 'u', content: [{ type: 'text', text: 'hello' }] }
  const turn = {
    status: 'failed',
    error: { message: 'usageLimitExceeded', codexErrorInfo: 'usageLimitExceeded' },
    items: [user],
  }
  const data = [
    turn,
    { ...turn, items: [user, { type: 'mcpToolCall' }] },
    { ...turn, itemsView: 'summary' },
    { ...turn, error: { message: 'usageLimitExceeded', codexErrorInfo: 'rateLimitExceeded' } },
    { ...turn, status: 'interrupted' },
    { ...turn, items: [user, { type: 'agentMessage' }] },
  ]
    .map((t, i) => ({ ...t, id: 't' + i }))
    .reverse()
  const view = projectSnapshot({ turnsPage: { data } }, { reasons: new Map(), stopping: new Set() })
  expect(view.turns.map((t) => t.quota)).toEqual([
    'exhausted',
    'review',
    'review',
    undefined,
    undefined,
    'review',
  ])
})

it('keeps the question and the whole log when a pasted log repeats the image wrapper heading', () => {
  const log = '首行\n## My request:\n' + '日志\n'.repeat(40) + '末行'
  const text = withMessageParts({ body: '请核对', refs: [], files: [{ id: 1, text: log }] })
  const wrapped =
    '# Files mentioned by the user:\n\n## a.png: /h/a.png\nImage attachment: true\n\n## My request:\n' +
    text
  const content = [
    { type: 'text', text: wrapped },
    { type: 'localImage', path: '/h/a.png' },
  ]
  const data = [
    { id: 't', status: 'completed', items: [{ type: 'userMessage', id: 'u', content }] },
  ]
  const view = projectSnapshot({ turnsPage: { data } }, { reasons: new Map(), stopping: new Set() })
  expect(view.turns[0].items[0]).toMatchObject({ kind: 'user', text, images: 1 })
})

it('keeps the end of a full-length user attachment after reopening a Host thread', () => {
  const text = 'a'.repeat(99_998) + '末行'
  const user = { type: 'userMessage', id: 'u', content: [{ type: 'text', text }] }
  const data = [{ id: 'turn', status: 'completed', items: [user] }]
  const view = projectSnapshot({ turnsPage: { data } }, { reasons: new Map(), stopping: new Set() })
  expect(view.turns[0].items[0]).toMatchObject({ kind: 'user', text })
})

it('restores image-only and pasted drafts without reusing mounted output on retry', () => {
  const wrapper = '# Files mentioned by the user:\n\n## image.png\n## My request:\n'
  const snapshots = [{ output: 'log\n[Studio 终端输出结束]\n## My request:\nlast' }]
  for (const draft of [
    '',
    withMessageParts({ body: '看图', refs: [], files: [{ id: 1, text: 'log\n'.repeat(45) }] }),
  ]) {
    const sent = withTerminalContext(draft, snapshots)
    expect(userRequest(wrapper + sent)).toBe(draft)
    expect(userRequest(sent)).toBe(draft)
    expect(userRequest(sent + '\n后续输入')).toBe(sent + '\n后续输入')
  }
})

it('projects effectiveModel (with serviceTier) and resolvedModelLabel from snapshot configuration', () => {
  const view = projectSnapshot(
    {
      cursor: { epoch: 'e1' },
      configuration: {
        effectiveModel: { id: 'gpt-5.4', serviceTier: 'priority' },
        resolvedModelLabel: 'GPT-5.4 (Fast)',
      },
      turnsPage: { data: [] },
    },
    { reasons: new Map(), stopping: new Set() },
  )
  expect(view.effectiveModel).toBe('gpt-5.4 priority')
  expect(view.resolvedModelLabel).toBe('GPT-5.4 (Fast)')
})
