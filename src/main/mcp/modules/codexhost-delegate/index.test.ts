import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { McpToolHost, type ToolPermissionController } from '../../../agent-core/tools/tool-host'
import type { ToolExecutionContext } from '../../../agent-core/tools/types'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from '../../../session-delegation/local-test-fixture'
import type { DelegationWake } from '../../../session-delegation/wake'
import { HostService } from '../../../hosts/host-service'
import { parseAgentConfirmationRequest } from '../../../../shared/ipc/agent'
import {
  createHarness,
  MAC_B as MAC_NORMAL,
  LINUX_C as MAC_PROD,
} from '../../../codexhost/codexhost-delegation-fixture'
import type { ToolConfirmationInput } from '../../../agent-core/tools/agent-tool-authorization-broker'
import type { PermissionMode } from '../../../../shared/settings-constants'
import { CodexHostDelegationService } from '../../../codexhost/codexhost-delegation-service'
import { CodexHostSessionError } from '../../../codexhost/codexhost-session-service'
import { CodexHostDelegateToolModule } from './index'

function makeContext(
  permissionMode: PermissionMode,
  overrides: Partial<ToolExecutionContext> = {},
): ToolExecutionContext {
  return {
    agentBackend: 'codex',
    permissionMode,
    conversationId: 'agent-1-parent',
    agentRunId: 'run1',
    trustedWorkspace: {
      kind: 'local',
      rootPath: '/Users/apple/work/demo',
      workspaceKey: 'local:/Users/apple/work/demo',
      ...(permissionMode === 'full' ? { fullLocalAccess: true } : {}),
    },
    ...overrides,
  }
}

async function callMcp(
  port: number,
  token: string,
  method: 'tools/list' | 'tools/call',
  params: Record<string, unknown> = {},
) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp?session=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  return (await res.json()) as {
    result?: {
      isError?: boolean
      tools?: Array<{ name: string }>
      content?: Array<{ type: string; text?: string }>
    }
    error?: { code: number; message: string }
  }
}

describe('CodexHostDelegateToolModule unified authorization regression', () => {
  let mode: PermissionMode
  let root: string
  let policy: HostService
  let service: CodexHostDelegationService
  let remote: ReturnType<typeof createHarness>
  let host: McpToolHost
  let port: number
  let decide: (card: ToolConfirmationInput) => Promise<'approved' | 'denied' | 'cancelled'>
  let cards: ToolConfirmationInput[]
  const askAI = vi.fn(async () => {
    throw Error('must not use AI review')
  })
  const start = {
    host: MAC_NORMAL,
    project: 'cclink-studio',
    task: '检查构建',
    reason: '需要这台电脑的工具链',
    wait: false,
  }
  const token = (overrides: Partial<ToolExecutionContext> = {}) =>
    host.createToolSession(makeContext(mode, overrides))
  function mount(wake?: DelegationWake) {
    service = new CodexHostDelegationService({
      wake,
      provider: () => remote.provider,
      sessions: () => remote.sessions,
      hosts: () => policy,
    })
    host.registerModule(new CodexHostDelegateToolModule(service))
  }
  async function restart() {
    service?.dispose()
    policy = new HostService({
      directory: root,
      credentials: () => null,
      onAccessChanged: (id, c) => service.accessChanged(id, c),
    })
    await policy.load()
    mount()
  }
  async function call(t: string, name: string, args: Record<string, unknown>) {
    const r = await callMcp(port, t, 'tools/call', { name: 'codexhost_' + name, arguments: args })
    const text = r.result?.content?.[0]?.text ?? ''
    return r.result?.isError ? { ok: false, message: text } : JSON.parse(text)
  }
  const flag = (flag: 'blockAi' | 'production', value: boolean, id = MAC_NORMAL) =>
    policy.setCodexHostFlag({ machineId: id, flag, value })
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'host-access-'))
    mode = 'auto'
    remote = createHarness()
    cards = []
    decide = async () => 'approved'
    const permission: ToolPermissionController = {
      getMode: () => mode,
      needsConfirmation: () => mode === 'strict',
      requestConfirmation: askAI,
      requestCommandDecision: async (card) => {
        cards.push(card)
        return decide(card)
      },
    }
    host = new McpToolHost(permission)
    await restart()
    await policy.setCodexHostFlag({ machineId: MAC_NORMAL, flag: 'note', value: '编译测试' })
    await flag('production', true, MAC_PROD)
    port = await host.start()
  })
  afterEach(async () => {
    service?.dispose()
    await host.stop()
    await rm(root, { recursive: true, force: true })
    expect(askAI).not.toHaveBeenCalled()
  })

  it.each(['codex', 'claude-code', 'opencode', 'agy'] as const)(
    'has one inventory and execution policy for %s',
    async (agentBackend) => {
      for (mode of ['auto', 'strict', 'full'] as const) {
        cards = []
        const t = token({ agentBackend, agentRunId: mode })
        expect((await callMcp(port, t, 'tools/list')).result?.tools?.map((x) => x.name)).toContain(
          'codexhost_delegate_start',
        )
        const result = await call(t, 'delegate_start', start)
        expect(result).toMatchObject({ ok: true, status: 'running' })
        expect(remote.sessions.createSession).toHaveBeenLastCalledWith(
          expect.objectContaining({ delegatedMode: mode }),
        )
        expect(cards).toHaveLength(mode === 'full' ? 0 : 1)
        expect(service.usage().at(-1)?.source).toBe(mode === 'full' ? 'full' : 'once')
        const ref = { sessionId: result.sessionId }
        expect((await call(t, 'delegate_read', ref)).status).toBe('running')
        expect((await call(t, 'delegate_interrupt', ref)).status).toBe('interrupted')
        expect(
          (await call(t, 'delegate_wait', { sessionIds: [result.sessionId] })).sessions[0].status,
        ).toBe('interrupted')
        expect(cards).toHaveLength(mode === 'full' ? 0 : 1)
        expect(service.usage()).toEqual([])
        host.releaseToolSession(t)
      }
      expect(remote.sessions.createSession).toHaveBeenCalledTimes(3)
    },
  )

  it('shows the exact wire text, project, purpose and reason without clipping or remembering', async () => {
    const t = token()
    const task = '文'.repeat(19998) + '终点'
    const result = await call(t, 'delegate_start', { ...start, task })
    expect(result.ok).toBe(true)
    const card = cards[0]
    const { toolName, riskLevel, allowAlways, summary, guard } = card
    expect(
      parseAgentConfirmationRequest({ id: 'id', toolName, riskLevel, allowAlways, summary, guard }),
    ).toBeTruthy()
    expect(card).toMatchObject({
      conversationId: 'agent-1-parent',
      runId: 'run1',
      allowAlways: false,
    })
    expect(summary?.map((r) => r.value)).toEqual(
      expect.arrayContaining([
        '副Mac-Pro · 编译测试',
        result.workspacePath,
        start.reason,
        vi.mocked(remote.sessions.createSession).mock.calls[0][0].text,
      ]),
    )
    expect(summary?.find((r) => r.label === '任务内容')?.value.endsWith(task)).toBe(true)
    expect((await call(t, 'delegate_start', { ...start, task: task + 'x' })).ok).toBe(false)
    expect(cards).toHaveLength(1)
  })

  it('binds denial to the host and run across tools and aliases, then uses the next turn mode', async () => {
    const t = token()
    decide = async () => 'denied'
    expect((await call(t, 'delegate_start', start)).message).toContain('用户已拒绝')
    decide = async () => 'approved'
    expect((await call(t, 'projects_list', { host: '副 Mac' })).message).toContain('用户已拒绝')
    mode = 'full'
    expect((await call(t, 'delegate_start', start)).ok).toBe(false)
    expect(cards).toHaveLength(1)
    const next = token({ agentRunId: 'next' })
    expect((await call(next, 'delegate_start', start)).ok).toBe(true)
    expect(cards).toHaveLength(1)
    mode = 'strict'
    expect((await call(token({ agentRunId: 'last' }), 'delegate_start', start)).ok).toBe(true)
    expect(cards).toHaveLength(2)
  })

  it('does not grant project reads, session reads or probes through inventory or resolution errors', async () => {
    const t = token()
    const inventory = await call(t, 'hosts_list', { includeHarnesses: true })
    expect(inventory.hosts[0]).toEqual({
      machineId: MAC_NORMAL,
      name: '副Mac-Pro',
      note: '编译测试',
    })
    expect(remote.sessions.listHarnesses).not.toHaveBeenCalled()
    const missing = await call(t, 'delegate_start', { ...start, project: 'missing' })
    expect(missing.ok).toBe(false)
    expect(JSON.stringify(missing)).not.toContain('sszz-cloud')
    expect(cards).toHaveLength(0)
    for (let i = 0; i < 2; i++)
      expect((await call(t, 'projects_list', { host: MAC_NORMAL })).ok).toBe(true)
    expect(cards).toHaveLength(2)
    expect(cards[0].summary).toContainEqual(expect.objectContaining({ value: '查看项目列表' }))
    expect(service.usage()).toEqual([])
  })

  it('does not allow another caller, workspace, untracked thread or a forged host to borrow access', async () => {
    mode = 'full'
    const t = token()
    const { sessionId } = await call(t, 'delegate_start', start)
    vi.mocked(remote.sessions.readSession).mockClear()
    for (const other of [
      token({ conversationId: 'agent-2-other' }),
      token({ trustedWorkspace: { kind: 'global', workspaceKey: null } }),
    ]) {
      for (const action of ['read', 'wait', 'interrupt', 'send']) {
        const r = await call(other, 'delegate_' + action, {
          sessionId,
          sessionIds: [sessionId],
          caller: { id: 'agent-1-parent' },
          machineId: MAC_NORMAL,
          message: 'hi',
          reason: 'test',
        })
        expect(r.ok).toBe(false)
      }
    }
    expect(remote.sessions.readSession).not.toHaveBeenCalled()
    expect(remote.sessions.interrupt).not.toHaveBeenCalled()
    await flag('production', true)
    expect((await call(t, 'delegate_interrupt', { sessionId, host: 'unrelated' })).ok).toBe(false)
    expect(cards).toHaveLength(0)
    expect(remote.sessions.interrupt).not.toHaveBeenCalled()
  })

  it('keeps only the original result and requires fresh approval for an additional task', async () => {
    const t = token()
    const { sessionId } = await call(t, 'delegate_start', start)
    const view = remote.views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns[0].state = 'completed'
    view.turns[0].items.push({ kind: 'assistant', id: 'answer', text: 'original' })
    expect((await call(t, 'delegate_read', { sessionId })).reply).toBe('original')
    expect(service.usage()).toHaveLength(0)
    view.turns.push({
      id: 'foreign',
      state: 'completed',
      items: [{ kind: 'assistant', id: 'foreign', text: 'private' }],
    })
    expect((await call(t, 'delegate_read', { sessionId })).reply).toBe('original')
    expect((await call(t, 'delegate_interrupt', { sessionId })).ok).toBe(false)
    view.turns.pop()
    const send = { sessionId, message: '追加编译', reason: '复核', wait: false }
    decide = async () => 'denied'
    expect((await call(t, 'delegate_send', send)).ok).toBe(false)
    expect(remote.sessions.sendMessage).not.toHaveBeenCalled()
    decide = async () => 'approved'
    expect((await call(token({ agentRunId: 'new' }), 'delegate_send', send)).status).toBe('running')
    expect(cards).toHaveLength(3)
    expect(remote.sessions.sendMessage).toHaveBeenCalledOnce()
  })

  it('persists revocations across restart, never interrupts remotely and never clears them on approval', async () => {
    mode = 'full'
    const t = token()
    const other = token({ conversationId: 'agent-3-other' })
    const { sessionId } = await call(t, 'delegate_start', start)
    const another = await call(other, 'delegate_start', start)
    await service.revoke(service.usage()[0].grantId)
    expect(remote.sessions.interrupt).not.toHaveBeenCalled()
    expect((await call(t, 'delegate_read', { sessionId })).ok).toBe(false)
    expect((await call(other, 'delegate_read', { sessionId: another.sessionId })).ok).toBe(true)
    expect((await call(t, 'delegate_start', start)).ok).toBe(false)
    expect((await call(other, 'delegate_start', start)).ok).toBe(true)
    expect(cards).toHaveLength(0)
    await restart()
    expect(service.usage()).toEqual([])
    expect((await call(other, 'delegate_read', { sessionId: another.sessionId })).ok).toBe(false)
    expect((await call(t, 'delegate_start', start)).ok).toBe(false)
    expect(cards).toHaveLength(0)
    mode = 'strict'
    expect((await call(token({ agentRunId: 'renew' }), 'delegate_start', start)).ok).toBe(true)
    expect(cards[0].guard).toContain('撤销')
    expect(remote.views.get(sessionId)?.activeTurnId).toBe('turn-1')
  })

  it.each(['auto', 'strict', 'full'] as const)(
    'merges production confirmation and enforces an immediate block in %s',
    async (m) => {
      mode = m
      const t = token()
      const result = await call(t, 'delegate_start', { ...start, host: MAC_PROD })
      if (m === 'full') {
        expect(result.ok).toBe(false)
        expect(cards).toHaveLength(0)
        expect(remote.sessions.createSession).not.toHaveBeenCalled()
        await flag('blockAi', true, MAC_PROD)
        expect((await call(t, 'delegate_start', { ...start, host: MAC_PROD })).message).toContain(
          '已禁止',
        )
        return
      }
      const { sessionId } = result
      expect(cards).toHaveLength(1)
      expect(cards[0].guard).toContain('生产主机')
      await flag('blockAi', true, MAC_PROD)
      expect(service.usage()).toEqual([])
      expect((await call(t, 'delegate_read', { sessionId })).ok).toBe(false)
      expect((await call(t, 'delegate_start', { ...start, host: MAC_PROD })).message).toContain(
        '已禁止',
      )
      expect(cards).toHaveLength(1)
      await flag('blockAi', false, MAC_PROD)
      expect((await call(t, 'delegate_read', { sessionId })).ok).toBe(false)
      expect(remote.sessions.interrupt).not.toHaveBeenCalled()
    },
  )

  it.each(['production', 'blockAi', 'project', 'parameters', 'close', 'release', 'disable'])(
    'refuses changes during approval: %s',
    async (change) => {
      const t = token()
      decide = async (card) => {
        if (change === 'production' || change === 'blockAi') {
          await flag(change, true)
          await flag(change, false)
        }
        if (change === 'parameters') card.params.task = 'different'
        if (change === 'project')
          remote.provider.listProjects.mockImplementationOnce(async () => ({
            ...(await remote.provider.listProjects(MAC_NORMAL)),
            projects: [{ name: start.project, path: '/other', threadCount: 1 }],
          }))
        if (change === 'close') service.closeConversation('agent-1-parent')
        if (change === 'release') host.releaseToolSession(t)
        if (change === 'disable') host.setModuleEnabled('codexhost-delegate', false)
        return 'approved'
      }
      const result = await call(t, 'delegate_start', start)
      expect(result.ok).toBe(false)
      expect(remote.sessions.createSession).not.toHaveBeenCalled()
    },
  )

  it('coalesces competing requests without sharing a decision, and cancels pending confirmation on run stop', async () => {
    const t = token()
    decide = (card) =>
      new Promise((resolve) =>
        card.abortSignal!.addEventListener('abort', () => resolve('cancelled')),
      )
    const pending = call(t, 'delegate_start', start)
    await vi.waitFor(() => expect(cards).toHaveLength(1))
    expect((await call(t, 'delegate_start', start)).message).toContain('待确认')
    await host.cancelToolSession(t)
    expect((await pending).ok).toBe(false)
    expect(cards).toHaveLength(1)
    expect(remote.sessions.createSession).not.toHaveBeenCalled()
  })

  it('drops live authority and pending work when the module is disabled and reenabled', async () => {
    mode = 'full'
    const t = token()
    const { sessionId } = await call(t, 'delegate_start', start)
    host.setModuleEnabled('codexhost-delegate', false)
    host.setModuleEnabled('codexhost-delegate', true)
    expect(service.usage()).toEqual([])
    expect((await call(t, 'delegate_read', { sessionId })).ok).toBe(false)
    expect(remote.sessions.interrupt).not.toHaveBeenCalled()
  })

  it('respects existing Studio chat permission and reports uncertain delivery', async () => {
    mode = 'full'
    const t = token()
    remote.chatEnabled.delete(MAC_NORMAL)
    const hint = (await call(t, 'delegate_start', start)).message
    expect(hint).toContain('允许 Studio')
    expect(hint).toContain('Agent 面板')
    expect(hint).toContain('确认开启并发送')
    expect(remote.sessions.createSession).not.toHaveBeenCalled()
    remote.chatEnabled.add(MAC_NORMAL)
    vi.mocked(remote.sessions.createSession).mockRejectedValueOnce(
      new CodexHostSessionError('DELIVERY_UNKNOWN', '送达待核对', { createdSessionId: 'ch1:kept' }),
    )
    expect(await call(t, 'delegate_start', start)).toMatchObject({
      ok: false,
      reason: 'DELIVERY_UNKNOWN',
      sessionId: 'ch1:kept',
      actionHint: expect.stringContaining('不要直接重新发起'),
    })
    expect(service.usage()).toEqual([])
  })

  it('hides and denies remote, Bot, missing-run and disabled tools', async () => {
    mode = 'full'
    for (const overrides of [
      { trustedWorkspace: { kind: 'remote' as const, workspaceKey: 'remote' } },
      { ownerExecutionId: 'bot' },
      { agentRunId: null },
      {},
    ]) {
      if (!Object.keys(overrides).length) host.setModuleEnabled('codexhost-delegate', false)
      const t = token(overrides)
      expect(host.getToolSessionTools(t)).toEqual([])
      expect((await call(t, 'delegate_start', start)).ok).toBe(false)
    }
    expect(remote.sessions.createSession).not.toHaveBeenCalled()
  })
  it('R01 rejects a removed UUID even when another host uses it as a name', async () => {
    mode = 'full'
    const t = token()
    remote.provider.listMachines().shift()
    remote.provider.listMachines()[0]!.name = MAC_NORMAL
    await flag('production', false, MAC_PROD)
    for (const tool of ['delegate_start', 'projects_list']) {
      expect((await call(t, tool, start)).ok).toBe(false)
    }
    expect(remote.provider.listProjects).not.toHaveBeenCalled()
    expect(remote.sessions.createSession).not.toHaveBeenCalled()
    expect(cards).toHaveLength(0)
  })

  it('R02 applies the literal punctuation filter shown on the card', async () => {
    const t = token()
    for (const [query, names] of [
      [' _ ', []],
      ['-', ['cclink-studio', 'sszz-cloud']],
    ] as const) {
      const result = await call(t, 'projects_list', {
        host: MAC_NORMAL,
        query,
        includeSessions: true,
      })
      expect(cards.at(-1)?.summary?.find((row) => row.label === '任务内容')?.value).toBe(
        '查看项目列表（含最近会话摘要），筛选条件：' + query.trim(),
      )
      expect(result.projects.map((p: { name: string }) => p.name)).toEqual(names)
      expect(remote.sessions.listWorkspace).toHaveBeenCalledTimes(names.length)
    }
  })

  it.each(['release', 'cancel'])(
    'R03 preserves denial across sibling %s and reconnect until run end',
    async (operation) => {
      const a = token(),
        b = token()
      decide = async () => 'denied'
      expect((await call(a, 'delegate_start', start)).message).toContain('用户已拒绝')
      if (operation === 'cancel') await host.cancelToolSession(a)
      else host.releaseToolSession(a)
      decide = async () => 'approved'
      expect((await call(b, 'delegate_start', start)).message).toContain('用户已拒绝')
      host.releaseToolSession(b)
      const c = token()
      expect((await call(c, 'projects_list', { host: MAC_NORMAL })).message).toContain('用户已拒绝')
      expect(cards).toHaveLength(1)
      host.releaseToolSession(c)
      host.finishRun('agent-1-parent', 'run1')
      // Reuse a synthetic id to verify that the terminated run left no denial entry.
      expect((await call(token(), 'delegate_start', start)).ok).toBe(true)
      expect(cards).toHaveLength(2)
    },
  )

  it.each(['preview', 'execute'])(
    'R04 stops before runtime discovery when blocked during %s',
    async (stage) => {
      const blockDuringLookup = () =>
        remote.provider.listProjects.mockImplementationOnce(async (id) => {
          const list = await remote.provider.listProjects(id)
          await flag('blockAi', true)
          return list
        })
      if (stage === 'preview') blockDuringLookup()
      else
        decide = async () => {
          blockDuringLookup()
          return 'approved'
        }
      expect((await call(token(), 'delegate_start', { ...start, harness: 'claude-code' })).ok).toBe(
        false,
      )
      expect(remote.sessions.listHarnesses).toHaveBeenCalledTimes(stage === 'preview' ? 0 : 1)
      expect(cards).toHaveLength(stage === 'preview' ? 0 : 1)
      expect(remote.sessions.createSession).not.toHaveBeenCalled()
    },
  )

  function complete(sessionId: string) {
    const view = remote.views.get(sessionId)!
    view.activeTurnId = undefined
    view.turns.at(-1)!.state = 'completed'
    return view
  }

  it.each(['terminal', 'takeover', 'revoke'])(
    'R06 withdraws production interrupt on %s',
    async (event) => {
      mode = 'strict'
      const t = token()
      const { sessionId } = await call(t, 'delegate_start', { ...start, host: MAC_PROD })
      decide = (card) =>
        new Promise((resolve) =>
          card.abortSignal!.addEventListener('abort', () => resolve('cancelled')),
        )
      const pending = call(t, 'delegate_interrupt', { sessionId })
      await vi.waitFor(() => expect(cards).toHaveLength(2))
      if (event === 'terminal') {
        complete(sessionId)
        expect((await call(t, 'delegate_read', { sessionId })).status).toBe('completed')
      } else if (event === 'takeover') service.takeover(sessionId)
      else await service.revoke(service.usage()[0].grantId)
      expect(cards[1].abortSignal?.aborted).toBe(true)
      expect((await pending).ok).toBe(false)
      expect(remote.sessions.interrupt).not.toHaveBeenCalled()
      expect(service.usage()).toHaveLength(0)
      decide = async () => 'approved'
      expect((await call(t, 'delegate_start', { ...start, host: MAC_PROD })).ok).toBe(true)
      expect(cards).toHaveLength(3)
    },
  )

  it('R07 keeps waiting after a note edit until the submitted turn finishes', async () => {
    const pending = call(token(), 'delegate_start', { ...start, wait: true, timeoutMs: 5000 })
    await vi.waitFor(() => expect(service.usage()).toHaveLength(1))
    const [id] = remote.views.keys()
    await policy.setCodexHostFlag({ machineId: MAC_NORMAL, flag: 'note', value: '新用途' })
    complete(id!)
    remote.emit({ machineId: MAC_NORMAL, link: 'online', sessionIds: [id!] })
    expect(await pending).toMatchObject({ status: 'completed' })
    expect(service.usage()).toHaveLength(0)
  })

  it('R09 reports only the delegated turn count and reply', async () => {
    const t = token()
    const { sessionId } = await call(t, 'delegate_start', start)
    const view = complete(sessionId)
    view.turns[0].items.push({ kind: 'assistant', id: 'mine', text: 'original' })
    view.activeTurnId = 'other'
    view.turns.push({
      id: 'other',
      state: 'running',
      items: [{ kind: 'assistant', id: 'foreign', text: 'private' }],
    })
    expect(await call(t, 'delegate_read', { sessionId })).toMatchObject({
      turnCount: 1,
      reply: 'original',
      status: 'completed',
    })
  })

  it.each(['auto', 'strict', 'full'] as const)(
    'O10 checks live completion before follow-up approval in %s',
    async (m) => {
      mode = m
      const t = token()
      const { sessionId } = await call(t, 'delegate_start', start)
      cards = []
      const send = { sessionId, message: '追加', reason: '复核', wait: false }
      vi.mocked(remote.sessions.readSession).mockClear()
      expect((await call(t, 'delegate_send', send)).message).toContain('请等待')
      expect(remote.sessions.readSession).toHaveBeenCalledOnce()
      expect(remote.sessions.sendMessage).not.toHaveBeenCalled()
      expect(cards).toHaveLength(0)
      complete(sessionId)
      expect((await call(t, 'delegate_send', send)).status).toBe('running')
      expect(cards).toHaveLength(m === 'full' ? 0 : 1)
      expect(remote.sessions.sendMessage).toHaveBeenCalledOnce()
    },
  )

  it.each(['denied', 'cancelled', 'send-failed', 'approved', 'already-settled'] as const)(
    'R13 wakes exactly once for the correct turn after follow-up %s',
    async (outcome) => {
      const { open, c, state, startStudioRun, notify } = await fixture()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        service.dispose()
        mount(open.wake)
        const t = token({
          conversationId: c.id,
          agentRunId: c.runId,
          trustedWorkspace: { kind: 'local', rootPath: c.path, workspaceKey: c.path },
        })
        const { sessionId } = await call(t, 'delegate_start', start)
        complete(sessionId)
        // Either the preflight or the background subscriber can discover completion first.
        if (outcome === 'already-settled') await vi.advanceTimersByTimeAsync(500)
        const read = vi.spyOn(open.wake, 'read')
        let readsAtConfirmation: number | undefined
        decide = async () => {
          readsAtConfirmation = read.mock.calls.length
          return outcome === 'denied' || outcome === 'cancelled' ? outcome : 'approved'
        }
        if (outcome === 'send-failed')
          vi.mocked(remote.sessions.sendMessage).mockRejectedValueOnce(Error('未提交'))
        const result = await call(t, 'delegate_send', {
          sessionId,
          message: '追加',
          reason: '复核',
          wait: false,
        })
        expect(readsAtConfirmation).toBe(0)
        const replaced = outcome === 'approved' || outcome === 'already-settled'
        expect(result.ok).toBe(replaced)
        expect(remote.sessions.sendMessage).toHaveBeenCalledTimes(
          outcome === 'denied' || outcome === 'cancelled' ? 0 : 1,
        )
        open.wake.run((await state.finishRun(c.id, c.runId, 'succeeded'))!)
        await vi.advanceTimersByTimeAsync(600)
        if (replaced) {
          expect(result.activeTurnId).toBe('turn-2')
          expect(startStudioRun).not.toHaveBeenCalled()
          complete(sessionId)
          remote.emit({ machineId: MAC_NORMAL, link: 'online', sessionIds: [sessionId] })
          await vi.advanceTimersByTimeAsync(600)
        }
        expect(startStudioRun).toHaveBeenCalledOnce()
        expect(startStudioRun.mock.calls[0][0].text).toContain(
          'codexhost_delegate_read ' + sessionId + ' completed',
        )
        // A repeated event after the parent is idle must not deliver another wake.
        open.wake.run((await state.finishRun(c.id, state.latestRunId(c.id)!, 'succeeded'))!)
        remote.emit({ machineId: MAC_NORMAL, link: 'online', sessionIds: [sessionId] })
        await vi.advanceTimersByTimeAsync(600)
        expect(startStudioRun).toHaveBeenCalledOnce()
        expect(notify).not.toHaveBeenCalled()
      } finally {
        service.dispose()
        open.dispose()
        vi.useRealTimers()
      }
    },
  )

  it.each(['start', 'send'])(
    'O11 tracks %s receipts through note, name and production changes',
    async (action) => {
      mode = 'full'
      const t = token()
      const change = async () => {
        await policy.setCodexHostFlag({ machineId: MAC_NORMAL, flag: 'note', value: '新用途' })
        remote.provider.listMachines()[0]!.name = '新名称'
        await flag('production', true)
      }
      let result
      if (action === 'start') {
        const create = vi.mocked(remote.sessions.createSession)
        create.mockImplementationOnce(async (input) => {
          const receipt = await create(input)
          await change()
          return receipt
        })
        result = await call(t, 'delegate_start', { ...start, host: '副 Mac' })
      } else {
        const { sessionId } = await call(t, 'delegate_start', start)
        complete(sessionId)
        const send = vi.mocked(remote.sessions.sendMessage)
        send.mockImplementationOnce(async (input) => {
          const receipt = await send(input)
          await change()
          return receipt
        })
        result = await call(t, 'delegate_send', {
          sessionId,
          message: '追加',
          reason: '复核',
          wait: false,
        })
      }
      expect(result.status).toBe('running')
      expect(service.usage()).toHaveLength(1)
      expect(cards).toHaveLength(0)
      expect((await call(t, 'delegate_interrupt', { sessionId: result.sessionId })).ok).toBe(false)
      expect(cards).toHaveLength(0)
      expect(remote.sessions.interrupt).not.toHaveBeenCalled()
    },
  )

  it.each(['block', 'revoke', 'close', 'takeover', 'remove'])(
    'O11 does not revive access on late receipt after %s',
    async (reason) => {
      const t = token()
      const create = vi.mocked(remote.sessions.createSession)
      create.mockImplementationOnce(async (input) => {
        const receipt = await create(input)
        const id = [...remote.views.keys()][0]
        input.check?.(id)
        if (reason === 'block') {
          await flag('blockAi', true)
          await flag('blockAi', false)
        }
        if (reason === 'revoke') await policy.revokeCodexHost(MAC_NORMAL, 'agent-1-parent')
        if (reason === 'close') service.closeConversation('agent-1-parent')
        if (reason === 'takeover') service.takeover(id)
        if (reason === 'remove') service.invalidateMachine(MAC_NORMAL)
        return receipt
      })
      const result = await call(t, 'delegate_start', start)
      expect(result.status).toBe('unknown')
      expect(service.usage()).toHaveLength(0)
      expect((await call(t, 'delegate_read', { sessionId: result.sessionId })).ok).toBe(false)
      expect(remote.sessions.interrupt).not.toHaveBeenCalled()
    },
  )

  it('O12 shows the machine identifier only for duplicate names', async () => {
    const t = token()
    await call(t, 'delegate_start', start)
    expect(cards[0].summary?.some((row) => row.label === '主机标识')).toBe(false)
    remote.provider.listMachines()[1]!.name = remote.provider.listMachines()[0]!.name
    await call(t, 'delegate_start', start)
    expect(cards[1].summary).toContainEqual({ label: '主机标识', value: MAC_NORMAL })
  })

  it.each(['full', 'auto', 'strict'] as const)(
    'shares local fan-out after %s approval and keeps the remote failure contract',
    async (m) => {
      const { open, c, service: local } = await fixture()
      try {
        service.dispose()
        mount(open.wake)
        mode = m
        const t = token({
          conversationId: c.id,
          agentRunId: c.runId,
          trustedWorkspace: { kind: 'local', rootPath: c.path, workspaceKey: c.path },
        })
        await Promise.all(
          Array.from({ length: 8 }, () =>
            local.submit(c, { task: '任务', wait: false, watch: false }),
          ),
        )
        expect(await call(t, 'delegate_start', start)).toMatchObject({
          ok: false,
          code: 'CODEXHOST_DELEGATE_FAILED',
          reason: 'fanout',
        })
        expect(remote.sessions.createSession).not.toHaveBeenCalled()
        expect(cards).toHaveLength(mode === 'full' ? 0 : 1)
        expect(service.usage()).toEqual([])
        host.finishRun(c.id, c.runId)
        open.wake.takeover(c.id)
        expect(
          await callMcp(port, t, 'tools/call', {
            name: 'codexhost_delegate_start',
            arguments: start,
          }),
        ).toMatchObject({ error: { code: -32001 } })
        expect(remote.sessions.createSession).not.toHaveBeenCalled()
      } finally {
        open.dispose()
      }
    },
  )

  it.each(['auto', 'strict', 'full'] as const)(
    'blocks a ninth automatic creation before remote preview or approval in %s',
    async (m) => {
      const { open, c, state, service: local, notify } = await fixture()
      try {
        service.dispose()
        mount(open.wake)
        mode = m
        const first = await local.submit(c, { task: '自动轮次', wait: false, watch: false })
        const caller = { ...c, id: first.sessionId, runId: first.activeTurnId! }
        const t = token({
          conversationId: caller.id,
          agentRunId: caller.runId,
          trustedWorkspace: { kind: 'local', rootPath: c.path, workspaceKey: c.path },
        })
        for (let i = 0; i < 8; i++) {
          const child = await local.submit(caller, { task: '任务', wait: false, watch: false })
          open.wake.run((await state.finishRun(child.sessionId, child.activeTurnId!, 'succeeded'))!)
        }
        for (const reuseSession of [false, true]) {
          expect(await call(t, 'delegate_start', { ...start, reuseSession })).toMatchObject({
            ok: false,
            code: 'CODEXHOST_DELEGATE_FAILED',
            reason: 'fanout',
          })
        }
        expect(cards).toHaveLength(0)
        expect(remote.provider.listProjects).not.toHaveBeenCalled()
        expect(remote.sessions.ensureMachineOnline).not.toHaveBeenCalled()
        expect(remote.sessions.createSession).not.toHaveBeenCalled()
        expect(notify).toHaveBeenCalledTimes(1)
      } finally {
        open.dispose()
      }
    },
  )
})
