import { afterEach, expect, it, vi } from 'vitest'
import { visitDelegation } from './delegation-link'

const ui = vi.hoisted(() => ({
  local: vi.fn(),
  open: vi.fn(async (ref) => ref),
  remote: vi.fn(),
  current: vi.fn(() => true),
}))
vi.mock('./visit-conversation', () => ({ visitConversation: ui.local }))
vi.mock('../workspace-open/workspace-open-controller', () => ({ openWorkspaceRef: ui.open }))
vi.mock('../workspace-open/remote-home', () => ({ openHomeSession: ui.remote }))
vi.mock('../../stores/workspace-store', () => ({
  captureActiveWorkspaceTarget: () => ({}),
  isWorkspaceTargetCurrent: ui.current,
}))
afterEach(() => {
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
