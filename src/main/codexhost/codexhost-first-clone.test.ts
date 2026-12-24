import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import {
  cloneTokenSchema,
  remoteCloneSchema,
  type RemoteCloneInput,
} from '../../shared/git/remote-clone'
import type { GitRepositorySnapshot } from '../../shared/git'
import type { CodexHostPrepareOpenResult } from '../../shared/codexhost-workspace'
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
/** Answers the challenge issued for `input`, unless told otherwise. */
const answer = (challengeId = input.requestId) => ({
  ...input,
  requestId: randomUUID(),
  auth: 'temporary' as const,
  token: 'unit-test',
  challengeId,
})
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
  const installed = { executor: enabled ? executor : undefined }
  const prepare = vi.fn(
    async (): Promise<CodexHostPrepareOpenResult> => ({
      ok: true,
      path: input.parent,
      filesAvailable: true,
      machineName: 'Test',
    }),
  )
  const snapshot = { repositoryRoot: path, headOid: head } as GitRepositorySnapshot
  const status = vi.fn(async () => ({ kind: 'status' as const, snapshot }))
  const service = new FirstClone({
    executor: () => installed.executor,
    connection: () => ({ ...host }),
    prepare,
    status,
  })
  return { service, run, host, executor, installed, prepare, snapshot, status }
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
    expect(remoteCloneSchema.safeParse(answer()).success).toBe(true)
    expect(remoteCloneSchema.safeParse({ ...answer(), challengeId: undefined }).success).toBe(false)
    expect(remoteCloneSchema.safeParse({ ...answer(), challengeId: 'invalid' }).success).toBe(false)
    expect(remoteCloneSchema.safeParse({ ...input, challengeId: randomUUID() }).success).toBe(false)
    expect(cloneTokenSchema.safeParse('unit-test').success).toBe(true)
    for (const token of ['', 'a b', 'a\n', 'x'.repeat(513)]) {
      expect(cloneTokenSchema.safeParse(token).success).toBe(false)
      expect(remoteCloneSchema.safeParse({ ...answer(), token }).success).toBe(false)
    }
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
      expect(remoteCloneSchema.safeParse({ ...answer(), url }).success).toBe(false)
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
      { auth: 'temporary', token: 'x' },
      { ...answer(), token: '' },
      { ...answer(), token: 'a\nb' },
      { ...answer(), requestId: input.requestId },
      { ...answer(), url: 'https://gitlab.com/org/web.git' },
      { ...answer(), url: 'https://github.com.attacker.example/org/web.git' },
      { ...answer(), url: 'git@github.com:org/web.git' },
      { challengeId: randomUUID() },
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
    const rejected = answer()
    const failure = await service.start(1, rejected)
    expect(failure).toMatchObject({ error: { code: 'TOKEN_REQUIRED' } })
    expect(JSON.stringify(failure)).not.toContain('unit-test')
    expect(run).toHaveBeenCalledTimes(2)
    expect(run.mock.calls[1][1]).toEqual({
      ...input,
      requestId: rejected.requestId,
      auth: 'temporary',
      token: 'unit-test',
    })

    // The rejected attempt issued a new challenge, which accepts one more token.
    run.mockResolvedValue({ kind: 'cloned', head })
    const retry = answer(rejected.requestId)
    expect(await service.start(1, retry)).toEqual({ success: true, value: { path } })
    expect(await service.start(1, { ...retry, requestId: randomUUID() })).toMatchObject({
      error: { code: 'CHALLENGE_EXPIRED' },
    })
    expect(run).toHaveBeenCalledTimes(3)
  })
  it('accepts a token only for the clone, window and connection that asked for it', async () => {
    type Context = ReturnType<typeof setup>
    const cases: Array<
      [string, (context: Context) => unknown, Partial<RemoteCloneInput>?, number?]
    > = [
      ['reset of this machine', ({ service }) => service.reset(input.machineId)],
      ['reset of all machines', ({ service }) => service.reset()],
      ['closed window', ({ service }) => service.close(1)],
      ['cancelled dialog', ({ service }) => service.close(1, input.requestId)],
      ['changed origin', ({ host }) => (host.origin = 'https://other.invalid')],
      ['changed connection token', ({ host }) => (host.token = 'changed')],
      ['replaced executor', ({ installed, executor }) => (installed.executor = { ...executor })],
      [
        'newer request',
        async ({ service, run }) => {
          run.mockResolvedValueOnce({ kind: 'network' })
          await service.start(1, { ...input, requestId: randomUUID() })
          run.mockClear()
        },
      ],
      ['other challenge', () => {}, { challengeId: randomUUID() } as Partial<RemoteCloneInput>],
      ['other machine', () => {}, { machineId: randomUUID() }],
      ['other repository', () => {}, { url: 'https://github.com/org/other.git' }],
      ['other name', () => {}, { name: 'other' }],
      ['other parent', () => {}, { parent: '/home/alice' }],
      ['other window', () => {}, {}, 2],
    ]
    for (const [label, change, extra, owner] of cases) {
      const context = setup()
      const { service, run, prepare } = context
      run.mockResolvedValueOnce({ kind: 'authentication' })
      expect(await service.start(1, input)).toMatchObject({ error: { code: 'TOKEN_REQUIRED' } })
      run.mockClear()
      await change(context)
      prepare.mockClear()
      expect(
        await service.start(owner ?? 1, { ...answer(), ...extra } as RemoteCloneInput),
        label,
      ).toMatchObject({ success: false, error: { code: 'CHALLENGE_EXPIRED' } })
      expect(prepare, label).not.toHaveBeenCalled()
      expect(run, label).not.toHaveBeenCalled()
    }
  })
  it('keeps a challenge when another machine or request is reset or cancelled', async () => {
    const { service, run } = setup()
    run.mockResolvedValueOnce({ kind: 'authentication' })
    await service.start(1, input)
    service.reset(randomUUID())
    service.close(1, randomUUID())
    service.close(2)
    expect(await service.start(1, answer())).toEqual({ success: true, value: { path } })
  })
  it('refuses a temporary token that nothing asked for', async () => {
    const { service, run, prepare } = setup()
    expect(await service.start(1, answer())).toMatchObject({ error: { code: 'CHALLENGE_EXPIRED' } })
    expect(prepare).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
  })
  it.each(['forbidden', 'not-found'] as const)(
    'sends no credentials after %s unless the user enters a token',
    async (kind) => {
      const { service, run, executor } = setup()
      executor.connected = () => true
      run.mockResolvedValueOnce({ kind })
      expect(await service.start(1, input)).toMatchObject({ error: { code: 'ACCESS_UNCERTAIN' } })
      expect(run.mock.calls.map((call) => call[1].auth)).toEqual(['remote'])

      run.mockResolvedValueOnce({ kind })
      const first = answer()
      expect(await service.start(1, first)).toMatchObject({ error: { code: 'ACCESS_UNCERTAIN' } })
      expect((await service.start(1, answer(first.requestId))).success).toBe(true)

      // Other services never lead to a token request.
      run.mockResolvedValueOnce({ kind })
      expect(
        await service.start(1, { ...input, url: 'https://gitlab.com/org/web.git' }),
      ).toMatchObject({
        error: { code: kind === 'forbidden' ? 'REPO_FORBIDDEN' : 'REPO_NOT_FOUND' },
      })
      expect(await service.start(1, answer())).toMatchObject({
        error: { code: 'CHALLENGE_EXPIRED' },
      })
    },
  )
  it('treats a failing account check as not connected', async () => {
    const { service, run, executor } = setup()
    executor.connected = () => {
      throw Error('keychain-detail')
    }
    expect(service.options(input.machineId)).toEqual({ enabled: true, connected: false })
    expect((await service.start(1, input)).success).toBe(true)
    run.mockResolvedValueOnce({ kind: 'authentication' })
    const failure = await service.start(1, input)
    expect(failure).toMatchObject({ error: { code: 'TOKEN_REQUIRED' } })
    expect(JSON.stringify(failure)).not.toContain('keychain-detail')
    expect((await service.start(1, answer())).success).toBe(true)
    expect(run.mock.calls.map((call) => call[1].auth)).toEqual(['remote', 'remote', 'temporary'])
  })
  it('keeps the reason of a failed parent check, but never a raw exception', async () => {
    const { service, run, prepare, host } = setup()
    for (const error of [
      { code: 'TIMEOUT' as const, message: '连接超时' },
      { code: 'UNREACHABLE' as const, message: '连不上', networkCode: 'ECONNREFUSED' },
      { code: 'ACCESS_DENIED' as const, message: '没有权限' },
      { code: 'RATE_LIMITED' as const, message: '稍后重试', retryAfterSec: 30 },
    ]) {
      prepare.mockResolvedValueOnce({ ok: false, ...error })
      expect(await service.start(1, input)).toEqual({ success: false, error })
    }
    prepare.mockRejectedValueOnce(Error('raw-detail'))
    const failure = await service.start(1, input)
    expect(failure).toMatchObject({ error: { code: 'REMOTE_ERROR' } })
    expect(JSON.stringify(failure)).not.toContain('raw-detail')
    // A failure caused by a changed connection is reported as such.
    prepare.mockImplementationOnce(async () => {
      host.token = 'changed'
      return { ok: false, code: 'REMOTE_ERROR', message: '失败' }
    })
    expect(await service.start(1, input)).toMatchObject({ error: { code: 'CONNECTION_CHANGED' } })
    expect(run).not.toHaveBeenCalled()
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
    ['invalid-parent', 'INVALID_PATH'],
    ['forbidden', 'ACCESS_UNCERTAIN'],
    ['not-found', 'ACCESS_UNCERTAIN'],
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
  it('never starts Git after the Host resets at the end of the parent check', async () => {
    const { service, prepare, run } = setup()
    run.mockResolvedValueOnce({ kind: 'authentication' })
    await service.start(1, input)
    run.mockClear()
    // Queue a Host reset while the parent check is resolving, before Git is dispatched.
    prepare.mockImplementationOnce(() => {
      const ready = Promise.resolve({
        ok: true as const,
        path: input.parent,
        filesAvailable: true,
        machineName: 'Test',
      })
      void ready.then(() =>
        queueMicrotask(() => queueMicrotask(() => service.reset(input.machineId))),
      )
      return ready
    })
    const result = await service.start(1, answer())
    expect(run).not.toHaveBeenCalled()
    expect(result).toMatchObject({ success: false, error: { code: 'CONNECTION_CHANGED' } })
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
    run.mockResolvedValueOnce({ kind: 'authentication' })
    await service.start(1, input)
    run.mockRejectedValueOnce(Error('must-never-escape'))
    const failure = await service.start(1, { ...answer(), token: 'must-never-escape' })
    expect(failure).toMatchObject({ success: false, error: { code: 'CLONE_UNKNOWN' } })
    expect(JSON.stringify(failure)).not.toContain('must-never-escape')
  })
})
