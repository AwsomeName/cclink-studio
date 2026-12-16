import { expect, it, vi } from 'vitest'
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
  question.question.onSubmitChoices?.({ one: ['A,B', 'other'] })
  expect(respond).toHaveBeenCalledWith('answer', { one: ['A,B', 'other'] })
})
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
      ['u'],
    ),
  ).toMatchObject([
    { kind: 'message', message: { rawText: '同步追加 · from web' } },
    { kind: 'status', label: '结果未知' },
  ])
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
