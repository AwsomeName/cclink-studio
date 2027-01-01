import { expect, it, vi } from 'vitest'
import type { CodexHostTurnView } from '@shared/codexhost-session'
import { buildContentRenderUnits } from '../../components/common/ConversationMessageRenderer'
import { SKIP_QUESTION_REPLY } from '../agent-conversations/question-skip'
import { projectInteraction, projectTurns } from './CodexHostAgentPanel'

it('keeps question IDs, free text and multi-select answers across the controller boundary', () => {
  const respond = vi.fn()
  const { question } = projectInteraction(
    {
      requestId: 'r',
      epoch: 'e',
      title: 'Choose',
      description: '',
      native: false,
      actions: [],
      questions: [
        {
          id: 'one',
          prompt: 'Preferred options',
          choices: ['A,B'],
          multiple: true,
          freeText: true,
          optional: false,
        },
      ],
    },
    's',
    true,
    respond,
  )
  expect(question?.kind).toBe('question')
  if (question?.kind !== 'question') throw new Error('missing question')
  expect(question.question).toMatchObject({
    disabled: true,
    questions: [{ id: 'one', multiSelect: true, freeText: true }],
  })
  question.question.onSubmit({ one: ['A,B', 'other'] })
  expect(respond).toHaveBeenCalledWith('answer', { one: ['A,B', 'other'] })
})
it('skips free text without inventing a selection or replying to an approval', () => {
  const respond = vi.fn()
  const field = {
    id: 'step',
    prompt: '进度',
    choices: ['已验收'],
    multiple: false,
    freeText: true,
    optional: false,
  }
  const project = (optional: boolean) =>
    projectInteraction(
      {
        requestId: 0,
        epoch: 'current',
        title: '进度',
        description: '',
        native: false,
        actions: [],
        questions: [field, { ...field, id: 'result', freeText: false, optional }],
      },
      's',
      false,
      respond,
    ).question
  const card = project(true)
  const required = project(false)
  if (card?.kind !== 'question' || required?.kind !== 'question')
    throw new Error('missing question')
  expect(required.question.onSkip).toBeUndefined()
  card.question.onSkip!()
  expect(respond).toHaveBeenCalledWith(
    'answer',
    { step: [SKIP_QUESTION_REPLY], result: [] },
    'skip',
  )
})

it.each([
  ['full', false, false],
  ['strict', false, true],
  ['auto', false, true],
  ['full', true, true],
] as const)(
  'uses the Host turn receipt %s, protected=%s when projecting a Bash card',
  (mode, protectedSession, visible) => {
    const card = projectInteraction(
      {
        requestId: 2,
        title: 'Bash',
        description: 'Find the supported way to drive the app',
        native: false,
        actions: [{ id: 'allow', label: 'Allow', effect: 'allowOnce', stopsTurn: false }],
      },
      's',
      false,
      vi.fn(),
      { error: null, approval: { mode, protected: protectedSession } },
    )
    expect(!!card.permission).toBe(visible)
  },
)

it.each([true, false])('preserves denial semantics (native=%s)', (native) => {
  const respond = vi.fn()
  const { permission } = projectInteraction(
    {
      requestId: 'r',
      title: 'Run?',
      description: '',
      native,
      actions: [{ id: 'cancel', label: 'cancel', effect: 'deny', stopsTurn: native }],
    },
    's',
    false,
    respond,
  )
  expect(permission?.actions[0]?.label).toBe(native ? '拒绝并停止本轮' : '拒绝')
  permission?.actions[0]?.onInvoke()
  expect(respond).toHaveBeenCalledWith('cancel')
})
it('projects synchronized messages and unknown outcomes', () => {
  expect(
    projectTurns(
      [{ id: 't', state: 'unknown', items: [{ id: 'u', kind: 'user', text: 'from web' }] }],
      's',
      null,
      [JSON.stringify(['t', 'u'])],
    ),
  ).toMatchObject([
    {
      kind: 'message',
      message: { rawText: 'from web', content: [{ text: '同步追加 · from web' }] },
    },
    { kind: 'status', label: '结果未知' },
  ])
})
it('shows a finished turn like a local chat: one reply, folded steps, no status line', () => {
  const items: CodexHostTurnView['items'] = [
    { id: 'u', kind: 'user', text: 'go' },
    { id: 'r', kind: 'reasoning', text: 'thinking' },
    { id: 'c1', kind: 'command', command: 'ls', status: 'completed', exitCode: 0, output: 'a' },
    { id: 'c2', kind: 'command', command: 'no', status: 'failed', exitCode: 1 },
    { id: 'w', kind: 'other', label: '联网搜索', detail: 'q' },
    { id: 'a', kind: 'assistant', text: 'done' },
  ]
  const done = projectTurns([{ id: 't', state: 'completed', startedAt: 5, items }], 's', null)
  expect(done).toMatchObject([
    { kind: 'message', message: { role: 'user', timestamp: 5 } },
    { kind: 'message', message: { role: 'assistant', timestamp: 5, rawText: 'done' } },
  ])
  const reply = done[1]!
  if (reply.kind !== 'message') throw new Error('expected a message')
  expect(reply.message.isStreaming).toBeUndefined()
  expect(buildContentRenderUnits(reply.message.content).map((unit) => unit.type)).toEqual([
    'thinking_group',
    'tool_group',
    'block',
  ])
  expect(reply.message.content.filter((block) => block.type === 'tool_result')).toMatchObject([
    { is_error: false, content: '完成 · 退出码 0\na' },
    { is_error: true },
    { is_error: false },
  ])

  // Still running: the reply streams and its last step waits for a result.
  const live = projectTurns([{ id: 't', state: 'running', items: items.slice(0, 5) }], 's', null)
  expect(live).toHaveLength(2)
  expect(live[1]).toMatchObject({ message: { isStreaming: true } })
  expect(
    projectTurns([{ id: 't', state: 'running', items: items.slice(0, 1) }], 's', null).at(-1),
  ).toMatchObject({ kind: 'message', message: { role: 'user' } })
  expect(projectTurns([{ id: 't', state: 'failed', error: 'x', items }], 's', null).at(-1)).toEqual(
    expect.objectContaining({ kind: 'status', label: '执行失败', detail: 'x' }),
  )
})
it('says below the turns read as summaries that they are shortened', () => {
  const turn = (id: string, summaryOnly?: boolean) => ({
    id,
    state: 'completed' as const,
    summaryOnly,
    items: [{ id: 'u' + id, kind: 'user' as const, text: id }],
  })
  const notices = (...turns: ReturnType<typeof turn>[]) =>
    projectTurns(turns, 's', null)
      .map((item) => item.id)
      .filter((id) => id.startsWith('summary:'))
  expect(notices(turn('a', true), turn('b', true), turn('c'))).toEqual(['summary:c'])
  expect(notices(turn('a'), turn('b', true))).toEqual(['summary:end'])
  expect(notices(turn('a'))).toEqual([])
})
