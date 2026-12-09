import { afterEach, expect, it, vi } from 'vitest'
import {
  OWNER_HOLD_MS,
  cancelPendingWork,
  interrupted,
  dispatchNow,
  holding,
  research,
  withdrawStep,
} from './research-work-local'
import { freshResearch } from './research-model'
import type { Affair } from './affair'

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
        items[items.findIndex((old) => old.id === a.id)] = a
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

const id = '77777777-7777-4777-8777-777777777777'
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
    ownerId: '00000000-0000-4000-8000-000000000001',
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
      ownerPreferences: {
        get: vi.fn(async () => ({
          webLimit: 20,
          sources: { github: true, docs: true, thirdParty: false },
        })),
      },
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
const added = {
  action: 'read',
  reason: '现有证据缺 SII 的定义',
  requests: [{ repo, terms: ['SII'] }],
  worker: { new: 'SII 定义' },
  workerReason: '与已查的亚型资料无关，单开会话',
  ask: '查 SII 的定义',
  deliverable: '定义原文',
  doneWhen: '找到定义原文',
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  items.length = messages.length = 0
  send.mockReset()
})
const findPaths = () => vi.mocked(window.cclinkStudio.ownerResearch.findPaths)
const heldDecision = () => items[0].research!.decisions!.at(-1)!

it('holds a step Owner adds and lets the user withdraw it before anything runs', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, added))
  send.mockImplementationOnce((task) => {
    expect(task).toContain('用户在派出前撤回了你追加的这一步（查 SII 的定义）')
    return respond(task, {
      action: 'deliver',
      reason: '已有证据',
      conclusion: '# 简报',
      items: [{ repo, url: gh, finding: '基因组论文', quote }],
    })
  })
  const job = research(id)
  await vi.advanceTimersByTimeAsync(1000)
  const d = heldDecision()
  expect(d).toMatchObject({ kind: 'more', worker: 'a', ask: '查 SII 的定义' })
  expect(d.holdUntil).toBeGreaterThan(Date.now())
  expect(holding(d.id)).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
  expect(items[0].research!.workers?.map((w) => w.key)).toEqual(['a'])

  withdrawStep(d.id!)
  await vi.advanceTimersByTimeAsync(3000)
  await job
  const r = items[0].research!
  const gone = r.decisions!.find((x) => x.id === d.id)!
  expect(gone).toMatchObject({ withdrawn: true, collectionClosed: true })
  expect(gone.holdUntil).toBeUndefined()
  expect(gone.workerTicket).toBeUndefined()
  expect(holding(d.id)).toBe(false)
  // The session opened only for the withdrawn step never ran, so it is gone too.
  expect(r.workers ?? []).toEqual([])
  expect(r.log.some((l) => l.startsWith('你撤回了 Bot 追加的一步'))).toBe(true)
  expect(r.phase).toBe('done')
  expect(send).toHaveBeenCalledTimes(2)
})

it('dispatches the added step by itself when the window ends', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, added))
  const job = research(id)
  await vi.advanceTimersByTimeAsync(OWNER_HOLD_MS - 2000)
  expect(send).toHaveBeenCalledTimes(1)
  expect(findPaths()).not.toHaveBeenCalled()
  expect(heldDecision().holdUntil).toBeDefined()
  await vi.advanceTimersByTimeAsync(3000)
  // Dispatch began (the session looks up candidate files) once the window closed by itself.
  expect(findPaths()).toHaveBeenCalledTimes(1)
  expect(heldDecision().holdUntil).toBeUndefined()
  expect(heldDecision().withdrawn).toBeUndefined()
  expect(holding(heldDecision().id)).toBe(false)
  await job
})

it('sends at once when the user does not want to wait', async () => {
  setup()
  send.mockImplementationOnce((task) => respond(task, added))
  const job = research(id)
  await vi.advanceTimersByTimeAsync(1000)
  dispatchNow(heldDecision().id!)
  await vi.advanceTimersByTimeAsync(500)
  expect(findPaths()).toHaveBeenCalledTimes(1)
  expect(heldDecision().holdUntil).toBeUndefined()
  await job
})

it('withdraws a step left in its window by an interruption instead of sending it unseen', async () => {
  setup()
  items[0].research!.decisions = [
    {
      id: '88888888-8888-4888-8888-888888888888',
      kind: 'more',
      reason: '缺 SII',
      requests: [{ repo, terms: ['SII'] }],
      worker: 'a',
      holdUntil: 1,
    },
  ]
  send.mockImplementationOnce((task) =>
    respond(task, {
      action: 'deliver',
      reason: '已有证据',
      conclusion: '# 简报',
      items: [{ repo, url: gh, finding: '基因组论文', quote }],
    }),
  )
  const job = research(id)
  await vi.advanceTimersByTimeAsync(3000)
  await job
  const r = items[0].research!
  expect(r.decisions![0]).toMatchObject({ withdrawn: true, collectionClosed: true })
  expect(r.decisions![0].holdUntil).toBeUndefined()
  expect(r.log.some((l) => l.includes('在派出前中断，未执行'))).toBe(true)
  expect(send).toHaveBeenCalledTimes(1)
})

it('withdraws only the paused affair from its hold or queued slot without dispatching it', async () => {
  setup()
  const peer = {
    ...structuredClone(items[0]),
    id: crypto.randomUUID(),
    ownerId: crypto.randomUUID(),
  }
  const queued = { ...structuredClone(peer), id: crypto.randomUUID() }
  items.push(peer, queued)
  send.mockImplementation((task) => respond(task, added))
  const first = research(id)
  const second = research(peer.id)
  const third = research(queued.id)
  expect(interrupted(queued.id)).toBe(false)
  cancelPendingWork(queued.id)
  await third
  expect(interrupted(queued.id)).toBe(true)
  await vi.advanceTimersByTimeAsync(1000)
  for (const item of items.slice(0, 2))
    expect(holding(item.research!.decisions!.at(-1)!.id)).toBe(true)
  items[0].paused = { at: Date.now(), reason: '修订' }
  cancelPendingWork(id)
  await first
  expect(heldDecision().withdrawn).toBe(true)
  expect(holding(items[1].research!.decisions!.at(-1)!.id)).toBe(true)
  items[1].paused = items[0].paused
  cancelPendingWork(peer.id)
  await second
  expect(send).toHaveBeenCalledTimes(2)
  expect(findPaths()).not.toHaveBeenCalled()
})
