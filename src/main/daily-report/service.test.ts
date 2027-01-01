import { mkdirSync, readdirSync, readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, it, expect, vi } from 'vitest'
import { dailyUpdate } from '../../shared/daily-report-update'
import type { DailyUpdate } from '../../shared/daily-report'
import type { ProjectRef } from '../../shared/workspace-ref'
import { ProjectDailyReportService, type Execute } from './service'
import { ProjectFiles } from '../fs/project-files'
import { ReportFailure } from './diagnostic'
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
function nextDay() {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.now() + 86400000)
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
  nextDay()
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
  nextDay()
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
  nextDay()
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
    const receipt = Buffer.from(
      JSON.stringify({
        ...config,
        runId,
        reportDate: '2026-12-30',
        reportedAt: '2026-12-30T12:00:00Z',
      }),
    )
    const response = {
      encoding: 'base64',
      size: receipt.length,
      content: receipt.toString('base64'),
    }
    writeFileSync(
      join(dir, 'gh'),
      `#!/bin/sh
 echo '${JSON.stringify(response)}'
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
  nextDay()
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
    nextDay()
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
  nextDay()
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
  nextDay()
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
    nextDay()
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
  vi.setSystemTime(new Date('2026-12-29T23:59:30'))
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
  nextDay()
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
      nextDay()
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
      if (scenario === 'manual') {
        expect(stop).not.toHaveBeenCalled()
        expect(sent).toHaveLength(1)
        expect((await service.command({ action: 'list' }))[0].status).toBe('运行中')
        return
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
  // Batch matching uses the same cached registry as single-project prefill.
  await svc.command({ action: 'match', repo: config.repo })
  expect(execute.mock.lastCall![1]).toEqual({ action: 'match', repo: config.repo, registry })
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
  nextDay()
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
  nextDay()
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
  const start = Date.now() + 86400000,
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

it('projects active and queued first bindings into read/list and clears failed steps', async () => {
  const a = { kind: 'local' as const, path: '/one' }
  const b = { ...a, path: '/two' }
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const changed = vi.fn()
  const execute = vi.fn<Execute>(async (target, job, _signal, _session, _remember, progress) => {
    if (job.action === 'bind') {
      progress!(2, 4, '检查权限')
      if (target.path === a.path) await gate
      else throw Error('gh')
    }
    return { config }
  })
  const svc = new ProjectDailyReportService(
    folder(),
    () => [a, b],
    execute,
    () => {},
    changed,
  )
  const first = svc.command({ action: 'bind', config, ref: a })
  const second = svc.command({ action: 'bind', config, ref: b })
  try {
    const [initial] = await svc.command({ action: 'read', ref: a })
    expect(initial.progress?.step).toBe(1)
    const [row] = await svc.command({ action: 'read', ref: a })
    expect(row.progress).toEqual({
      action: 'enable',
      target: config,
      step: 2,
      total: 4,
      label: '检查权限',
    })
    expect(row.config).toBeUndefined()
    const list = await svc.command({ action: 'list' })
    expect(list[0]).toEqual(row)
    expect(list[1].progress).toMatchObject({
      action: 'enable',
      step: 1,
      total: 5,
      label: '等待同主机队列',
    })
    expect((await svc.command({ action: 'bind', config, ref: a }))[0].error).toContain('正在执行')
    expect(execute).toHaveBeenCalledTimes(1)
  } finally {
    release()
    await Promise.all([first, second])
    await svc.close()
  }
  expect(changed.mock.lastCall![0]).toMatchObject({ ref: b, error: 'gh', progress: undefined })
  const rows = await svc.command({ action: 'list' })
  expect(rows.map((row) => row.progress)).toEqual([undefined, undefined])
  expect(rows[0].error).toBeUndefined()
  expect(rows[1]).toMatchObject({ ref: b, error: 'gh', config: undefined })
})

it('recovers scheduled progress without executing another read and reports remote disable verification', async () => {
  let current = config
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const changed = vi.fn()
  const execute = vi.fn<Execute>(async (_, job, _signal, _session, _remember, progress) => {
    if (job.action === 'bind') current = job.config!
    if (job.action === 'run') {
      progress!(3, 4, '等待远端执行完成')
      await gate
      return { status: '昨日无新进展' }
    }
    return { config: current }
  })
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref],
    execute,
    () => {},
    changed,
  )
  await svc.command({ action: 'take', ref, config })
  nextDay()
  expect(changed.mock.calls[0][0].progress.action).toBe('take')
  expect(svc.hasRunningReports()).toBe(false)
  const running = svc.catchUp()
  expect(svc.hasRunningReports()).toBe(true)
  try {
    await vi.waitFor(() => expect(changed.mock.lastCall![0].progress?.step).toBe(3))
    const count = execute.mock.calls.length
    const [row] = await svc.command({ action: 'read', ref })
    expect(row.progress).toMatchObject({ action: 'run', step: 3, total: 4 })
    expect(row.owned).toBe(true)
    expect(execute).toHaveBeenCalledTimes(count)
    expect((await svc.command({ action: 'list' }))[0]).toEqual(row)
  } finally {
    release()
    await running
    expect(svc.hasRunningReports()).toBe(false)
  }
  expect(changed.mock.lastCall![0]).toMatchObject({ progress: undefined, status: '昨日无新进展' })
  await svc.command({ action: 'bind', ref, config: { ...config, enabled: false } })
  expect(changed.mock.calls.at(-2)![0].progress).toMatchObject({
    action: 'disable',
    label: '核验远端关闭配置',
  })
  expect(changed.mock.lastCall![0].progress).toBeUndefined()
  await svc.close()
})

it('keeps a queued remote disable visible after the command returns until read-back', async () => {
  const other = { ...ref, path: '/two', workspaceId: '/two' }
  let current = config
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const changed = vi.fn()
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref, other],
    async (target, job) => {
      if (target.path === other.path) await gate
      if (job.action === 'bind') current = job.config!
      return { config: current }
    },
    () => {},
    changed,
  )
  await svc.command({ action: 'take', ref, config })
  const blocking = svc.command({ action: 'take', ref: other, config })
  try {
    const [off] = await svc.command({ action: 'bind', ref, config: { ...config, enabled: false } })
    expect(off.owned).toBe(false)
    expect(off.progress).toMatchObject({ action: 'disable', label: '等待同主机队列' })
    expect((await svc.command({ action: 'read', ref }))[0]).toEqual(off)
  } finally {
    release()
    await blocking
  }
  await vi.waitFor(() =>
    expect(changed.mock.lastCall![0]).toMatchObject({
      ref,
      config: { enabled: false },
      progress: undefined,
      notice: undefined,
    }),
  )
  await svc.close()
})

it.each(['bind', 'take'] as const)(
  'retains failed %s across reads without committing the attempted target',
  async (action) => {
    let fail = true
    const root = folder()
    const prior = action === 'take' ? config : undefined
    const execute: Execute = async (_, job, _signal, _session, remember) => {
      if (fail && job.action === action) {
        remember?.('failed-session')
        throw Error('gh')
      }
      return { config: fail ? prior : config }
    }
    const create = () =>
      new ProjectDailyReportService(
        root,
        () => [ref],
        execute,
        () => {},
      )
    const svc = create()
    await svc.command({ action: 'read', ref })
    await svc.command({ action, ref, config })
    for (const [row] of [
      await svc.command({ action: 'read', ref }),
      await svc.command({ action: 'list' }),
    ]) {
      expect(row).toMatchObject({
        ref,
        error: 'gh',
        status: '失败',
        sessionId: 'failed-session',
        failedTarget: { repo: config.repo, projectId: config.projectId },
        config: prior,
      })
      expect(row.owned).toBeFalsy()
    }
    const fresh = create()
    const [restarted] = await fresh.command({ action: 'read', ref })
    expect(restarted.error).toBeUndefined()
    expect(restarted.failedTarget).toBeUndefined()
    await fresh.close()
    fail = false
    const retry = svc.command({ action, ref, config })
    const [active] = await svc.command({ action: 'read', ref })
    expect(active.error).toBeUndefined()
    expect(active.sessionId).toBeUndefined()
    expect(active.failedTarget).toBeUndefined()
    const [bound] = await retry
    expect(bound.owned).toBe(true)
    expect(bound.failedTarget).toBeUndefined()
    expect((await svc.command({ action: 'list' }))[0].error).toBeUndefined()
    await svc.close()
  },
)

it.each(['local', 'remote'] as const)(
  'keeps %s run and requested disable separate through handoff',
  async (kind) => {
    const target: ProjectRef = kind === 'local' ? { kind, path: '/app' } : ref
    let current = config
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const updates: DailyUpdate[] = []
    const svc = new ProjectDailyReportService(
      folder(),
      () => [target],
      async (_, job, _signal, _session, _remember, progress) => {
        if (job.action === 'run') {
          progress!(2, 4, '正在汇报')
          await gate
          progress!(3, 4, '继续汇报')
          return { status: '已汇报' }
        }
        if (job.action === 'bind') current = job.config!
        return { config: current }
      },
      () => {},
      (row) => updates.push(row),
    )
    await svc.command({ action: 'take', ref: target, config })
    const running = svc.command({ action: 'run', ref: target })
    await vi.waitFor(() => expect(updates.at(-1)?.progress?.label).toBe('正在汇报'))
    const input = { action: 'bind' as const, ref: target, config: { ...config, enabled: false } }
    const closing = svc.command(input)
    try {
      const [row] = await svc.command({ action: 'read', ref: target })
      expect(row.progress).toMatchObject({ action: 'run', label: '正在汇报', disableQueued: true })
      expect((await svc.command({ action: 'list' }))[0]).toEqual(row)
      expect(row.owned).toBe(kind === 'local')
      expect(await svc.flow.readSchedule()).toBeNull()
      expect((await svc.command(input))[0].error).toContain('正在执行')
      expect(
        (await svc.command({ ...input, config: { ...input.config, projectId: 'wrong' } }))[0].error,
      ).toContain('正在执行')
    } finally {
      release()
      await Promise.all([running, closing])
      await svc.close()
    }
    const handoff = updates.findIndex((row) => row.progress?.label === '继续汇报')
    expect(updates[handoff]?.progress).toMatchObject({ action: 'run', disableQueued: true })
    expect(updates[handoff + 1].progress?.action).toBe('disable')
    expect(updates.at(-1)).toMatchObject({
      owned: false,
      config: input.config,
      progress: undefined,
      error: undefined,
    })
    expect(current.enabled).toBe(false)
  },
)

it('stops scheduling immediately and skips a queued remote run when disabled', async () => {
  const other = { ...ref, path: '/other', workspaceId: 'other' }
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  let current = config
  const execute = vi.fn<Execute>(async (target, job) => {
    if (target.path === other.path) await gate
    if (job.action === 'bind') current = job.config!
    return { config: current }
  })
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref, other],
    execute,
    () => {},
  )
  await svc.command({ action: 'take', ref, config })
  const blocked = svc.command({ action: 'take', ref: other, config })
  const running = svc.command({ action: 'run', ref })
  try {
    const [row] = await svc.command({ action: 'bind', ref, config: { ...config, enabled: false } })
    expect(row.progress).toMatchObject({
      action: 'run',
      label: '等待同主机队列',
      disableQueued: true,
    })
    expect(row.owned).toBe(false)
  } finally {
    release()
    await blocked
    await running
    await svc.close()
  }
  expect(current.enabled).toBe(false)
  expect(execute.mock.calls.some(([, job]) => job.action === 'run')).toBe(false)
})

it('silently skips a concurrent catch-up after local disable without a run event', async () => {
  const target = { kind: 'local' as const, path: '/app' }
  let current = config
  const updates: DailyUpdate[] = []
  const execute = vi.fn<Execute>(async (_, job) => {
    if (job.action === 'bind') current = job.config!
    return { config: current }
  })
  const svc = new ProjectDailyReportService(
    folder(),
    () => [target],
    execute,
    () => {},
    (row) => updates.push(row),
  )
  await svc.command({ action: 'take', ref: target, config })
  updates.length = 0
  const off = svc.command({ action: 'bind', ref: target, config: { ...config, enabled: false } })
  await Promise.all([off, svc.catchUp()])
  expect(updates.some((row) => row.error || row.progress?.action === 'run')).toBe(false)
  expect(updates.at(-1)?.config?.enabled).toBe(false)
  expect(execute.mock.calls.some(([, job]) => job.action === 'run')).toBe(false)
  await svc.close()
})

it('bounds long errors and notices so preload receives completion snapshots', async () => {
  const long = '😀'.repeat(5000)
  const updates: DailyUpdate[] = []
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref],
    async (_, job) => {
      if (job.action === 'bind') throw Error('远端汇报' + long)
      if (job.action === 'run') return { status: '已汇报', notice: long }
      return { config }
    },
    () => {},
    (row) => updates.push(row),
  )
  const [failed] = await svc.command({ action: 'bind', ref, config })
  expect(failed.error).toMatch(/^远端汇报(😀)+…$/u)
  expect(failed.error!.length).toBeLessThanOrEqual(4096)
  expect(updates.at(-1)).toEqual(failed)
  await svc.command({ action: 'take', ref, config })
  const [done] = await svc.command({ action: 'run', ref })
  expect(done.notice).toMatch(/^(😀)+…$/u)
  expect(done.notice!.length).toBeLessThanOrEqual(1024)
  expect(updates.at(-1)).toEqual(done)
  expect(updates.every((row) => dailyUpdate.safeParse(row).success)).toBe(true)
  await svc.close()
})

it.each([true, false])(
  'skips a catch-up when disable is queued (behind enable: %s)',
  async (behindEnable) => {
    const target = { kind: 'local' as const, path: '/app' }
    const other = { kind: 'local' as const, path: '/other' }
    let current = config
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const updates: DailyUpdate[] = []
    const execute = vi.fn<Execute>(async (workspace, job) => {
      if (workspace.path === other.path) {
        await gate
        return { config }
      }
      if (job.action === 'bind') current = job.config!
      return { config: current }
    })
    const svc = new ProjectDailyReportService(
      folder(),
      () => [target, other],
      execute,
      () => {},
      (row) => {
        if (row.ref.path === target.path) updates.push(row)
      },
    )
    await svc.command({ action: 'take', ref: target, config })
    nextDay()
    // Hold the host between the enable and its automatic wake, so the user can close.
    const enabling = behindEnable ? svc.command({ action: 'bind', ref: target, config }) : undefined
    const blocking = svc.command({ action: 'take', ref: other, config })
    const wake = svc.catchUp()
    await enabling
    updates.length = 0
    const closing = svc.command({
      action: 'bind',
      ref: target,
      config: { ...config, enabled: false },
    })
    try {
      const [queued] = await svc.command({ action: 'read', ref: target })
      if (behindEnable) expect(queued.progress?.action).toBe('disable')
      else expect(queued.progress).toMatchObject({ action: 'run', disableQueued: true })
    } finally {
      release()
      await Promise.all([blocking, wake, closing])
      await svc.close()
    }
    expect(execute.mock.calls.some(([, job]) => job.action === 'run')).toBe(false)
    expect(
      updates
        .slice(0, -1)
        .every(({ progress }) => progress?.action === 'disable' || progress?.disableQueued),
    ).toBe(true)
    expect(updates.at(-1)).toMatchObject({
      config: { enabled: false },
      owned: false,
      progress: undefined,
    })
  },
)

it('keeps a failed disable and its session across restart until explicit retry', async () => {
  const root = folder()
  let current = config,
    fails = true
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref],
      async (_, job, _signal, _session, remember) => {
        if (job.action === 'bind') {
          remember?.('off-session')
          if (fails) throw Error('EACCES 写配置失败')
          current = job.config!
        }
        return { config: current }
      },
      () => {},
    )
  const a = create()
  await a.command({ action: 'take', ref, config })
  const off = { action: 'bind' as const, ref, config: { ...config, enabled: false } }
  await a.command(off)
  await a.close()
  const b = create()
  expect((await b.command({ action: 'read', ref }))[0]).toMatchObject({
    status: '失败',
    config: off.config,
    sessionId: 'off-session',
    error: '操作失败：EACCES 写配置失败',
    disablePending: true,
  })
  fails = false
  expect((await b.command(off))[0]).toMatchObject({
    error: undefined,
    sessionId: undefined,
    disablePending: false,
  })
  await b.close()
})
it('redacts unknown errors and preserves the AI retry prefix', async () => {
  for (const [raw, expected] of [
    ['AI 采编：Codex 未安装', 'AI 采编：Codex 未安装'],
    ['token=abc123456789', '操作失败：敏感信息已隐藏'],
    ['x'.repeat(300), '操作失败：' + 'x'.repeat(240)],
  ]) {
    const svc = new ProjectDailyReportService(
      folder(),
      () => [ref],
      async () => {
        throw Error(raw)
      },
      () => {},
    )
    expect((await svc.command({ action: 'read', ref }))[0].error).toBe(expected)
  }
})

function mixedProjects(badFirst = true) {
  const root = folder()
  const dir = join(root, 'daily-reporting')
  const file = join(dir, 'projects.json')
  const other = { ...ref, path: '/other', workspaceId: '/other' }
  const otherConfig = { ...config, projectId: 'other' }
  const bad = {
    ref,
    config,
    owned: true,
    attempts: -1,
    pending: { date: '2026-12-28', runId: 'old-run', session: 'old-session' },
  }
  const good = { ref: other, config: otherConfig, owned: true, nextRetryAt: 1 }
  const original = JSON.stringify(badFirst ? [bad, good] : [good, bad], null, 2) + '\n'
  mkdirSync(dir)
  writeFileSync(file, original)
  const execute = vi.fn<Execute>(async (target, job) =>
    job.action === 'run'
      ? { status: '已汇报' }
      : { config: target.path === ref.path ? config : otherConfig },
  )
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref, other],
      execute,
      () => {},
    )
  const backups = () =>
    readdirSync(dir)
      .filter((name) => name.startsWith('projects.json.corrupt-'))
      .map((name) => join(dir, name))
  return { file, original, other, otherConfig, execute, create, backups }
}

it.each([true, false])(
  'preserves the original before another binding saves (bad first=%s)',
  async (badFirst) => {
    const { file, original, other, otherConfig, create, backups } = mixedProjects(badFirst)
    const svc = create()
    const rows = await svc.command({ action: 'list' })
    expect(rows.map((row) => row.ref)).toEqual([other])
    await svc.command({ action: 'bind', ref: other, config: otherConfig })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject([
      { ref: other, owned: true, day: expect.any(String) },
    ])
    expect(backups()).toHaveLength(1)
    expect(rows.warning).toContain(backups()[0])
    expect(readFileSync(backups()[0], 'utf8')).toBe(original)
    await svc.close()
  },
)

it('backs up once across restarts, catches up only valid projects and never replays a rebound session', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-29T12:00:00'))
  const { original, other, execute, create, backups } = mixedProjects()
  for (let i = 0; i < 3; i++) {
    const svc = create()
    await svc.close()
    vi.setSystemTime(Date.now() + 1000)
  }
  const svc = create()
  await svc.catchUp()
  expect(execute.mock.calls.map(([target, job]) => [target, job.action])).toEqual([
    [other, 'read'],
    [other, 'run'],
  ])
  expect(backups()).toHaveLength(1)
  expect(readFileSync(backups()[0], 'utf8')).toBe(original)
  expect(await svc.command({ action: 'bind', ref, config })).toMatchObject([{ ref, owned: true }])
  await svc.catchUp()
  await svc.close()
  const restarted = create()
  await restarted.catchUp()
  const runs = () =>
    execute.mock.calls.filter(([target, job]) => target.path === ref.path && job.action === 'run')
  expect(runs()).toHaveLength(0)
  nextDay()
  await Promise.all([restarted.catchUp(), restarted.catchUp()])
  await restarted.catchUp()
  expect(runs()).toHaveLength(1)
  expect(runs()[0][1].runId).not.toBe('old-run')
  expect(runs()[0][3]).toBeUndefined()
  expect(backups()).toHaveLength(1)
  await restarted.close()
})

it('blocks manual and scheduled writes when the backup path holds incomplete data', async () => {
  const { file, original, other, otherConfig, execute, create, backups } = mixedProjects()
  await create().close()
  const [backup] = backups()
  writeFileSync(backup, 'incomplete')
  const svc = create()
  await expect(svc.command({ action: 'bind', ref: other, config: otherConfig })).rejects.toThrow(
    '备份',
  )
  expect((await svc.command({ action: 'list' })).warning).toContain(file)
  expect(await svc.flow.readSchedule()).toBeNull()
  expect(svc.flow.nextWakeAt!()).toBeUndefined()
  await svc.catchUp()
  svc.flow.onWake!(Date.now())
  await svc.close()
  expect(execute).not.toHaveBeenCalled()
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(readFileSync(backup, 'utf8')).toBe('incomplete')
})

it('does not replace the original if the backup is truncated after loading', async () => {
  const { file, original, execute, create, backups } = mixedProjects()
  const svc = create()
  writeFileSync(backups()[0], 'truncated')
  await expect(svc.catchUp()).rejects.toThrow('备份')
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(execute).not.toHaveBeenCalled()
  await svc.close()
})

it('quarantines broken records and preserves invalid JSON before writing', async () => {
  const root = folder(),
    dir = join(root, 'daily-reporting'),
    file = join(dir, 'projects.json')
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref],
      async () => ({ config }),
      () => {},
    )
  expect(await create().command({ action: 'list' })).toEqual([])
  mkdirSync(dir)
  writeFileSync(
    file,
    JSON.stringify([null, { ref, config, owned: true }, { ref, day: 'bad' }, { config }]),
  )
  const rows = await create().command({ action: 'list' })
  expect(rows).toHaveLength(1)
  expect(rows[0].owned).toBe(true)
  expect(rows.warning).toContain('异常记录')
  writeFileSync(file, '{bad')
  const svc = create()
  const warning = (await svc.command({ action: 'list' })).warning!
  expect(warning).toContain('corrupt-')
  await svc.command({ action: 'take', config, ref })
  const backup = readdirSync(dir).find(
    (x) => x.startsWith('projects.json.corrupt-') && warning.endsWith(x),
  )!
  expect(readFileSync(join(dir, backup), 'utf8')).toBe('{bad')
})
it.each([true, false])(
  'skips the binding day and reconciles yesterday before manual=%s',
  async (manual) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-29T01:00:00'))
    const calls: string[] = []
    const svc = new ProjectDailyReportService(
      folder(),
      () => [ref],
      async (_, job, _signal, session, save) => {
        if (job.action !== 'run') return { config }
        calls.push(job.date + ':' + (session ?? 'new'))
        if (calls.length === 1) {
          save!('prior')
          throw Error('结果待核对')
        }
        return { status: '已汇报' }
      },
      () => {},
    )
    await svc.command({ action: 'bind', config, ref })
    await svc.catchUp()
    expect(calls).toEqual([])
    nextDay()
    await svc.catchUp()
    vi.setSystemTime(Date.now() + 61000)
    if (manual) await svc.command({ action: 'run', ref })
    else await svc.catchUp()
    expect(calls).toEqual([
      '2026-12-29:new',
      '2026-12-29:prior',
      ...(manual ? ['2026-12-30:new'] : []),
    ])
  },
)
it('matches at most three projects at once using one cached registry', async () => {
  const refs = Array.from({ length: 8 }, (_, i) => ({ kind: 'local' as const, path: '/app' + i }))
  let active = 0,
    peak = 0
  const registry = [{ id: 'app' }],
    cache = vi.fn(async () => registry)
  const svc = new ProjectDailyReportService(
    folder(),
    () => refs,
    async (_, job) => {
      expect(job.registry).toBe(registry)
      peak = Math.max(peak, ++active)
      await new Promise((resolve) => setImmediate(resolve))
      active--
      return { match: 'app' }
    },
    () => {},
    undefined,
    undefined,
    cache,
  )
  expect((await svc.command({ action: 'match', repo: config.repo })).map((x) => x.ref)).toEqual(
    refs,
  )
  expect(peak).toBe(3)
  expect(cache).toHaveBeenCalledTimes(1)
})
it('stops local scheduling immediately while another project holds the host', async () => {
  const a = { kind: 'local' as const, path: '/a' },
    b = { ...a, path: '/b' }
  let release!: () => void
  const gate = new Promise<void>((r) => {
    release = r
  })
  let current = config
  const svc = new ProjectDailyReportService(
    folder(),
    () => [a, b],
    async (target, job) => {
      if (target === b && job.action === 'run') await gate
      if (job.action === 'bind') current = job.config!
      return { config: current }
    },
    () => {},
  )
  for (const ref of [a, b]) await svc.command({ action: 'take', ref, config })
  const running = svc.command({ action: 'run', ref: b })
  await new Promise((resolve) => setImmediate(resolve))
  try {
    const [off] = await svc.command({
      action: 'bind',
      ref: a,
      config: { ...config, enabled: false },
    })
    expect(off).toMatchObject({
      owned: false,
      disablePending: true,
      progress: { action: 'disable' },
    })
  } finally {
    release()
    await running
    expect(svc.hasRunningReports()).toBe(false)
    await svc.close()
  }
})
it('returns a read error when a remote file provider ignores cancellation', async () => {
  const svc = new ProjectDailyReportService(
    folder(),
    () => [ref],
    () => new Promise(() => {}),
    () => {},
  )
  const read = svc.command({ action: 'read', ref })
  await svc.close()
  expect((await read)[0].error).toBeTruthy()
})

it('persists an unknown CCLink delivery and only checks its receipt after restart', async () => {
  const { ReportFailure } = await import('./diagnostic')
  const root = folder()
  let sends = 0,
    checks = 0
  const create = () =>
    new ProjectDailyReportService(
      root,
      () => [ref],
      async (_, job, _signal, _session, remember) => {
        if (job.action !== 'run') return { config }
        if (job.verifyOnly) {
          checks++
          return { status: '已汇报' }
        }
        sends++
        remember?.('unknown')
        throw new ReportFailure('unknown')
      },
      () => {},
    )
  const svc = create()
  await svc.command({ action: 'take', ref, config })
  expect((await svc.command({ action: 'run', ref }))[0].status).toBe('结果待核对')
  await svc.close()
  const next = create()
  expect((await next.command({ action: 'run', ref }))[0].status).toBe('已汇报')
  expect({ sends, checks }).toEqual({ sends: 1, checks: 1 })
  await next.close()
})

it.each(['status', 'configuration'])(
  'keeps the scheduled run and reconciles its receipt after disconnect during %s',
  async (phase) => {
    const root = folder()
    const row = () =>
      JSON.parse(readFileSync(join(root, 'daily-reporting/projects.json'), 'utf8'))[0]
    const sent: string[] = []
    let disconnect = false
    let initial = ''
    const drop = () => {
      initial = row().pending.runId
      runtime.projectFiles!.notify((target) => target.endpointId === ref.endpointId, true)
    }
    const provider = {
      getStatus: async () => {
        if (disconnect && phase === 'status') drop()
        return { ref, state: 'online' }
      },
      readFile: vi.fn(async ({ path }: { path: string }) => {
        if (disconnect && phase === 'configuration') drop()
        return { success: true, file: { path, complete: true, content: JSON.stringify(config) } }
      }),
    }
    const runtime = {
      credentialService: { resolveCredential: () => ({ token: 'fixture' }) },
      codexHostRemoteProvider: provider,
    } as unknown as CclinkStudioRuntimeState
    runtime.projectFiles = new ProjectFiles(runtime.fileService!, {
      provider: () => runtime.codexHostRemoteProvider,
      accountId: () => undefined,
    })
    const service = new ProjectDailyReportService(
      root,
      () => [ref],
      async (_, job, signal, session, remember) => {
        if (job.action === 'bind') return { config }
        if (job.action === 'read' || session)
          return remoteReport(runtime, ref, job, signal, session)
        sent.push(job.runId!)
        remember!('thread')
        throw new ReportFailure('unknown')
      },
      () => {},
    )
    try {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2027, 0, 1, 12))
      await service.command({ action: 'bind', ref, config })
      nextDay()
      disconnect = true
      provider.readFile.mockClear()
      await service.catchUp()
      const retry = Date.now() + 60000
      expect(row()).toMatchObject({
        failure: 'waiting-host',
        status: '等待主机上线',
        nextRetryAt: retry,
        attempts: 0,
        pending: { runId: initial },
      })
      expect(initial).toBeTruthy()
      expect(service.flow.nextWakeAt?.()).toBe(retry)
      expect(provider.readFile).toHaveBeenCalledTimes(phase === 'status' ? 0 : 1)
      disconnect = false
      vi.setSystemTime(retry - 1)
      await service.catchUp()
      expect(sent).toEqual([])
      vi.setSystemTime(retry)
      service.flow.onWake?.(retry)
      await service.catchUp()
      expect(sent).toEqual([initial])
      expect(row().pending).toMatchObject({ runId: initial, session: 'thread', verifyOnly: true })
      const receipt = {
        ...config,
        runId: initial,
        reportDate: row().pending.date,
        reportedAt: 'today',
      }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({
            encoding: 'base64',
            content: Buffer.from(JSON.stringify(receipt)).toString('base64'),
          }),
        ),
      )
      vi.setSystemTime(row().nextRetryAt)
      await service.catchUp()
      expect(row().status).toBe('已汇报')
      expect(row().pending).toBeUndefined()
      expect(service.flow.nextWakeAt?.()).toBeUndefined()
      expect(sent).toEqual([initial])
    } finally {
      vi.unstubAllGlobals()
      await service.close()
    }
  },
)
