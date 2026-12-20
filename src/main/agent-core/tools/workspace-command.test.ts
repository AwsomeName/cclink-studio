import { expect, it, vi, afterEach } from 'vitest'
import { mkdtempSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import { AiReviews } from './ai-review'
import { workspaceCommandModule, commandReport, commandCard } from './workspace-command'
import {
  CodexWorkspaceCommands,
  workspaceCommandProfile,
} from '../backends/codex-workspace-command'
import type { CodexAppServer } from '../backends/codex-app-server'
import { parseAgentConfirmationRequest } from '../../../shared/ipc/agent'

const command = 'pwd; cat sszz.json; git status --short --branch | head -60; ls -a | head -80'
let dir: string
afterEach(() => {
  vi.useRealTimers()
  if (dir) rmSync(dir, { recursive: true, force: true })
})
function fixture() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'studio-workspace-command-')))
  const model = vi.fn(async () => JSON.stringify({ decision: 'deny', reason: '覆盖未确认' }))
  const reviews = new AiReviews(join(dir, 'history'), model, () => {})
  const requestCommandDecision = vi.fn<
    NonNullable<
      import('./agent-tool-authorization-broker').ToolPermissionController['requestCommandDecision']
    >
  >(async () => 'approved')
  const broker = new AgentToolAuthorizationBroker({
    needsConfirmation: () => false,
    getMode: () => 'auto',
    reviews,
    requestCommandDecision,
    requestConfirmation: vi.fn(),
  })
  const run = vi.fn(async () => ({ stdout: 'ok', stderr: '', exitCode: 0, truncated: false }))
  const context = { conversationId: 'agent-1', agentRunId: 'r', workspaceCommands: { run } }
  const exec = async (command: string) => {
    const params = { command }
    const toolName = 'workspace_command'
    const decision = await broker.authorizeInternalTool({
      toolName,
      params,
      annotations: workspaceCommandModule.tools[0].annotations,
      context,
      executionPolicy: await workspaceCommandModule.getExecutionPolicy!(toolName, params, context),
    })
    if (decision.behavior === 'allow')
      await workspaceCommandModule.execute(toolName, params, context)
    return decision
  }
  return { exec, run, model, reviews, requestCommandDecision }
}
it('authorizes the original command and individual reads without a card or AI', async () => {
  const { exec, run, model, requestCommandDecision } = fixture()
  for (const cmd of [command, ...command.split('; ')])
    expect((await exec(cmd)).behavior).toBe('allow')
  expect(run).toHaveBeenCalledTimes(5)
  expect(model).not.toHaveBeenCalled()
  expect(requestCommandDecision).not.toHaveBeenCalled()
})
it('requires a fresh single-use approval after a negative review and records both decisions', async () => {
  const { exec, run, requestCommandDecision, reviews } = fixture()
  const cmd = 'node scripts/check.js --report ./report.txt'
  expect((await exec(cmd)).reason).toContain('USER_ALLOWED_ONCE')
  const card = requestCommandDecision.mock.calls[0][0]
  expect(card.allowAlways).toBe(false)
  expect(
    parseAgentConfirmationRequest({
      id: 'confirmation',
      toolName: card.toolName,
      riskLevel: card.riskLevel,
      summary: card.summary,
      allowAlways: false,
    }),
  ).toBeTruthy()
  expect(JSON.stringify(card.summary)).toContain(cmd)
  expect(JSON.stringify(reviews.list())).not.toContain(cmd)
  requestCommandDecision.mockResolvedValueOnce('denied')
  expect((await exec(cmd)).reason).toContain('USER_DECLINED')
  expect(run).toHaveBeenCalledTimes(1)
})
it.each([
  ['timeout', 'USER_TIMEOUT'],
  ['cancelled', 'RUN_CANCELLED'],
  ['mode-changed', 'MODE_CHANGED'],
  ['window-closed', 'WINDOW_CLOSED'],
] as const)('does not misattribute %s to a user', async (status, code) => {
  const { exec, run, requestCommandDecision, model } = fixture()
  model.mockRejectedValueOnce(Error('unavailable'))
  requestCommandDecision.mockResolvedValueOnce(status)
  const decision = await exec('rm file')
  expect(decision.reason).toContain(code)
  expect(decision.reason).not.toContain('USER_DECLINED')
  expect(run).not.toHaveBeenCalled()
})
it('never overrides audit failure or accepts injected sandbox options', async () => {
  const { exec, requestCommandDecision } = fixture()
  rmSync(dir, { recursive: true })
  expect((await exec('rm file')).reason).toContain('审核记录写入失败')
  expect(requestCommandDecision).not.toHaveBeenCalled()
  expect(() =>
    workspaceCommandModule.getExecutionPolicy!('workspace_command', {
      command,
      permissionProfile: 'evil',
    }),
  ).toThrow('INVALID_REQUEST')
  expect(workspaceCommandModule.isVisible?.({})).toBe(false)
})
it.each(['审核已取消', '审核记录写入失败', '审核超时'])(
  'does not treat model prose as a host failure: %s',
  async (reason) => {
    const { exec, model, requestCommandDecision, run } = fixture()
    model.mockResolvedValueOnce(JSON.stringify({ decision: 'deny', reason }))
    expect((await exec('printf test > result.txt')).reason).toMatch(
      /AI_NOT_APPROVED.*USER_ALLOWED_ONCE/,
    )
    expect(requestCommandDecision).toHaveBeenCalledOnce()
    expect(run).toHaveBeenCalledOnce()
  },
)
it('blocks real sensitive inputs before review or confirmation', async () => {
  const { exec, model, requestCommandDecision, run } = fixture()
  expect((await exec('echo password=example > file')).reason).toContain('REVIEW_BLOCKED')
  expect(model).not.toHaveBeenCalled()
  expect(requestCommandDecision).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})
it('does not report a successful write if the process exited while awaiting approval', async () => {
  fixture()
  let complete!: (value: { exitCode: number }) => void
  const request = vi.fn(
    () =>
      new Promise<{ exitCode: number }>((resolve) => {
        complete = resolve
      }),
  )
  const runner = new CodexWorkspaceCommands(
    { request: request as CodexAppServer['request'] },
    dir,
    'profile',
    () => true,
  )
  const started = await runner.run({
    command: 'pwd',
    login: true,
    interactive: true,
    tty: false,
    yieldMs: 0,
  })
  if (!('processId' in started)) throw Error('expected a running command')
  complete({ exitCode: 0 })
  await Promise.resolve()
  const read = { processId: started.processId, closeStdin: false, stop: false, yieldMs: 0 }
  await expect(runner.run({ ...read, stdin: 'text' })).rejects.toThrow('PROCESS_UNAVAILABLE')
  expect(await runner.run(read)).toMatchObject({ exitCode: 0 })
  expect(request).toHaveBeenCalledOnce()
})
it('keeps recognizable credentials off manual confirmation cards in every mode', () => {
  for (const command of [
    'echo sk-' + 'a'.repeat(24),
    'cat https://name:secret@example.test/file',
    'echo token=sample',
  ]) {
    expect(commandCard({ command }, '/workspace')).toBeUndefined()
  }
  expect(commandCard({ command }, '/workspace')).toBeTruthy()
})
it('pins command execution to the issued profile and rejects stale and foreign controls', async () => {
  fixture()
  const profile = workspaceCommandProfile(dir, [join(dir, 'protected')])
  expect(profile.filesystem[join(dir, '.git')]).toBe('read')
  expect(profile.filesystem[join(dir, 'protected')]).toBe('read')
  expect(() => workspaceCommandProfile(dir, [dir])).toThrow()
  let live = true
  const request = vi.fn(async () => ({ exitCode: 0 }))
  const runner = new CodexWorkspaceCommands(
    { request: request as CodexAppServer['request'] },
    dir,
    profile.id,
    () => live,
  )
  const start = { command, login: true, tty: false, interactive: false, yieldMs: 5 }
  await runner.run(start)
  expect(request).toHaveBeenCalledWith(
    'command/exec',
    expect.objectContaining({
      permissionProfile: profile.id,
      command: ['/bin/zsh', '-lc', command],
    }),
  )
  await expect(runner.run({ ...start, workdir: '..' })).rejects.toThrow('CWD_OUTSIDE')
  await expect(
    runner.run({ processId: 'foreign', closeStdin: false, stop: false, yieldMs: 10 }),
  ).rejects.toThrow('PROCESS_UNAVAILABLE')
  live = false
  await expect(runner.run(start)).rejects.toThrow('RUN_EXPIRED')
  expect(request).toHaveBeenCalledTimes(1)
})
it('offers human review on a 45s AI timeout, without running before a decision', async () => {
  vi.useFakeTimers()
  const { model, requestCommandDecision, run, exec } = fixture()
  model.mockImplementationOnce(() => new Promise(() => {}))
  let answer!: (result: 'approved') => void
  requestCommandDecision.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  )
  const pending = exec('node scripts/check.js --report ./report.txt')
  await vi.advanceTimersByTimeAsync(0)
  await vi.advanceTimersByTimeAsync(45_000)
  expect(requestCommandDecision).toHaveBeenCalledOnce()
  expect(run).not.toHaveBeenCalled()
  answer('approved')
  expect((await pending).reason).toMatch(/AI_TIMEOUT.*USER_ALLOWED_ONCE/)
  expect(run).toHaveBeenCalledOnce()
})
it('keeps authorization separate from a failed command', () => {
  const result = commandReport(
    {
      exitCode: 1,
      stdout: '',
      stderr: 'cat: missing.json: No such file or directory',
      truncated: false,
    },
    'RULE_ALLOW',
  )
  expect(result.approval).toMatch(/RULE_ALLOW.*EXEC_FAILED.*退出码 1/)
})
