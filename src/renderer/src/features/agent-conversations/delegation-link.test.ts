import { afterEach, expect, it, vi } from 'vitest'
import { visitDelegation } from './delegation-link'

const ui = vi.hoisted(() => ({
  opened: [] as import('@shared/workspace-ref').RemoteWorkspaceRef[],
  activities: {} as Record<string, { removed: boolean }>,
  local: vi.fn(),
  open: vi.fn(async (ref) => ref),
  remote: vi.fn(),
  current: vi.fn(() => true),
}))
vi.mock('../../stores/open-projects-store', () => ({
  useOpenProjectsStore: {
    getState: () => ({ openRemoteWorkspaceRefs: ui.opened, recentWorkspaceRefs: [] }),
  },
}))
vi.mock('../codexhost-workspace/codexhost-session-store', () => ({
  useCodexHostSessionStore: {
    getState: () => ({ workspaces: {}, views: {}, activities: ui.activities }),
  },
}))
vi.mock('./visit-conversation', () => ({ visitConversation: ui.local }))
vi.mock('../workspace-open/workspace-open-controller', () => ({ openWorkspaceRef: ui.open }))
vi.mock('../workspace-open/remote-home', () => ({ openHomeSession: ui.remote }))
vi.mock('../../stores/workspace-store', () => ({
  captureActiveWorkspaceTarget: () => ({}),
  isWorkspaceTargetCurrent: ui.current,
}))
afterEach(() => {
  ui.opened = []
  ui.activities = {}
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('uses the existing local navigation and rejects special session links', async () => {
  await visitDelegation('agent-1-child', '/A')
  expect(ui.local).toHaveBeenCalledWith('agent-1-child', { workspaceKey: '/A' })
  await expect(visitDelegation('bot-worker-1', '/A')).rejects.toThrow('链接无效')
  expect(ui.local).toHaveBeenCalledOnce()
})
it('resolves the scoped remote id on click and stops if the workspace changed', async () => {
  const id = 'ch1:' + 'x'.repeat(43)
  const session = { id, workspacePath: '/remote', machineId: 'host' }
  const readSession = vi.fn(async () => ({ success: true, value: { session } }))
  vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
  ui.current.mockReturnValueOnce(false)
  await expect(visitDelegation(id, '/A')).rejects.toThrow('工作空间已切换')
  expect(ui.open).not.toHaveBeenCalled()
  await visitDelegation(id, '/A')
  expect(ui.remote).toHaveBeenCalledWith(
    expect.objectContaining({ path: '/remote', endpointId: 'host' }),
    id,
  )
})

const ref = {
  kind: 'remote',
  transport: 'codexhost',
  endpointId: 'host',
  workspaceId: 'opaque',
  path: '/remote',
} as const
const id = 'ch1:' + 'x'.repeat(43)
const session = { id, machineId: 'host', workspacePath: '/remote' }
it('opens the original ref offline and reuses it after resolving a keyless child', async () => {
  ui.opened = [{ ...ref, endpointId: 'another' }, ref]
  const readSession = vi.fn(async () => ({ success: true, value: { session } }))
  vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
  await visitDelegation(id, 'codexhost://host/opaque')
  expect(readSession).not.toHaveBeenCalled()
  expect(ui.remote).toHaveBeenCalledWith(ref, id)
  await visitDelegation(id, null)
  expect(readSession).toHaveBeenCalledOnce()
  expect(ui.open.mock.calls[1][0]).toBe(ref)
  ui.activities[id] = { removed: true }
  await expect(visitDelegation(id, 'codexhost://host/opaque')).rejects.toThrow('删除')
})
it('requires an exact machine and path after close, and rejects archived or deleted threads', async () => {
  const readSession = vi.fn().mockResolvedValue({ success: true, value: { session } })
  vi.stubGlobal('window', { cclinkStudio: { codexHostWorkspace: { readSession } } })
  const key = 'codexhost://host/%2Fremote'
  for (const wrong of ['codexhost://other/%2Fremote', 'codexhost://host/%2Fwrong'])
    await expect(visitDelegation(id, wrong)).rejects.toThrow('原项目已关闭或移除')
  readSession.mockResolvedValueOnce({ success: false })
  await expect(visitDelegation(id, key)).rejects.toThrow('原项目已关闭或移除')
  readSession.mockResolvedValueOnce({
    success: true,
    value: { session: { ...session, archivedAt: 1 } },
  })
  await expect(visitDelegation(id, key)).rejects.toThrow('归档')
  readSession.mockResolvedValueOnce({ success: true, value: { session, removed: true } })
  await expect(visitDelegation(id, key)).rejects.toThrow('删除')
  expect(ui.open).not.toHaveBeenCalled()
  await visitDelegation(id, key)
  expect(ui.remote).toHaveBeenCalledWith({ ...ref, workspaceId: '/remote' }, id)
})
