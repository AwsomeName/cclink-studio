import { expect, it } from 'vitest'
import { AgentRuntimeStateStore } from './agent-runtime-state-store'
import { TurnSources } from './turn-source'

async function failedTurn() {
  const state = new AgentRuntimeStateStore()
  const turns = new TurnSources()
  const run = await state.beginRun({ conversationId: 'child', runId: 'quota', workspaceKey: '/a' })
  const basis = { messages: ['用户要求'], forward: ['用户要求'] }
  const source = { kind: 'delegation', from: 'parent' } as const
  turns.register(state, run, '  技术问题 ', source, basis)
  await state.finishRun('child', 'quota', 'failed', { code: 'quota_exhausted' })
  return { turns, state, source, basis }
}

it('requires a handoff and matches the conversation, workspace, latest run and trimmed text', async () => {
  const { turns, source, basis } = await failedTurn()
  const resolve = (hint?: string) => turns.resolve('child', '/a', 'quota', '技术问题', hint)
  expect(() => resolve('quota')).toThrow('现场已变化')
  turns.handoff('child', 'quota')
  for (const [id, workspace, latest, text, hint] of [
    ['other', '/a', 'quota', '技术问题', 'quota'],
    ['child', '/b', 'quota', '技术问题', 'quota'],
    ['child', '/b', 'quota', '技术问题', undefined],
    ['child', '/b', 'quota', '不同文本', undefined],
    ['child', '/a', 'later', '技术问题', 'quota'],
    ['child', '/a', 'quota', '技术问题', 'unknown'],
    ['child', '/a', 'quota', '伪造授权', 'quota'],
  ] as const)
    expect(() => turns.resolve(id, workspace, latest, text, hint)).toThrow('现场已变化')
  expect(resolve('quota')).toEqual({ source, basis })
  expect(resolve()).toEqual({ source, basis })
  expect(turns.resolve('child', '/a', 'quota', '新的要求')).toBeUndefined()
})

it('does not promote an unmarked retry to a user message after the ledger evicts its source', async () => {
  const { turns, state, basis } = await failedTurn()
  turns.handoff('child', 'quota')
  for (let i = 0; i < 500; i++) {
    const run = await state.beginRun({
      conversationId: 'other',
      runId: String(i),
      workspaceKey: '/a',
    })
    await state.finishRun('other', run.runId, 'succeeded')
    if (i === 499) turns.register(state, run, 'other', { kind: 'user' }, basis)
  }
  expect(state.latestRunId('child')).toBeUndefined()
  for (const hint of [undefined, 'quota'])
    expect(() => turns.resolve('child', '/a', undefined, '技术问题', hint)).toThrow('现场已变化')
  expect(turns.resolve('child', '/a', undefined, '新的要求')).toBeUndefined()
})

it('expires the pending hint after any new run and drops evicted records', async () => {
  const { state, turns, basis } = await failedTurn()
  turns.handoff('child', 'quota')
  const next = await state.beginRun({ conversationId: 'child', runId: 'next', workspaceKey: '/a' })
  turns.register(state, next, '新消息', { kind: 'user' }, basis)
  expect(() => turns.resolve('child', '/a', 'quota', '技术问题', 'quota')).toThrow()
  for (let i = 0; i < 500; i++) {
    const run = await state.beginRun({
      conversationId: 'other',
      runId: String(i),
      workspaceKey: '/a',
    })
    await state.finishRun('other', run.runId, 'succeeded')
  }
  turns.register(state, next, '新消息', { kind: 'user' }, basis)
  expect(state.getRun('child', 'quota')).toBeNull()
  turns.handoff('child', 'quota')
  expect(() => turns.resolve('child', '/a', 'quota', '技术问题', 'quota')).toThrow()
})
