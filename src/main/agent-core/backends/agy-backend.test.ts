import { StudioSessionToolModule } from '../../mcp/modules/session'
import { fixture } from '../../session-delegation/local-test-fixture'
import { buildAgentResourceContext } from '../../agent/resource-context'
import { DEFAULT_SETTINGS } from '../../settings/types'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComputeSlotRuntime } from '../../../shared/compute-slots'
import { McpToolHost } from '../tools/tool-host'
import { AGY_PROFILE, AgySessionConfig, resolveAgySessionModel } from './local-acp-backend'
import { AgyBackend } from './agy-backend'
import { AgentRuntimeStateStore } from '../../agent/agent-runtime-state-store'
import { AgentBridge } from '../../agent/agent-bridge'
import type { AgentSendOptions } from './types'

const real = process.env.CCLINK_AGY_REAL_SMOKE === '1'
const cleanup: (() => Promise<unknown>)[] = []
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step()
})

async function setup(
  options: {
    beforeDecision?: () => Promise<void>
    approve?: boolean
    exhausted?: boolean
    real?: boolean
  } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cclink-agy-')))
  cleanup.push(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project')
  await mkdir(project)
  const executable = join(root, 'fake-agy.mjs')
  await writeFile(executable, FAKE_AGY, { mode: 0o700 })
  const asked: string[] = []
  const decide = async (request: { toolName: string }) => {
    asked.push(request.toolName)
    await options.beforeDecision?.()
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
  it.each(['session-worktree', 'capability-definition'] as const)(
    '%s runs the agy process and resumed ACP session in the checkout with original project identity',
    async (execution) => {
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
        await t.send('SPLIT', 'auto', { resourceContext, execution })
        expect(t.result()).toBe(tree + ' ' + tree)
        expect(await readFile(join(tree, 'probe'), 'utf8')).toBe(method)
        expect(create.mock.calls.at(-1)![0].trustedWorkspace).toMatchObject({
          workspaceKey: t.project,
          rootPath: tree,
          execution,
        })
      }
      await expect(access(join(t.project, 'probe'))).rejects.toThrow()
    },
  )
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

  it('delivers an agy suggestion through the bridge only after a successful terminal event', async () => {
    const t = await setup()
    const resolve = vi
      .spyOn(AGY_PROFILE, 'locations')
      .mockReturnValue([join(t.root, 'fake-agy.mjs')])
    const runtimeStateStore = new AgentRuntimeStateStore()
    const finish = runtimeStateStore.finishRun.bind(runtimeStateStore)
    // Worktree snapshots may delay terminal ownership past the backend's complete callback.
    vi.spyOn(runtimeStateStore, 'finishRun').mockImplementation(async (...args) => {
      await new Promise((resolve) => setImmediate(resolve))
      return finish(...args)
    })
    const scratch = join(t.root, 'predictions')
    const send = vi.fn()
    const bridge = new AgentBridge(
      { isDestroyed: () => false, webContents: { send } } as never,
      null,
      t.host,
      { getMode: () => 'auto', cancelForRun: vi.fn() } as never,
      {} as never,
      null,
      {
        acpWorkspaceRoot: scratch,
        runtimeStateStore,
        getSettingsSnapshot: () => ({
          ...DEFAULT_SETTINGS,
          defaultRuntimeModels: { agy: 'gemini-4-carbon-medium' },
        }),
      },
    )
    try {
      const conversationId = 'agent-123-agy'
      await bridge.sendMessage('SUGGEST', conversationId, {
        workspaceRef: { kind: 'local', path: t.project },
        interactiveLocalMessage: true,
        runtimeBinding: { kind: 'acp', implementationId: 'agy' },
        runId: 'source',
      })
      expect(bridge.getRunStatus(conversationId, 'source')?.status).toBe('succeeded')
      expect(send.mock.calls.filter(([, event]) => event?.type === 'prompt_suggestion')).toEqual([
        [
          'agent:stream',
          {
            type: 'prompt_suggestion',
            conversationId,
            runId: 'source',
            workspaceKey: t.project,
            suggestion: '补充 agy 建议测试',
          },
        ],
      ])
      const source = bridge.getStatus(conversationId).sessionId
      send.mockClear()
      const predict = (modelId?: string | null) =>
        bridge.requestPromptSuggestion(
          {
            requestId: crypto.randomUUID(),
            conversationId,
            workspaceKey: t.project,
            runId: 'source',
            expectedRuntime: 'agy',
            modelId,
            recentTurns: [{ role: 'assistant', text: '已检查。' }],
          },
          1,
        )
      const pending = predict('wait')
      await vi.waitFor(
        async () => {
          const [folder] = await readdir(scratch)
          expect(folder).toBeTruthy()
          await access(join(scratch, folder, 'waiting'))
        },
        { timeout: 5000 },
      )
      const next = predict('gemini-4-carbon-high')
      expect(await pending).toEqual({ status: 'cancelled' })
      expect(await next).toEqual({ status: 'ok', suggestion: '来自 gemini-4-carbon-high' })
      expect(await readdir(scratch)).toEqual([])
      for (const [override, expected] of [
        [undefined, 'gemini-4-carbon-medium'],
        [null, 'gemini-4-neon'],
      ] as const) {
        expect(await predict(override)).toEqual({ status: 'ok', suggestion: '来自 ' + expected })
        expect(await readdir(scratch)).toEqual([])
        expect(bridge.getStatus(conversationId).sessionId).toBe(source)
        expect(runtimeStateStore.hasActiveRuns()).toBe(false)
      }
      expect(send).not.toHaveBeenCalled()
    } finally {
      resolve.mockRestore()
      await bridge.destroy()
    }
  }, 15000)

  it('preserves buffered prose at message and tool boundaries and publishes only the final hint', async () => {
    const t = await setup()
    const publish = vi.fn()
    await t.send('BOUNDARIES', 'auto', {
      promptSuggestion: { signal: new AbortController().signal, publish },
    })
    const deltas = t.events.map((e) => e.data.event).filter((e) => e?.type === 'text-delta')
    expect(deltas.map((e) => e.text).join('')).toBe('甲\n[乙\n[丙')
    expect(t.result()).toBe('甲\n[乙\n[丙')
    expect(deltas.find((e) => e.text === '\n[')?.messageId).toBe('a')
    expect(JSON.stringify(t.events)).not.toContain('CCLINK_NEXT')
    expect(publish).toHaveBeenCalledExactlyOnceWith('最终建议')
  })

  it.each(['denied', 'corrected'] as const)(
    'flushes agy text and discards pre-correction hints when %s',
    async (mode) => {
      const t = await setup()
      const publish = vi.fn()
      await t.send('SUGGEST-' + mode, 'auto', {
        machineAccess: { automaticProject: true, protectedRoots: [] },
        promptSuggestion: { signal: new AbortController().signal, publish },
      })
      const deltas = t.events.map((e) => e.data.event).filter((e) => e?.type === 'text-delta')
      expect(deltas.map((e) => e.text).join('')).toBe(t.result())
      expect(JSON.stringify(t.events)).not.toContain('CCLINK_NEXT')
      if (mode === 'denied') {
        expect(t.result()).toBe('未执行\n[')
        expect(publish).not.toHaveBeenCalled()
      } else {
        expect(t.result()).toBe('未执行已纠正')
        expect(publish).toHaveBeenCalledExactlyOnceWith('查看结果')
      }
    },
  )

  it('extracts and strips inline prompt suggestions for agy, and strips leaked lines when resumed without suggestions', async () => {
    const t = await setup()
    const publish = vi.fn(() => 'sent')
    await t.send('SUGGEST', 'auto', {
      promptSuggestion: { signal: new AbortController().signal, publish },
    })
    expect(t.result()).toBe('已检查。')
    const streamed = t.events
      .filter((e) => e.type === 'stream' && e.data?.event?.type === 'text-delta')
      .map((e) => e.data.event.text)
      .join('')
    expect(streamed).toBe('已检查。')
    expect(JSON.stringify(t.events)).not.toContain('CCLINK_NEXT')
    expect(publish).toHaveBeenCalledExactlyOnceWith('补充 agy 建议测试')

    publish.mockClear()
    t.events.length = 0
    await t.send('SUGGEST', 'auto')
    expect(t.result()).toBe('已关闭。')
    expect(JSON.stringify(t.events)).not.toContain('CCLINK_NEXT')
    expect(publish).not.toHaveBeenCalled()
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

  it('checks separate model and reasoning values including default retries', async () => {
    const payload = (model: string, level?: string) => ({
      models: { currentModelId: 'stale' },
      configOptions: [
        { id: 'model', type: 'select', currentValue: model },
        ...(level ? [{ id: 'thought_level', type: 'select', currentValue: level }] : []),
      ],
    })
    const config = new AgySessionConfig()
    const base = 'gemini-4-carbon'
    const medium = payload(base, 'medium'),
      high = payload(base, 'high'),
      initial = payload('gemini-4-neon', 'high')
    const request = vi
      .fn()
      .mockResolvedValueOnce(medium)
      .mockResolvedValueOnce(high)
      .mockResolvedValueOnce(high)
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(payload('gemini-pro-orchestrator'))
    const apply = (opened: unknown, model?: string) =>
      config.apply({ request } as never, 'id', opened, opened === initial, model)
    expect(await apply(initial, base + '-medium')).toBe(base + '-medium')
    expect(await apply(medium, base + '-high')).toBe(base + '-high')
    expect(await apply(high, base)).toBe(base + '-high')
    await expect(apply(high)).rejects.toThrow('未接受')
    expect(await apply(high)).toBe('gemini-4-neon-high')
    expect(await apply(initial, 'gemini-pro-orchestrator')).toBe('gemini-pro-orchestrator')
    expect(request.mock.calls.map(([, o]) => o.value)).toEqual([
      base + '-medium',
      base + '-high',
      base,
      'gemini-4-neon-high',
      'gemini-4-neon-high',
      'gemini-pro-orchestrator',
    ])
    request.mockResolvedValueOnce(high)
    await expect(apply(initial, base + '-medium')).rejects.toThrow('未接受')
    expect(resolveAgySessionModel({ models: { currentModelId: 'model' } }).effectiveModel).toBe(
      'model',
    )
    expect(
      resolveAgySessionModel({
        models: { currentModelId: 'model' },
        configOptions: [{ id: 'model', currentValue: 42 }],
      }).effectiveModel,
    ).toBe('')
    request.mockResolvedValueOnce(high)
    await expect(
      apply({ configOptions: [{ id: 'mode', type: 'select', currentValue: 'auto' }] }),
    ).rejects.toThrow('权限模式')
  })
  it('restores the original default after a failed change across resumed processes', async () => {
    const t = await setup()
    const modelId = 'gemini-4-carbon-medium'
    await t.send('USAGE', 'full', { modelId })
    expect((await t.backend.getContextUsage())?.model).toBe(modelId)
    await t.send('STATE', 'full', { modelId: 'gemini-4-carbon' })
    expect(t.result()).toContain('gemini-4-carbon-high')
    await t.send('STATE', 'full', { modelId })
    expect(t.result()).toContain(modelId)
    const flag = join(t.project, 'reject-default')
    await writeFile(flag, '1')
    await expect(t.send('STATE', 'full')).rejects.toThrow('切换 agy 模型失败')
    await rm(flag)
    await t.send('STATE', 'full')
    expect(t.result()).toContain('resume mode=default model=gemini-4-neon')
  }, 20000)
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

  it.each(['single', 'batch'] as const)(
    'R2 rejects changed physical targets after %s approval',
    async (mode) => {
      const linkName = 'current'
      const t = await setup({
        approve: true,
        beforeDecision: async () => {
          await unlink(link)
          await symlink(other, link)
        },
      })
      const link = join(t.project, linkName),
        other = join(t.project, 'other')
      await mkdir(other)
      await symlink(t.project, link)
      const path = join(link, 'write')
      const stable = join(t.project, 'stable')
      await t.send(
        call({
          name: mode === 'single' ? 'write_file' : 'batch',
          kind: 'edit',
          rawInput: { testWrite: true, Path: path, Content: 'x' },
          locations: mode === 'single' ? [{ path }] : [{ path: stable }, { path }],
        }),
        'strict',
      )
      expect(t.asked).toHaveLength(1)
      await expect(access(join(other, 'write'))).rejects.toThrow()
      await expect(access(stable)).rejects.toThrow()
      expect(t.result()).not.toContain('allowed')
    },
  )
  it.each(['DECLINE', 'EXHAUST'])('R2 consumes the final correction %s', async (mode) => {
    const t = await setup()
    await t.send(mode, 'auto', { machineAccess: { automaticProject: true, protectedRoots: [] } })
    expect(t.asked).toHaveLength(mode === 'DECLINE' ? 1 : 0)
    const notices = t.events.filter((e) => e.data?.event?.type === 'notice')
    expect(notices).toHaveLength(1)
    expect(notices[0].data.event.text).toContain(mode === 'DECLINE' ? '已拒绝' : '拆分')
    expect(
      t.events.filter((e) => e.data?.event?.type === 'tool' && e.data.event.action === 'start'),
    ).toHaveLength(4)
  })
  it.each(['AUTH', 'CANCEL_ERROR', 'OTHER_ERROR'])(
    'R2 never returns a raw prompt diagnostic %s',
    async (mode) => {
      const t = await setup()
      const error = await t.send(mode, 'full').catch((error: Error) => error)
      expect(error).toBeInstanceOf(Error)
      expect(String(error)).not.toContain('MOCK_PARAMETER')
      expect(String(error)).toMatch(
        mode === 'AUTH' ? /登录/ : mode === 'CANCEL_ERROR' ? /取消/ : /network/,
      )
    },
  )
  it('R1 checks batch writes in automatic projects before allowing execution', async () => {
    const t = await setup()
    const outside = join(t.root, 'outside')
    const opts = { machineAccess: { protectedRoots: [], automaticProject: true as const } }
    const batch = {
      kind: 'edit',
      name: 'batch',
      rawInput: { testWrite: true },
      locations: [{ path: join(t.project, 'inside') }, { path: outside }],
    }
    await t.send(call(write(outside)), 'auto', opts)
    expect(t.asked).toHaveLength(1)
    expect(t.result()).not.toContain('allowed')
    await t.send(call(batch), 'auto', opts)
    expect(t.asked).toHaveLength(2)
    expect(t.result()).not.toContain('allowed')
    await t.send(
      call({ ...batch, locations: batch.locations.slice(0, 1), rawInput: { Path: outside } }),
      'auto',
      opts,
    )
    expect(t.asked).toHaveLength(3)
    expect(t.result()).not.toContain('allowed')
    await expect(access(outside)).rejects.toThrow()
    await expect(access(join(t.project, 'inside'))).rejects.toThrow()
    await t.send(call(batch), 'full')
    expect(t.result()).toContain('allowed')
    expect(await readFile(outside, 'utf8')).toBe('approved')
    expect(await readFile(join(t.project, 'inside'), 'utf8')).toBe('approved')
    expect(t.asked).toHaveLength(3)
  }, 20000)
  it('R1 returns a correctable card error without inventing a refusal', async () => {
    const t = await setup()
    await t.send(
      call({
        ...write(join(t.root, 'outside')),
        rawInput: { Path: join(t.root, 'outside'), Content: 'x'.repeat(13000) },
      }),
      'auto',
      { machineAccess: { protectedRoots: [], automaticProject: true } },
    )
    expect(t.asked).toHaveLength(0)
    expect(t.result()).toContain('CARD_UNSAFE')
    expect(t.result()).toContain('拆分')
  })
  it('checks every location, raw path and symlink against the turn grant', async () => {
    const t = await setup({ approve: true })
    const link = join(t.project, 'link'),
      outside = join(t.root, 'outside')
    await symlink(t.root, link)
    const multi = (target: string, raw?: string) =>
      call({
        kind: 'edit',
        name: 'batch',
        locations: [{ path: join(t.project, 'a') }, { path: target }],
        rawInput: { Path: raw },
      })
    for (const request of [
      multi(outside),
      multi(join(link, 'outside')),
      multi(join(t.project, 'b'), outside),
    ]) {
      await t.send(request, 'auto')
      expect(t.result()).toContain('只允许访问本项目')
    }
    await t.send(multi(outside), 'strict')
    expect(t.result()).toContain('只允许访问本项目')
    expect(t.asked).toHaveLength(0)
    await t.send(multi(outside), 'full')
    expect(t.result()).toContain('allowed')
    await t.send(multi(outside), 'auto', { machineAccess: { protectedRoots: [] } })
    expect(t.result()).toContain('allowed')
    await t.send(multi(outside), 'auto', { machineAccess: { protectedRoots: [outside] } })
    expect(t.result()).toContain('不能修改 Studio')
  }, 20000)
  it('does not turn cancellation or authentication failure into quota exhaustion', async () => {
    const t = await setup({ exhausted: true })
    await expect(t.send('REMOTE_CANCEL', 'full')).rejects.toThrow('已取消')
    await expect(t.send('AUTH', 'full')).rejects.toThrow('401')
    expect(t.events.some((e) => e.type === 'error')).toBe(false)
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

  it('offers restart only after prompt activity and resumes the cancelled session', async () => {
    const t = await setup()
    const pending = t.send('WAIT', 'full')
    const ready = () => t.events.filter((e) => e.data.subtype === 'supplement_ready')
    await vi.waitFor(() => expect(ready()).toHaveLength(1), 10_000)
    const init = t.events.find((e) => e.data.subtype === 'init')
    expect(init?.data.session_id).toBe('fake-session')
    expect(init?.data.supplementViaRestart).toBeUndefined()
    expect(ready()[0].data.supplementViaRestart).toBe(true)
    expect(t.events.some((e) => e.data.supplementSupported)).toBe(false)
    await t.backend.abort()
    await pending
    expect(t.events.some((e) => e.type === 'complete' || e.type === 'error')).toBe(false)
    await t.send('STATE', 'full')
    expect(t.result()).toContain('resume ')
    expect(ready()).toHaveLength(2)
    expect(t.events.filter((e) => e.type === 'complete')).toHaveLength(1)
  })

  it('removes isolated temporary directories after completion, failure and abort', async () => {
    const t = await setup()
    const file = join(t.project, 'tmpdir')
    await t.send('TEMP', 'full')
    const a = await readFile(file, 'utf8')
    await expect(t.send('TEMP FAIL', 'full')).rejects.toThrow('backend failed')
    const b = await readFile(file, 'utf8')
    const pending = t.send('TEMP WAIT', 'full')
    await vi.waitFor(async () => expect(await readFile(file, 'utf8')).not.toBe(b), 5000)
    const c = await readFile(file, 'utf8')
    await t.backend.abort()
    await pending
    expect(new Set([a, b, c]).size).toBe(3)
    for (const dir of [a, b, c]) await expect(access(dir)).rejects.toThrow()
  }, 15000)
  it.each(['KEEP', 'FAIL'])('R2 leaves independent commands running after %s', async (mode) => {
    const t = await setup()
    const file = join(t.project, 'pid')
    const result = await t.send(mode + ' SPAWN ' + file, 'full').catch((e) => e)
    const pid = Number(await readFile(file, 'utf8'))
    try {
      if (mode === 'FAIL') expect(result).toBeInstanceOf(Error)
      expect(() => process.kill(pid, 0)).not.toThrow()
    } finally {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        /* already gone */
      }
    }
  })
  it('retains an expired session without including the ACP diagnostic', async () => {
    const t = await setup()
    t.backend.setSessionId('expired')
    await expect(t.send('STATE', 'full')).rejects.toThrow(
      /^原 agy 会话不存在或已过期，已保留历史，可切换算力位或新建会话继续$/,
    )
    expect(t.backend.getSessionId()).toBe('expired')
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
    expect(() => process.kill(pid, 0)).toThrow()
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
    expect(await t.backend.getContextUsage()).toEqual(usageEvents[0].data.contextUsage)
    t.backend.resetSession()
    expect(await t.backend.getContextUsage()).toBeNull()
    expect(usageEvents[0].data.contextUsage).toMatchObject({
      totalTokens: 25_000,
      maxTokens: 100_000,
      rawMaxTokens: 100_000,
      percentage: 25,
      model: 'gemini-4-neon',
      categories: [],
      autoCompactThreshold: null,
      isAutoCompactEnabled: null,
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
import { writeFileSync,readFileSync,existsSync } from 'node:fs'
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const sessionId = 'fake-session'
let requested, opened, cwd, mode = 'auto', model = 'gemini-4-neon', server, prompt, text, step = 0
const say = (t, messageId) => send({ method: 'session/update', params: { sessionId, update: {
  sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text: t } } } })
const end = (stopReason) => { send({ id: prompt, result: { stopReason } }); prompt = undefined }
const finish = () => text.includes('FAIL')
  ? send({ id: prompt, error: { code: -32603, message: 'backend failed' } })
  : end('end_turn')
const ask = (toolCall) => {
  requested = toolCall
  const call = { toolCallId: 'c' + ++step, title: 'call', status: 'pending', ...toolCall }
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', ...call } } })
  send({ id: 'ask', method: 'session/request_permission', params: { sessionId, toolCall: call, options: [
    { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' } ] } })
}
const options = () => [
  { id: 'mode', name: 'Mode', type: 'select', currentValue: mode, options: [{ value: mode, name: mode }] },
  { id: 'model', name: 'Model', type: 'select', currentValue: model.replace(/-(medium|high)$/,''), options: [{ value: model, name: model }] },
  ...(/-(medium|high)$/.test(model)?[{id:'thought_level',type:'select',name:'Effort',currentValue:model.split('-').at(-1),options:[{name:'high',value:'high'},{name:'medium',value:'medium'}]}]:[]),
]
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line)
  if (method === 'initialize')
    send({ id, result: { protocolVersion: 1, agentInfo: { name: 'Antigravity ACP Server', version: '1.6.4' },
      agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } }, authMethods: [] } })
  else if (method === 'session/new' || method === 'session/resume') {
    opened = method.slice(8)
    cwd = params.cwd
    if(opened==='resume'&&existsSync(cwd+'/model'))model=readFileSync(cwd+'/model','utf8')
    server = params.mcpServers[0]?.name
    if(params.sessionId==='expired')return send({id,error:{code:-32002,message:'unknown session http://127.0.0.1/mcp?session=secret'}})
    send({ id, result: { ...(opened === 'new' ? { sessionId } : {}), configOptions: options() } })
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'model') {
      if (params.value === 'retired-model-x') {
        send({ id, error: { code: -32602, message: 'unknown model' } })
        return
      }
      if(params.value==='gemini-4-neon'&&existsSync(cwd+'/reject-default'))return send({id,error:{code:-32602,message:'not ready'}})
      model = params.value==='gemini-4-carbon'?'gemini-4-carbon-high':params.value
      writeFileSync(cwd+'/model',model)
    } else mode = params.value
    send({ id, result: { configOptions: options() } })
  } else if (method === 'session/prompt') {
    prompt = id
    const full = params.prompt[0].text
    text = full.split('用户消息：\\n').at(-1)
    if (!server && full.includes('预测用户下一句')) {
      if (opened !== 'new' || !cwd.includes('predictions')) return end('cancelled')
      if (model === 'wait') return writeFileSync(cwd+'/waiting','1')
      say('来自 ' + model)
      return end('end_turn')
    }
    if (text === 'SUGGEST-denied' || text === 'SUGGEST-corrected') {
      return ask({kind:'edit',name:'write_file',rawInput:{
        Path:cwd+'/../outside',Content:text==='SUGGEST-denied'?'x':'x'.repeat(13000), hint:true}})
    }
    if (full.startsWith('[Studio 权限提示') && requested?.rawInput?.hint) {
      say('已纠正\\n[[CCLINK_NEXT:查看结果]]')
      return end('end_turn')
    }
    if(text==='DECLINE'||text==='EXHAUST'||(full.startsWith('[Studio 权限提示') && requested?.rawInput?.correction)){
      const correction=requested?.rawInput?.correction||text
      const Path=cwd+'/../outside'
      if(step>3)return say('unexpected fifth attempt')
      return ask({kind:'edit',name:'write_file',rawInput:{correction,Path,Content:correction==='DECLINE'&&step===3?'x':'x'.repeat(13000)}})
    }
    if (full.startsWith('[Studio 权限提示')) { say(full); return end('end_turn') }
    const call = /CALL (.*)/.exec(text)
    const studio = /STUDIO (\\w+)/.exec(text)
    if(text.startsWith('TEMP'))writeFileSync(cwd+'/tmpdir',process.env.TMPDIR)
    if(text==='TEMP') {say('ok');return end('end_turn')}
    if(text==='REMOTE_CANCEL')return end('cancelled')
    if(['AUTH','CANCEL_ERROR','OTHER_ERROR'].includes(text)){
      const reason=text==='AUTH'?'401 login':text==='CANCEL_ERROR'?'cancelled':'network'
      return send({id,error:{code:text==='AUTH'?-32000:-32603,message:reason+' http://127.0.0.1/mcp?session=MOCK_PARAMETER'}})
    }
    if (text === 'WAIT') { say('first'); say('second'); return }
    if (text.includes('WAIT')) return
    const file = /SPAWN (.*)/.exec(text)
    if (file) {
      const child = spawn('/bin/sleep', ['60'], { detached: true, stdio: 'ignore' })
      writeFileSync(file[1], String(child.pid))
      if(text.startsWith('FAIL')){say('partial');finish()}
      if(text.startsWith('KEEP')){say('ok');end('end_turn')}
      return
    }
    if (call) ask(JSON.parse(call[1]))
    else if (studio) ask({ rawInput: { ServerName: server, ToolName: studio[1], Arguments: {} } })
    else if (text === 'PROMPT') { say(opened + ' ' + full); end('end_turn') }
    else if (text === 'SPLIT') { writeFileSync('probe',opened); say(process.cwd()+' '+cwd); end('end_turn') }
    else if (text === 'CWD') { say(cwd); end('end_turn') }
    else if (text === 'BOUNDARIES') {
      say('甲\\n[', 'a')
      say('乙\\n[', 'b')
      send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'tool_call', toolCallId:'tool', title:'tool', status:'pending' } } })
      say('丙\\n[[CCLINK_NEXT:旧建议]]', 'c')
      say('[[CCLINK_', 'd')
      say('NEXT:最终建议]]')
      end('end_turn')
    }
    else if (text === 'SUGGEST') {
      say(full.includes('[[CCLINK_NEXT:') ? '已检查。\\n[[CCLINK_' : '已关闭。\\n[[CCLINK_')
      say('NEXT:补充 agy 建议测试]]\\n')
      end('end_turn')
    }
    else if (text === 'USAGE') {
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 10, size: 0 } } })
      send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 25000, size: 100000 } } })
      say('done')
      end('end_turn')
    }
    else if (text.includes('STATE')) { say(opened + ' mode=' + mode + ' model=' + model); end('end_turn') }
    else finish()
  } else if (id === 'ask') {
    if (result.outcome.optionId === 'allow') {
      if(requested.rawInput?.testWrite) for(const location of requested.locations)writeFileSync(location.path,'approved')
      say('allowed'); finish()
    } else {
      if(requested?.rawInput?.hint) say(text==='SUGGEST-denied'?'未执行\\n[':'未执行\\n[[CCLINK_NEXT:过期建议]]')
      end('end_turn')
    }
  } else if (method === 'session/cancel' && prompt !== undefined) end('cancelled')
})
`
