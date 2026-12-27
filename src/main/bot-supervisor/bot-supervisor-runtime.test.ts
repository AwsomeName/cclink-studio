import { EventEmitter, once } from 'node:events'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentRuntimeEvent } from '../agent-core/runtime/agent-runtime'
import { BotDecisionRunner, type SupervisorAgent } from './bot-decision-runner'
import { BotSupervisorRuntime } from './bot-supervisor-runtime'
import { BotWorktreeManager } from './bot-worktree-manager'
vi.mock('electron', () => ({ app: { getPath: () => tmpdir() } }))
type Run = Parameters<SupervisorAgent['startStudioRun']>[0]
let home: string,
  root: string,
  data: string,
  bot: BotSupervisorRuntime,
  p: ReturnType<BotSupervisorRuntime['open']>,
  trees: BotWorktreeManager
const updates = new EventEmitter()
const listeners = new Set<(event: AgentRuntimeEvent) => void>()
const workers: Run[] = [],
  decisions: Run[] = [],
  responses: unknown[] = []
function emit(run: Run, result: string, ok = true) {
  for (const listener of listeners)
    listener({
      conversationId: run.conversationId,
      runId: run.context!.runId!,
      type: ok ? 'complete' : 'error',
      data: { result },
    })
}
const agent: SupervisorAgent = {
  onRuntimeEvent: (fn) => {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  },
  startStudioRun: async (input) => {
    if (input.conversationId.startsWith('bot-decide-')) {
      decisions.push(input)
      const response = responses.shift()
      emit(input, typeof response === 'string' ? response : JSON.stringify(response))
    } else {
      bot.assertDispatchable(input.conversationId)
      workers.push(input)
      updates.emit('worker')
    }
    return { runId: input.context!.runId!, receipt: {} as never }
  },
  isBusy: () => false,
  abort: vi.fn(),
  abortBotRun: vi.fn(async () => ({ accepted: true, run: null }) as never),
  setBotSessionTakeoverGuard: vi.fn(),
}
const dispatch = { action: 'dispatch_session', stepId: 's1', mode: 'readonly', instruction: '查看' }
const start = {
  ...dispatch,
  plan: [{ id: 's1', description: '查看', kind: 'session', mode: 'readonly' }],
}
const retry = { action: 'steer_retry', stepId: 's1', instruction: '修复' }
const advance = { action: 'advance_or_complete', stepId: 's1', summary: '核验通过' }
const affairDispatch = vi.fn(async () => ({ ok: true, summary: '调查结论' }))
function restart() {
  bot = new BotSupervisorRuntime({
    scope: 'project',
    userData: data,
    decisions: new BotDecisionRunner(() => agent),
    trees,
    affairs: { dispatch: affairDispatch },
    changed: (_, id) => {
      if (id && !p?.active.has(id)) updates.emit('idle')
    },
  })
  bot.attach(agent)
  p = bot.open('p', root)
}
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'bot-run-')))
  root = join(home, 'repo')
  data = join(home, 'data')
  mkdirSync(root)
  mkdirSync(data)
  trees = new BotWorktreeManager(home, data)
  restart()
  bot.setEnabled(p, true)
})
afterEach(async () => {
  await bot.stop()
  rmSync(home, { recursive: true, force: true })
  workers.length = decisions.length = responses.length = 0
  updates.removeAllListeners()
  expect(listeners.size).toBe(0)
})
const task = () => bot.snapshot(p).tasks[0]
function document() {
  const snapshot = task()
  if (snapshot.readOnly) throw Error(snapshot.error.message)
  return snapshot.document
}
const waitFor = (predicate: () => boolean) =>
  vi.waitFor(() => expect(predicate()).toBe(true), { timeout: 8000, interval: 20 })
async function launch(commands: string[] = [], write = false) {
  const id = bot.create(p, '核对 parser', commands)
  bot.confirm(p, id, task().hash)
  const inplace = { ...dispatch, mode: 'inplace-locked' }
  if (write)
    responses.push({ ...inplace, plan: [{ ...start.plan[0], mode: inplace.mode }] }, inplace)
  else responses.push(start)
  bot.command(p, id, task().hash, 'start')
  if (write) {
    await waitFor(() => task().readOnly)
    bot.confirm(p, id, task().hash)
    bot.resumeSupervision(p, id, task().hash)
  }
  await waitFor(() => workers.length === 1)
  return id
}
it('sleeps with exactly zero decision calls while a child runs, then steers a failed gate and completes', async () => {
  const verify = vi
    .spyOn(trees, 'verify')
    .mockResolvedValueOnce([{ exitCode: 7, detail: 'expected 1' }])
    .mockResolvedValue([{ exitCode: 0, detail: '' }])
  const id = await launch(['pnpm test'], true)
  expect(() => bot.command(p, id, task().hash, 'start')).toThrow()
  decisions.length = 0
  for (let i = 0; i < 30; i++)
    for (const fn of listeners)
      fn({
        conversationId: workers[0].conversationId,
        runId: workers[0].context!.runId!,
        type: 'stream' as AgentRuntimeEvent['type'],
        data: 'working',
      })
  await new Promise((resolve) => setImmediate(resolve))
  expect(decisions).toHaveLength(0)
  expect(verify).not.toHaveBeenCalled()
  responses.push(retry, advance)
  emit(workers[0], 'first')
  await waitFor(() => workers.length === 2)
  expect(decisions).toHaveLength(1)
  expect(decisions[0].text).toContain('expected 1')
  expect(decisions[0].text).toContain('"exitCode":7')
  expect(workers[1]).toMatchObject({
    conversationId: workers[0].conversationId,
    text: expect.stringContaining('修复'),
  })
  emit(workers[1], 'fixed')
  await waitFor(() => document().status === 'done')
  expect(document().steps[0]).toMatchObject({ attempts: 2, done: true })
  expect(verify).toHaveBeenCalledTimes(2)
})
it.each(['failed', 'empty'])(
  'breaks after two %s attempts before a third model wake',
  async (kind) => {
    await launch()
    responses.push(retry)
    emit(workers[0], '', kind === 'empty')
    await waitFor(() => workers.length === 2)
    emit(workers[1], '', kind === 'empty')
    await waitFor(() => document().status === 'blocked')
    expect(decisions).toHaveLength(2)
    expect(bot.snapshot(p).diagnostics.recentDecisions[0].reason).toBe('circuit_broken')
    expect(document().source).toContain('circuit_broken')
  },
)
it('fences takeover, ignores late generations including during a gate, and resumes only after handback', async () => {
  let finish!: () => void
  vi.spyOn(trees, 'verify').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve([])
      }),
  )
  const id = await launch([], true)
  const old = workers[0]
  emit(old, 'old')
  await waitFor(() => !!finish)
  bot.pauseOnUserTakeover(old.conversationId)
  expect(document().status).toBe('paused_by_user')
  expect(bot.getManagedSession(old.conversationId)?.generation).toBe(1)
  finish()
  emit(old, 'late')
  responses.push({ ...dispatch, mode: 'inplace-locked' }, advance)
  bot.resumeSupervision(p, id, task().hash)
  await waitFor(() => workers.length === 2)
  expect(workers[1]).toMatchObject({ conversationId: old.conversationId, generation: 2 })
  emit(old, 'stale')
  expect(decisions).toHaveLength(3)
  emit(workers[1], 'current')
  await waitFor(() => document().status === 'done')
  expect(document().source).not.toContain('stale')
})
it('accepts research conclusions without executing the write gate', async () => {
  const verify = vi.spyOn(trees, 'verify')
  const id = bot.create(p, '调查', ['exit 1'])
  bot.confirm(p, id, task().hash)
  responses.push(
    {
      ...dispatch,
      action: 'dispatch_affair',
      mode: 'research',
      plan: [{ ...start.plan[0], kind: 'affair', mode: 'research' }],
    },
    advance,
  )
  bot.command(p, id, task().hash, 'start')
  await waitFor(() => document().status === 'done')
  expect(affairDispatch).toHaveBeenCalledOnce()
  expect(verify).not.toHaveBeenCalled()
})
it('accepts a readonly conclusion on a red baseline and uses the selected local slots', async () => {
  bot.setSlots(p, { worker: 'claude-local', decision: 'claude-code' })
  const verify = vi.spyOn(trees, 'verify')
  await launch(['exit 1'])
  expect(decisions[0].context?.runtimeBinding).toEqual({ kind: 'claude-code' })
  expect(workers[0].context?.runtimeBinding).toEqual({ kind: 'claude-local' })
  responses.push(advance)
  emit(workers[0], '测试基线为红')
  await waitFor(() => document().status === 'done')
  expect(verify).not.toHaveBeenCalled()
})
it('reconciles a running lease once on restart and never redispatches it', async () => {
  await launch()
  await bot.stop()
  restart()
  expect(document().status).toBe('blocked')
  expect(document().source).toContain('interrupted')
  expect(bot.getManagedSession(workers[0].conversationId)?.pausedAt).toBeDefined()
  expect(bot.open('p', root)).toBe(p)
  expect(workers).toHaveLength(1)
  expect(decisions).toHaveLength(1)
})
it('reports every unsafe memory file on initial snapshot without echoing secrets', () => {
  const files = ['SOUL.md', '记忆/工作规则.md', '记忆/经验卡/third.md']
  const secret = 'sk-ant-api03-' + 'a'.repeat(28)
  for (const name of files) writeFileSync(join(root, 'Bot', name), 'line\n' + secret)
  const { issues } = bot.snapshot(p).diagnostics
  expect(issues.map((i) => i.file)).toEqual(files)
  expect(
    issues.every((i) => i.line === 2 && i.code === 'SECRET_DETECTED_IN_DECLARATIVE_FILE'),
  ).toBe(true)
  expect(JSON.stringify(issues)).not.toContain(secret)
})
it('uses stateless zero-tool decisions, two matching cards, and a single format retry', async () => {
  for (const name of ['a', 'b', 'c', 'd'])
    writeFileSync(
      join(root, 'Bot/记忆/经验卡', name + '.md'),
      '---\ntags: [' + (name === 'a' ? 'other' : 'parser') + ']\n---\nCARD-' + name,
    )
  const id = bot.create(p, 'parser', [])
  responses.push('broken', { ...dispatch, generation: 33 })
  bot.command(p, id, task().hash, 'start')
  await waitFor(() => document().status === 'blocked')
  expect(decisions).toHaveLength(2)
  expect(new Set(decisions.map((r) => r.conversationId)).size).toBe(2)
  for (const run of decisions) {
    expect(run.context).toMatchObject({
      disableBuiltinTools: true,
      allowedTools: [],
      sessionId: null,
    })
    expect(run.text.match(/CARD-/g)).toHaveLength(2)
    expect(run.text).not.toContain('CARD-a')
  }
  expect(workers).toHaveLength(0)
  expect(JSON.stringify(bot.snapshot(p).diagnostics)).not.toContain('parser')
})
it('requires confirmation of generated write scopes and trips on two identical file hashes', async () => {
  const id = bot.create(p, 'change', [])
  const write = { ...dispatch, mode: 'inplace-locked' }
  responses.push({ ...write, plan: [{ ...start.plan[0], mode: write.mode }] }, write, retry)
  bot.command(p, id, task().hash, 'start')
  await waitFor(() => task().readOnly)
  expect(workers).toHaveLength(0)
  bot.confirm(p, id, task().hash)
  vi.spyOn(trees, 'fingerprint').mockResolvedValue('unchanged')
  bot.resumeSupervision(p, id, task().hash)
  await waitFor(() => workers.length === 1)
  emit(workers[0], 'claimed complete')
  await waitFor(() => workers.length === 2)
  emit(workers[1], 'still no changes')
  await waitFor(() => document().status === 'blocked')
  expect(document().source).toContain('circuit_broken')
  expect(decisions).toHaveLength(3)
})
it('handles a status-only cancellation without dispatching or waking a model', async () => {
  await launch()
  const { conversationId, context } = workers[0]
  bot.onRunStatus({ conversationId, runId: 'old', status: 'cancelled' })
  expect(document().status).toBe('running')
  bot.onRunStatus({ conversationId, runId: context!.runId!, status: 'cancelled' })
  expect(document().status).toBe('paused_by_user')
  expect(decisions).toHaveLength(1)
})
function prepareRepo() {
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    })
  git('init', '-q')
  writeFileSync(join(root, 'a'), 'base\n')
  git('add', 'a')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'init')
  return git
}
it('requires a conflict and a fresh ledger to reset the baseline, then resumes on HEAD without modifying the checkout', async () => {
  const git = prepareRepo()
  const id = bot.create(p, 'edit', [])
  const write = { ...dispatch, mode: 'worktree' }
  const last = { ...write, stepId: 's3' }
  responses.push(
    {
      ...write,
      plan: [
        { ...start.plan[0], mode: 'worktree' },
        { ...start.plan[0], id: 's2' },
        { ...start.plan[0], mode: 'worktree', id: 's3' },
      ],
    },
    write,
    advance,
    { ...dispatch, stepId: 's2' },
    { ...advance, stepId: 's2' },
  )
  bot.command(p, id, task().hash, 'start')
  await waitFor(() => task().readOnly)
  bot.confirm(p, id, task().hash)
  expect(() => bot.command(p, id, task().hash, 'reset_baseline')).toThrow('冲突')
  bot.resumeSupervision(p, id, task().hash)
  await waitFor(() => workers.length === 1)
  const first = bot.getManagedSession(workers[0].conversationId)!.worktreePath!
  writeFileSync(join(first, 'a'), 'fixed\n')
  writeFileSync(join(first, 'uncommitted'), 'keep\n')
  emit(workers[0], 'fixed')
  await waitFor(() => document().status === 'waiting_review')
  const review = await bot.diff(p, id, task().hash)
  await bot.merge(p, id, task().hash, review.revision)
  await waitFor(() => workers.length === 2)
  writeFileSync(join(root, 'a'), 'conflicting change\n')
  git('add', 'a')
  git('-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'parallel')
  const stale = task().hash
  emit(workers[1], '调查结束')
  await waitFor(() => document().status === 'blocked')
  expect(document().log.at(-1)).toContain('冲突')
  expect(workers.length).toBe(2)
  await bot.stop()
  restart()
  expect(task()).toMatchObject({ canResetBaseline: true })
  expect(() => bot.command(p, id, stale, 'reset_baseline')).toThrow('已变化')
  expect(p.store.getState().baselines?.[id]?.conflictStep).toBe('s3')
  responses.push(last)
  bot.command(p, id, task().hash, 'reset_baseline')
  await waitFor(() => workers.length === 3)
  const next = bot.getManagedSession(workers[2].conversationId)!.worktreePath!
  expect(document().source).toContain('以当前 HEAD 重设基线')
  expect(readFileSync(join(next, 'a'), 'utf8')).toBe('conflicting change\n')
  expect(existsSync(join(next, 'uncommitted'))).toBe(false)
  expect(readFileSync(join(root, 'uncommitted'), 'utf8')).toBe('keep\n')
  expect(p.store.getState().baselines?.[id]).toBeUndefined()
  bot.command(p, id, task().hash, 'drop')
}, 60000)
it.each([true, false])(
  'restores a reviewed worktree through restart, missing=%s',
  async (missing) => {
    const git = prepareRepo()
    const id = bot.create(p, 'edit', [])
    const write = { ...dispatch, mode: 'worktree' }
    responses.push({ ...write, plan: [{ ...start.plan[0], mode: 'worktree' }] }, write, advance)
    bot.command(p, id, task().hash, 'start')
    await waitFor(() => task().readOnly)
    bot.confirm(p, id, task().hash)
    const started = once(updates, 'worker')
    bot.resumeSupervision(p, id, task().hash)
    await started
    expect(workers.length).toBe(1)
    const worker = workers[0].conversationId
    const path = bot.getManagedSession(worker)!.worktreePath!
    writeFileSync(join(path, 'a'), 'new\n')
    const settled = once(updates, 'idle')
    emit(workers[0], 'done')
    await settled
    expect(document().status).toBe('waiting_review')
    await bot.stop()
    restart()
    if (missing) {
      rmSync(path, { recursive: true })
      expect(bot.snapshot(p)).toMatchObject({ pendingCount: 1, sessions: [{ treeMissing: true }] })
      expect(() => bot.resumeSupervision(p, id, task().hash)).toThrow('隔离目录已丢失')
      responses.push(write)
      const launched = once(updates, 'worker')
      bot.command(p, id, task().hash, 'rebuild')
      await launched
      expect(workers[1].conversationId).not.toBe(worker)
      expect(bot.snapshot(p).sessions[0].treeMissing).toBe(false)
      expect(git('worktree', 'list').toString()).not.toContain(path)
      bot.command(p, id, task().hash, 'drop')
      return
    }
    const review = await bot.diff(p, id, task().hash)
    expect(review.exitCodes).toEqual([])
    expect(review.patch).toContain('+new')
    expect(readFileSync(join(root, 'a'), 'utf8')).toBe('base\n')
    writeFileSync(join(path, 'a'), 'manual\n')
    await expect(bot.merge(p, id, task().hash, review.revision)).rejects.toThrow('差异')
    bot.pauseOnUserTakeover(worker)
    responses.push(advance)
    const rechecked = once(updates, 'idle')
    bot.resumeSupervision(p, id, task().hash)
    await rechecked
    expect(document().status).toBe('waiting_review')
    const updated = await bot.diff(p, id, task().hash)
    expect(updated.revision).not.toBe(review.revision)
    await bot.merge(p, id, task().hash, updated.revision)
    expect(document().status).toBe('done')
    expect(readFileSync(join(root, 'a'), 'utf8')).toBe('manual\n')
    expect(existsSync(path)).toBe(false)
    expect(workers.length).toBe(1)
  },
  120000,
)
it('reconciles only the latest human result at handback without sending to a manual session', async () => {
  const id = await launch()
  const worker = workers[0]
  bot.pauseOnUserTakeover(worker.conversationId)
  const human = { ...worker, context: { runId: 'human-round' } }
  bot.onRunStatus({
    conversationId: worker.conversationId,
    runId: 'human-round',
    status: 'running',
  })
  emit(worker, 'late worker')
  emit(human, 'verified manually')
  bot.onRunStatus({
    conversationId: worker.conversationId,
    runId: 'human-round',
    status: 'succeeded',
  })
  responses.push(advance)
  bot.resumeSupervision(p, id, task().hash)
  await waitFor(() => document().status === 'done')
  expect(decisions[1].text).toContain('verified manually')
  expect(decisions[1].text).not.toContain('late worker')
  expect(workers.length).toBe(1)
})
