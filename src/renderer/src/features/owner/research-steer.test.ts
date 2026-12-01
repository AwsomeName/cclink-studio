import { afterEach, expect, it, vi } from 'vitest'
import {
  askOwner,
  continueSameSources,
  discuss,
  pendingDirectives,
  steerable,
  withdrawProposal,
  withdrawStep,
} from './research-work'
import { freshResearch } from './research-model'
import { next, type Affair } from './affair'

const { items, send, messages } = vi.hoisted(() => ({
  items: [] as Affair[],
  send: vi.fn(),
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
  prepareSession: async (_a: Affair, mode: string) => ({ id: mode }),
  session: (a: Affair, mode: string) => 'owner-' + a.id + '-' + mode,
}))
vi.mock('../agent-conversations/conversation-run-controller', () => ({
  createConversationRunController: () => ({ send }),
}))
vi.mock('../../stores/agent-store', () => ({
  useAgentStore: { getState: () => ({ conversations: { main: { messages } } }) },
}))

const id = '99999999-9999-4999-8999-999999999999'
const repo = 'BioinformaticsFMRP/TCGAbiolinks'
const gh = 'https://github.com/' + repo + '/blob/' + '1'.repeat(40) + '/vignettes/subtypes.Rmd'
const quote = 'Integrated Genomic Characterization of Papillary Thyroid Carcinoma'
function setup(web = true) {
  items.push({
    id,
    title: '甲状腺乳头状癌 XXX 与 SII',
    goal: '调研 XXX 在甲状腺乳头状癌中的表达及与 SII 的相关性',
    sources: [],
    confirmed: true,
    updated: 1,
    issue: '',
    run: null,
    attempt: null,
    method: null,
    result: null,
    research: {
      ...freshResearch(),
      phase: 'checking',
      plan: {
        repos: [repo],
        scope: '表达、临床与 SII 四个环节',
        output: '初学者调研简报',
        outcomes: [
          { text: '相关论文推荐表', required: true },
          { text: '开源项目对照', required: true },
        ],
      },
      docs: [
        {
          repo,
          path: 'vignettes/subtypes.Rmd',
          startLine: 101,
          text: quote,
          url: gh,
          sha: 'a'.repeat(40),
          at: 1,
        },
      ],
    },
  })
  vi.useFakeTimers()
  vi.stubGlobal('window', {
    cclinkStudio: {
      ownerResearch: { readFile: vi.fn(), findPaths: vi.fn() },
      ownerSources: { list: vi.fn(async () => []) },
      ownerWeb: {
        status: vi.fn(async () => (web ? { ready: true } : { ready: false, reason: '未启用' })),
      },
      ownerPreferences: { get: vi.fn(async () => ({ webLimit: 20 })) },
      agent: {
        getStatus: async () => ({ busy: false }),
        getRunStatus: async (conversationId: string, runId: string) => ({
          conversationId,
          runId,
          status: 'succeeded',
        }),
      },
    },
  })
}
function respond(task: string, data: Record<string, unknown>) {
  const ticket = /ticket="([^"]+)"/.exec(task)?.[1]
  messages.push({
    role: 'assistant',
    content: [{ type: 'text', text: JSON.stringify({ ...data, ticket }) }],
  })
  return { status: 'accepted', runId: 'main-run-' + messages.length }
}
const deliver = {
  action: 'deliver',
  reason: '已有证据',
  conclusion: '# 简报',
  items: [{ repo, url: gh, finding: '基因组论文', quote }],
}
const read = {
  action: 'read',
  reason: '按你的要求先查 SII 定义',
  requests: [{ repo, terms: ['SII'] }],
  worker: { new: 'SII 定义' },
  workerReason: '独立问题',
  ask: '查 SII 的定义',
  deliverable: '定义原文',
  doneWhen: '找到定义原文',
}
const directiveId = (task: string) => /"directives":\[\{"id":"([^"]+)"/.exec(task)?.[1]
async function settleAsk(job: Promise<unknown>) {
  await vi.advanceTimersByTimeAsync(1000)
  await job
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  items.length = messages.length = 0
  send.mockReset()
})

it('turns an instruction in the chat into a held step Owner adds within the agreement', async () => {
  setup()
  expect(steerable(items[0])).toBe(true)
  send.mockImplementationOnce((task) => {
    expect(task).toContain('"canSteer":true')
    return respond(task, { reply: '已转给执行流程。', instruction: '先查 SII 的定义再继续' })
  })
  send.mockImplementationOnce((task) => {
    expect(task).toContain('用户在执行中给了指令')
    return respond(task, {
      ...read,
      directives: [{ id: directiveId(task), outcome: 'adjusted', note: '先派一步查 SII 定义' }],
    })
  })
  send.mockImplementationOnce((task) => respond(task, deliver))
  const asking = discuss(id, '先把 SII 的定义查清楚')
  await vi.advanceTimersByTimeAsync(1000)
  await asking
  const queued = items[0].research!.directives!
  expect(queued).toMatchObject([{ text: '先查 SII 的定义再继续' }])
  expect(items[0].research!.chat.at(-1)).toMatchObject({ who: '你', answer: '已转给执行流程。' })
  expect(queued[0].from).toBe(items[0].research!.chat.at(-1)!.questionId)
  // The stopped run picked the instruction up by itself.
  await vi.advanceTimersByTimeAsync(2000)
  const r = items[0].research!
  expect(pendingDirectives(r)).toEqual([])
  expect(r.directives![0]).toMatchObject({ outcome: 'adjusted', note: '先派一步查 SII 定义' })
  expect(r.chat.some((m) => m.who === 'Owner' && m.text.includes('先派一步查 SII 定义'))).toBe(true)
  // A step made from your instruction gets the same withdraw window.
  const step = r.decisions!.at(-1)!
  expect(step.holdUntil).toBeDefined()
  withdrawStep(step.id!)
  await vi.advanceTimersByTimeAsync(3000)
  expect(items[0].research!.phase).toBe('done')
})

it('stops and drafts a revision when the instruction needs a wider agreement', async () => {
  setup()
  send.mockImplementationOnce((task) =>
    respond(task, { reply: '已转给执行流程。', instruction: '把交付物改成只讲表达部分' }),
  )
  send.mockImplementationOnce((task) =>
    respond(task, {
      ...deliver,
      directives: [{ id: directiveId(task), outcome: 'agreement', note: '这会改交付物' }],
    }),
  )
  send.mockImplementationOnce((task) => {
    expect(task).toContain('把交付物改成只讲表达部分')
    return respond(task, {
      reply: '修改稿：交付物只讲表达部分。',
      why: '只讲表达部分',
      plan: { ...items[0].research!.plan, output: '只讲表达部分的简报' },
    })
  })
  await settleAsk(askOwner(id, '交付物只讲表达就行'))
  await vi.advanceTimersByTimeAsync(3000)
  const r = items[0].research!
  // Owner's delivery in the same reply is not taken: the agreement changes first.
  expect(r.report).toBeNull()
  expect(r.phase).toBe('decide')
  expect(r.block).toMatchObject({ kind: 'request', gaps: [{ text: '把交付物改成只讲表达部分' }] })
  expect(r.proposal).toMatchObject({ kind: 'goal', plan: { output: '只讲表达部分的简报' } })
  expect(next(items[0])[0]).toBe('等我确认')
  // The user's words are not repeated in the chat by the revision.
  expect(r.chat.filter((m) => m.who === '你')).toHaveLength(1)

  // Declining the revision lets the run go on under the agreement as it was.
  await withdrawProposal(id)
  expect(next(items[0])).toEqual(['待你决定', '你的要求超出已确认约定，需要改约定'])
  send.mockImplementationOnce((task) => respond(task, deliver))
  const job = continueSameSources(id)
  await vi.advanceTimersByTimeAsync(3000)
  await job
  expect(items[0].research!.phase).toBe('done')
  expect(items[0].research!.plan!.output).toBe('初学者调研简报')
})

it('asks Owner again until every instruction is answered', async () => {
  setup()
  items[0].research!.directives = [
    { id: '12121212-1212-4212-8212-121212121212', text: '不要查临床部分', at: 1 },
  ]
  send.mockImplementationOnce((task) => respond(task, deliver))
  send.mockImplementationOnce((task) => {
    expect(task).toContain('必须对 directives 里的每条用户指令给出 directives 回复')
    return respond(task, {
      ...deliver,
      directives: [{ id: directiveId(task), outcome: 'declined', note: '临床部分是必需结果' }],
    })
  })
  const { research } = await import('./research-work')
  const job = research(id)
  await vi.advanceTimersByTimeAsync(3000)
  await job
  const r = items[0].research!
  expect(r.directives![0]).toMatchObject({ outcome: 'declined' })
  expect(r.phase).toBe('done')
})

it('only answers when the message is a question or the run can no longer change', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, { reply: '正在核对亚型资料。' }))
  await settleAsk(askOwner(id, '现在进行到哪了？'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(items[0].research!.directives).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(1)

  items[0].research!.phase = 'done'
  items[0].research!.report = {
    conclusion: '# 简报',
    items: [],
  } as unknown as NonNullable<Affair['research']>['report']
  expect(steerable(items[0])).toBe(false)
  send.mockImplementationOnce((task) => {
    expect(task).toContain('"canSteer":false')
    return respond(task, { reply: '已交付，不能再改。', instruction: '重新查一遍' })
  })
  await settleAsk(askOwner(id, '重新查一遍'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(items[0].research!.directives).toBeUndefined()
  expect(send).toHaveBeenCalledTimes(2)
})
