// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { remoteAgentComposerKey } from '@shared/cclink-runtime'
import { useCodexHostSessionStore as host } from '../codexhost-workspace/codexhost-session-store'
import { useCclinkStore as link } from '../../stores/cclink-store'
import { observe, selectRemote, dispatchRemote } from './remote-session-command'
const ref = remoteWorkspaceRef(
  { endpointId: 'pc', workspaceId: 'project', path: '/project' },
  'codexhost',
)
const session = {
  id: 's',
  machineId: 'pc',
  workspacePath: ref.path,
  title: 'demo',
  createdAt: 0,
  updatedAt: 1,
  harness: 'codex' as const,
}
const target = {
  capability: { capabilityId: 'demo', mode: 'work' as const },
  name: 'Demo',
  id: null,
}
const prior = host.getState(),
  previous = link.getState()
afterEach(() => {
  host.setState(prior, true)
  link.setState(previous, true)
  vi.unstubAllGlobals()
})
it.each([
  ['waiting-approval', '审批中'],
  ['waiting-question', '等待回答'],
  ['failed', '失败'],
  ['stopping', '正在停止'],
  ['interrupted', '已停止'],
  ['unknown', '投递结果未知'],
  ['running', '执行中'],
  ['completed', '核验'],
] as const)('observes only the attached turn (%s)', (state, label) => {
  host.setState({
    links: { pc: 'online' },
    views: {
      s: { session, link: 'online', interactions: [], turns: [{ id: 'turn', state, items: [] }] },
    },
  })
  const result = observe(ref, { session: 's', turn: 'turn', marker: 'nonce' }, true)
  expect(result.message).toContain(label)
  expect(!!result.done).toBe(state === 'completed')
  host.setState({ links: { pc: 'offline' } })
  expect(observe(ref, { session: 's', turn: 'turn', marker: 'nonce' }, true).message).toContain(
    '中断',
  )
})
it('never switches the Host gate even under full access', async () => {
  const setChatEnabled = vi.fn()
  vi.stubGlobal('cclinkStudio', { codexHostWorkspace: { setChatEnabled } })
  host.setState({
    workspaces: {
      [workspaceRefKey(ref)!]: {
        selectedSessionId: null,
        data: { machineName: 'pc', sessions: [], link: 'online', chatEnabled: false },
      },
    },
  })
  await expect(dispatchRemote(ref, target, 'text', vi.fn(), vi.fn(), vi.fn())).rejects.toThrow(
    '开启远程对话',
  )
  expect(setChatEnabled).not.toHaveBeenCalled()
})
it('selects and resumes an empty CCLink session and distinguishes denied, approval and unknown delivery', async () => {
  const cc = { ...ref, transport: 'cclink' as const }
  const key = remoteAgentComposerKey(cc, 's')
  const empty = {
    ...session,
    name: 'demo',
    workspaceId: 'project',
    serverId: 'pc',
    status: 'idle' as const,
    messageCount: 0,
    contextUsage: 0,
  }
  const createSession = vi.fn(async () => empty)
  link.setState({ createSession, sessions: [empty], realtime: { state: 'online' } })
  expect(await selectRemote(cc, target, () => true)).toBe('s')
  expect(createSession).toHaveBeenCalledWith(cc, 'Demo', {
    select: false,
    capability: target.capability,
  })
  expect(await selectRemote(cc, { ...target, id: 's' }, () => true)).toBe('s')
  expect(createSession).toHaveBeenCalledTimes(1)
  const message = { id: 'id', type: 'user' as const, content: 'nonce', timestamp: 1 }
  const result = () => observe(cc, { session: 's', marker: 'nonce' }, true)
  link.setState({
    messages: { [key]: [message] },
    pendingPermissions: [
      { sessionId: 's', serverId: 'pc', operation: 'write', path: 'file', requestId: 'r' },
    ],
  })
  expect(result().message).toContain('审批中')
  link.setState({
    pendingPermissions: [],
    messages: { [key]: [message, { type: 'agentTool', tool: { state: 'denied' } } as never] },
  })
  expect(result()).toMatchObject({ failed: true, message: '审批已拒绝' })
  link.setState({
    messages: { [key]: [message] },
    remoteMessageQueues: { [key]: { lastTerminal: 'untracked' } as never },
  })
  expect(result().unknown).toBe(true)
})
