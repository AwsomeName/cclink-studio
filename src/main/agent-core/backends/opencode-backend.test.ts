import { expect, it, vi } from 'vitest'
import { McpToolHost } from '../tools/tool-host'
import { ownerCodexCommand } from '../tools/owner-codex-command'
import { OpenCodeBackend } from './opencode-backend'
import { runOwnerShellCommand } from './owner-shell-command'
import { runMacOwnerCommand } from './macos-owner-command'

const prompt = vi.hoisted(() => vi.fn())
vi.mock('./owner-shell-command', () => ({ runOwnerShellCommand: vi.fn() }))
vi.mock('./macos-owner-command', () => ({
  macOwnerCommandPolicy: vi.fn(),
  runMacOwnerCommand: vi.fn(),
}))
vi.mock('./opencode-openai', () => ({
  openResponsesEndpoint: async () => ({ close: vi.fn(), failure: () => undefined }),
}))
vi.mock('./opencode-acp', () => ({
  openCodeSession: async () => ({
    sessionId: 'session',
    close: vi.fn(),
    connection: { agent: { request: prompt } },
  }),
}))

it('uses the turn grant for My Space commands, including a resumed chat with a mounted page', async () => {
  const host = new McpToolHost({
    needsConfirmation: () => true,
    requestConfirmation: async () => false,
  })
  host.registerModule(ownerCodexCommand)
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
    expect(runOwnerShellCommand).toHaveBeenCalledTimes(permissionMode === 'auto' ? 0 : 1)
    expect(runMacOwnerCommand).toHaveBeenCalledTimes(permissionMode === 'strict' ? 2 : 1)
  }
})
