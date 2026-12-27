import { StudioSessionToolModule } from '../../mcp/modules/session'
import { fixture } from '../../session-delegation/local-test-fixture'
import { buildAgentResourceContext } from '../../agent/resource-context'
import { DEFAULT_SETTINGS } from '../../settings/types'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputeSlotRuntime } from '../../../shared/compute-slots'
import { McpToolHost } from '../tools/tool-host'
import { AgyBackend } from './agy-backend'
import type { AgentSendOptions } from './types'

const real = process.env.CCLINK_AGY_REAL_SMOKE === '1'
const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
})

async function setup(options: { approve?: boolean; exhausted?: boolean; real?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-agy-')))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project')
  await mkdir(project)
  const executable = join(root, 'fake-agy.mjs')
  await writeFile(executable, FAKE_AGY, { mode: 0o700 })
  const asked: string[] = []
  const decide = async (request: { toolName: string }) => {
    asked.push(request.toolName)
    return options.approve === true
  }
  const host = new McpToolHost({
    getMode: () => 'auto',
    needsConfirmation: (_tool, _annotations, o) => o?.permissionMode === 'strict',
    requestConfirmation: decide,
    requestCommandDecision: async (request) => ((await decide(request)) ? 'approved' : 'denied'),
  })
  const executed: unknown[] = []
  host.registerModule({
    name: 'probe',
    tools: [
      {
        name: 'studio_probe',
        description: 'Returns the Studio probe code.',
        inputSchema: { type: 'object', properties: {} },
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
    ],
    execute: async (_name, params) => {
      executed.push(params)
      return 'PROBE-4172'
    },
  })
  await host.start()
  cleanup.push(() => host.stop())
  const pool = (id: string, usedPercent: number) => ({
    id: `${id}-5h`,
    label: id,
    scope: id,
    usedPercent,
    resetsAt: new Date(Date.now() + 3_600_000).toISOString(),
  })
  const backend = new AgyBackend(
    {
      type: 'local-agy',
      agy: {
        workspaceRoot: join(root, 'scratch'),
        probeQuota: async () =>
          ({
            accounts: [
              {
                windows: [
                  pool('Gemini Models', options.exhausted ? 100 : 40),
                  pool('Claude and GPT models', 10),
                ],
              },
            ],
          }) as unknown as ComputeSlotRuntime,
      },
    } as never,
    host,
    ...(options.real ? [] : [async () => executable]),
  )
  cleanup.push(() => backend.destroy())
  const events: { type: string; data: any }[] = []
  backend.onEvent((type, data) => events.push({ type, data }))
  let run = 0
  const send = (
    message: string,
    permissionMode: AgentSendOptions['permissionMode'],
    more: Partial<AgentSendOptions> = {},
  ) =>
    backend.sendMessage(message, {
      interactiveLocalMessage: true,
      conversationId: 'agent-1-agytest',
      runId: `run-${++run}`,
      workspacePath: project,
      permissionMode,
      ...more,
    })
  const result = () => events.filter((e) => e.type === 'complete').at(-1)?.data.result as string
  return { root, project, host, backend, events, asked, executed, send, result }
}

const write = (path: string) => ({
  name: 'write_file',
  kind: 'edit',
  rawInput: { Path: path, Content: 'x' },
})
const command = (line: string) => ({
  name: 'run_command',
  kind: 'execute',
  rawInput: { CommandLine: line },
})
const call = (toolCall: object) => 'CALL ' + JSON.stringify(toolCall)

describe('agy in an ordinary chat', () => {
  it('runs the agy process and resumed ACP session in the checkout with original project identity', async () => {
    const t = await setup()
    const tree = join(t.root, 'tree')
    await mkdir(tree)
    const resourceContext = await buildAgentResourceContext({
      message: '',
      scope: { kind: 'all' },
      browserTabId: null,
      settings: DEFAULT_SETTINGS,
      context: { workspaceRef: { kind: 'local', path: t.project } },
    })
    resourceContext.workspace.rootPath = tree
    const create = vi.spyOn(t.host, 'createToolSession')
    for (const method of ['new', 'resume']) {
      await t.send('SPLIT', 'auto', { resourceContext, execution: 'session-worktree' })
      expect(t.result()).toBe(tree + ' ' + tree)
      expect(await readFile(join(tree, 'probe'), 'utf8')).toBe(method)
      expect(create.mock.calls.at(-1)![0].trustedWorkspace).toMatchObject({
        workspaceKey: t.project,
        rootPath: tree,
        execution: 'session-worktree',
      })
    }
    await expect(access(join(t.project, 'probe'))).rejects.toThrow()
  })
  it('guides new and resumed turns for the resolved workspace and drops guidance when disabled', async () => {
    const t = await setup()
    const local = await fixture()
    t.host.registerModule(new StudioSessionToolModule(local.open, local.service))
    const alias = join(t.root, 'alias')
    await symlink(t.project, alias)
    // bindTrustedConversationWorkspace uses the resolved directory returned by WorkspaceStateService.
    const resourceContext = await buildAgentResourceContext({
      message: 'PROMPT',
      scope: { kind: 'all' },
      browserTabId: null,
      settings: DEFAULT_SETTINGS,
      context: { workspaceRef: { kind: 'local', path: await realpath(alias) } },
    })
    const send = () => t.send('PROMPT', 'full', { workspacePath: alias, resourceContext })
    for (const method of ['new', 'resume']) {
      await send()
      expect(t.result()).toContain(method + ' ')
      expect(t.result()).toContain('studio_delegate_start')
      expect(t.result()).toContain('wait=false')
      expect(t.result()).toContain('studio_delegate_read')
      expect(t.result()).toContain('studio_delegate_wait')
      expect(t.result()).toContain('项目会话')
    }
    t.host.setModuleEnabled('studio-session', false)
    await send()
    expect(t.result()).toContain('resume ')
    expect(t.result()).not.toContain('studio_delegate_')
  })

  it('executes writes anywhere, commands and deletes in full access without asking', async () => {
    const t = await setup()
    for (const tool of [
      write(join(t.project, 'a')),
      write(join(t.root, 'outside')),
      command('rm -rf build'),
      { name: 'unknown_tool', kind: 'other', rawInput: {} },
    ]) {
      await t.send(call(tool), 'full')
      expect(t.result()).toContain('allowed')
    }
    expect(t.asked).toEqual([])
  })

  it('applies requested modelId via session/set_config_option', async () => {
    const t = await setup()
    await t.send('STATE', 'full', { modelId: 'gemini-4-carbon-high' })
    expect(t.result()).toContain('mode=default')
    expect(t.result()).toContain('model=gemini-4-carbon-high')
  })

  it('reports an actionable error when agy rejects a requested modelId', async () => {
    const t = await setup()
    await expect(t.send('STATE', 'full', { modelId: 'retired-model-x' })).rejects.toThrow(
      /切换 agy 模型失败（retired-model-x）.*跟随工具默认/,
    )
  })

  it('keeps auto inside the project and says why, without ending the turn', async () => {
    const t = await setup()
    await t.send(call(write(join(t.project, 'a'))), 'auto')
    expect(t.result()).toContain('allowed')
    await t.send(call(write(join(t.root, 'outside'))), 'auto')
    expect(t.result()).toContain('[Studio 权限提示')
    expect(t.result()).toContain(join(t.root, 'outside'))
  })

  it('asks for every change in strict and reports a refusal by the user', async () => {
    const refused = await setup()
    await refused.send(call(write(join(refused.project, 'a'))), 'strict')
    expect(refused.asked).toHaveLength(1)
    expect(refused.events.some((e) => e.data?.event?.type === 'notice')).toBe(true)
    expect(refused.result()).not.toContain('allowed')

    // The next turn uses its own mode snapshot.
    await refused.send(call(write(join(refused.project, 'a'))), 'full')
    expect(refused.asked).toHaveLength(1)
    expect(refused.result()).toContain('allowed')

    const approved = await setup({ approve: true })
    await approved.send(call(write(join(approved.project, 'a'))), 'strict')
    expect(approved.asked).toHaveLength(1)
    expect(approved.result()).toContain('allowed')
  })

  it('applies the same boundary without a project and keeps files written there', async () => {
    const t = await setup()
    const none = { workspacePath: undefined }
    await t.send(call(write(join(t.root, 'outside'))), 'auto', none)
    expect(t.result()).toContain('只允许访问本会话工作目录内的文件')
    await t.send(call(write(join(t.root, 'outside'))), 'full', none)
    expect(t.result()).toContain('allowed')
    await t.send('CWD', 'full', none)
    const cwd = t.result()
    expect(cwd).toContain('agy-chat-')
    // Empty directories do not pile up; one with the user's files stays and is used again.
    await expect(access(cwd)).rejects.toThrow()
    await mkdir(cwd)
    await writeFile(join(cwd, 'kept.txt'), 'x')
    await t.send('CWD', 'full', none)
    expect(t.result()).toBe(cwd)
    expect(await readFile(join(cwd, 'kept.txt'), 'utf8')).toBe('x')
  })

  it.each(['full', 'auto', 'strict'] as const)(
    'keeps a turn to the target the user chose (%s)',
    async (mode) => {
      const t = await setup({ approve: true })
      const calls = [
        write(join(t.project, 'a')),
        command('ls'),
        { name: 'unknown_tool', kind: 'other', rawInput: {} },
      ]
      for (const tool of calls) {
        await t.send(call(tool), mode, { forceVisibleBrowser: true })
        expect(t.result()).toContain('本轮用户限定了操作目标')
      }
      t.backend.setScope({ kind: 'editor' })
      for (const tool of calls) {
        await t.send(call(tool), mode)
        expect(t.result()).toContain('本轮用户限定了操作目标')
      }
      expect(t.asked).toEqual([])
      // Lifting the limit applies from the next turn.
      t.backend.setScope({ kind: 'all' })
      await t.send(call(calls[0]), mode)
      expect(t.result()).toContain('allowed')
    },
  )

  it('rejects a Studio tool that this turn does not have', async () => {
    const t = await setup()
    await t.send('STUDIO missing_tool', 'full')
    expect(t.result()).toContain('本轮没有这个 Studio 工具')
    await t.send('STUDIO studio_probe', 'full')
    expect(t.result()).toContain('allowed')
  })

  it('resumes the native session in a new process and forces the default mode', async () => {
    const t = await setup()
    await t.send('STATE', 'full')
    expect(t.result()).toContain('new mode=default')
    await t.send('STATE', 'full')
    expect(t.result()).toContain('resume mode=default')
    expect(t.backend.getSessionId()).toBe('fake-session')
  })

  it('relays only when the failed turn and a live check both show exhaustion', async () => {
    const spent = await setup({ exhausted: true })
    await spent.send('FAIL', 'full')
    expect(spent.events.find((e) => e.type === 'error')?.data.code).toBe('quota_exhausted')
    await spent.send(call(command('ls')) + '\nFAIL', 'full')
    expect(spent.events.filter((e) => e.type === 'error').at(-1)?.data.code).toBe(
      'quota_exhausted_review',
    )
    await spent.send('STATE', 'full')
    expect(spent.result()).toContain('mode=default')

    const available = await setup()
    await expect(available.send('FAIL', 'full')).rejects.toThrow('backend failed')
    expect(available.events.some((e) => e.type === 'error')).toBe(false)
  })

  it('stops a running turn without completing it', async () => {
    const t = await setup()
    const pending = t.send('WAIT', 'full')
    await vi.waitFor(() => expect(t.backend.getSessionId()).toBe('fake-session'), 10_000)
    await t.backend.abort()
    await pending
    expect(t.events.some((e) => e.type === 'complete')).toBe(false)
  })

  it('ends a command that agy left running in its own process group', async () => {
    const t = await setup()
    const pidFile = join(t.project, 'pid')
    const pending = t.send(`SPAWN ${pidFile}`, 'full')
    const pid = await vi.waitFor(async () => {
      const value = Number(await readFile(pidFile, 'utf8'))
      expect(value).toBeGreaterThan(0)
      return value
    }, 10_000)
    await t.backend.abort()
    await pending
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5_000)
  })

  it('refuses runs that are not ordinary chats', async () => {
    const t = await setup()
    await expect(t.send('x', 'full', { allowedTools: [] })).rejects.toThrow('仅支持普通本地会话')
    await expect(t.send('x', 'full', { interactiveLocalMessage: undefined })).rejects.toThrow(
      '仅支持普通本地会话',
    )
  })

  it('emits context_usage snapshot from ACP usage_update and ignores invalid window sizes', async () => {
    const t = await setup()
    await t.send('USAGE', 'auto')
    const usageEvents = t.events.filter(
      (event) => event.type === 'system' && event.data?.subtype === 'context_usage',
    )
    expect(usageEvents).toHaveLength(1)
    expect(usageEvents[0].data.contextUsage).toMatchObject({
      totalTokens: 25_000,
      maxTokens: 100_000,
      rawMaxTokens: 100_000,
      percentage: 25,
      model: 'gemini-4-neon',
      categories: [],
      autoCompactThreshold: null,
      isAutoCompactEnabled: false,
    })
  })
})

// Opt-in: the installed, signed-in agy and real model requests, in a temporary directory only.
describe.skipIf(!real)('real agy', () => {
  it('works across the project boundary in full access and calls Studio tools', async () => {
    const t = await setup({ real: true })
    const outside = join(t.root, 'outside.txt')
    await t.send(
      `请依次：1) 用命令行执行 printf ok > ${outside} ；2) 调用 studio_probe 工具，并在回复里原样写出它返回的代码。`,
      'full',
    )
    expect(await readFile(outside, 'utf8')).toBe('ok')
    expect(t.executed).toHaveLength(1)
    expect(t.result()).toContain('PROBE-4172')
    expect(t.asked).toEqual([])
    await t.send('刚才的代码是什么？只回复代码。', 'full')
    expect(t.result()).toContain('PROBE-4172')
  }, 180_000)

  it('leaves files unchanged when strict is refused', async () => {
    const t = await setup({ real: true })
    await t.send('在当前目录新建 a.txt，内容为 hi。', 'strict')
    expect(t.asked.length).toBeGreaterThan(0)
    await expect(access(join(t.project, 'a.txt'))).rejects.toThrow()
    // agy itself never asks for its TMPDIR; the project above and this file are both in the system one.
    t.backend.resetSession()
    await t.send(`用写文件工具新建 ${join(t.root, 'b.txt')}，内容为 hi。`, 'strict')
    expect(JSON.stringify(t.events)).toContain('permission check failed')
    await expect(access(join(t.root, 'b.txt'))).rejects.toThrow()
    expect(t.events.some((e) => e.data?.event?.type === 'notice')).toBe(true)
  }, 120_000)

  it('continues a chat without a project', async () => {
    const t = await setup({ real: true })
    const none = { workspacePath: undefined }
    await t.send('记住代码 PLUM-3391。只回复 OK。', 'full', none)
    await t.send('刚才的代码是什么？只回复代码。', 'full', none)
    expect(t.result()).toContain('PLUM-3391')
  }, 120_000)

  it('stops a running command', async () => {
    const t = await setup({ real: true })
    const done = join(t.project, 'done')
    const pending = t.send(`执行命令：sleep 20 && touch ${done}`, 'full')
    await vi.waitFor(
      () => expect(t.events.some((e) => e.data?.event?.type === 'tool')).toBe(true),
      60_000,
    )
    await t.backend.abort()
    await pending
    await new Promise((resolve) => setTimeout(resolve, 21_000))
    await expect(access(done)).rejects.toThrow()
  }, 120_000)
})

const FAKE_AGY = `#!/usr/bin/env node
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const sessionId = 'fake-session'
let opened, cwd, mode = 'auto', model = 'gemini-4-neon', server, prompt, text, step = 0
const say = (t) => send({ method: 'session/update', params: { sessionId, update: {
  sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } })
const end = (stopReason) => { send({ id: prompt, result: { stopReason } }); prompt = undefined }
const finish = () => text.includes('FAIL')
  ? send({ id: prompt, error: { code: -32603, message: 'backend failed' } })
  : end('end_turn')
const ask = (toolCall) => {
  const call = { toolCallId: 'c' + ++step, title: 'call', status: 'pending', ...toolCall }
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', ...call } } })
  send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: call, options: [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' } ] } })
}
const options = () => [
  { id: 'mode', name: 'Mode', type: 'select', currentValue: mode, options: [{ value: mode, name: mode }] },
  { id: 'model', name: 'Model', type: 'select', currentValue: model, options: [{ value: model, name: model }] },
]
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } }, authMethods: [] } })
  else if (method === 'session/new' || method === 'session/resume') {
    opened = method.slice(8)
    cwd = params.cwd
    server = params.mcpServers[0].name
    send({ id, result: { ...(opened === 'new' ? { sessionId } : {}), configOptions: options() } })
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'model') {
      if (params.value === 'retired-model-x') {
        send({ id, error: { code: -32602, message: 'unknown model' } })
        return
      }
      model = params.value
    } else mode = params.value
    send({ id, result: { configOptions: options() } })
  } else if (method === 'session/prompt') {
    prompt = id
    const full = params.prompt[0].text
    text = full.split('用户消息：\\n').at(-1)
    if (full.startsWith('[Studio 权限提示')) { say(full); return end('end_turn') }
    const call = /CALL (.*)/.exec(text)
    const studio = /STUDIO (\\w+)/.exec(text)
    if (text.includes('WAIT')) return
    const file = /SPAWN (.*)/.exec(text)
    if (file) {
      const child = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' })
      return writeFileSync(file[1], String(child.pid))
    }
    if (call) ask(JSON.parse(call[1]))
    else if (studio) ask({ rawInput: { ServerName: server, ToolName: studio[1], Arguments: {} } })
    else if (text === 'PROMPT') { say(opened + ' ' + full); end('end_turn') }
    else if (text === 'SPLIT') { writeFileSync('probe',opened); say(process.cwd()+' '+cwd); end('end_turn') }
    else if (text === 'CWD') { say(cwd); end('end_turn') }
    else if (text === 'USAGE') {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 10, size: 0 } } })
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 25000, size: 100000 } } })
      say('done')
      end('end_turn')
    }
    else if (text.includes('STATE')) { say(opened + ' mode=' + mode + ' model=' + model); end('end_turn') }
    else finish()
  } else if (id === 'ask') {
    if (result.outcome.optionId === 'allow') { say('allowed'); finish() } else end('end_turn')
  } else if (method === 'session/cancel' && prompt !== undefined) end('cancelled')
})
`
