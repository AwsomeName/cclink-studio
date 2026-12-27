import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp' },
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      handlers.set(channel, handler),
    removeHandler: (channel: string) => handlers.delete(channel),
  },
}))

import { registerHostsIpc } from '../hosts/hosts-runtime'

const id = '11111111-1111-4111-8111-111111111111'
const host = {
  name: 'gpu',
  address: '192.168.1.8',
  port: 22,
  auth: 'password',
  lan: true,
  production: false,
  note: '',
  links: {},
}
const service = {
  list: vi.fn(() => ({ hosts: [], sshpass: { available: true } })),
  create: vi.fn(async (value: unknown) => value),
  update: vi.fn(async (value: unknown) => value),
  remove: vi.fn(async () => {}),
  setFlag: vi.fn(async () => ({})),
  setCodexHostFlag: vi.fn(async () => ({ blockAi: true, production: false })),
  probe: vi.fn(async () => ({})),
  setupPasswordless: vi.fn(async () => ({})),
  scanSshConfig: vi.fn(async () => ({})),
  importSshConfig: vi.fn(async () => []),
  setFocus: vi.fn(),
}
let trusted = true
const call = async (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args)

describe('hosts IPC', () => {
  beforeEach(() => {
    handlers.clear()
    vi.clearAllMocks()
    trusted = true
    registerHostsIpc(
      service as never,
      {
        assert: () => {
          if (!trusted) throw new Error('untrusted renderer')
        },
        isTrusted: () => trusted,
      } as never,
    )
  })

  it('rejects every channel from an untrusted renderer', async () => {
    trusted = false
    expect(handlers.size).toBe(12)
    for (const channel of handlers.keys()) await expect(call(channel)).rejects.toThrow('untrusted')
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled()
  })

  it('has no channel that reads a password', () => {
    expect([...handlers.keys()].filter((name) => /password|secret|credential/i.test(name))).toEqual(
      [],
    )
  })

  it('passes a valid host through', async () => {
    await call('hosts:create', { ...host, password: ' keep spaces ' })
    expect(service.create).toHaveBeenCalledWith({ ...host, password: ' keep spaces ' })
  })

  it.each([
    ['option injection', { address: '-oProxyCommand=touch /tmp/x' }],
    ['shell characters', { address: 'a;rm -rf /' }],
    ['a user that is an option', { user: '-l' }],
    ['port zero', { port: 0 }],
    ['a multi-line password', { password: 'a\nb' }],
    ['an unknown field', { allowAi: true }],
    ['an empty name', { name: '  ' }],
  ])('rejects %s', async (_name, change) => {
    await expect(call('hosts:create', { ...host, ...change })).rejects.toThrow()
    expect(service.create).not.toHaveBeenCalled()
  })

  it('checks ids, flags and import aliases', async () => {
    await expect(call('hosts:remove', '../x')).rejects.toThrow()
    await expect(call('hosts:setFlag', { id, flag: 'lan', value: true })).rejects.toThrow()
    await expect(call('hosts:importSshConfig', ['-oX=1'])).rejects.toThrow()
    await expect(call('hosts:importSshConfig', [])).rejects.toThrow()
    await call('hosts:setFlag', { id, flag: 'production', value: true })
    await call('hosts:setCodexHostFlag', {
      machineId: id,
      flag: 'blockAi',
      value: true,
    })
    await expect(
      call('hosts:setCodexHostFlag', { machineId: 'bad', flag: 'allowAi', value: true }),
    ).rejects.toThrow()
    await expect(
      call('hosts:setCodexHostFlag', {
        machineId: id,
        flag: 'allowAi',
        value: true,
        riskAccepted: true,
      }),
    ).rejects.toThrow()
    await expect(call('hosts:revokeUsage', 'not-an-id')).rejects.toThrow()
    await call('hosts:focus', null)
    await call('hosts:installPublicKey', { id, password: 'once', createKeyIfMissing: true })
    await expect(call('hosts:installPublicKey', { id: 'bad' })).rejects.toThrow()
    await expect(call('hosts:installPublicKey', { id, password: 'a\nb' })).rejects.toThrow()
    expect(service.setFlag).toHaveBeenCalledOnce()
    expect(service.setFocus).toHaveBeenCalledWith(null)
    expect(service.setupPasswordless).toHaveBeenCalledWith({
      id,
      password: 'once',
      createKeyIfMissing: true,
    })
  })
})
