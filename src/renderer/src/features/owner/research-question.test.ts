import { afterEach, expect, it, vi } from 'vitest'
import { converse, research } from './research-work-local'
import { freshResearch } from './research-model'
import type { Affair } from './affair'

const { items, send, messages, prepare } = vi.hoisted(() => ({
  items: [] as Affair[],
  send: vi.fn(),
  prepare: vi.fn(async (_a: unknown, mode: string) => ({ id: mode })),
  messages: [] as { role: string; content: { type: string; text: string }[] }[],
}))
vi.mock('./owner-store', () => ({
  useOwners: {
    getState: () => ({
      items,
      save: (a: Affair) => {
        items[0] = a
        return true
      },
    }),
  },
}))
vi.mock('./owner-agent', () => ({
  ensureSession: (_a: Affair, mode: string) => mode,
  prepareSession: prepare,
  session: (_a: Affair, mode: string) => mode,
}))
vi.mock('../agent-conversations/conversation-run-controller', () => ({
  createConversationRunController: () => ({ send }),
}))
vi.mock('../../stores/agent-store', () => ({
  useAgentStore: {
    getState: () => ({
      conversations: { main: { messages }, a: { messages }, chat: { messages } },
    }),
  },
}))

function setup() {
  items.push({
    id: 'affair',
    title: '芯片',
    goal: '读 RTL',
    sources: [],
    confirmed: true,
    updated: 1,
    issue: '还缺源码',
    run: 'worker-run',
    attempt: null,
    method: null,
    ownerId: '00000000-0000-4000-8000-000000000001',
    result: null,
    research: {
      ...freshResearch(),
      phase: 'error',
      plan: { repos: ['lowRISC/ibex'], scope: '阅读', output: '入门卡' },
    },
  })
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    cclinkStudio: {
      ownerResearch: { readFile: vi.fn(), findPaths: vi.fn() },
      agent: {
        getStatus: async () => ({ busy: true }),
        getRunStatus: async (conversationId: string, runId: string) => ({
          conversationId,
          runId,
          status: 'succeeded',
        }),
      },
    },
  })
}
// A stop with its structured judgment; Studio hands it to the user instead of failing the affair.
const stop = (reason: string) => ({
  action: 'blocked',
  reason,
  outcomes: [],
  gaps: [{ text: reason, why: '仓库资料不含这项', required: true }],
})
function respond(task: string, data: Record<string, unknown>) {
  const ticket = /ticket="([^"]+)"/.exec(task)?.[1]
  messages.push({
    role: 'assistant',
    content: [{ type: 'text', text: JSON.stringify({ ...data, ticket }) }],
  })
  return { status: 'accepted', runId: 'main-run' }
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  items.length = messages.length = 0
  send.mockReset()
  prepare.mockReset()
  prepare.mockImplementation(async (_a, mode) => ({ id: mode }))
})

it('keeps a failed question on its message and retries without changing the affair or A', async () => {
  setup()
  send.mockResolvedValueOnce({ status: 'failed', error: '答疑断线' })
  await converse('affair', '为什么要补查？')
  const first = items[0].research!.chat[0]
  expect(first.answerError).toContain('答疑断线')
  send.mockImplementationOnce((task) => respond(task, { reply: '需要定位赋值语句。' }))
  const retry = converse('affair', first.text, first.questionId)
  await converse('affair', first.text, first.questionId)
  await vi.advanceTimersByTimeAsync(800)
  await retry
  expect(items[0]).toMatchObject({
    run: 'worker-run',
    issue: '还缺源码',
    research: {
      phase: 'error',
      chat: [{ questionId: first.questionId, answer: '需要定位赋值语句。' }],
    },
  })
  expect(items[0].research!.chat[0].answerError).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(2)
})

const chatting = (task: string) => task.includes('正在和用户对话')

it('answers on the chat session without waiting for an in-flight Owner decision', async () => {
  setup()
  send.mockImplementation((task) =>
    chatting(task)
      ? respond(task, { reply: '还需要时序依据。' })
      : respond(task, stop('官方资料缺少时序定义')),
  )
  const job = research('affair')
  await vi.advanceTimersByTimeAsync(1)
  const question = converse('affair', '当前依据是什么？')
  await vi.advanceTimersByTimeAsync(1)
  expect(send).toHaveBeenCalledTimes(2)
  expect(prepare.mock.calls.map((c) => c[1])).toEqual(['main', 'chat'])
  await vi.advanceTimersByTimeAsync(2000)
  await Promise.all([job, question])
  expect(items[0].research).toMatchObject({
    phase: 'decide',
    block: { reason: '官方资料缺少时序定义' },
  })
  expect(items[0].research!.chat.find((m) => m.questionId)?.answer).toBe('还需要时序依据。')
})

it('falls back to the main session when the chat session cannot start', async () => {
  setup()
  prepare.mockImplementation(async (_a, mode) => {
    if (mode === 'chat') throw Error('关联会话已归档')
    return { id: mode }
  })
  send.mockImplementationOnce((task) => respond(task, { reply: '按主会话答复。' }))
  const question = converse('affair', '进展如何？')
  await vi.advanceTimersByTimeAsync(1000)
  await question
  expect(prepare.mock.calls.map((c) => c[1])).toEqual(['chat', 'main'])
  expect(items[0].research!.chat[0]).toMatchObject({ answer: '按主会话答复。' })
  expect(send).toHaveBeenCalledTimes(1)
})

it.each(['matching receipt', 'saved file selection'] as const)(
  'resumes the original A from its %s',
  async (stage) => {
    setup()
    const repo = 'lowRISC/ibex',
      ticket = crypto.randomUUID()
    const files = [{ repo, path: '@README', purpose: '查定位' }]
    const saved = stage === 'saved file selection'
    items[0].research!.decisions = [
      {
        kind: 'read',
        reason: '核对定位',
        requests: [{ repo, terms: [] }],
        workerRunId: 'original-A',
        workerTicket: ticket,
        ...(saved && {
          workerReturned: true,
          workerFiles: [{ repo, path: 'rtl/already.sv', purpose: '已处理' }, ...files],
          filesProcessed: 1,
        }),
      },
    ]
    if (!saved) {
      for (const reply of [
        { ticket, files },
        { ticket: crypto.randomUUID(), files: [] },
      ])
        messages.push({
          role: 'assistant',
          content: [{ type: 'text', text: JSON.stringify(reply) }],
        })
    }
    const read = vi.mocked(window.cclinkStudio.ownerResearch.readFile)
    read.mockResolvedValue({
      ok: true,
      repo,
      sha: '1'.repeat(40),
      at: 1,
      url: 'https://example.org/ibex',
      startLine: 1,
      text: 'Ibex CPU',
    })
    send.mockImplementationOnce((task) => respond(task, stop('还缺判断依据')))
    const job = research('affair')
    await vi.advanceTimersByTimeAsync(2500)
    await job
    expect(read.mock.calls).toEqual([[repo, '@README', '', '']])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toContain('你是本事务 Bot')
    expect(items[0].research!.docs[0].text).toBe('Ibex CPU')
    expect(items[0].research!.decisions).toMatchObject([
      { workerRunId: 'original-A', collectionClosed: true, filesProcessed: saved ? 2 : 1 },
    ])
  },
)

it('does not redispatch an unacknowledged A or allow reassignment while A is busy', async () => {
  setup()
  items[0].research!.decisions = [
    {
      kind: 'read',
      reason: '查原文',
      workerTicket: crypto.randomUUID(),
      requests: [{ repo: 'lowRISC/ibex', terms: [] }],
    },
  ]
  await research('affair')
  expect(items[0].issue).toContain('未重派')
  await research('affair', true)
  expect(items[0].issue).toContain('仍在执行')
  expect(items[0].research!.decisions![0].collectionClosed).toBeUndefined()
  expect(send).not.toHaveBeenCalled()
})

it('requires an explicit decision for an interrupted legacy order without a matching receipt key', async () => {
  setup()
  items[0].research!.decisions = [
    {
      kind: 'read',
      reason: '旧委托',
      workerReturned: true,
      workerRunId: 'legacy-A',
      requests: [{ repo: 'lowRISC/ibex', terms: [] }],
    },
  ]
  await research('affair')
  expect(items[0].issue).toContain('无法唯一核对')
  expect(send).not.toHaveBeenCalled()
})

it('uses the effective source preferences in planning and stamps the trusted cap on the unconfirmed draft', async () => {
  setup()
  const a = items[0]
  a.confirmed = false
  a.research = freshResearch()
  window.cclinkStudio.ownerPreferences = {
    get: async () => ({ webLimit: 7, sources: { github: false, docs: true, thirdParty: false } }),
  } as typeof window.cclinkStudio.ownerPreferences
  window.cclinkStudio.ownerWeb = {
    status: async () => ({ ready: true }),
  } as typeof window.cclinkStudio.ownerWeb
  window.cclinkStudio.ownerSources = {
    list: async () => [],
  } as unknown as typeof window.cclinkStudio.ownerSources
  send.mockImplementationOnce((task) =>
    respond(task, {
      reply: '请确认约定',
      plan: { scope: '官方资料', output: '简报', repos: [], web: { limit: 200 } },
    }),
  )
  const job = converse(a.id, '查公开资料')
  await vi.advanceTimersByTimeAsync(1000)
  await job
  expect(send.mock.calls[0][0]).toContain('用户常用来源：官方文档。')
  expect(items[0]).toMatchObject({
    confirmed: false,
    research: { phase: 'ready', plan: { web: { limit: 7 } } },
  })
})
