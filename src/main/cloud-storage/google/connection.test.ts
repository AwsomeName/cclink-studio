import { setup } from '../transfer.test-support'
import { UploadSessions } from '../sessions'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, it, vi, expect } from 'vitest'
import {
  fixture,
  fields,
  credentialId,
  client,
  fakeDrive,
  about,
  tokens,
} from '../fixture.test-support'
import { authorize } from './oauth'
vi.mock('./oauth', () => ({ authorize: vi.fn() }))
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
it('commits a verified new account and prevents a stale disconnect', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const target = f.target()
    vi.mocked(authorize).mockResolvedValueOnce({
      access: 'new',
      refresh: 'rotated',
      expires: Date.now() + 900000,
    })
    send.mockResolvedValueOnce(
      Response.json({ user: { permissionId: 'new', emailAddress: 'new@example.test' } }),
    )
    expect(await f.service.manage({ ...target, action: 'authorize', ...settings })).toMatchObject({
      ok: true,
      status: { connected: true, email: 'new@example.test' },
    })
    expect(await f.service.manage({ ...target, action: 'disconnect' })).toMatchObject({
      code: 'stale',
    })
    expect(f.credentials.resolveCredential(credentialId)?.refreshToken).toBe('rotated')
  } finally {
    await f.close()
  }
})
const settings = { alias: 'test', rootName: 'Studio', client }
it.each(['records', 'bytes'])(
  'pauses without altering other records at %s capacity',
  async (kind) => {
    const f = await fixture(false)
    try {
      const count = kind === 'bytes' ? 16 : 256
      const records = Object.fromEntries(
        Array.from({ length: count }, (_, i) => [
          'extension:test:' + i,
          { kind: 'generic', fields: { value: 'x' }, updatedAt: new Date().toISOString() },
        ]),
      )
      const serialized = () => JSON.stringify({ schemaVersion: 1, records }, null, 2) + '\n'
      if (kind === 'bytes') {
        const size = Math.floor((1048576 - Buffer.byteLength(serialized()) - 16) / 16)
        for (const r of Object.values(records)) r.fields.value = 'x'.repeat(size)
      }
      await f.credentials.setCredential({
        id: 'extension:seed',
        kind: 'generic',
        fields: { value: '1' },
      })
      writeFileSync(f.file, serialized())
      expect((await f.credentials.reload()).status).toBe('ready')
      const before = readFileSync(f.file)
      expect(
        await f.service.manage({ ...f.target(), action: 'configure', ...settings }),
      ).toMatchObject({ ok: false, code: 'credential_capacity' })
      expect(readFileSync(f.file).equals(before)).toBe(true)
    } finally {
      await f.close()
    }
  },
)
it('coalesces refresh, clears on reload, conflict and clearAll without leaking secrets', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const list = () => f.service.query({ action: 'list' })
    const results = await Promise.all([list(), list()])
    expect(results[0]).toMatchObject({
      ok: true,
      status: { connected: true, limit: '20000000000000' },
    })
    expect(send.mock.calls.filter(([url]) => url.includes('oauth2'))).toHaveLength(1)
    for (const secret of [...Object.values(fields), tokens.access_token]) {
      expect(JSON.stringify(results)).not.toContain(secret)
      expect(readFileSync(join(f.directory, 'storage.sqlite')).includes(secret)).toBe(false)
    }
    await f.credentials.reload()
    expect(f.service.connection.status().connected).toBe(false)
    await list()
    writeFileSync(f.file, readFileSync(f.file, 'utf8') + ' ')
    expect(await f.service.manage({ ...f.target(), action: 'disconnect' })).toMatchObject({
      code: 'credential_conflict',
    })
    expect(await list()).toMatchObject({ code: 'credential_conflict' })
    await f.credentials.reload()
    await f.credentials.clearAll()
    expect(await list()).toMatchObject({ code: 'not_connected' })
  } finally {
    await f.close()
  }
})
it('refreshes once for 401, rejects changed identity and invalid_grant', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const list = () => f.service.query({ action: 'list' })
    await list()
    send.mockResolvedValueOnce(Response.json({}, { status: 401 }))
    expect(await list()).toMatchObject({ ok: true })
    expect(send.mock.calls.filter(([url]) => url.includes('oauth2'))).toHaveLength(2)
    await f.credentials.reload()
    send
      .mockResolvedValueOnce(Response.json(tokens))
      .mockResolvedValueOnce(Response.json({ user: { ...about.user, permissionId: 'other' } }))
    expect(await list()).toMatchObject({ code: 'invalid_grant' })
    await f.credentials.reload()
    send.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
    expect(await list()).toMatchObject({ code: 'invalid_grant' })
    expect(f.service.connection.status().authorized).toBe(false)
  } finally {
    await f.close()
  }
})
it('rejects concurrent and cancelled login, keeps working credentials, disconnect retains only the client', async () => {
  const f = await fixture()
  try {
    fakeDrive()
    await f.service.query({ action: 'list' })
    let complete!: () => void
    vi.mocked(authorize).mockImplementation(
      () =>
        new Promise((resolve) => {
          complete = () => resolve({ access: 'late', expires: Date.now() + 50000, refresh: 'new' })
        }),
    )
    const login = () => f.service.manage({ ...f.target(), action: 'authorize', ...settings })
    const p = login()
    expect(await login()).toMatchObject({ code: 'busy' })
    await f.service.manage({ ...f.target(), action: 'cancelAuth' })
    complete()
    expect(await p).toMatchObject({ code: 'cancelled' })
    expect(f.service.connection.status().connected).toBe(true)
    expect(f.credentials.resolveCredential(credentialId)).toEqual(fields)
    expect(await f.service.manage({ ...f.target(), action: 'disconnect' })).toMatchObject({
      ok: true,
      status: { connected: false },
    })
    expect(f.credentials.resolveCredential(credentialId)).toEqual(client)
  } finally {
    await f.close()
  }
})

it('reports degraded offline, recovers on request and never returns the raw transport error', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    const list = () => f.service.query({ action: 'list' })
    await list()
    send.mockRejectedValueOnce(Error('sentinel-secret'))
    const failed = await list()
    expect(failed).toMatchObject({ ok: false, code: 'offline' })
    expect(JSON.stringify(failed)).not.toContain('sentinel')
    expect(f.service.connection.status().state).toBe('degraded')
    expect(await list()).toMatchObject({ ok: true, status: { state: 'ready' } })
  } finally {
    await f.close()
  }
})
it('rejects an old refresh once a reload starts and does not store its rotated token', async () => {
  const f = await fixture()
  try {
    const send = fakeDrive()
    let resolve!: (value: Response) => void
    send.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r
        }),
    )
    const pending = f.service.query({ action: 'list' })
    await f.credentials.reload()
    resolve(Response.json({ ...tokens, refresh_token: 'late' }))
    expect(await pending).toMatchObject({ ok: false, code: 'stale' })
    expect(f.credentials.resolveCredential(credentialId)).toEqual(fields)
  } finally {
    await f.close()
  }
})

it('keeps the current cancellation handle when a disconnected login finishes late', async () => {
  const f = await fixture()
  try {
    const complete: ((token: Awaited<ReturnType<typeof authorize>>) => void)[] = []
    vi.mocked(authorize).mockImplementation(() => new Promise((resolve) => complete.push(resolve)))
    const login = () => f.service.manage({ ...f.target(), action: 'authorize', ...settings })
    const late = login()
    expect(await f.service.manage({ ...f.target(), action: 'disconnect' })).toMatchObject({
      ok: true,
    })
    const next = login()
    const token = { access: 'unused', refresh: 'unused', expires: Date.now() + 900000 }
    complete[0](token)
    expect(await late).toMatchObject({ code: 'cancelled' })
    expect(f.service.connection.status().authorizing).toBe(true)
    await f.service.manage({ ...f.target(), action: 'cancelAuth' })
    complete[1](token)
    expect(await next).toMatchObject({ code: 'cancelled' })
    expect(f.credentials.resolveCredential(credentialId)).toEqual(client)
  } finally {
    await f.close()
  }
})

it.each(['me', 'other'])(
  'discards previous upload capabilities on authorization as %s',
  async (account) => {
    const f = await setup()
    try {
      f.server.put.mockImplementationOnce(() => {
        throw Error('offline')
      })
      const taskId = await f.start()
      const paused = await f.wait(taskId, 'paused')
      const old = f.credentials.resolveCredential(paused.credentialRef!)!
      vi.mocked(authorize).mockResolvedValueOnce({
        access: 'new',
        refresh: 'rotated',
        expires: Date.now() + 900000,
      })
      f.server.request.mockResolvedValueOnce(
        Response.json({ user: { ...about.user, permissionId: account } }),
      )
      expect(
        await f.service.manage({ ...f.target(), action: 'authorize', ...settings }),
      ).toMatchObject({ ok: true })
      expect(f.credentials.resolveCredential(paused.credentialRef!)).toBeNull()
      if (account === 'other') {
        expect(f.service.queue.list()).toEqual([])
        expect(await f.send({ action: 'control', taskId, operation: 'resume' })).toMatchObject({
          code: 'unknown_task',
        })
      } else {
        // A crash between the credential write and queue cleanup may leave an old record.
        await f.credentials.setCredential({
          id: paused.credentialRef!,
          kind: 'generic',
          fields: old,
        })
        expect(new UploadSessions(f.credentials).read(paused)).toBeUndefined()
        expect(f.service.queue.lookup(taskId).credentialRef).toBeUndefined()
      }
    } finally {
      await f.close()
    }
  },
)
