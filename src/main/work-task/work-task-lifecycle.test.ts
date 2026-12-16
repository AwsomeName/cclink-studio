import { expect, it, vi } from 'vitest'
import { workTaskIpcContracts } from '../../shared/ipc/work-task-contract'
import { workTaskIpcEvents } from '../../shared/ipc/work-task'
import {
  createTrustedRendererRegistry,
  disposeTrustedIpcRegistrations,
  invokeTrustedLocally,
} from '../ipc/trusted-renderer-guard'
import { ServiceRegistry } from '../runtime/service-registry'
import { LongtermTaskService } from './longterm-task-service'
import { PublishingTaskFollower } from './publishing-task-follower'
import { WorkTaskAgentBinding } from './work-task-agent-binding'
import { WorkTaskService } from './work-task-service'
import { registerWorkTaskIpc } from './work-task-ipc'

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
  const subscriptions = new Set<(root: string) => void>()
  const scheduled = {
    onChanged: (fn: (root: string) => void) => {
      subscriptions.add(fn)
      return () => subscriptions.delete(fn)
    },
  }
  const files = {
    readDir: async () => [],
    getCurrentAccessRoot: () => '/project',
    withAccess: (_access: unknown, op: () => unknown) => op(),
  } as never
  const service = new WorkTaskService(files)
  const binding = new WorkTaskAgentBinding({ files, service, storePath: '/unused' })
  const longterm = new LongtermTaskService(files, () => scheduled as never)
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
      stop = registerWorkTaskIpc({
        guard,
        service,
        binding,
        longterm,
        fileService: files,
        git: () => null,
        publishing: new PublishingTaskFollower({ binding, service, getAffair: () => null }),
        getMainWindow: () => ({ isDestroyed: () => false, webContents: { send } }) as never,
      })
      longterm.start()
      if (fail) throw Error('after registration')
    },
    stop: () => stop(),
  })
  const checkStopped = async () => {
    expect(channels.size).toBe(0)
    expect(subscriptions.size).toBe(0)
    expect(binding['listeners'].size).toBe(0)
    expect(longterm['listeners'].size).toBe(0)
    await expect(invokeTrustedLocally(workTaskIpcContracts.list)).rejects.toThrow('尚未登记')
  }
  await expect(registry.startAll()).rejects.toThrow('after registration')
  await checkStopped()
  fail = false
  await registry.startAll()
  for (let step = 0; step < 3; step++) {
    if (step) await registry.restartAll()
    expect(subscriptions.size).toBe(1)
    expect(binding['listeners'].size).toBe(1)
    expect(longterm['listeners'].size).toBe(1)
    binding.notifyChanged('/project')
    expect(send).toHaveBeenCalledTimes(step + 1)
    expect(send).toHaveBeenLastCalledWith(workTaskIpcEvents.changed, '/project')
    vi.spyOn(guard, 'assert').mockImplementation(() => {})
    const list = channels.get(workTaskIpcContracts.list.channel)!
    await expect(list({ sender: { id: 7 } })).resolves.toEqual({ success: true, data: [] })
  }
  await registry.stopAll()
  await registry.stopAll()
  await checkStopped()
  binding.notifyChanged('/project')
  expect(send).toHaveBeenCalledTimes(3)
})
