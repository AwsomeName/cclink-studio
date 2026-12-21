import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CclinkAuthService } from './auth-service'

const roots: string[] = []

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('CclinkAuthService identity persistence boundary', () => {
  it('启动时不读取或保留旧用户资料，要求用 refresh token 重新取得身份', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cclink-auth-'))
    roots.push(root)
    const legacyPath = join(root, 'cclink-user.json')
    await writeFile(legacyPath, '{"id":"user-1","phone":"13800000000"}\n', { mode: 0o600 })

    const service = new CclinkAuthService(null, root)
    service.initialize()

    expect(service.getUser()).toBeNull()
    const names = await readdir(root)
    expect(names).not.toContain('cclink-user.json')
    expect(names.some((name) => name.startsWith('cclink-user.'))).toBe(false)
  })
})

describe('account login and remote device registration', () => {
  const response = (id = 'user-1') =>
    Response.json({
      code: 'OK',
      data: {
        session: { accessToken: 'access', refreshToken: 'refresh', expiresIn: 600 },
        user: { id, imUserId: id, phone: '13800000000' },
        im: { sdkAppId: 42, userId: 'client', userSig: 'sig' },
      },
    })

  async function setup() {
    const root = await mkdtemp(join(tmpdir(), 'cclink-auth-'))
    roots.push(root)
    const requests: Record<string, unknown>[] = []
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      requests.push(JSON.parse(String(options.body)))
      return response()
    })
    vi.stubGlobal('fetch', fetch)
    const start = () => {
      const auth = new CclinkAuthService('https://example.invalid', root)
      auth.initialize()
      return auth
    }
    return { start, requests, root, fetch }
  }

  it('never enrolls on account login, restart or implicit remote work', async () => {
    const { start, requests, root } = await setup()
    const auth = start()
    await auth.login('13800000000', '123456', 'account')
    expect(auth.getIdentity()).toBeNull()
    const restored = start()
    expect(await restored.restoreSession()).toMatchObject({ loggedIn: true, accountOnly: true })
    await expect(restored.ensureIdentity()).rejects.toThrow('连接 CCLink 远程服务')
    expect(restored.getIdentity()).toBeNull()
    expect(await readdir(root)).toEqual(['cclink-session.json'])
    expect(requests.map((r) => r.type)).toEqual(['desktopLoginByPhone', 'desktopRefresh'])
    for (const request of requests) {
      expect(request).not.toHaveProperty('device_id')
      expect(request).not.toHaveProperty('device_name')
    }
    await restored.registerRemoteDevice()
    const identity = await restored.ensureIdentity()
    expect(identity.deviceId).toMatch(/^studio-/u)
    expect(requests[2]).toMatchObject({ type: 'desktopRefresh', device_id: identity.deviceId })
    expect(restored.currentSession().accountOnly).toBeFalsy()
    expect(requests).toHaveLength(3)
  })

  it('restores existing remote accounts without enrolling until a remote operation', async () => {
    const { start, requests } = await setup()
    await start().login('13800000000', '123456')
    const auth = start()
    await auth.restoreSession()
    expect(requests[1]).not.toHaveProperty('device_id')
    expect((await auth.ensureIdentity()).deviceId).toBe(requests[0].device_id)
  })

  it('does not grant remote access on a failed or mismatched response', async () => {
    const { start, fetch } = await setup()
    const auth = start()
    await auth.login('13800000000', '123456', 'account')
    fetch.mockResolvedValueOnce(response('someone-else'))
    await expect(auth.registerRemoteDevice()).rejects.toThrow('账号身份')
    expect(auth.currentSession()).toMatchObject({ accountOnly: true, user: { id: 'user-1' } })
    expect(auth.getIdentity()).toBeNull()
  })

  it('does not revive a session after logout while a refresh is pending', async () => {
    const { start, root } = await setup()
    await start().login('13800000000', '123456', 'account')
    const auth = start()
    const restoring = auth.restoreSession()
    auth.logout()
    await expect(restoring).resolves.toMatchObject({ loggedIn: false })
    expect(await readdir(root)).toEqual([])
  })
})
