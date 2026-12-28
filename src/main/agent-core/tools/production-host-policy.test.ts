import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerHostAgentExposure, type ProductionHosts } from '../../hosts/host-agent-exposure'
import { AgentToolAuthorizationBroker } from './agent-tool-authorization-broker'
import { productionCommandFor } from './production-host-policy'
import type { PermissionMode } from './types'

const production: ProductionHosts = {
  known: true,
  any: true,
  match: (target) => (['prod', '8.8.8.8', '2001:db8::1'].includes(target) ? '线上' : null),
}
let current: ProductionHosts
let unregister: () => void

beforeEach(() => {
  current = production
  unregister = registerHostAgentExposure({
    focusContext: () => '',
    environment: () => ({}),
    production: () => current,
  })
})
afterEach(() => unregister())

const hits = (command: string, tool = 'Bash') => productionCommandFor(tool, { command })?.host

describe('productionCommandFor', () => {
  it.each([
    'ssh prod uptime',
    'ssh root@8.8.8.8',
    'ssh -p 22 -i key prod',
    'ssh -oHostName=8.8.8.8 anything',
    'ssh -J prod inner',
    'ssh ssh://root@prod:22',
    'ssh root@2001:db8::1',
    'SSHPASS="$CCLINK_HOST_X_PASSWORD" sshpass -e ssh -o StrictHostKeyChecking=accept-new root@8.8.8.8 ls',
    'sshpass -p x ssh prod',
    'sudo /usr/bin/ssh prod',
    'env A=1 timeout 5 ssh prod ls',
    'cd /tmp && ssh prod ls | tee out',
    'scp file root@prod:/tmp/',
    'scp prod:/etc/hosts .',
    'rsync -av -e "ssh -p 22" ./ prod:/srv/',
    'rsync -av ./ rsync://prod/srv',
    'sftp prod',
    'bash -c "ssh prod ls"',
    'sh -c \'eval "ssh prod ls"\'',
    'echo $(ssh prod cat /etc/passwd)',
    'echo ls | ssh prod',
    'echo "ssh prod ls" | sh',
    'ssh jump "ssh prod uptime"',
    's"s"h prod',
    'ssh \\\n prod',
    'for i in 1 2; do ssh prod ls; done',
  ])('confirms %s', (command) => expect(hits(command)).toBe('线上'))

  it.each(['ssh $HOST ls', 'ssh $(cat host) ls', 'scp x "$TARGET"', 'ssh -F other.conf lab'])(
    'confirms a target that is only known at runtime: %s',
    (command) => expect(hits(command)).toBe('无法确定'),
  )

  it.each([
    'ssh lab uptime',
    'scp prod.txt lab:/tmp/',
    'rsync -av ./prod ./backup',
    'cat ~/.ssh/config',
    'grep ssh prod.log',
    'echo ssh prod',
    'git commit -m "ssh prod notes"',
    'ls prod',
    'ssh-keygen -t ed25519',
  ])('leaves %s alone', (command) => expect(hits(command)).toBeUndefined())

  it('covers every command tool and ignores other tools', () => {
    for (const tool of ['Bash', 'workspace_command', 'owner_command', 'Monitor'])
      expect(hits('ssh prod', tool)).toBe('线上')
    expect(hits('ssh prod', 'WebSearch')).toBeUndefined()
  })

  it('confirms any remote command while the catalog is unreadable', () => {
    current = { known: false, any: true, match: () => null }
    expect(hits('ssh lab')).toBe('无法核对')
    expect(hits('ls')).toBeUndefined()
    current = { known: true, any: false, match: () => null }
    expect(hits('ssh prod')).toBeUndefined()
  })
})

describe('production confirmation in the shared broker', () => {
  const context = {
    conversationId: 'conversation-a',
    agentRunId: 'run-a',
    trustedWorkspace: { kind: 'local' as const, rootPath: '/w', workspaceKey: '/w' },
  }
  const remote = (command: string) => ({
    conversationId: 'codexhost-test',
    runId: 't',
    messages: ['看看状态'],
    signal: new AbortController().signal,
    operation: { toolName: 'Bash' as const, workspacePath: '/w', params: { command, cwd: '/w' } },
  })
  function setup(mode: PermissionMode, decision: 'approved' | 'denied' | 'expired' = 'approved') {
    let active = mode
    const requestConfirmation = vi.fn(async () => true)
    const requestCommandDecision = vi.fn(async () => decision)
    const review = vi.fn(async () => ({ decision: 'allow', reason: '' }))
    const broker = new AgentToolAuthorizationBroker({
      getMode: () => active,
      needsConfirmation: () => active === 'strict',
      requestConfirmation,
      requestCommandDecision,
      reviews: { review } as never,
    } as never)
    const run = (command: string, extra: object = {}) =>
      broker.authorizeSdkTool({
        toolName: 'Bash',
        params: { command },
        context: { ...context, agentBackend: 'codex', ...extra } as never,
      })
    return {
      broker,
      run,
      requestConfirmation,
      requestCommandDecision,
      review,
      switchTo: (next: PermissionMode) => (active = next),
    }
  }

  it.each<PermissionMode>(['auto', 'strict'])(
    'asks once per call in %s mode and runs after approval',
    async (mode) => {
      const s = setup(mode)
      for (let call = 1; call <= 2; call++) {
        expect((await s.run('ssh prod uptime')).behavior).toBe('allow')
        expect(s.requestCommandDecision).toHaveBeenCalledTimes(call)
      }
      expect(s.requestCommandDecision).toHaveBeenLastCalledWith(
        expect.objectContaining({ allowAlways: false, reason: expect.stringContaining('线上') }),
        undefined,
      )
      expect(s.requestConfirmation).not.toHaveBeenCalled()
      expect(s.review).not.toHaveBeenCalled()
    },
  )

  it.each(['codex', 'opencode', 'claude-code', 'agy'])(
    'treats %s the same in full access: production stays protected without a card, other hosts run',
    async (agentBackend) => {
      const s = setup('full', 'denied')
      expect((await s.run('ssh lab uptime', { agentBackend })).behavior).toBe('allow')
      expect((await s.run('rm -rf build', { agentBackend })).behavior).toBe('allow')
      expect(s.requestCommandDecision).not.toHaveBeenCalled()
      expect(await s.run('ssh prod uptime', { agentBackend })).toMatchObject({
        behavior: 'deny',
        reason: expect.stringContaining('本人确认'),
      })
      expect(s.requestCommandDecision).not.toHaveBeenCalled()
      expect(s.requestConfirmation).not.toHaveBeenCalled()
    },
  )

  it('offers the sshpass wrapper from the inventory for confirmation as is', async () => {
    const s = setup('auto')
    const command = 'SSHPASS="$CCLINK_HOST_X_PASSWORD" sshpass -e ssh root@8.8.8.8 uptime'
    expect((await s.run(command)).behavior).toBe('allow')
    expect(s.requestCommandDecision).toHaveBeenCalledWith(
      expect.objectContaining({
        summary: expect.arrayContaining([expect.objectContaining({ value: command })]),
      }),
      undefined,
    )
  })

  it.each(['denied', 'expired'] as const)('does not run when the answer is %s', async (answer) => {
    expect((await setup('strict', answer).run('ssh prod')).behavior).toBe('deny')
  })

  it('needs a new decision after the mode changes while the card is open', async () => {
    const s = setup('auto')
    s.requestCommandDecision.mockImplementationOnce(async () => {
      s.switchTo('strict')
      return 'approved'
    })
    expect(await s.run('ssh prod')).toMatchObject({
      behavior: 'deny',
      reason: expect.stringContaining('MODE_CHANGED'),
    })
    expect((await s.run('ssh prod')).behavior).toBe('allow')
    expect(s.requestCommandDecision).toHaveBeenCalledTimes(2)
  })

  it('denies after cancellation, inside AI review and for a pasted password', async () => {
    const s = setup('full')
    const abort = new AbortController()
    abort.abort()
    expect((await s.run('ssh prod', { abortSignal: abort.signal })).behavior).toBe('deny')
    s.requestCommandDecision.mockClear()
    expect((await s.run("ssh prod 'export PASSWORD=hunter2secret'")).behavior).toBe('deny')
    expect((await s.run('ssh prod', { conversationId: 'internal-ai-review-1' })).behavior).toBe(
      'deny',
    )
    expect(s.requestCommandDecision).not.toHaveBeenCalled()
  })

  it('keeps existing limits after approval: unclassified tools and other workspaces stay denied', async () => {
    const s = setup('strict')
    expect(
      (
        await s.broker.authorizeSdkTool({
          toolName: 'mcp__external__Bash',
          params: { command: 'ssh prod' },
          context,
        })
      ).behavior,
    ).toBe('deny')
    expect(s.requestCommandDecision).not.toHaveBeenCalled()
  })

  it.each<PermissionMode>(['full', 'auto', 'strict'])(
    'applies to remote Agents in %s mode',
    async (mode) => {
      const s = setup(mode)
      expect(await s.broker.authorizeRemoteTurn(remote('ssh prod ls'))).toMatchObject({
        behavior: mode === 'full' ? 'deny' : 'confirm',
        reason: expect.stringContaining('线上'),
      })
      if (mode === 'full')
        expect((await s.broker.authorizeRemoteTurn(remote('ssh lab ls'))).behavior).toBe('allow')
    },
  )
})
