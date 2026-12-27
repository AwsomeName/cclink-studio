import { StudioSessionToolModule } from '../../mcp/modules/session'
import { fixture } from '../../session-delegation/local-test-fixture'
import { expect, it, vi } from 'vitest'
import { McpToolHost } from '../tools/tool-host'
import { ownerCodexCommand } from '../tools/owner-codex-command'
import { OpenCodeBackend } from './opencode-backend'
import { runOwnerShellCommand } from './owner-shell-command'
import { runMacOwnerCommand } from './macos-owner-command'

const prompt = vi.hoisted(() => vi.fn())
const sessionUpdate = vi.hoisted(() => ({ current: null as ((event: unknown) => void) | null }))
vi.mock('./owner-shell-command', () => ({ runOwnerShellCommand: vi.fn() }))
vi.mock('./macos-owner-command', () => ({
  macOwnerCommandPolicy: vi.fn(),
  runMacOwnerCommand: vi.fn(),
}))
vi.mock('./opencode-openai', () => ({
  openResponsesEndpoint: async () => ({ close: vi.fn(), failure: () => undefined }),
}))
vi.mock('./opencode-acp', () => ({
  openCodeSession: async (
    _lease: unknown,
    _signal: unknown,
    endpoint?: { update?: (event: unknown) => void },
  ) => {
    sessionUpdate.current = endpoint?.update ?? null
    return {
      sessionId: 'session',
      close: vi.fn(),
      connection: { agent: { request: prompt } },
    }
  },
}))

it('uses the turn grant for My Space commands, including a resumed chat with a mounted page', async () => {
  const host = new McpToolHost({
    needsConfirmation: () => true,
    requestConfirmation: async () => false,
  })
  host.registerModule(ownerCodexCommand)
  const local = await fixture()
  host.registerModule(new StudioSessionToolModule(local.open, local.service))
  vi.spyOn(host, 'getPort').mockReturnValue(12345)
  const create = vi.spyOn(host, 'createToolSession')
  const backend = new OpenCodeBackend(
    { manager: { acquire: async () => ({ release: vi.fn() }) } } as never,
    host,
  )
  prompt.mockImplementation(async () => {
    const context = create.mock.calls.at(-1)![0]
    if (!context.runOwnerCommand) throw Error('missing command')
    await context.runOwnerCommand('echo test', true)
    return { stopReason: 'end_turn' }
  })
  for (const permissionMode of ['auto', 'full', 'strict'] as const) {
    if (permissionMode === 'strict') host.setModuleEnabled('studio-session', false)
    await backend.sendMessage('test', {
      permissionMode,
      workspacePath: process.cwd(),
      conversationId: 'agent-default',
      runId: permissionMode,
      machineAccess: { protectedRoots: [] },
      interactiveLocalMessage: true,
      ...(permissionMode === 'full' ? { browserAttachment: true } : {}),
    })
    const context = create.mock.calls.at(-1)![0]
    expect(context.backendToolNames).toContain('owner_command')
    const text = prompt.mock.calls.at(-1)![1].prompt[0].text
    expect(text.includes('studio_studio_delegate_start')).toBe(permissionMode !== 'strict')
    expect(runOwnerShellCommand).toHaveBeenCalledTimes(permissionMode === 'auto' ? 0 : 1)
    expect(runMacOwnerCommand).toHaveBeenCalledTimes(permissionMode === 'strict' ? 2 : 1)
  }
})

it('emits context_usage snapshot when OpenCode sends ACP usage_update', async () => {
  const host = new McpToolHost({
    needsConfirmation: () => false,
    requestConfirmation: async () => true,
  })
  host.registerModule(ownerCodexCommand)
  vi.spyOn(host, 'getPort').mockReturnValue(12345)
  const backend = new OpenCodeBackend(
    { manager: { acquire: async () => ({ model: 'gpt-5', release: vi.fn() }) } } as never,
    host,
  )
  const events: Array<{ type: string; data: unknown }> = []
  backend.onEvent((type, data) => events.push({ type, data }))
  prompt.mockImplementationOnce(async () => {
    sessionUpdate.current?.({
      sessionId: 'session',
      update: { sessionUpdate: 'usage_update', used: 12_000, size: 128_000 },
    })
    return { stopReason: 'end_turn' }
  })

  await backend.sendMessage('hello', {
    permissionMode: 'auto',
    workspacePath: process.cwd(),
    conversationId: 'agent-default',
    runId: 'run-usage',
    interactiveLocalMessage: true,
  })

  const usageEvent = events.find(
    (event) =>
      event.type === 'system' && (event.data as { subtype?: string })?.subtype === 'context_usage',
  )
  expect(usageEvent?.data).toMatchObject({
    subtype: 'context_usage',
    session_id: 'session',
    contextUsage: {
      totalTokens: 12_000,
      maxTokens: 128_000,
      percentage: 9.4,
      model: 'gpt-5',
    },
  })
})
