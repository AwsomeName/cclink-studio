import { afterEach, describe, expect, it, vi } from 'vitest'
import { CclinkRemoteService } from './cclink-remote-service'
import { TimTransport } from './tim-transport'

const identity = {
  accountUserId: 'demo',
  clientImUserId: 'demo-client',
  authToken: 'private',
  deviceId: 'device-1',
  deviceName: 'Demo Mac',
}
const code = 'CC-ABCDEFGHJKLMNPQR'
const setup = { setup_code: code, tcb_env: 'example-env', expires_in: 120 }
function reply(data: unknown, status = 'OK') {
  return new Response(JSON.stringify({ code: status, message: code, data }))
}
function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function create() {
  const auth = {
    ensureIdentity: vi.fn(async () => identity),
    getIdentity: vi.fn(() => identity),
    currentSession: vi.fn(() => ({ accountOnly: false })),
  }
  const transport = new TimTransport({
    login: async () => {},
    logout: async () => {},
    sendCustomMessage: async () => {},
    onStatus: () => () => {},
    onCustomMessage: () => () => {},
  })
  const service = new CclinkRemoteService(
    auth as never,
    'https://example.invalid',
    undefined,
    () => transport,
  )
  const fetch = vi.fn<typeof globalThis.fetch>()
  vi.stubGlobal('fetch', fetch)
  return { auth, service, fetch }
}
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Studio host pairing', () => {
  it('requires explicit remote registration and coalesces in-flight requests with local device identity', async () => {
    const { auth, service, fetch } = create()
    await expect(service.generateSetupCode()).rejects.toThrow('连接')
    await service.connect()
    auth.currentSession.mockReturnValueOnce({ accountOnly: true })
    await expect(service.generateSetupCode()).rejects.toThrow('连接')
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockResolvedValueOnce(reply(setup))
    const start = Date.now()
    const result = await Promise.all([service.generateSetupCode(), service.generateSetupCode()])
    expect(fetch).toHaveBeenCalledOnce()
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
      type: 'generateSetupCode',
      user_id: 'demo',
      client_im_user_id: 'demo-client',
      device_id: 'device-1',
      device_name: 'Demo Mac',
      auth_token: 'private',
      platform: 'desktop',
    })
    expect(result[0]).toEqual({ code: code + '@example-env', expiresAt: expect.any(Number) })
    expect(result[0].expiresAt).toBeGreaterThanOrEqual(start + 120000)
    expect(result[1]).toEqual(result[0])
  })
  it('rejects malformed credentials and never echoes the upstream response', async () => {
    const { service, fetch } = create()
    await service.connect()
    for (const data of [
      { ...setup, tcb_env: '' },
      { ...setup, expires_in: 0 },
      { ...setup, setup_code: code + '@other' },
    ]) {
      fetch.mockResolvedValueOnce(reply(data))
      await expect(service.generateSetupCode()).rejects.toThrow(/^未能获取有效配对码/)
    }
    fetch.mockResolvedValueOnce(reply({}, 'TOO_MANY_CODES'))
    await expect(service.generateSetupCode()).rejects.toThrow(/^未使用的配对码已达上限/)
  })
  it('drops a late code after logout and an old list after a newer refresh', async () => {
    const { service, fetch } = create()
    await service.connect()
    const late = deferredResponse()
    fetch.mockReturnValueOnce(late.promise)
    const pending = service.generateSetupCode()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    await service.disconnect()
    late.resolve(reply(setup))
    await expect(pending).rejects.toThrow('未能获取')
    const old = deferredResponse()
    fetch.mockReturnValueOnce(old.promise)
    const earlier = service.listServers()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    fetch.mockResolvedValueOnce(reply({ agents: [] }))
    expect(await service.listServers()).toEqual([])
    old.resolve(reply({ agents: [{ agent_id: 'old', current_device_paired: true }] }))
    await expect(earlier).rejects.toThrow('设备列表已变化')
  })
  it('uses fresh device authorization and removes revoked hosts even if previously cached', async () => {
    const { service, fetch } = create()
    const host = { agent_id: 'a', name: 'Mac mini', status: 'offline', current_device_paired: true }
    fetch.mockResolvedValueOnce(
      reply({ agents: [host, { ...host, agent_id: 'b', current_device_paired: false }] }),
    )
    expect(await service.listServers()).toMatchObject([{ id: 'a', status: 'offline' }])
    fetch.mockResolvedValueOnce(reply({ agents: [] }))
    expect(await service.listServers()).toEqual([])
  })
})
