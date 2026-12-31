import { cadIpcContracts } from '../../shared/ipc/workbench-contract'
import { projectAffairIpcContracts } from '../../shared/ipc/project-affair-contract'
import { ProjectAffairHarness } from '../project-affair/project-affair-harness'
import { expect, it, vi } from 'vitest'
import { workTaskIpcContracts } from '../../shared/ipc/work-task-contract'
import { workTaskIpcEvents } from '../../shared/ipc/work-task'
import {
  createTrustedRendererRegistry,
  disposeTrustedIpcRegistrations,
  invokeTrustedLocally,
} from '../ipc/trusted-renderer-guard'
import { ServiceRegistry } from '../runtime/service-registry'
import { PublishingTaskFollower } from './publishing-task-follower'
import { WorkTaskAgentBinding } from './work-task-agent-binding'
import { WorkTaskService } from './work-task-service'
import { registerTaskIpc } from '../runtime/task-ipc'

const channels = vi.hoisted(() => new Map<string, (event: unknown) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown) => unknown) => {
      if (channels.has(channel)) throw Error('duplicate handler ' + channel)
      channels.set(channel, handler)
    },
    removeHandler: (channel: string) => channels.delete(channel),
  },
}))

it('releases subscriptions, handlers and local calls on rollback, two rebuilds and exit', async () => {
  const registry = new ServiceRegistry()
  let guard!: ReturnType<typeof createTrustedRendererRegistry>
  const send = vi.fn()
  const files = {
    readDir: async () => [],
    getCurrentAccessRoot: () => '/project',
    withAccess: (_access: unknown, op: () => unknown) => op(),
  } as never
  const service = new WorkTaskService(files)
  const binding = new WorkTaskAgentBinding({ files, service, storePath: '/unused' })
  let stop: () => Promise<void>
  let fail = true
  registry.register({
    name: 'window',
    start() {
      guard = createTrustedRendererRegistry()
    },
    stop() {
      disposeTrustedIpcRegistrations(guard)
    },
  })
  registry.register({
    name: 'work',
    start() {
      stop = registerTaskIpc({
        guard,
        notifyAffair: vi.fn(),
        affairs: new ProjectAffairHarness(binding.affairFiles, '/unused', vi.fn(), vi.fn()),
        service,
        binding,
        fileService: files,
        git: () => null,
        publishing: new PublishingTaskFollower({ binding, service, getAffair: () => null }),
        getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
      })
      if (fail) throw Error('after registration')
    },
    stop: () => stop(),
  })
  const checkStopped = async () => {
    expect(channels.size).toBe(0)
    expect(binding['listeners'].size).toBe(0)
    await expect(invokeTrustedLocally(workTaskIpcContracts.list)).rejects.toThrow('尚未登记')
  }
  await expect(registry.startAll()).rejects.toThrow('after registration')
  await checkStopped()
  fail = false
  await registry.startAll()
  for (let step = 0; step < 3; step++) {
    if (step) await registry.restartAll()
    expect([...channels.keys()].some((key) => key.includes('longterm'))).toBe(false)
    expect([...channels.keys()].sort()).toEqual(
      [
        ...Object.values(workTaskIpcContracts),
        ...Object.values(projectAffairIpcContracts),
        cadIpcContracts.designStep,
      ]
        .map((contract) => contract.channel)
        .sort(),
    )
    expect(binding['listeners'].size).toBe(1)
    binding.notifyChanged('/project')
    expect(send).toHaveBeenCalledTimes(step + 1)
    expect(send).toHaveBeenLastCalledWith(workTaskIpcEvents.changed, '/project')
    vi.spyOn(guard, 'assert').mockImplementation(() => {})
    const list = channels.get(workTaskIpcContracts.list.channel)!
    await expect(list({ sender: { id: 7 } })).resolves.toEqual({ success: true, data: [] })
    if (step === 2) {
      const path = '/project/old.work.md'
      vi.spyOn(service, 'read').mockResolvedValue({
        document: { properties: { mode: 'publishing' } },
      } as never)
      const transition = vi.spyOn(service, 'transition').mockResolvedValue({} as never)
      const drop = channels.get(workTaskIpcContracts.transition.channel)! as (
        ...args: unknown[]
      ) => unknown
      await expect(
        drop({ sender: { id: 7 } }, { path, to: 'dropped', reason: '旧窗口' }),
      ).resolves.toMatchObject({ success: false, error: expect.stringContaining('仅供查看') })
      expect(transition).not.toHaveBeenCalled()
    }
  }
  await registry.stopAll()
  await registry.stopAll()
  await checkStopped()
  binding.notifyChanged('/project')
  expect(send).toHaveBeenCalledTimes(4)
})
