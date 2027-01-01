import { expect, it, vi } from 'vitest'
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './fixture.test-support'
import { createCloudStorageRuntime } from './runtime'
import { RuntimeCapabilityRegistry } from '../runtime/capability-registry'
import { cloudStorageIpc } from '../../shared/ipc/cloud-storage'
const ep = vi.hoisted(() => ({
  root: '',
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}))
vi.mock('electron', () => ({
  app: { getPath: () => ep.root },
  ipcMain: {
    handle: (key: string, fn: () => void) => ep.handlers.set(key, fn),
    removeHandler: (key: string) => ep.handlers.delete(key),
  },
  shell: {},
}))
it('rejects auxiliary senders, stops twice, restarts with current window and retains a corrupt store', async () => {
  const f = await fixture(false)
  await f.service.stop()
  ep.root = f.root
  const send = vi.fn()
  const runtime = {
    capabilities: new RuntimeCapabilityRegistry(),
    credentialService: f.credentials,
    trustedRendererGuard: {
      isTrusted: () => true,
      assertRole: (event: string, roles: string[]) => {
        if (!roles.includes(event)) throw Error('untrusted')
      },
    },
    mainWindow: { webContents: { send, isDestroyed: () => false }, isDestroyed: () => false },
  }
  const service = createCloudStorageRuntime(runtime as never)
  try {
    for (let i = 0; i < 2; i++) {
      await service.start!()
      expect(ep.handlers.size).toBe(Object.keys(cloudStorageIpc).length)
      const query = ep.handlers.get(cloudStorageIpc.query.channel)!
      expect(() => query('auxiliary', { action: 'status' })).toThrow('untrusted')
      expect(await query('main', { action: 'status' })).toMatchObject({
        ok: true,
        status: { state: 'unavailable' },
      })
      expect(send).toHaveBeenCalledWith('cloud-storage:changed')
      await service.stop!()
      await service.stop!()
      expect(ep.handlers.size).toBe(0)
    }
    const file = join(f.directory, 'storage.sqlite')
    writeFileSync(file, 'damaged')
    await service.start!()
    expect(runtime.capabilities.get('cloud-storage').state).toBe('failed')
    expect(ep.handlers.size).toBe(0)
    expect(readFileSync(file, 'utf8')).toBe('damaged')
  } finally {
    await service.stop!()
    await f.close()
  }
})
