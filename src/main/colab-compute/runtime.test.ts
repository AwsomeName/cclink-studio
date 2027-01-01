import { it, vi, expect } from 'vitest'
import { colabIpc } from '../../shared/ipc/colab-compute'
import { registerColabIpc } from './runtime'
import { ColabComputeService } from './service'
import { TrustedIpcRegistrationScope } from '../ipc/trusted-renderer-guard'
const handlers = vi.hoisted(
  () => new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
)
vi.mock('electron', () => ({
  ipcMain: {
    handle: (key: string, callback: never) => handlers.set(key, callback),
    removeHandler: (key: string) => handlers.delete(key),
  },
}))
it('rejects extra fields, CLI arguments, invalid policy and untrusted senders before dispatch', async () => {
  const service = new ColabComputeService('', vi.fn())
  const request = vi.spyOn(service, 'request')
  const scope = new TrustedIpcRegistrationScope()
  const guard = { ipcRegistrations: scope, assert: vi.fn(), isTrusted: () => true }
  registerColabIpc(service, guard)
  const handle = handlers.get(colabIpc.request.channel)!
  guard.assert.mockImplementationOnce(() => {
    throw Error('untrusted')
  })
  expect(() => handle({}, { action: 'stop_all' })).toThrow('untrusted')
  for (const args of [
    [{ action: 'create', name: '--help', gpu: 'T4' }],
    [{ action: 'policy', policy: { minutes: 6, enabled: true } }],
    [{ action: 'stop', endpoint: 'a', command: 'evil' }],
    [{ action: 'exec' }],
    [{ action: 'snapshot' }, {}],
  ]) {
    expect(() => handle({}, ...args)).toThrow()
  }
  expect(request).not.toHaveBeenCalled()
  expect(await handle({}, { action: 'snapshot' })).toMatchObject({ ok: true })
  scope.dispose()
  expect(handlers.size).toBe(0)
})
