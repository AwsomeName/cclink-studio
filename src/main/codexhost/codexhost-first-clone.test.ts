import { randomUUID } from 'node:crypto'
import { describe, it, expect, vi } from 'vitest'
import { remoteCloneSchema } from '../../shared/git/remote-clone'
import type { GitRepositorySnapshot } from '../../shared/git'
import { FirstClone, type CloneExecutor } from './codexhost-first-clone'

const input = {
  machineId: randomUUID(),
  requestId: randomUUID(),
  parent: '/home/alice/Projects',
  name: 'web',
  url: 'https://github.com/org/web.git',
  auth: 'public' as const,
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
  it('binds input to one GitHub repo, directory component and authentication choice', () => {
    expect(remoteCloneSchema.safeParse(input).success).toBe(true)
    expect(
      remoteCloneSchema.safeParse({ ...input, auth: 'temporary', token: 'unit-test' }).success,
    ).toBe(true)
    for (const name of ['..', 'a/b', '-u', '.git', 'x\\a', 'x\n', 'ab;touch', '$(x)'])
      expect(remoteCloneSchema.safeParse({ ...input, name }).success).toBe(false)
    for (const url of [
      'https://u:p@github.com/u/a',
      'https://github.com.attacker.example/u/a',
      'https://github.com/u/a?x',
      'https://github.com/x/../u/a',
    ])
      expect(remoteCloneSchema.safeParse({ ...input, url }).success).toBe(false)
    for (const extra of [
      { auth: 'temporary' },
      { auth: 'saved', token: 'x' },
      { token: 'x' },
      { command: 'x' },
    ])
      expect(remoteCloneSchema.safeParse({ ...input, ...extra }).success).toBe(false)
  })
  it('fails closed without a reviewed executor, for shared folders and for stale accounts', async () => {
    const { service, executor, run, host } = setup()
    executor.supports = () => false
    expect(service.options(input.machineId).enabled).toBe(false)
    expect((await service.start(1, input)).success).toBe(false)
    executor.supports = () => true
    host.studioPeer = true
    expect((await service.start(1, input)).success).toBe(false)
    host.studioPeer = undefined
    expect((await service.start(1, { ...input, auth: 'saved' })).success).toBe(false)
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
    expect((await pending).success).toBe(false)
    const second = service.start(2, input)
    service.close(2)
    expect((await second).success).toBe(false)
    expect(run).not.toHaveBeenCalled()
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
