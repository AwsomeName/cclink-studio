import { afterEach, expect, it, vi } from 'vitest'
import {
  confirmAmendment,
  deliverPartial,
  proposeSources,
  research,
  reviseAgreement,
} from './research-work'
import { freshResearch } from './research-model'
import { next, type Affair } from './affair'
import { groupOf } from './owner-status'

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

const id = '66666666-6666-4666-8666-666666666666'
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
const blocked = {
  action: 'blocked',
  reason: '两个仓库里没有 SII 的定义，也没有近期直接研究的论文。',
  outcomes: [
    { index: 1, state: 'miss', why: '只核实到 2014 年的基因组论文' },
    { index: 2, state: 'ok', why: '亚型资料原文' },
  ],
  gaps: [{ text: 'SII 定义与近期论文', why: '要查医学文献', required: true }],
  proposal: { repos: [], folders: [], web: true, why: '论文摘要页和期刊页面能给出定义和研究结果' },
}
async function settle(job: Promise<unknown>) {
  await vi.advanceTimersByTimeAsync(3000)
  await job
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  items.length = messages.length = 0
  send.mockReset()
})

it('stops for the user with a per-outcome judgment instead of failing the affair', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, { action: 'blocked', reason: '缺 SII 定义' }))
  send.mockImplementationOnce((task) => {
    expect(task).toContain('停下时必须给出结构化判断')
    return respond(task, blocked)
  })
  await settle(research(id))
  const a = items[0]
  expect(a.issue).toBe('')
  expect(a.research!.phase).toBe('decide')
  expect(a.research!.block).toMatchObject({ kind: 'sources', proposal: { web: true } })
  expect(next(a)).toEqual(['待你决定', '约定的来源不够完成 1 项必需结果'])
  expect(groupOf(a, false)).toBe('attention')

  // Widening the sources is a revision the user confirms; Owner then only fills the gap.
  await proposeSources(id)
  expect(items[0].research!.proposal).toMatchObject({
    kind: 'sources',
    plan: { web: { limit: 20 } },
  })
  expect(next(items[0])[0]).toBe('等我确认')
  send.mockImplementationOnce((task) => {
    expect(task).toContain('"amendments":[{')
    expect(task).toContain('只补：SII 定义与近期论文')
    return respond(task, {
      action: 'deliver',
      reason: '已有证据',
      conclusion: '# 简报',
      items: [{ repo, url: gh, finding: '基因组论文', quote }],
    })
  })
  await settle(confirmAmendment(id))
  const done = items[0].research!
  expect(done.phase).toBe('done')
  expect(done.plan?.web).toEqual({ limit: 20 })
  expect(done.amendments).toHaveLength(1)
  expect(done.block).toBeUndefined()
  expect(done.docs).toHaveLength(1)
})

it('delivers the verified part with its gaps and still allows filling them later', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, blocked))
  await settle(research(id))
  send.mockImplementationOnce((task) => {
    expect(task).toContain('用户已选择先交付已核实部分')
    return respond(task, {
      action: 'deliver',
      reason: '先交付',
      conclusion: '# 简报\n\n未完成：SII 定义',
      items: [{ repo, url: gh, finding: '基因组论文', quote }],
    })
  })
  send.mockImplementationOnce((task) => {
    expect(task).toContain('部分交付必须用 gaps')
    return respond(task, {
      action: 'deliver',
      reason: '先交付',
      conclusion: '# 简报\n\n未完成：SII 定义',
      items: [{ repo, url: gh, finding: '基因组论文', quote }],
      gaps: [{ text: 'SII 定义与近期论文', why: '要查医学文献', required: true }],
    })
  })
  await settle(deliverPartial(id))
  const a = items[0]
  expect(a.research!.phase).toBe('done')
  expect(a.research!.report?.gaps).toHaveLength(1)
  expect(a.research!.block).toBeDefined()
  expect(next(a)[0]).toBe('已交付 · 有缺口')
  expect(groupOf(a, false)).toBe('done')
  await proposeSources(id)
  expect(next(items[0])[0]).toBe('等我确认')
})

it('turns a goal change into a revision that keeps every agreed source', async () => {
  setup(false)
  send.mockImplementationOnce((task) => respond(task, blocked))
  await settle(research(id))
  await expect(proposeSources(id)).rejects.toThrow('本机还不能联网')
  send.mockImplementationOnce((task) =>
    respond(task, {
      reply: 'SII 改成待检验假设，论文推荐表改为可选。',
      why: 'SII 部分只写成假设',
      plan: {
        repos: [],
        scope: '表达与临床两个环节；SII 写成待检验假设',
        output: '初学者调研简报',
        outcomes: [
          { text: '相关论文推荐表', required: false },
          { text: '开源项目对照', required: true },
        ],
      },
    }),
  )
  await settle(reviseAgreement(id, 'SII 部分先只写成待检验假设'))
  const r = items[0].research!
  expect(r.phase).toBe('decide')
  expect(r.proposal).toMatchObject({ kind: 'goal', plan: { repos: [repo] } })
  expect(r.chat.at(-1)?.text).toContain('论文推荐表改为可选')
})
