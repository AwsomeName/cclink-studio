import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  conversations: {} as Record<string, unknown>,
}))

vi.mock('../../stores/agent-store', () => ({
  useAgentStore: { getState: () => state },
}))
vi.mock('../agent-conversations/conversation-run-controller', () => ({
  createConversationRunController: vi.fn(),
}))
vi.mock('../agent-conversations/view-model', () => ({
  createConversationRuntimeForWorkspace: vi.fn(),
}))

import { findTicketReply, parseJson, readAgentRun } from './company-agent-run'

const labels = { action: '创作', retry: '请重新点一次', retryShort: '重新点一次' }
const reply = (ticket: string, extra: object = {}): string => JSON.stringify({ ticket, ...extra })

function conversation(texts: string[], loading = false): unknown {
  return {
    loading,
    messages: texts.map((text) => ({
      role: 'assistant',
      content: [{ type: 'text', text }],
    })),
  }
}

function stubRun(run: object | null): void {
  vi.stubGlobal('window', {
    cclinkStudio: { agent: { getRunStatus: vi.fn(async () => run) } },
  })
}

const validate = (value: Record<string, unknown>) =>
  typeof value.n === 'number'
    ? ({ ok: true, value: value.n } as const)
    : ({ ok: false, problem: 'n 不是数字' } as const)

const read = () => readAgentRun({ conversationId: 'c', runId: 'r', ticket: 't', labels, validate })

describe('company agent run', () => {
  beforeEach(() => {
    state.conversations = {}
  })
  afterEach(() => vi.unstubAllGlobals())

  it('parses fenced and prose-wrapped JSON and keeps only this ticket', () => {
    expect(parseJson('```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(parseJson('好的：{"a":1}，请查收')).toEqual({ a: 1 })
    expect(parseJson('没有 JSON')).toBeNull()
    expect(findTicketReply([reply('t1'), reply('t2', { n: 1 })], 't2')).toMatchObject({ n: 1 })
    expect(findTicketReply([reply('t1')], 't2')).toBeNull()
  })

  it('stays pending while the run is going or the conversation is loading', async () => {
    stubRun({ runId: 'r', conversationId: 'c', status: 'running' })
    expect(await read()).toEqual({ status: 'pending' })
    stubRun({ runId: 'r', conversationId: 'c', status: 'succeeded' })
    state.conversations = { c: conversation([reply('t', { n: 1 })], true) }
    expect(await read()).toEqual({ status: 'pending' })
  })

  it('returns the validated value of a succeeded run', async () => {
    stubRun({ runId: 'r', conversationId: 'c', status: 'succeeded' })
    state.conversations = { c: conversation([reply('t', { n: 7 })]) }
    expect(await read()).toEqual({ status: 'done', value: 7 })
  })

  it('reports missing records, failed runs, missing replies and bad formats', async () => {
    stubRun(null)
    expect(await read()).toMatchObject({
      status: 'failed',
      issue: expect.stringContaining('未重复派工'),
    })
    stubRun({ runId: 'x', conversationId: 'c', status: 'succeeded' })
    expect(await read()).toMatchObject({ status: 'failed' })
    stubRun({ runId: 'r', conversationId: 'c', status: 'cancelled' })
    expect(await read()).toEqual({
      status: 'failed',
      issue: 'Bot 这次没有完成：cancelled',
      runStatus: 'cancelled',
    })
    stubRun({ runId: 'r', conversationId: 'c', status: 'succeeded' })
    state.conversations = { c: conversation([reply('other', { n: 1 })]) }
    expect(await read()).toMatchObject({
      status: 'failed',
      issue: expect.stringContaining('没有这次委托'),
    })
    state.conversations = { c: conversation([reply('t', { n: 'x' })]) }
    expect(await read()).toMatchObject({
      status: 'failed',
      issue: expect.stringContaining('n 不是数字'),
    })
  })
})
