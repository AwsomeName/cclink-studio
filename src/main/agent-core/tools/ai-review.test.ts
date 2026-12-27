import { it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AiReviews, reviewOperation } from './ai-review'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import type { PermissionMode } from './types'
const input = {
  toolName: 'Bash',
  params: { command: 'rm tmp/a' },
  riskLevel: 'destructive' as const,
}
const context = { conversationId: 'c', agentRunId: 'r' }
const yes = '{"decision":"allow","reason":"明确要求"}'
let dir = ''
afterEach(() => {
  vi.useRealTimers()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = ''
})
function setup(mode: PermissionMode = 'auto') {
  dir = mkdtempSync(join(tmpdir(), 'ai-review-'))
  const model = vi.fn(async (_input: { prompt: string }) => yes)
  const reviews = new AiReviews(join(dir, 'history'), model, () => {})
  const card = vi.fn(async () => true)
  const broker = new AgentToolAuthorizationBroker({
    reviews,
    getMode: () => mode,
    needsConfirmation: () => false,
    requestConfirmation: card,
  })
  const run = () => broker.authorizeSdkTool({ ...input, context, authorizationId: '1' })
  return { broker, model, reviews, card, run }
}
it('reviews once with recent messages and commits before granting', async () => {
  const { run, reviews, card, model } = setup()
  for (const s of ['过期', '一', '二', '可以删']) reviews.remember('c', s)
  const [result] = await Promise.all([run(), run()])
  expect(result).toMatchObject({ behavior: 'allow', confirmationGranted: true })
  expect(model).toHaveBeenCalledOnce()
  expect(model.mock.calls[0][0].prompt).toContain('["一","二","可以删"]')
  expect(reviews.list()).toMatchObject([{ decision: 'allow' }])
  expect(card).not.toHaveBeenCalled()
})
it.each(['invalid', yes.replace('allow', 'deny'), yes.replace('}', ',"extra":1}'), null])(
  'fails closed for %s',
  async (value) => {
    const { run, model, card } = setup()
    if (value) model.mockResolvedValue(value)
    else model.mockRejectedValue(Error())
    expect(await run()).toMatchObject({
      behavior: 'deny',
      reason: expect.stringContaining('AI 审核拒绝'),
    })
    expect(card).not.toHaveBeenCalled()
  },
)
it('denies failed storage', async () => {
  const { run } = setup()
  rmSync(dir, { recursive: true })
  expect((await run()).behavior).toBe('deny')
})
it('keeps secrets out of the review prompt and history', async () => {
  const { broker, model, reviews } = setup()
  const result = await broker.authorizeRemoteTurn({
    conversationId: 'host',
    runId: 'turn',
    messages: ['password=test-only'],
    signal: new AbortController().signal,
    operation: { toolName: 'Bash', workspacePath: '/remote', params: input.params },
  })
  expect(result.behavior).toBe('deny')
  expect(model).not.toHaveBeenCalled()
  expect(JSON.stringify(reviews.list())).not.toContain('test-only')
})
it('never truncates', async () => {
  const model = vi.fn()
  expect(
    (
      await reviewOperation(
        { ...input, params: { x: 'a'.repeat(20000) } },
        [],
        model,
        new AbortController(),
      )
    ).decision,
  ).toBe('deny')
  expect(model).not.toHaveBeenCalled()
})
it.each(['timeout', 'run', 'mode'])('interrupts a stalled model on %s', async (kind) => {
  vi.useFakeTimers()
  const { broker, reviews, run, model } = setup()
  let finish!: (s: string) => void
  model.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const decision = run()
  await vi.advanceTimersByTimeAsync(1)
  expect(reviews.list()[0].decision).toBe('pending')
  if (kind === 'timeout') await vi.advanceTimersByTimeAsync(45000)
  else if (kind === 'run') broker.cancelForRun('c', 'r')
  else reviews.cancel()
  expect((await decision).behavior).toBe('deny')
  finish(yes)
  expect(reviews.list()[0].decision).toBe('deny')
})
it.each(['strict'] as const)('retains %s cards', async (mode) => {
  const { run, card, model } = setup(mode)
  await run()
  expect(card).toHaveBeenCalledOnce()
  expect(model).not.toHaveBeenCalled()
})
it('keeps human-only cards', async () => {
  const { broker, card, model } = setup()
  await broker.authorizeInternalTool({
    ...input,
    context,
    annotations: { readOnlyHint: false, destructiveHint: true },
    executionPolicy: { humanOnly: true, requireConfirmation: true },
  })
  expect(card).toHaveBeenCalledOnce()
  expect(model).not.toHaveBeenCalled()
})
it.each([
  ['a fenced verdict', '```json\n' + yes + '\n```'],
  [
    'a long multi-line reason',
    JSON.stringify({ decision: 'allow', reason: '明确\n要求'.repeat(200) }),
  ],
])('accepts %s', async (_name, value) => {
  const { run, model } = setup()
  model.mockResolvedValue(value)
  expect((await run()).behavior).toBe('allow')
})
it('sets a damaged history aside instead of denying every later operation', async () => {
  const { run, reviews } = setup()
  writeFileSync(join(dir, 'history'), '{broken')
  expect((await run()).behavior).toBe('allow')
  expect(reviews.list()).toHaveLength(1)
  expect(readdirSync(dir).some((name) => name.startsWith('history.corrupt-'))).toBe(true)
})

it.each([
  ['auto', 1, 0],
  ['strict', 0, 1],
] as const)(
  'routes an outside delete of a granted run in %s mode',
  async (mode, reviewed, asked) => {
    const { broker, model, reviews, card } = setup(mode)
    reviews.remember('c', '删除下载里的 a.txt')
    await broker.authorizeSdkTool({
      ...input,
      context: {
        ...context,
        trustedWorkspace: {
          kind: 'local',
          rootPath: '/space',
          workspaceKey: '/space',
          machineAccess: { protectedRoots: ['/data'] },
        },
      },
      authorizationId: 'outside',
    })
    expect(model).toHaveBeenCalledTimes(reviewed)
    expect(card).toHaveBeenCalledTimes(asked)
    if (reviewed) expect(model.mock.calls[0][0].prompt).toContain('用户已允许本次对话访问整台电脑')
    else expect(card).toHaveBeenCalledWith(expect.objectContaining({ machineAccess: true }))
  },
)

it('judges delegated work by the real user messages of its initiator', async () => {
  const { run, reviews, model } = setup()
  reviews.remember('c', '子会话里的旧任务')
  reviews.remember('parent', '让 Codex 删除 tmp/a')
  reviews.begin('parent', 'p', reviews.own('parent'))
  reviews.begin('c', 'r', reviews.inherit('parent', 'p', 'c'))
  await run()
  const prompt = model.mock.calls[0][0].prompt
  expect(prompt).toContain('"用户原话":["子会话里的旧任务","让 Codex 删除 tmp/a"]')
})

it('keeps the local restriction and only forwards this task across A → B → C', async () => {
  const { reviews, model, run } = setup()
  for (const m of ['甲', '乙', '丙']) reviews.remember('a', m)
  reviews.remember('c', '旧任务')
  reviews.remember('c', '目标限制')
  reviews.begin('a', 'a1', reviews.own('a'))
  reviews.begin('c', 'r', reviews.inherit('a', 'a1', 'c'))
  await run()
  expect(model.mock.calls[0][0].prompt).toContain('["目标限制","乙","丙"]')
  expect(reviews.inherit('c', 'r', 'next').messages).toEqual(['乙', '丙'])
  reviews.finish('c', 'r')
  expect(reviews.inherit('c', 'r', 'next').messages).toEqual([])
  expect(reviews.own('c').messages).toEqual(['旧任务', '目标限制'])
  reviews.remember('new', '新要求')
  reviews.begin('new', 'n', reviews.own('new'))
  reviews.begin('c', 'r2', reviews.inherit('new', 'n', 'c'))
  expect(reviews.inherit('c', 'r2', 'next').messages).toEqual(['新要求'])
  reviews.supplement('c', 'r2', '新要求')
  expect(reviews.inherit('c', 'r2', 'next').messages).toEqual(['新要求'])
})
