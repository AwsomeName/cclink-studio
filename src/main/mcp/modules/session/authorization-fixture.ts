import { execFileSync } from 'node:child_process'
import { mkdir, realpath, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { agentIpcEvents, type ToolConfirmationRequest } from '../../../../shared/ipc/agent'
import { McpToolHost } from '../../../agent-core/tools/tool-host'
import type { PermissionMode, ToolExecutionContext } from '../../../agent-core/tools/types'
import { fixture } from '../../../session-delegation/local-test-fixture'
import { PermissionManager } from '../../permission'
import { StudioSessionToolModule } from './index'

export const toolCases = {
  studio_delegate_list: {},
  studio_delegate_start: { task: '检查', wait: false },
  studio_delegate_send: { sessionId: 'agent-2-target', message: '继续', wait: false },
  studio_delegate_interrupt: { sessionId: 'agent-2-target' },
  studio_delegate_read: { sessionId: 'agent-2-target' },
  studio_delegate_wait: { sessionIds: ['agent-2-target'] },
  studio_new_session: { prompt: '另起讨论', harness: 'agy', send: true },
}
export type Name = keyof typeof toolCases
export const names = Object.keys(toolCases) as Name[]

async function setup(home: string) {
  const root = join(home, 'repo')
  await mkdir(root)
  const file = join(root, 'session-delegation.json')
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.org',
        ...args,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      },
    )
  git('init', '-q', '-b', 'main')
  const local = await fixture(file, root, home)
  const { c, service, open, state } = local
  const cards: ToolConfirmationRequest[] = []
  let decision: 'allow' | 'deny' | 'always' = 'deny'
  const manager: PermissionManager = new PermissionManager({
    isDestroyed: () => false,
    webContents: {
      send: (event: string, card: ToolConfirmationRequest) => {
        if (event !== agentIpcEvents.requestConfirmation) return
        cards.push(card)
        manager.resolveConfirmation(card.id, decision !== 'deny', decision === 'always')
      },
    },
  } as never)
  const host = new McpToolHost(manager)
  const module = new StudioSessionToolModule(open, service)
  host.registerModule(module)
  const execute = vi.spyOn(module, 'execute')
  const created = vi.spyOn(open, 'resolveOpenSession')
  const requested = vi.spyOn(open, 'requestOpenSession')
  const list = vi.spyOn(service, 'list')
  const read = vi.spyOn(service, 'read')
  const wait = vi.spyOn(service, 'wait')
  const submit = vi.spyOn(service, 'submit')
  const interrupt = vi.spyOn(service, 'interrupt')
  const calls = {
    studio_delegate_start: submit,
    studio_delegate_send: submit,
    studio_delegate_wait: wait,
    studio_delegate_read: read,
    studio_delegate_interrupt: interrupt,
    studio_delegate_list: list,
    studio_new_session: requested,
  }
  let sequence = 0
  async function prepare(name: Name) {
    const conversationId = 'agent-2-target'
    const active = state.getActiveRun(conversationId)
    if (active) await state.finishRun(conversationId, active.runId, 'succeeded')
    const runId = 'target-' + ++sequence
    await state.beginRun({ conversationId, runId, workspaceKey: root })
    if (name !== 'studio_delegate_interrupt')
      await state.finishRun(conversationId, runId, 'succeeded')
  }
  const port = await host.start()
  async function rpc(token: string, method: string, params: object = {}) {
    const response = await fetch('http://127.0.0.1:' + port + '/mcp?session=' + token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return (await response.json()) as {
      error?: { code: number }
      result?: { tools?: { name: string }[]; isError?: boolean; content?: { text: string }[] }
    }
  }
  function issue(mode: PermissionMode, overrides: Partial<ToolExecutionContext> = {}) {
    manager.setMode(mode)
    return host.createToolSession({
      agentBackend: 'codex',
      conversationId: c.id,
      agentRunId: c.runId,
      trustedWorkspace: { kind: 'local', rootPath: root, workspaceKey: root },
      ...overrides,
    })
  }
  async function nextTurn(mode: PermissionMode) {
    host.finishRun(c.id, c.runId)
    await state.finishRun(c.id, c.runId, 'succeeded')
    c.runId = 'source-' + ++sequence
    await state.beginRun({
      conversationId: c.id,
      runId: c.runId,
      workspaceKey: root,
      permissionMode: mode,
    })
    return issue(mode)
  }
  async function effects() {
    await open.records.flush()
    return {
      business: Object.values(calls).map((spy) => spy.mock.calls.length),
      created: created.mock.calls.length,
      started: local.startStudioRun.mock.calls.length,
      interrupted: local.abort.mock.calls.length,
      executed: execute.mock.calls.length,
      records: await readFile(file, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return null
      }),
      branches: git('for-each-ref', 'refs/heads'),
      directories: await readdir(root),
      worktrees: await readdir(join(root, '.git', 'worktrees')).catch((error) => {
        if (error.code !== 'ENOENT') throw error
        return []
      }),
    }
  }
  return {
    ...local,
    home,
    git,
    host,
    manager,
    cards,
    calls,
    requested,
    created,
    issue,
    nextTurn,
    prepare,
    effects,
    decide: (value: typeof decision) => {
      decision = value
    },
    inventory: async (token: string) => (await rpc(token, 'tools/list')).result?.tools ?? [],
    call: async (token: string, name: Name, args: object = toolCases[name]) => {
      const { result, error } = await rpc(token, 'tools/call', { name, arguments: args })
      if (error || result?.isError) return { denied: true, error: error?.code }
      return JSON.parse(result!.content![0].text) as Record<string, unknown>
    },
  }
}

export async function withAuthorization(
  test: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>,
) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'studio-session-auth-')))
  try {
    const f = await setup(dir)
    try {
      await test(f)
    } finally {
      f.manager.destroy()
      await f.host.stop()
      f.open.dispose()
      await f.open.records.flush()
      for (const row of f
        .git('worktree', 'list', '--porcelain', '-z')
        .split('\0\0')
        .slice(1)
        .filter(Boolean)) {
        const path = row.split('\0')[0].slice('worktree '.length)
        if (!path.startsWith(join(dir, 'trees') + '/')) throw Error('非测试工作目录')
        f.git('worktree', 'remove', '--force', path)
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
