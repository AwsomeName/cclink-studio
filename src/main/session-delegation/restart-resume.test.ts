import { it, expect, vi } from 'vitest'
import { fixture } from './local-test-fixture'
import { ResumeAttempt } from './restart-resume'
import type { AgentRunConfigurationReceipt } from '../../shared/agent-role'

const child = 'agent-2-child'
const runId = 'resume'
function receipt(conversationId: string, run = runId): AgentRunConfigurationReceipt {
  return {
    conversationId,
    runId: run,
    roleRef: { roleId: 'role', version: 1 },
    configurationRevision: 1,
    configurationFingerprint: null,
    runtimeSessionMode: 'new',
    skills: [],
  }
}

async function setup() {
  const f = await fixture()
  const { open, state, c } = f
  const resume = open.wake.resumptions
  const scope = { ...c, check: vi.fn() }
  await state.finishRun(c.id, c.runId, 'succeeded')
  const advance = async (turn: string) => {
    await state.beginRun({ conversationId: child, runId: turn, workspaceKey: c.path })
    await state.finishRun(child, turn, 'succeeded')
  }
  await advance('old')
  await advance('current')
  const {
    added: [old, current],
  } = await open.records.trackBatch({
    parent: c.id,
    members: ['old', 'current'].map((turn) => ({
      child,
      turn,
      origin: 'local',
      kind: 'delegated',
    })),
  })
  await open.records.transition([old.id, current.id], ['pending'], 'restart')
  const request = { operationId: 'op', ids: [current.id] }
  const submit = vi.fn(async (_: string, attempt: ResumeAttempt) => {
    await state.beginRun({ conversationId: c.id, runId: attempt.runId, workspaceKey: c.path })
    const result = receipt(c.id, attempt.runId)
    attempt.dispatch('codex', result)
    return result
  })
  return { ...f, resume, scope, advance, old, current, request, submit, caller: { ...c, runId } }
}

it('only offers the exact current turn, verifies ownership and ignores by record id', async () => {
  const { resume, scope, old, current, request, inspect, startStudioRun, submit } = await setup()
  expect((await resume.query(scope)).items).toMatchObject([
    { id: old.id, child, action: 'review', reason: 'advanced' },
    { id: current.id, child, action: 'ready' },
  ])
  await expect(resume.query({ ...scope, path: '/other' })).rejects.toThrow('项目')
  await expect(resume.dismiss({ ...scope, id: 'bot-worker-x' }, [current.id])).rejects.toThrow(
    '会话',
  )
  expect(
    await resume.send(scope, runId, { ...request, ids: [old.id, current.id] }, submit),
  ).toMatchObject({ success: false })
  expect(submit).not.toHaveBeenCalled()
  await resume.dismiss(scope, [old.id])
  const original = inspect.getMockImplementation()!
  inspect.mockImplementation(async (id, path) => (id === child ? null : original(id, path)))
  expect((await resume.query(scope)).items).toMatchObject([
    { id: current.id, action: 'review', reason: 'missing' },
  ])
  expect(startStudioRun).not.toHaveBeenCalled()
})

it('deduplicates repeated operations and races between two senders, even after acceptance', async () => {
  const { resume, scope, request, submit, open, old } = await setup()
  const first = resume.send(scope, runId, request, submit)
  const second = resume.send(scope, 'duplicate', request, submit)
  const another = resume.send(scope, 'another', { ...request, operationId: 'another' }, submit)
  expect(await first).toMatchObject({ success: true, configurationReceipt: { runId } })
  expect(await second).toEqual(await first)
  expect(await another).toMatchObject({ success: false })
  expect(await resume.send(scope, 'late', request, submit)).toEqual(await first)
  expect(await resume.send(scope, 'foreign', { ...request, ids: [old.id] }, submit)).toMatchObject({
    success: false,
  })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0][0]).toContain('studio_delegate_read ' + child + ' · 轮次 current')
  expect(await open.records.interrupted(scope.id)).toMatchObject([{ id: old.id }])
})

it.each(['read', 'wait'] as const)(
  'guards %s before and after inspecting the renderer',
  async (name) => {
    for (const during of [false, true]) {
      const { resume, scope, request, submit, service, inspect, advance, caller, open } =
        await setup()
      await resume.send(scope, runId, request, submit)
      const consume = vi.spyOn(open.records, 'consume')
      inspect.mockClear()
      if (during) {
        const original = inspect.getMockImplementation()!
        inspect.mockImplementationOnce(async (id, path) => {
          const view = await original(id, path)
          await advance('next')
          return { ...view!, reply: 'SECRET' }
        })
      } else await advance('next')
      const call = name === 'read' ? service.read(caller, child) : service.wait(caller, [child], {})
      await expect(call).rejects.toMatchObject({
        reason: 'stale',
        message: '子会话已进入下一轮，请打开会话核对',
      })
      expect(inspect).toHaveBeenCalledTimes(during ? 1 : 0)
      expect(consume).not.toHaveBeenCalled()
    }
  },
)

it('advances only the current binding after a successful follow-up and drops it on terminal status', async () => {
  const { open, resume, scope, request, submit, service, caller, state } = await setup()
  await resume.send(scope, runId, request, submit)
  const follow = await service.submit(caller, {
    sessionId: child,
    message: '继续',
    wait: false,
    watch: false,
  })
  expect(follow.activeTurnId).toBeTruthy()
  expect(resume.expected(scope.id, runId, child)).toBe(follow.activeTurnId)
  expect(resume.expected(scope.id, 'other', child)).toBeUndefined()
  expect((await service.read(caller, child)).activeTurnId).toBe(follow.activeTurnId)
  open.wake.run((await state.finishRun(scope.id, runId, 'failed'))!)
  expect(resume.expected(scope.id, runId, child)).toBeUndefined()
})

it('does not acknowledge dismissal or allow a retry when the reservation cannot be released', async () => {
  const { open, resume, scope, request, old } = await setup()
  vi.spyOn(open.records, 'settleResume').mockRejectedValueOnce(Error('full'))
  const result = await resume.send(scope, runId, request, async () => {
    throw Error('before dispatch')
  })
  expect(result).toMatchObject({ success: false, reason: 'unknown' })
  await expect(resume.dismiss(scope, [old.id, ...request.ids])).rejects.toMatchObject({
    reason: 'stale',
  })
  expect(await open.records.interrupted(scope.id)).toMatchObject([{ id: old.id }])
  open.dispose()
})

it('leaves a reserved row protected on settlement failure', async () => {
  const { open, resume, scope, request, submit, current } = await setup()
  vi.spyOn(open.records, 'settleResume').mockRejectedValueOnce(Error('full'))
  expect(await resume.send(scope, runId, request, submit)).toMatchObject({ success: true })
  expect(
    await resume.send(scope, 'retry', { ...request, operationId: 'retry' }, submit),
  ).toMatchObject({ success: false })
  const { existing } = await open.records.trackBatch({
    parent: scope.id,
    members: [{ child, turn: current.turn, origin: 'local', kind: 'delegated' }],
  })
  expect(existing).toMatchObject([{ outcome: 'resuming', resumeRun: runId }])
  expect(submit).toHaveBeenCalledOnce()
})

it.each(['codex', 'claude-code', 'claude-local', 'agy', 'opencode'] as const)(
  'uses only matching raw backend events or a successful send for %s',
  async (kind) => {
    const parent = 'agent-1-parent'
    const make = () => {
      const attempt = new ResumeAttempt(parent, runId, [], () => {})
      attempt.dispatch(kind, receipt(parent))
      return attempt
    }
    const event = {
      conversationId: parent,
      runId,
      type: 'stream' as const,
      data: kind.startsWith('claude')
        ? { type: 'assistant', message: { content: [] } }
        : { protocol: 'studio-agent-event-v1', event: { type: 'text-delta', text: 'ok' } },
    }
    const unknown = make()
    unknown.event({ ...event, runId: 'other' })
    unknown.event({ ...event, conversationId: 'agent-2-other' })
    unknown.event({ ...event, type: 'system', data: { subtype: 'init' } })
    unknown.event({
      ...event,
      data: { protocol: 'studio-agent-event-v1', event: { type: 'session' } },
    })
    unknown.event({ ...event, type: 'error', data: { code: 'offline' } })
    unknown.returned()
    expect(await unknown.result).toMatchObject({
      outcome: 'resume-unknown',
      result: { success: false, reason: 'unknown' },
    })
    const received = make()
    received.event(event)
    received.failed()
    expect(await received.result).toMatchObject({ outcome: 'resumed', result: { success: true } })
    const sent = make()
    sent.returned()
    expect(await sent.result).toMatchObject({ outcome: 'resumed' })
  },
)

it.each(['disconnect', 'exit', 'explicit-rejection', 'accepted-then-failed'])(
  'settles once for %s even with a long-running send',
  async (scenario) => {
    const { open, resume, scope, request, submit, current } = await setup()
    const result = await resume.send(scope, runId, request, async (text, attempt) => {
      const r = receipt(scope.id)
      const event = {
        conversationId: scope.id,
        runId,
        type: 'system' as const,
        data: { subtype: 'supplement_ready' },
      }
      if (scenario === 'explicit-rejection') {
        attempt.dispatch('claude-local', r)
        attempt.event({
          ...event,
          type: 'error',
          data: { code: 'native_scheduling_state_detected' },
        })
        return r
      }
      await submit(text, attempt)
      if (scenario === 'exit') void open.wake.suspend()
      if (scenario === 'accepted-then-failed') attempt.event(event)
      if (scenario === 'disconnect') throw Error('disconnect')
      return new Promise<AgentRunConfigurationReceipt>(() => {})
    })
    if (scenario === 'accepted-then-failed') expect(result.success).toBe(true)
    else if (scenario === 'explicit-rejection')
      expect(result).toEqual({ success: false, error: '续接未提交' })
    else {
      expect(result).toMatchObject({ success: false, reason: 'unknown' })
      if (scenario !== 'exit')
        expect((await resume.query(scope)).items[1]).toMatchObject({
          action: 'review',
          reason: 'unknown',
        })
    }
    const { existing } = await open.records.trackBatch({
      parent: scope.id,
      members: [{ child, turn: current.turn, origin: 'local', kind: 'delegated' }],
    })
    expect(existing[0].outcome).toBe(
      scenario === 'accepted-then-failed'
        ? 'resumed'
        : scenario === 'explicit-rejection'
          ? 'restart'
          : 'resume-unknown',
    )
  },
)

it('cannot claim while the parent is running or the module is disabled, even if re-enabled mid-check', async () => {
  const { open, c, state, resume, scope, request, submit, inspect, current } = await setup()
  await state.beginRun({ conversationId: c.id, runId: 'competing', workspaceKey: c.path })
  expect(await resume.send(scope, runId, request, submit)).toMatchObject({
    success: false,
    reason: 'busy',
  })
  await state.finishRun(c.id, 'competing', 'succeeded')
  const original = inspect.getMockImplementation()!
  inspect.mockImplementationOnce(async (id, path) => {
    open.disableLocal()
    return original(id, path)
  })
  expect(
    await resume.send(scope, runId, { ...request, operationId: 'after' }, submit),
  ).toMatchObject({ success: false })
  expect(await open.records.interrupted(c.id)).toEqual([])
  expect(submit).not.toHaveBeenCalled()
  expect(resume.expected(c.id, runId, current.child)).toBeUndefined()
})

it('rejects changed renderer turns, failed follow-ups and stale multi-target waits', async () => {
  const { resume, scope, request, submit, service, inspect, caller, open, startStudioRun } =
    await setup()
  await resume.send(scope, runId, request, submit)
  startStudioRun.mockRejectedValueOnce(Error('not started'))
  await expect(
    service.submit(caller, { sessionId: child, message: 'question', wait: false }),
  ).rejects.toThrow()
  expect(resume.expected(scope.id, runId, child)).toBe('current')
  const original = inspect.getMockImplementation()!
  inspect.mockImplementation(async (id, path) => {
    const view = await original(id, path)
    return { ...view!, lastRunId: 'renderer-next', reply: 'SECRET' }
  })
  const consume = vi.spyOn(open.records, 'consume')
  await expect(service.read(caller, child)).rejects.toMatchObject({ reason: 'stale' })
  await expect(service.wait(caller, [child, 'agent-3-missing'], {})).rejects.toMatchObject({
    reason: 'stale',
  })
  expect(consume).not.toHaveBeenCalled()
})

it('allows an indexed ordinary parent after history eviction but rejects conflicting runtime evidence', async () => {
  const { open, scope, state, indexed, resume } = await setup()
  const id = 'agent-7-indexed'
  indexed.add(id)
  expect(await resume.query({ ...scope, id })).toEqual({ items: [] })
  await state.beginRun({ conversationId: id, workspaceKey: '/other', runId: 'another' })
  await expect(resume.query({ ...scope, id })).rejects.toThrow('项目')
  open.dispose()
})

it('does not consume any terminal row when a bound member advances during a sibling read', async () => {
  const { resume, scope, request, submit, service, caller, open, state, inspect, advance } =
    await setup()
  await resume.send(scope, runId, request, submit)
  const sibling = 'agent-3-sibling'
  await state.beginRun({ conversationId: sibling, runId: 'other', workspaceKey: scope.path })
  await state.finishRun(sibling, 'other', 'succeeded')
  const {
    added: [row],
  } = await open.records.trackBatch({
    parent: scope.id,
    members: [{ child: sibling, turn: 'other', origin: 'local', kind: 'delegated' }],
  })
  await open.records.transition([row.id], ['pending'], 'restart')
  const original = inspect.getMockImplementation()!
  inspect.mockImplementation(async (id, path) => {
    if (id === sibling) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await advance('new')
    }
    return original(id, path)
  })
  const consume = vi.spyOn(open.records, 'consume')
  await expect(service.wait(caller, [child, sibling], {})).rejects.toMatchObject({
    reason: 'stale',
  })
  expect(consume).not.toHaveBeenCalled()
  expect(await open.records.interrupted(scope.id)).toContainEqual(
    expect.objectContaining({ id: row.id }),
  )
  open.dispose()
})

it.each([
  ['claude-code', 'AUTH_REQUIRED', 'restart'],
  ['claude-local', 'AUTH_REQUIRED', 'resume-unknown'],
  ['claude-local', 'CLAUDE_SDK_MISSING', 'restart'],
  ['claude-local', 'CLAUDE_SDK_INTEGRITY_FAILED', 'restart'],
] as const)(
  'distinguishes %s startup rejection from runtime failure (%s)',
  async (kind, code, outcome) => {
    const conversationId = 'agent-1-parent'
    const attempt = new ResumeAttempt(conversationId, runId, [], () => {})
    attempt.dispatch(kind, receipt(conversationId))
    attempt.event({ conversationId, runId, type: 'error', data: { code, operation: 'message' } })
    attempt.returned()
    expect((await attempt.result).outcome).toBe(outcome)
  },
)

it('rechecks earlier query results after a delayed sibling and rejects a changed turn even on inspect failure', async () => {
  const { open, scope, state, resume, inspect, advance, request, submit, service, caller } =
    await setup()
  const sibling = 'agent-3-sibling'
  await state.beginRun({ conversationId: sibling, runId: 'other', workspaceKey: scope.path })
  await state.finishRun(sibling, 'other', 'succeeded')
  const {
    added: [row],
  } = await open.records.trackBatch({
    parent: scope.id,
    members: [{ child: sibling, turn: 'other', origin: 'local', kind: 'observed' }],
  })
  await open.records.transition([row.id], ['pending'], 'restart')
  const original = inspect.getMockImplementation()!
  inspect.mockImplementation(async (id, path) => {
    if (id === sibling) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      await advance('next')
    }
    return original(id, path)
  })
  const { items } = await resume.query(scope)
  expect(items.find((item) => item.id === request.ids[0])).toMatchObject({
    action: 'review',
    reason: 'advanced',
  })
  inspect.mockImplementation(original)
  expect((await resume.send(scope, runId, { ...request, ids: [row.id] }, submit)).success).toBe(
    true,
  )
  inspect.mockImplementationOnce(async () => {
    await state.beginRun({ conversationId: sibling, runId: 'another', workspaceKey: scope.path })
    throw Error('timeout')
  })
  await expect(service.read(caller, sibling)).rejects.toMatchObject({ reason: 'stale' })
  open.dispose()
})
