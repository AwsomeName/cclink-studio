import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it, expect, vi } from 'vitest'
import type { ProjectRef } from '../../shared/workspace-ref'
import { ProjectDailyReportService, type Execute } from './service'
import { instructions, remoteReport } from './remote'
import type { CclinkStudioRuntimeState } from '../runtime/app-runtime'
const config = { version: 1 as const, repo: 'test/hub', projectId: 'app', enabled: true }
const ref = {
  kind: 'remote' as const,
  transport: 'codexhost' as const,
  path: '/app',
  workspaceId: '/app',
  endpointId: 'host',
}
const folders: string[] = []
function folder() {
  const path = mkdtempSync(join(tmpdir(), 'report-service-'))
  folders.push(path)
  return path
}
afterEach(() => {
  vi.useRealTimers()
  while (folders.length) rmSync(folders.pop()!, { recursive: true, force: true })
})
it('requires explicit takeover and suspends scheduling on external replacement', async () => {
  let current = config
  const execute = vi.fn<Execute>(async () => ({ config: current }))
  const service = new ProjectDailyReportService(
    folder(),
    () => [ref],
    execute,
    () => {},
  )
  expect((await service.command({ action: 'read', ref }))[0].owned).toBe(false)
  expect(await service.flow.readSchedule()).toBeNull()
  await service.catchUp()
  expect(execute).toHaveBeenCalledTimes(1)
  await service.command({ action: 'take', ref, config })
  expect(await service.flow.readSchedule()).toMatchObject({ time: '00:00', catchUp: true })
  current = { ...config, repo: 'other/hub' }
  await service.catchUp()
  expect(execute.mock.calls.filter((x) => x[1].action === 'run')).toHaveLength(0)
  expect(await service.flow.readSchedule()).toBeNull()
  expect((await service.command({ action: 'list' }))[0]).toMatchObject({
    owned: false,
    status: '失败',
  })
  await service.close()
})
it('persists the pending dispatch through restart and does not schedule a second run after recovery', async () => {
  const root = folder()
  let runs = 0,
    first = ''
  const execute: Execute = async (_, job, _signal, session, save) => {
    if (job.action !== 'run') return { config }
    if (!runs++) {
      first = job.runId!
      save!('thread')
      throw Error('等待主机上线')
    }
    expect(job.runId).toBe(first)
    expect(session).toBe('thread')
    return { status: '已汇报' }
  }
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref],
      execute,
      () => {},
    )
  const a = create()
  await a.command({ action: 'bind', ref, config })
  await a.catchUp()
  expect((await a.command({ action: 'list' }))[0].status).toBe('等待主机上线')
  await a.close()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 61000)
  const b = create()
  await b.catchUp()
  await b.catchUp()
  expect((await b.command({ action: 'list' }))[0].status).toBe('已汇报')
  expect(runs).toBe(2)
  await b.close()
  vi.useRealTimers()
})
it('limits concurrency to three hosts, queues each host and coalesces simultaneous triggers', async () => {
  const refs: ProjectRef[] = Array.from({ length: 8 }, (_, i) => ({
    ...ref,
    endpointId: 'h' + Math.floor(i / 2),
    path: '/p' + i,
    workspaceId: '/p' + i,
  }))
  const active = new Set<string>()
  let peak = 0,
    runs = 0
  const service = new ProjectDailyReportService(
    folder(),
    () => refs,
    async (target, job) => {
      if (job.action !== 'run') return { config }
      const host = (target as typeof ref).endpointId
      expect(active.has(host)).toBe(false)
      active.add(host)
      runs++
      peak = Math.max(peak, active.size)
      await new Promise((r) => setTimeout(r, 10))
      active.delete(host)
      return { status: '昨日无新进展' }
    },
    () => {},
  )
  await Promise.all(refs.map((ref) => service.command({ action: 'bind', config, ref })))
  await Promise.all([service.catchUp(), service.catchUp()])
  expect(peak).toBe(3)
  expect(runs).toBe(8)
  expect(
    (await service.command({ action: 'list' })).every((x) => x.status === '昨日无新进展'),
  ).toBe(true)
  await service.close()
})
it('does not dispatch to an unregistered target', async () => {
  const execute = vi.fn<Execute>()
  const service = new ProjectDailyReportService(
    folder(),
    () => [],
    execute,
    () => {},
  )
  await expect(service.command({ action: 'bind', ref, config })).rejects.toThrow()
  expect(execute).not.toHaveBeenCalled()
})
it('keeps sent chunks bounded and waits for a live session instead of repeating the dispatch', async () => {
  const job = { action: 'run' as const, config, date: '2026-12-30' }
  for (const message of instructions(job)) expect(Buffer.byteLength(message)).toBeLessThan(8192)
  const createSession = vi.fn()
  const runtime = {
    codexHostRemoteProvider: { getStatus: async () => ({ state: 'online' }) },
    codexHostSessionService: {
      pinMachine: () => () => {},
      ensureMachineOnline: async () => {},
      readSession: async () => ({ activeTurnId: 'active' }),
      createSession,
    },
  } as unknown as CclinkStudioRuntimeState
  await expect(
    remoteReport(runtime, ref, job, new AbortController().signal, 'thread'),
  ).rejects.toThrow('远端仍在运行')
  expect(createSession).not.toHaveBeenCalled()
})

it.skipIf(process.platform === 'win32')(
  'accepts an already pushed run before touching an offline host',
  async () => {
    const dir = folder()
    const runId = 'completed'
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
 echo '${JSON.stringify({ ...config, runId, reportDate: '2026-12-30', reportedAt: '2026-12-30T12:00:00Z' })}'
 `,
      { mode: 0o700 },
    )
    vi.stubEnv('PATH', dir + ':' + process.env.PATH)
    try {
      const result = await remoteReport(
        {} as CclinkStudioRuntimeState,
        ref,
        { action: 'run', runId, config },
        new AbortController().signal,
        'offline-thread',
      )
      expect(result.status).toBe('已汇报')
      writeFileSync(join(dir, 'gh'), '#!/bin/sh\nexit 1\n')
      await expect(
        remoteReport(
          {} as CclinkStudioRuntimeState,
          ref,
          { action: 'run', runId, config, replaceSession: true },
          new AbortController().signal,
          'offline-thread',
        ),
      ).rejects.toThrow('结果待核对：本机无法访问 GitHub')
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

it('isolates the offline queue from permanent failures and caps network backoff per day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T08:00:00'))
  const refs = ['offline', 'secret', 'network'].map((endpointId) => ({ ...ref, endpointId }))
  const attempts: Record<string, number> = {}
  const service = new ProjectDailyReportService(
    folder(),
    () => refs,
    async (target, job) => {
      if (job.action !== 'run') return { config }
      const id = (target as typeof ref).endpointId
      attempts[id] = (attempts[id] ?? 0) + 1
      throw Error(
        id === 'offline'
          ? '等待主机上线'
          : id === 'network'
            ? '网络暂时不可用'
            : '日报为空或含敏感信息',
      )
    },
    () => {},
  )
  for (const r of refs) await service.command({ action: 'bind', ref: r, config })
  await service.catchUp()
  for (let minute = 1; minute <= 20; minute++) {
    vi.setSystemTime(Date.now() + 60000)
    service.flow.onWake!(Date.now())
    await service.catchUp()
    if (minute === 2) expect(attempts.network).toBe(2)
  }
  expect(attempts).toEqual({ offline: 21, secret: 1, network: 5 })
  await service.command({ action: 'run', ref: refs[1] })
  expect(attempts.secret).toBe(2)
  await service.close()
})

it.each(['scheduled', 'catch-up'] as const)(
  'orders the two missed flows after sleep (%s)',
  async (trigger) => {
    let complete!: () => void
    const block = new Promise<void>((r) => {
      complete = r
    })
    const events: string[] = []
    const service = new ProjectDailyReportService(
      folder(),
      () => [ref],
      async (_, job) => {
        if (job.action !== 'run') return { config }
        expect(job.startISO).toBe(new Date(job.date + 'T00:00:00').toISOString())
        events.push('begin')
        await block
        events.push('report')
        return { status: '已汇报' }
      },
      () => {},
    )
    await service.command({ action: 'bind', ref, config })
    const rollup = service.beforeRollup({
      id: 'rollup',
      readSchedule: async () => null,
      trigger: async () => {
        events.push('rollup')
      },
    })
    await service.flow.trigger(trigger, Date.now())
    await rollup.trigger(trigger, Date.now())
    await new Promise((r) => setImmediate(r))
    expect(events).toEqual(['begin'])
    complete()
    await new Promise((r) => setImmediate(r))
    expect(events).toEqual(['begin', 'report', 'rollup'])
    await service.close()
  },
)
it('stops the wake owner when a remote config disappears and explicitly names a replaced repo', async () => {
  let current: typeof config | undefined = config
  const service = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async () => ({ config: current }),
    () => {},
  )
  await service.command({ action: 'take', ref, config })
  current = { ...config, repo: 'other/hub' }
  expect((await service.command({ action: 'read', ref }))[0].error).toBe(
    '汇报仓库已变更为 other/hub，请重新确认',
  )
  await service.command({ action: 'take', ref, config: current })
  current = undefined
  await service.catchUp()
  expect((await service.command({ action: 'read', ref }))[0].error).toContain('汇报配置已丢失')
  expect(await service.flow.readSchedule()).toBeNull()
  expect((await service.command({ action: 'list' }))[0]).toMatchObject({
    owned: false,
    status: '配置已丢失',
  })
  expect(service.flow.nextWakeAt!()).toBeUndefined()
  await service.close()
})
it('backs off read-only reconciliation of a lost dispatch', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const service = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job, _s, _id, remember) => {
      if (job.action !== 'run') return { config }
      remember!('host-run')
      throw Error('远端仍在运行')
    },
    () => {},
  )
  await service.command({ action: 'bind', ref, config })
  await service.catchUp()
  vi.setSystemTime(Date.now() + 3700000)
  await service.catchUp()
  expect((await service.command({ action: 'list' }))[0].status).toBe('结果待核对')
  expect(service.flow.nextWakeAt!()).toBeGreaterThan(Date.now())
  await service.close()
})
it.each(['local', 'remote'])(
  'resumes a %s shutdown on the same day without forgetting the pending run',
  async (kind) => {
    const root = folder(),
      target: ProjectRef = kind === 'local' ? { kind: 'local', path: '/app' } : ref
    const ids: string[] = []
    let started!: () => void
    const ready = new Promise<void>((r) => (started = r))
    const create = () =>
      new ProjectDailyReportService(
        root,
        () => [target],
        async (_, job, signal, session, remember) => {
          if (job.action !== 'run') return { config }
          ids.push(job.runId!)
          if (ids.length === 1) {
            if (kind === 'remote') remember!('live')
            started()
            await new Promise((_, reject) =>
              signal.addEventListener('abort', () => reject(signal.reason)),
            )
          }
          expect(session).toBe(kind === 'remote' ? 'live' : undefined)
          return { status: '已汇报' }
        },
        () => {},
      )
    const first = create()
    await first.command({ action: 'bind', ref: target, config })
    const pending = first.catchUp()
    await ready
    await first.close()
    await pending
    const next = create()
    await next.catchUp()
    expect(ids).toEqual([ids[0], ids[0]])
    expect((await next.command({ action: 'list' }))[0].status).toBe('已汇报')
    await next.close()
  },
)
it('reconciles a transient receipt failure, then catches up the next day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T23:59:30'))
  const calls: string[] = []
  const service = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job, _signal, session, save) => {
      if (job.action !== 'run') return { config }
      calls.push(job.date + ':' + (session ?? 'dispatch'))
      if (calls.length === 1) {
        save!('prior')
        throw Error('结果待核对：本机无法访问 GitHub')
      }
      return { status: '已汇报' }
    },
    () => {},
  )
  await service.command({ action: 'take', ref, config })
  await service.catchUp()
  await service.catchUp()
  expect((await service.command({ action: 'list' }))[0]).toMatchObject({
    status: '结果待核对',
    sessionId: 'prior',
  })
  vi.setSystemTime(Date.now() + 31000)
  await service.catchUp()
  expect(calls).toEqual(['2026-12-29:dispatch', '2026-12-29:prior', '2026-12-30:dispatch'])
  await service.close()
})

it.each(['removed', 'missing', 'unsupported', 'active', 'manual'] as const)(
  'reconciles %s against GitHub before replacing a stuck dispatch',
  async (scenario) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-30T10:00:00'))
    const target: ProjectRef = scenario === 'removed' ? ref : { ...ref, transport: 'cclink' }
    const stop = vi.fn(async () => ({ success: true }))
    const lookup = vi.fn(async () =>
      Response.json({
        encoding: 'base64',
        content: Buffer.from(
          JSON.stringify({
            ...config,
            reportDate: '2026-12-28',
            runId: 'older',
            reportedAt: 'before',
          }),
        ).toString('base64'),
      }),
    )
    vi.stubGlobal('fetch', lookup)
    const runtime = {
      credentialService: { resolveCredential: () => ({ token: 'fixture' }) },
      codexHostRemoteProvider: { getStatus: async () => ({ state: 'online' }) },
      codexHostSessionService: {
        pinMachine: () => () => {},
        ensureMachineOnline: async () => {},
        readSession: async () => ({ removed: true, turns: [] }),
        updateSession: vi.fn(),
      },
      cclinkRemoteService: {
        getStatus: async () => ({ state: 'online' }),
        connect: async () => {},
        listSessions: async () =>
          scenario === 'missing'
            ? []
            : [
                {
                  id: 'prior',
                  status: scenario === 'unsupported' ? 'idle' : 'active',
                  statusUnconfirmed: scenario === 'unsupported' ? 'unsupported' : undefined,
                },
              ],
        stopAgentRun: stop,
        setSessionArchived: vi.fn(),
      },
    } as unknown as CclinkStudioRuntimeState
    const sent: string[] = []
    const service = new ProjectDailyReportService(
      folder(),
      () => [target],
      async (_, job, signal, session, remember) => {
        if (job.action !== 'run') return { config }
        if (session) return remoteReport(runtime, target, job, signal, session)
        sent.push(job.runId!)
        if (sent.length === 1) {
          remember!('prior')
          throw Error('结果待核对：连接中断')
        }
        return { status: '已汇报' }
      },
      () => {},
    )
    try {
      await service.command({ action: 'take', ref: target, config })
      await service.catchUp()
      if (scenario === 'manual') await service.command({ action: 'run', ref: target })
      else {
        vi.setSystemTime(Date.now() + 60000)
        await service.catchUp()
        if (scenario === 'unsupported' || scenario === 'active') {
          expect(sent).toHaveLength(1)
          expect(stop).not.toHaveBeenCalled()
          vi.setSystemTime(Date.now() + 29 * 60000)
          await service.catchUp()
        }
      }
      expect(lookup.mock.calls.length).toBeGreaterThanOrEqual(2)
      expect(stop).toHaveBeenCalledTimes(['removed', 'missing'].includes(scenario) ? 0 : 1)
      expect(sent).toHaveLength(2)
      expect(sent[1]).not.toBe(sent[0])
      expect((await service.command({ action: 'list' }))[0].status).toBe('已汇报')
    } finally {
      vi.unstubAllGlobals()
      await service.close()
    }
  },
)
it('preserves a completed manual day across disable/enable and never dispatches yesterday', async () => {
  let current = config,
    runs = 0
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job) => {
      if (job.action === 'bind') current = job.config!
      if (job.action === 'run') {
        runs++
        return { status: '已汇报', reportedAt: 'today' }
      }
      return { config: current }
    },
    () => {},
  )
  await svc.command({ action: 'bind', ref, config })
  await svc.command({ action: 'run', ref })
  for (const enabled of [false, true, true])
    await svc.command({ action: 'bind', ref, config: { ...config, enabled } })
  for (let i = 0; i < 9; i++) await svc.catchUp()
  expect(runs).toBe(1)
  expect((await svc.command({ action: 'list' }))[0].reportedAt).toBe('today')
  await svc.close()
})
it('reads settings and previews immediately while another project on this host is blocked', async () => {
  const a = { kind: 'local' as const, path: '/a' },
    b = { ...a, path: '/b' }
  let start!: () => void, release!: () => void
  const ready = new Promise<void>((r) => (start = r)),
    block = new Promise<void>((r) => (release = r))
  const svc = new ProjectDailyReportService(
    folder(),
    () => [a, b],
    async (_, job) => {
      if (job.action === 'run') {
        start()
        await block
        return { status: '已汇报' }
      }
      return job.action === 'preview' ? { body: 'preview' } : { config }
    },
    () => {},
  )
  for (const ref of [a, b]) await svc.command({ action: 'take', ref, config })
  const task = svc.command({ action: 'run', ref: a })
  await ready
  try {
    const now = Date.now()
    const [read, preview] = await Promise.all([
      svc.command({ action: 'read', ref: b }),
      svc.command({ action: 'preview', ref: b }),
    ])
    expect(Date.now() - now).toBeLessThan(250)
    expect(read[0].config).toEqual(config)
    expect(preview[0].body).toBe('preview')
  } finally {
    release()
    await task
    await svc.close()
  }
})
it('disables locally while offline and syncs only the disable operation after restart', async () => {
  const root = folder()
  let online = false,
    current = config,
    runs = 0
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref],
      async (_, job) => {
        if (job.action === 'run') runs++
        if (job.action === 'bind') {
          if (!online) throw Error('等待主机上线')
          current = job.config!
        }
        return { config: current }
      },
      () => {},
    )
  const a = create()
  await a.command({ action: 'take', ref, config })
  const [off] = await a.command({ action: 'bind', ref, config: { ...config, enabled: false } })
  expect(off.owned).toBe(false)
  expect(await a.flow.readSchedule()).toBeNull()
  expect((await a.command({ action: 'read', ref }))[0].config?.enabled).toBe(false)
  await a.close()
  online = true
  const b = create()
  b.flow.onWake!(Date.now() + 310000)
  await vi.waitFor(() => expect(current.enabled).toBe(false))
  await b.catchUp()
  await b.close()
  expect(runs).toBe(0)
})
it('matches one open project from the cached registry and degrades silently', async () => {
  const local = { kind: 'local' as const, path: '/app' }
  const hub = { kind: 'local' as const, path: '/hub' }
  const registry = [{ id: 'app', repo: 'org/app' }]
  const execute = vi.fn<Execute>(async () => ({ match: 'app' }))
  const cached = vi.fn(async (): Promise<typeof registry | undefined> => registry)
  const svc = new ProjectDailyReportService(
    folder(),
    () => [local, ref, hub],
    execute,
    () => {},
    () => {},
    (r) => r.path === hub.path,
    cached,
  )
  const match = (target: ProjectRef) =>
    svc.command({ action: 'match', repo: config.repo, ref: target })
  for (const target of [local, ref]) {
    execute.mockClear()
    expect(await match(target)).toEqual([{ ref: target, match: 'app' }])
    expect(execute.mock.calls.map((x) => x.slice(0, 2))).toEqual([
      [target, { action: 'match', repo: config.repo, registry }],
    ])
  }
  execute.mockClear()
  expect(await match(hub)).toEqual([{ ref: hub }])
  await expect(match({ kind: 'local', path: '/closed' })).rejects.toThrow('请先打开项目')
  expect(execute).not.toHaveBeenCalled()
  cached.mockRejectedValueOnce(Error('broken cache'))
  execute.mockRejectedValueOnce(Error('等待主机上线'))
  expect(await match(ref)).toEqual([{ ref }])
  expect(execute.mock.calls[0][1].registry).toBeUndefined()
  // Batch matching keeps contacting GitHub so that login guidance still surfaces.
  await svc.command({ action: 'match', repo: config.repo })
  expect(execute.mock.lastCall![1]).toEqual({ action: 'match', repo: config.repo })
  await svc.close()
})
it('does not match active fixed spaces and bounds AI retries', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T10:00:00'))
  const local = { kind: 'local' as const, path: '/hub' }
  let attempts = 0
  const svc = new ProjectDailyReportService(
    folder(),
    () => [local, ref],
    async (_, job) => {
      if (job.action === 'run') {
        attempts++
        throw Error('AI 采编超时或暂不可用，请稍后重试')
      }
      return { config }
    },
    () => {},
    () => {},
    (r) => r.path === local.path,
  )
  expect((await svc.command({ action: 'match', repo: config.repo })).map((x) => x.ref)).toEqual([
    ref,
  ])
  await svc.command({ action: 'take', ref, config })
  for (let i = 0; i < 8; i++) {
    await svc.catchUp()
    vi.setSystemTime(Date.now() + 600000)
  }
  expect(attempts).toBe(5)
  expect((await svc.command({ action: 'list' }))[0].error).toContain('AI 采编')
  await svc.close()
})
it.each(['网络暂时不可用', '读取日报失败，请检查 GitHub 登录与仓库读取权限', 'not-found'])(
  'distinguishes preview errors before a local receipt: %s',
  async (error) => {
    const service = new ProjectDailyReportService(
      folder(),
      () => [ref],
      async (_, job) => {
        if (job.action === 'preview') throw Error(error)
        return { config }
      },
      () => {},
    )
    await service.command({ action: 'take', ref, config })
    expect((await service.command({ action: 'preview', ref }))[0].error).toBe(
      error === 'not-found' ? '暂无已生成的日报' : error,
    )
  },
)
it('does not reopen sessions each minute after definite send failure', async () => {
  const run = vi.fn()
  const service = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job, __, ___, remember) => {
      if (job.action === 'run') {
        run()
        remember?.('s')
        throw Error('远端汇报消息发送失败：UNSUPPORTED')
      }
      return { config }
    },
    () => {},
  )
  await service.command({ action: 'take', ref, config })
  await service.catchUp()
  for (let i = 1; i <= 12; i++) {
    service.flow.onWake?.(Date.now() + 60000 * i)
    await service.catchUp()
  }
  expect(run).toHaveBeenCalledTimes(1)
  expect((await service.command({ action: 'list' }))[0].status).toBe('失败')
})
it('backs off repeated online STALE failures and stops after five attempts today', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-30T01:00:00'))
  const start = Date.now(),
    minutes: number[] = []
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job) => {
      if (job.action === 'run') {
        minutes.push((Date.now() - start) / 60000)
        throw Error('远端汇报暂不可用：STALE')
      }
      return { config }
    },
    () => {},
  )
  await svc.command({ action: 'take', ref, config })
  for (let i = 0; i <= 35; i++) {
    vi.setSystemTime(start + i * 60000)
    await svc.catchUp()
  }
  expect(minutes).toEqual([0, 1, 3, 7, 15])
  await svc.close()
})
