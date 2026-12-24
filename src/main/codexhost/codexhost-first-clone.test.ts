import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import { remoteCloneSchema, type RemoteCloneInput } from '../../shared/git/remote-clone'
import type { GitRepositorySnapshot } from '../../shared/git'
import { FirstClone, type CloneExecutor } from './codexhost-first-clone'

const input = {
  machineId: randomUUID(),
  requestId: randomUUID(),
  parent: '/home/alice/Projects',
  name: 'web',
  url: 'https://github.com/org/web.git',
  auth: 'remote' as const,
}
const path = input.parent + '/web'
const head = 'a'.repeat(40)
function setup(enabled = true) {
  const host = {
    id: input.machineId,
    name: 'Test',
    origin: 'https://test.invalid',
    token: 'fixture',
    addedAt: 1,
    studioPeer: undefined as true | undefined,
  }
  const run = vi.fn<CloneExecutor['run']>(async () => ({ kind: 'cloned', head }))
  const executor: CloneExecutor = { supports: () => true, connected: () => false, run }
  const prepare = vi.fn(async () => ({
    ok: true as const,
    path: input.parent,
    filesAvailable: true,
    machineName: 'Test',
  }))
  const snapshot = { repositoryRoot: path, headOid: head } as GitRepositorySnapshot
  const status = vi.fn(async () => ({ kind: 'status' as const, snapshot }))
  const service = new FirstClone({
    executor: () => (enabled ? executor : undefined),
    connection: () => ({ ...host }),
    prepare,
    status,
  })
  return { service, run, host, executor, prepare, snapshot, status }
}

describe('remote first clone', () => {
  it('never executes a crafted request in a build without a clone implementation', async () => {
    const { service, run, prepare } = setup(false)
    expect(service.options(input.machineId).enabled).toBe(false)
    expect(await service.start(1, input)).toMatchObject({
      success: false,
      error: { code: 'UNAVAILABLE' },
    })
    expect(prepare).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
  it('binds input to one repo, directory component and authentication choice', () => {
    expect(remoteCloneSchema.safeParse(input).success).toBe(true)
    expect(
      remoteCloneSchema.safeParse({ ...input, auth: 'temporary', token: 'unit-test' }).success,
    ).toBe(true)
    for (const name of ['..', 'a/b', '-u', '.git', 'x\\a', 'x\n', 'ab;touch', '$(x)'])
      expect(remoteCloneSchema.safeParse({ ...input, name }).success).toBe(false)
    for (const url of [
      'https://u:p@github.com/u/a',
      'https://github.com/u/a?x',
      'https://github.com/x/../u/a',
      'https://example.org/x/%2e%2e/u/a',
      'ssh://git:password@example.org/org/web.git',
      'git@example.org:org/web.git?query',
      'git@-host:org/web.git',
      'ssh://git@example.org:65536/org/web.git',
      'https://github.com:8080/org/web.git',
    ])
      expect(remoteCloneSchema.safeParse({ ...input, url }).success).toBe(false)
    // Other hosts may use the remote computer's own access, but never receive a token.
    for (const url of [
      'https://github.com.attacker.example/u/a',
      'https://gitlab.com/org/web.git',
      'git@github.com:org/web.git',
    ]) {
      expect(remoteCloneSchema.safeParse({ ...input, url }).success).toBe(true)
      expect(
        remoteCloneSchema.safeParse({ ...input, url, auth: 'temporary', token: 'x' }).success,
      ).toBe(false)
    }
    for (const extra of [
      { auth: 'temporary' },
      { auth: 'saved' },
      { auth: 'public' },
      { auth: 'saved', token: 'x' },
      { token: 'x' },
      { command: 'x' },
    ])
      expect(remoteCloneSchema.safeParse({ ...input, ...extra }).success).toBe(false)
  })
  it('refuses crafted URLs and authentication choices behind the schema', async () => {
    const { service, run, prepare, executor } = setup()
    executor.connected = () => true
    for (const extra of [
      { auth: 'saved' },
      { auth: 'public' },
      { token: 'x' },
      { auth: 'temporary' },
      { auth: 'temporary', token: '' },
      { auth: 'temporary', token: 'x', url: 'https://gitlab.com/org/web.git' },
      { auth: 'temporary', token: 'x', url: 'https://github.com.attacker.example/org/web.git' },
      { auth: 'temporary', token: 'x', url: 'git@github.com:org/web.git' },
      { url: 'https://u:p@github.com/org/web.git' },
      { url: 'file:///tmp/web.git' },
      { url: '--upload-pack=x' },
    ])
      expect(
        await service.start(1, { ...input, ...extra } as unknown as RemoteCloneInput),
        JSON.stringify(extra),
      ).toMatchObject({ success: false, error: { code: 'INVALID_INPUT' } })
    expect(prepare).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
  it('uses only the remote access when that works, even with a connected account', async () => {
    const { service, run, executor } = setup()
    executor.connected = () => true
    expect((await service.start(1, input)).success).toBe(true)
    expect(run.mock.calls.map((call) => call[1])).toEqual([input])
  })
  it('falls back to the connected account once, after checking the parent again', async () => {
    const { service, run, prepare, executor } = setup()
    executor.connected = () => true
    run.mockResolvedValueOnce({ kind: 'authentication' })
    expect(await service.start(1, input)).toEqual({ success: true, value: { path } })
    expect(run.mock.calls.map((call) => call[1])).toEqual([input, { ...input, auth: 'saved' }])
    expect(prepare).toHaveBeenCalledTimes(2)

    run.mockClear()
    run.mockResolvedValue({ kind: 'authentication' })
    expect(await service.start(1, input)).toMatchObject({
      success: false,
      error: { code: 'TOKEN_REQUIRED' },
    })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('asks for a token without a connected account or after a rejected token', async () => {
    const { service, run, executor } = setup()
    run.mockResolvedValue({ kind: 'authentication' })
    expect(await service.start(1, input)).toMatchObject({ error: { code: 'TOKEN_REQUIRED' } })
    expect(run).toHaveBeenCalledTimes(1)

    // A rejected token never leads back to the connected account.
    executor.connected = () => true
    const failure = await service.start(1, { ...input, auth: 'temporary', token: 'unit-test' })
    expect(failure).toMatchObject({ error: { code: 'TOKEN_REQUIRED' } })
    expect(JSON.stringify(failure)).not.toContain('unit-test')
    expect(run).toHaveBeenCalledTimes(2)
  })
  it.each([
    'https://gitlab.com/org/web.git',
    'git@github.com:org/web.git',
    'ssh://git@example.org:2222/group/team/web.git',
    'https://git.example.org:8443/group/team/web',
  ])('never offers Studio credentials to %s', async (url) => {
    const { service, run, executor } = setup()
    executor.connected = () => true
    expect(await service.start(1, { ...input, url })).toEqual({ success: true, value: { path } })
    expect(run.mock.calls[0][1]).toEqual({ ...input, url })
    run.mockClear()
    run.mockResolvedValue({ kind: 'authentication' })
    expect(await service.start(1, { ...input, url })).toMatchObject({
      success: false,
      error: { code: 'AUTH_FAILED', message: expect.stringContaining('远端') },
    })
    expect(run.mock.calls.map((call) => call[1].auth)).toEqual(['remote'])
  })
  it.each([
    ['network', 'NETWORK'],
    ['occupied', 'OCCUPIED'],
    ['cancelled', 'CANCELLED'],
    ['unavailable', 'UNAVAILABLE'],
    ['unknown', 'CLONE_UNKNOWN'],
  ] as const)('never retries after %s, in either attempt', async (kind, code) => {
    const { service, run, status, executor } = setup()
    executor.connected = () => true
    run.mockResolvedValueOnce({ kind })
    expect(await service.start(1, input)).toMatchObject({ success: false, error: { code } })
    expect(run).toHaveBeenCalledTimes(1)

    run.mockResolvedValueOnce({ kind: 'authentication' }).mockResolvedValueOnce({ kind })
    expect(await service.start(1, input)).toMatchObject({ success: false, error: { code } })
    expect(run).toHaveBeenCalledTimes(3)
    expect(status).not.toHaveBeenCalled()
  })
  it('does not retry an attempt that threw, and reports it as unknown', async () => {
    const { service, run, executor } = setup()
    executor.connected = () => true
    run.mockRejectedValueOnce(Error('lost'))
    expect(await service.start(1, input)).toMatchObject({ error: { code: 'CLONE_UNKNOWN' } })
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('stops before the connected account is used when anything changed', async () => {
    const parentOk = {
      ok: true as const,
      path: input.parent,
      filesAvailable: true,
      machineName: 'Test',
    }
    const cases: Array<[string, (context: ReturnType<typeof setup>) => void]> = [
      [
        // Cancelled while the first attempt was failing.
        'CANCELLED',
        ({ run, service }) =>
          run.mockImplementationOnce(async () => {
            service.close(1, input.requestId)
            return { kind: 'authentication' }
          }),
      ],
      [
        'CONNECTION_CHANGED',
        ({ run, host }) =>
          run.mockImplementationOnce(async () => {
            host.token = 'changed'
            return { kind: 'authentication' }
          }),
      ],
      [
        // Cancelled while the second parent check hangs.
        'CANCELLED',
        ({ run, prepare, service }) => {
          run.mockResolvedValueOnce({ kind: 'authentication' })
          prepare.mockResolvedValueOnce(parentOk).mockImplementationOnce(() => {
            service.close(1, input.requestId)
            return new Promise(() => {})
          })
        },
      ],
      [
        'INVALID_PATH',
        ({ run, prepare }) => {
          run.mockResolvedValueOnce({ kind: 'authentication' })
          prepare
            .mockResolvedValueOnce(parentOk)
            .mockResolvedValueOnce({ ...parentOk, path: '/elsewhere' })
        },
      ],
      [
        // Disconnected from GitHub during the second parent check.
        'TOKEN_REQUIRED',
        ({ run, prepare, executor }) => {
          run.mockResolvedValueOnce({ kind: 'authentication' })
          prepare.mockResolvedValueOnce(parentOk).mockImplementationOnce(async () => {
            executor.connected = () => false
            return parentOk
          })
        },
      ],
    ]
    for (const [code, arrange] of cases) {
      const context = setup()
      context.executor.connected = () => true
      arrange(context)
      expect(await context.service.start(1, input)).toMatchObject({
        success: false,
        error: { code },
      })
      expect(context.run).toHaveBeenCalledTimes(1)
    }
  })
  it('stays busy and cancellable while the connected account is used', async () => {
    const { service, run, executor } = setup()
    executor.connected = () => true
    run
      .mockResolvedValueOnce({ kind: 'authentication' })
      .mockImplementationOnce(async (_host, _input, signal) => {
        expect(await service.start(2, { ...input, requestId: randomUUID() })).toMatchObject({
          error: { code: 'BUSY' },
        })
        service.close(1, input.requestId)
        expect(signal.aborted).toBe(true)
        return { kind: 'cancelled' }
      })
    expect(await service.start(1, input)).toMatchObject({ error: { code: 'CANCELLED' } })
    expect(run).toHaveBeenCalledTimes(2)
  })
  it('fails closed without a reviewed executor and for shared folders', async () => {
    const { service, executor, run, host } = setup()
    executor.supports = () => false
    expect(service.options(input.machineId).enabled).toBe(false)
    expect((await service.start(1, input)).success).toBe(false)
    executor.supports = () => true
    host.studioPeer = true
    expect((await service.start(1, input)).success).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })
  it('returns only a verified child, checks HEAD and never accepts a different repository root', async () => {
    const { service, snapshot } = setup()
    expect(await service.start(1, input)).toEqual({ success: true, value: { path } })
    snapshot.headOid = 'b'.repeat(40)
    expect(await service.start(1, { ...input, requestId: randomUUID() })).toMatchObject({
      success: false,
      error: { code: 'CLONE_UNKNOWN' },
    })
    snapshot.headOid = head
    snapshot.repositoryRoot = input.parent
    expect((await service.start(1, { ...input, requestId: randomUUID() })).success).toBe(false)
  })
  it('does not start on a changed connection or after cancellation', async () => {
    const { service, host, run } = setup()
    const pending = service.start(1, input)
    host.origin = 'https://other.invalid'
    expect(await pending).toMatchObject({ error: { code: 'CONNECTION_CHANGED' } })
    const second = service.start(2, input)
    service.close(2)
    expect((await second).success).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })
  it('cancels at once while the parent check hangs, and frees the window for a new clone', async () => {
    const { service, prepare, run } = setup()
    prepare.mockImplementationOnce(() => new Promise(() => {}))
    const pending = service.start(1, input)
    service.close(1, input.requestId)
    expect(await pending).toMatchObject({ success: false, error: { code: 'CANCELLED' } })
    expect(run).not.toHaveBeenCalled()
    expect(await service.start(1, { ...input, requestId: randomUUID() })).toEqual({
      success: true,
      value: { path },
    })
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('leaves the outcome unknown when cancelled during a stalled Git status check', async () => {
    const { service, status, run } = setup()
    status.mockImplementationOnce(() => {
      service.close(1, input.requestId)
      return new Promise(() => {})
    })
    expect(await service.start(1, input)).toMatchObject({
      success: false,
      error: { code: 'CLONE_UNKNOWN' },
    })
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('does not report a Host restart as a user cancellation', async () => {
    const { service, prepare, run } = setup()
    // The parent check itself may discover the restart and reset the machine.
    prepare.mockImplementationOnce(async () => {
      service.reset(input.machineId)
      return { ok: true, path: input.parent, filesAvailable: true, machineName: 'Test' }
    })
    const changed = { success: false, error: { code: 'CONNECTION_CHANGED' } }
    expect(await service.start(1, input)).toMatchObject(changed)
    expect(run).not.toHaveBeenCalled()

    run.mockImplementationOnce(async () => {
      service.reset(input.machineId)
      return { kind: 'cancelled' }
    })
    expect(await service.start(1, input)).toMatchObject(changed)

    run.mockImplementationOnce(async () => {
      service.close(1, input.requestId)
      service.reset(input.machineId)
      return { kind: 'cancelled' }
    })
    expect(await service.start(1, input)).toMatchObject({ error: { code: 'CANCELLED' } })
  })
  it('blocks duplicate work and drops results after revocation without leaking errors', async () => {
    const { service, run, status } = setup()
    const states: boolean[] = []
    run.mockImplementationOnce(async (_host, _input, signal) => {
      service.close(2, input.requestId)
      service.close(1, randomUUID())
      states.push(signal.aborted)
      service.reset(input.machineId)
      states.push(signal.aborted)
      return { kind: 'cloned', head }
    })
    const first = service.start(1, input)
    expect(await service.start(2, { ...input, requestId: randomUUID() })).toMatchObject({
      success: false,
      error: { code: 'BUSY' },
    })
    expect(await first).toMatchObject({ success: false, error: { code: 'CLONE_UNKNOWN' } })
    expect(states).toEqual([false, true])
    expect(status).not.toHaveBeenCalled()
    run.mockRejectedValueOnce(Error('must-never-escape'))
    const failure = await service.start(1, {
      ...input,
      auth: 'temporary',
      token: 'must-never-escape',
      requestId: randomUUID(),
    })
    expect(failure.success).toBe(false)
    expect(JSON.stringify(failure)).not.toContain('must-never-escape')
  })
})
