import { describe, it, expect, vi } from 'vitest'
import { localDelegationPrompt } from '../../../agent-core/runtime/local-delegation-guidance'
import type { ToolExecutionContext } from '../../../agent-core/tools/types'
import {
  toolCases as baseCases,
  withAuthorization as withBase,
  type Name,
} from './authorization-fixture'
import { parseAgentConfirmationRequest } from '../../../../shared/ipc/agent'

const toolCases = { ...baseCases, studio_delegate_watch: { sessionIds: ['agent-2-target'] } }
type Tool = keyof typeof toolCases
const names = Object.keys(toolCases) as Tool[]
type Base = Parameters<Parameters<typeof withBase>[0]>[0]
function extend(f: Base) {
  const watch = vi.spyOn(f.service, 'watch')
  return {
    ...f,
    calls: { ...f.calls, studio_delegate_watch: watch },
    prepare: (name: Tool) =>
      f.prepare(name === 'studio_delegate_watch' ? 'studio_delegate_interrupt' : name),
    // The M1 fixture's RPC helper forwards the tool name unchanged.
    call: (token: string, name: Tool, args: object = toolCases[name]) =>
      f.call(token, name as Name, args),
    effects: async () => ({ ...(await f.effects()), watches: watch.mock.calls.length }),
  }
}
function withAuthorization(test: (f: ReturnType<typeof extend>) => Promise<void>) {
  return withBase((f) => test(extend(f)))
}

vi.mock('electron', () => ({
  Notification: { isSupported: () => false },
  shell: { beep: vi.fn() },
}))

describe('StudioSessionToolModule unified authorization regression', () => {
  it.each(['codex', 'claude-code', 'claude-local', 'agy', 'opencode'] as const)(
    'lists and executes the complete inventory for %s',
    (harness) =>
      withAuthorization(async (f) => {
        // Both Claude credential modes use the Claude Code broker identity.
        const token = f.issue('full', {
          agentBackend: harness === 'claude-local' ? 'claude-code' : harness,
        })
        const tools = await f.inventory(token)
        expect(tools.map((t) => t.name).sort()).toEqual([...names].sort())
        expect(localDelegationPrompt(tools)).toContain('studio_delegate_list')
        for (const name of names) {
          await f.prepare(name)
          const before = f.calls[name].mock.calls.length
          expect(await f.call(token, name)).toMatchObject({ ok: true })
          expect(f.calls[name].mock.calls.length).toBe(before + 1)
        }
        expect(f.requested).toHaveBeenCalledWith(
          expect.objectContaining({
            workspaceKind: 'local',
            workspaceKey: f.c.path,
            sourceConversationId: f.c.id,
            prompt: '另起讨论',
            harness: 'antigravity',
            send: true,
            focus: true,
          }),
        )
        expect(f.created).toHaveBeenCalledTimes(2)
        expect(f.startStudioRun).toHaveBeenCalledTimes(3)
        expect(f.abort).toHaveBeenCalledOnce()
        expect(f.cards).toHaveLength(0)
        f.host.setModuleEnabled('studio-session', false)
        const before = await f.effects()
        for (const stale of [token, f.issue('full')]) {
          expect(await f.inventory(stale)).toEqual([])
          for (const name of names)
            expect(await f.call(stale, name)).toMatchObject({ denied: true })
        }
        expect(await f.effects()).toEqual(before)
        f.host.setModuleEnabled('studio-session', true)
        expect((await f.inventory(f.issue('full'))).length).toBe(names.length)
        expect(before.records).not.toContain('pending')
      }),
  )

  it.each(names)(
    'applies the real mode, denial, approval, remembered decision and token lifetime to %s',
    (name) =>
      withAuthorization(async (f) => {
        const execute = async (token: string) => {
          await f.prepare(name)
          const calls = f.calls[name].mock.calls.length
          expect(await f.call(token, name)).toMatchObject({ ok: true })
          expect(f.calls[name].mock.calls.length).toBe(calls + 1)
        }
        for (const mode of ['auto', 'full'] as const) await execute(await f.nextTurn(mode))
        expect(f.cards).toHaveLength(0)
        const strict = await f.nextTurn('strict')
        expect((await f.inventory(strict)).map((t) => t.name)).toContain(name)
        await f.prepare(name)
        const before = await f.effects()
        expect(await f.call(strict, name)).toMatchObject({ denied: true })
        expect(await f.effects()).toEqual(before)
        expect(f.cards).toMatchObject([
          {
            toolName: name,
            riskLevel: [
              'studio_delegate_list',
              'studio_delegate_read',
              'studio_delegate_wait',
            ].includes(name)
              ? 'read'
              : 'write',
          },
        ])
        f.decide('allow')
        await execute(strict)
        expect(f.cards).toHaveLength(2)
        f.manager.setMode('full')
        f.decide('deny')
        expect(await f.call(strict, name)).toMatchObject({ denied: true })
        expect(f.cards).toHaveLength(3)
        const full = await f.nextTurn('full')
        expect(await f.call(strict, name)).toMatchObject({ denied: true, error: -32001 })
        await execute(full)
        expect(f.cards).toHaveLength(3)
        f.decide('always')
        await execute(await f.nextTurn('strict'))
        expect(f.cards).toHaveLength(4)
        f.decide('deny')
        await execute(await f.nextTurn('strict'))
        expect(f.cards).toHaveLength(4)
        f.host.finishRun(f.c.id, f.c.runId)
        const ended = await f.effects()
        expect(await f.call(full, name)).toMatchObject({ denied: true, error: -32001 })
        expect(await f.effects()).toEqual(ended)
      }),
  )

  it('hides and denies out-of-scope calls, including direct calls and forged fields', () =>
    withAuthorization(async (f) => {
      const before = await f.effects()
      const invalid: Partial<ToolExecutionContext>[] = [
        { trustedWorkspace: { kind: 'local', rootPath: f.c.path, workspaceKey: '/other' } },
        { trustedWorkspace: { kind: 'local', rootPath: '/other', workspaceKey: '/other' } },
        { agentRunId: 'stale' },
        { trustedWorkspace: { kind: 'global', workspaceKey: null } },
        { trustedWorkspace: { kind: 'remote', workspaceKey: 'remote' } },
        { scheduledTaskPolicy: { allowedTools: [] } as never },
        ...['bot-worker-x', 'owner-desk-x', 'owner-affair-x', 'work-task-1', 'bot-decide-x'].map(
          (conversationId) => ({ conversationId }),
        ),
      ]
      for (const context of invalid) {
        const token = f.issue('full', context)
        expect(await f.inventory(token)).toEqual([])
        for (const name of names) expect(await f.call(token, name)).toMatchObject({ denied: true })
      }
      expect(await f.effects()).toEqual(before)
      const unknown = f.issue('full', { conversationId: 'agent-5-forged' })
      for (const name of names) {
        const result = await f.call(unknown, name)
        expect(result).toMatchObject(
          name === 'studio_new_session' ? { denied: true } : { ok: false, reason: 'source' },
        )
      }
      const token = f.issue('full')
      for (const name of names) {
        for (const extra of [
          { path: '/other' },
          { project: '/other' },
          { sourceConversationId: 'agent-1-fake' },
          { source: 'user' },
        ])
          expect(await f.call(token, name, { ...toolCases[name], ...extra })).toMatchObject({
            ok: false,
            code: 'INVALID_INPUT',
          })
      }
      expect(await f.call(token, 'studio_new_session', { harness: 'cursor-cli' })).toMatchObject({
        ok: false,
        code: 'INVALID_INPUT',
      })
      const foreign = 'agent-3-foreign'
      await f.state.beginRun({ conversationId: foreign, workspaceKey: '/other', runId: 'foreign' })
      for (const sessionId of [foreign, 'bot-worker-x', 'owner-affair-x', 'agent-3-forged']) {
        for (const name of [
          'studio_delegate_send',
          'studio_delegate_read',
          'studio_delegate_interrupt',
          'studio_delegate_wait',
          'studio_delegate_watch',
        ] as const) {
          const result = await f.call(
            token,
            name,
            name === 'studio_delegate_wait' || name === 'studio_delegate_watch'
              ? { sessionIds: [sessionId] }
              : { ...toolCases[name], sessionId },
          )
          expect(result).toMatchObject({
            ok: false,
            code: 'STUDIO_DELEGATE_FAILED',
            reason: sessionId.startsWith('agent-') ? 'workspace' : 'special-session',
          })
          expect(JSON.stringify(result)).not.toContain(sessionId)
        }
      }
      expect(f.inspect).not.toHaveBeenCalled()
      expect(await f.effects()).toMatchObject({
        started: 0,
        created: 0,
        interrupted: 0,
        records: null,
        worktrees: [],
        branches: '',
      })
    }))
})

it('shows the complete watch scope on a valid strict card and executes cancellation only on approval', () =>
  withAuthorization(async (f) => {
    const token = f.issue('strict')
    const name = 'studio_delegate_watch'
    await f.prepare(name)
    f.decide('allow')
    expect(await f.call(token, name)).toMatchObject({ registered: 1 })
    expect(f.cards[0].summary).toEqual(
      expect.arrayContaining([
        { label: '模式', value: 'all' },
        { label: '取消盯防', value: '否' },
      ]),
    )
    const before = await f.effects()
    expect(JSON.parse(before.records!).wakes).toMatchObject([
      { outcome: 'pending', kind: 'observed' },
    ])
    const sessionIds = [
      'agent-2-target',
      ...Array.from({ length: 11 }, (_, i) => 'agent-' + i + '-' + 'x'.repeat(500)),
    ]
    const params = { sessionIds, mode: 'each', unwatch: true }
    f.decide('deny')
    expect(await f.call(token, name, params)).toMatchObject({ denied: true })
    expect(await f.effects()).toEqual(before)
    const card = parseAgentConfirmationRequest(f.cards[1])
    expect(card?.summary).toEqual(
      expect.arrayContaining([
        { label: '目标数量', value: '12' },
        ...sessionIds.map((value) => ({ label: '会话 ID', value })),
        { label: '模式', value: 'each' },
        { label: '取消盯防', value: '是' },
      ]),
    )
    f.decide('allow')
    expect(await f.call(token, name, params)).toMatchObject({ unwatched: 1 })
    expect(JSON.parse((await f.effects()).records!).wakes).toMatchObject([{ outcome: 'unwatched' }])
    expect(f.abort).not.toHaveBeenCalled()
  }))

it('accepts watch=false for both submissions and rejects forged watch scope and invalid worktree parameters', () =>
  withAuthorization(async (f) => {
    const token = f.issue('full')
    for (const name of ['studio_delegate_start', 'studio_delegate_send'] as const) {
      await f.prepare(name)
      for (const extra of [{ worktree: true }, { base: 'main' }, { watch: 1 }])
        expect(await f.call(token, name, { ...toolCases[name], ...extra })).toMatchObject({
          code: 'INVALID_INPUT',
        })
      expect(await f.call(token, name, { ...toolCases[name], watch: false })).toMatchObject({
        ok: true,
      })
    }
    expect(JSON.parse((await f.effects()).records!).wakes).toEqual([])
    for (const extra of [
      { mode: 'any' },
      { turn: 'next' },
      { origin: 'codexhost' },
      { group: 'another' },
      { sessionIds: [] },
      { sessionIds: Array(13).fill('x') },
    ])
      expect(
        await f.call(token, 'studio_delegate_watch', {
          ...toolCases.studio_delegate_watch,
          ...extra,
        }),
      ).toMatchObject({ code: 'INVALID_INPUT' })
    const prompt = localDelegationPrompt(await f.inventory(token), 'mcp_')
    expect(prompt).toMatch(/watch=false.*mcp_studio_delegate_watch.*mode=all/)
    expect(prompt).toContain('worktree')
  }))

it.each(['full', 'auto', 'strict'] as const)(
  'allows upward sends but protects ancestor interrupts after %s authorization',
  (mode) =>
    withAuthorization(async (f) => {
      const token = f.issue(mode)
      f.decide('allow')
      const parent = toolCases.studio_delegate_send.sessionId
      await f.prepare('studio_delegate_send')
      await f.open.records.reserve({ parent, child: f.c.id, turn: f.c.runId })
      const before = await f.effects()
      expect(
        await f.call(token, 'studio_delegate_send', {
          ...toolCases.studio_delegate_send,
          watch: false,
        }),
      ).toMatchObject({ ok: true, status: 'running' })
      expect(await f.call(token, 'studio_delegate_interrupt')).toMatchObject({
        ok: false,
        code: 'STUDIO_DELEGATE_FAILED',
        reason: 'cycle',
      })
      expect(await f.effects()).toMatchObject({
        records: before.records,
        created: 0,
        started: 1,
        interrupted: 0,
        branches: '',
        worktrees: [],
        directories: before.directories,
      })
      expect(await f.call(token, 'studio_delegate_read')).toMatchObject({
        ok: true,
        status: 'running',
      })
      expect(f.cards).toHaveLength(mode === 'strict' ? 3 : 0)
    }),
)

it('refuses a cyclic wait before inspecting any target and leaves the full-access session usable', () =>
  withAuthorization(async (f) => {
    const token = f.issue('full')
    await f.prepare('studio_delegate_interrupt')
    const id = toolCases.studio_delegate_send.sessionId
    const lease = f.open.waits.reserve({ id, turn: f.state.latestRunId(id)! }, [
      { id: f.c.id, turn: f.c.runId },
    ])
    try {
      expect(await f.call(token, 'studio_delegate_wait')).toMatchObject({
        ok: false,
        reason: 'cycle',
      })
      expect(f.inspect).not.toHaveBeenCalled()
      expect(await f.call(token, 'studio_delegate_send')).toMatchObject({
        ok: false,
        reason: 'busy',
        message: '对方正在等你，请直接结束本轮并给出结论。',
      })
      expect(await f.effects()).toMatchObject({
        records: null,
        created: 0,
        started: 0,
        interrupted: 0,
      })
    } finally {
      lease.release()
    }
    expect(await f.call(token, 'studio_delegate_interrupt')).toMatchObject({
      ok: true,
      status: 'interrupted',
    })
    expect(f.cards).toHaveLength(0)
  }))

it.each(['full', 'auto', 'strict'] as const)(
  'refuses excess fan-out before any window or durable changes under %s',
  (mode) =>
    withAuthorization(async (f) => {
      const token = f.issue(mode)
      f.decide('allow')
      const launch = () =>
        f.call(token, 'studio_delegate_start', { task: '工作', watch: false, wait: false })
      const results = await Promise.all(Array.from({ length: 8 }, launch))
      expect(results.every((r) => r.ok)).toBe(true)
      await f.prepare('studio_delegate_send')
      const before = await f.effects()
      for (const name of [
        'studio_delegate_start',
        'studio_delegate_send',
        'studio_new_session',
      ] as const)
        expect(await f.call(token, name)).toMatchObject({
          ok: false,
          code: 'STUDIO_DELEGATE_FAILED',
          reason: 'fanout',
        })
      expect(await f.effects()).toMatchObject({
        created: 8,
        started: 8,
        records: before.records,
        branches: '',
        directories: before.directories,
        worktrees: [],
      })
      expect(f.cards).toHaveLength(mode === 'strict' ? 11 : 0)
      expect(f.notify).toHaveBeenCalledTimes(1)
      const [{ sessionId, activeTurnId }] = results
      f.open.wake.run(
        (await f.state.finishRun(String(sessionId), String(activeTurnId), 'succeeded'))!,
      )
      const next = await f.nextTurn('full')
      f.open.wake.takeover(f.c.id)
      expect(await launch()).toMatchObject({ denied: true })
      expect(await f.call(next, 'studio_new_session')).toMatchObject({ ok: true, mode: 'started' })
      expect(f.created).toHaveBeenCalledTimes(9)
    }),
)

it('uses the same advance limit for reverse sends and new windows, without charging rejected strict cards', () =>
  withAuthorization(async (f) => {
    const source = f.issue('full')
    const result = await f.call(source, 'studio_delegate_start', {
      task: '执行',
      wait: false,
      watch: false,
    })
    const token = f.issue('strict', {
      conversationId: String(result.sessionId),
      agentRunId: String(result.activeTurnId),
    })
    for (let i = 0; i < 4; i++) {
      f.decide('deny')
      expect(await f.call(token, 'studio_new_session')).toMatchObject({ denied: true })
      f.decide('allow')
      await f.prepare('studio_delegate_send')
      expect(
        await f.call(token, 'studio_delegate_send', {
          ...toolCases.studio_delegate_send,
          watch: false,
        }),
      ).toMatchObject({ ok: true })
    }
    expect(await f.call(token, 'studio_new_session')).toMatchObject({ ok: false, reason: 'burst' })
    expect(f.created).toHaveBeenCalledOnce()
    expect(f.startStudioRun).toHaveBeenCalledTimes(5)
    expect(f.cards).toHaveLength(9)
  }))

it(
  'checks worktree creation at the real broker before any allocation and routes nested sessions',
  () =>
    withAuthorization(async (f) => {
      const { c, open, state } = f
      const registry = open.worktrees!
      const reserve = vi.spyOn(open.wake.guard, 'reserveFor')
      const marker = vi.spyOn(state, 'setWorktree')
      const create = vi.spyOn(registry, 'create')
      f.git('commit', '-qm', 'initial', '--allow-empty')
      const base = f.git('rev-parse', 'HEAD').trim()
      const args = { task: 'edit', worktree: 'feature', base: 'main', wait: false, watch: false }
      const strict = await f.nextTurn('strict')
      const before = await f.effects()
      expect(await f.call(strict, 'studio_delegate_start', args)).toMatchObject({ denied: true })
      expect(await f.effects()).toEqual(before)
      for (const spy of [reserve, marker, create, f.created]) expect(spy).not.toHaveBeenCalled()
      expect(f.cards[0].summary).toEqual(
        expect.arrayContaining([
          { label: '分支', value: 'delegate/feature' },
          { label: 'base', value: 'main' },
        ]),
      )
      f.decide('allow')
      const result = await f.call(strict, 'studio_delegate_start', args)
      expect(result).toMatchObject({
        ok: true,
        worktree: { branch: 'delegate/feature', base },
        warning: expect.stringContaining('没有强隔离'),
      })
      expect(result.parallelSessions).toBeUndefined()
      const id = String(result.sessionId)
      const tree = registry.treeFor(id, c.path)!
      expect(state.hasWorktree(id)).toBe(true)
      expect(create).toHaveBeenCalledOnce()
      const run = state.getActiveRun(id)!
      const child = (rootPath: string, execution?: 'session-worktree') =>
        f.issue('full', {
          conversationId: id,
          agentRunId: run.runId,
          workspaceKey: c.path,
          trustedWorkspace: { kind: 'local', rootPath, workspaceKey: c.path, execution },
        })
      const full = await f.nextTurn('full')
      expect(await f.call(strict, 'studio_delegate_start', args)).toMatchObject({ denied: true })
      vi.spyOn(open, 'list').mockResolvedValueOnce([
        {
          sessionId: id,
          title: 'feature',
          runtimeBinding: { kind: 'codex' },
          busy: true,
          updatedAt: 1,
        },
      ])
      expect(await f.call(full, 'studio_delegate_list')).toMatchObject({
        sessions: [{ sessionId: id, isWorktree: true }],
      })
      const second = await f.call(full, 'studio_delegate_start', { ...args, worktree: 'sibling' })
      const other = registry.treeFor(String(second.sessionId), c.path)!
      for (const forged of [
        child(c.path),
        child(c.path, 'session-worktree'),
        child(tree.path),
        child(other.path, 'session-worktree'),
      ]) {
        expect(await f.inventory(forged)).toEqual([])
        for (const name of names) expect(await f.call(forged, name)).toMatchObject({ denied: true })
      }
      const valid = child(tree.path, 'session-worktree')
      expect((await f.inventory(valid)).map((t) => t.name).sort()).toEqual([...names].sort())
      const nested = await f.call(valid, 'studio_delegate_start', {
        task: 'continue',
        wait: false,
        watch: false,
      })
      expect(nested).toMatchObject({ ok: true, worktree: tree, parallelSessions: [id] })
      const separate = await f.call(valid, 'studio_new_session', { prompt: 'hello', send: true })
      expect(separate.ok).toBe(true)
      expect(state.getActiveRun(String(separate.sessionId))?.workspaceKey).toBe(c.path)
      expect(registry.isBound(String(separate.sessionId))).toBe(false)
      for (const name of ['studio_delegate_read', 'studio_delegate_interrupt'] as const)
        expect(await f.call(full, name, { sessionId: id })).toMatchObject({
          ok: true,
          worktree: tree,
        })
      expect(await f.call(full, 'studio_delegate_wait', { sessionIds: [id] })).toMatchObject({
        allSettled: true,
        sessions: [{ worktree: tree }],
      })
      expect(
        await f.call(full, 'studio_delegate_send', {
          sessionId: id,
          message: 'again',
          wait: false,
        }),
      ).toMatchObject({ ok: true, worktree: tree })
      const foreign = 'agent-9-foreign'
      await state.beginRun({ conversationId: foreign, runId: 'x', workspaceKey: '/foreign' })
      await expect(
        f.service.read({ id: foreign, path: '/foreign', runId: 'x' }, id),
      ).rejects.toMatchObject({ reason: 'workspace' })
      const auto = await f.nextTurn('auto')
      expect(
        await f.call(auto, 'studio_delegate_start', { ...args, worktree: 'auto' }),
      ).toMatchObject({ ok: true, worktree: { branch: 'delegate/auto' } })
      expect(f.cards).toHaveLength(2)
      f.host.setModuleEnabled('studio-session', false)
      expect(
        await f.call(auto, 'studio_delegate_start', { ...args, worktree: 'disabled' }),
      ).toMatchObject({ denied: true })
      expect(f.git('branch', '--list', 'delegate/disabled')).toBe('')
    }),
  30000,
)

it.each(['studio_delegate_read', 'studio_delegate_wait'] as const)(
  'keeps the host-bound turn through real authorization and rejects model overrides for %s',
  (name) =>
    withAuthorization(async (f) => {
      await f.prepare(name)
      const child = 'agent-2-target'
      const { c, state, open } = f
      const turn = state.latestRunId(child)!
      const {
        added: [row],
      } = await open.records.trackBatch({
        parent: c.id,
        members: [{ child, turn, origin: 'local', kind: 'delegated' }],
      })
      await open.records.transition([row.id], ['pending'], 'restart')
      await state.finishRun(c.id, c.runId, 'succeeded')
      c.runId = 'resume'
      const result = await open.wake.resumptions.send(
        { ...c, check: () => {} },
        c.runId,
        { ids: [row.id], operationId: 'op' },
        async (_, attempt) => {
          await state.beginRun({ conversationId: c.id, runId: c.runId, workspaceKey: c.path })
          const receipt = { conversationId: c.id, runId: c.runId } as never
          attempt.dispatch('codex', receipt)
          return receipt
        },
      )
      expect(result.success).toBe(true)
      const full = f.issue('full')
      expect(await f.call(full, name)).toMatchObject({ ok: true })
      expect(f.cards).toHaveLength(0)
      await f.prepare(name)
      const before = await f.effects()
      for (const field of ['expected', 'turn', 'runId'])
        expect(
          await f.call(full, name, { ...toolCases[name], [field]: state.latestRunId(child) }),
        ).toMatchObject({ code: 'INVALID_INPUT' })
      expect(await f.effects()).toMatchObject({
        records: before.records,
        branches: before.branches,
        worktrees: before.worktrees,
      })
      const read = await f.call(full, name)
      expect(read).toMatchObject({ ok: false, reason: 'stale' })
      expect(JSON.stringify(read)).not.toContain('结果')
      const strict = f.issue('strict')
      const effects = await f.effects()
      expect(await f.call(strict, name)).toMatchObject({ denied: true })
      expect(await f.effects()).toEqual(effects)
      f.decide('allow')
      expect(await f.call(strict, name)).toMatchObject({ reason: 'stale' })
      f.host.setModuleEnabled('studio-session', false)
      expect(await f.call(full, name)).toMatchObject({ denied: true })
    }),
)
