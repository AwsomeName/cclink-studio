import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { binding, type DailyCommand, type DailyRow } from '../../shared/daily-report'
import { workspaceRefKey, type ProjectRef } from '../../shared/workspace-ref'
import { scheduleDay, type BuiltInDailyFlow } from '../scheduled-task/built-in-daily-flow'
import type { Job, RegisteredProject, Result } from './host'

export type Entry = DailyRow & {
  disablePending?: boolean
  day?: string
  attempts?: number
  nextRetryAt?: number
  failure?: 'waiting-host' | 'network' | 'permanent' | 'unverified'
  pending?: { startedAt?: number; runId: string; date: string; session?: string }
}
export type Execute = (
  ref: ProjectRef,
  job: Job,
  signal: AbortSignal,
  session?: string,
  remember?: (id: string) => void,
) => Promise<Result>
const key = (ref: ProjectRef) => workspaceRefKey(ref)!
const host = (ref: ProjectRef) =>
  ref.kind === 'local' ? 'local' : ref.transport + ':' + ref.endpointId
const sessionLifetime = 30 * 60_000
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
function date(offset = 0) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  return scheduleDay(zone(), d.getTime())
}
function message(e: unknown) {
  const s = e instanceof Error ? e.message : ''
  return /^(读取日报失败|仓库不存在|AI 采编|主机未安装 Node|暂无已生成的日报|gh$|gh-missing$|网络暂时不可用|项目标识|远程文件|结果待核对|远端汇报|主机没有|汇报仓库已变更|不是私有|当前账号|项目配置|汇报配置|项目已变化|请选择 Git|日报为空|项目记录|汇报过长|等待主机上线|远端仍在运行|请重新绑定|汇报分支|主机未|汇报记录|每日汇报已关闭)/.test(
    s,
  )
    ? s
    : '操作失败，请检查主机与仓库权限'
}
export class ProjectDailyReportService {
  private entries = new Map<string, Entry>()
  private file: string
  private stop = new AbortController()
  private active = new Set<string>()
  private queue: { host: string; start: () => void }[] = []
  private running = new Map<string, Promise<DailyRow>>()
  private sweep?: Promise<void>

  constructor(
    root: string,
    private refs: () => ProjectRef[],
    private execute: Execute,
    private refresh: () => void,
    private changed: () => void = () => {},
    private fixed: (ref: ProjectRef) => boolean = () => false,
    private cachedRegistry: (repo: string) => Promise<RegisteredProject[] | undefined> = async () =>
      undefined,
  ) {
    const dir = join(root, 'daily-reporting')

    this.file = join(dir, 'projects.json')
    try {
      for (const row of JSON.parse(readFileSync(this.file, 'utf8')) as Entry[]) {
        if (row.config) binding.parse(row.config)
        this.entries.set(key(row.ref), row)
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.entries.clear()
    }
  }
  private save(row: Entry) {
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const next = new Map(this.entries).set(key(row.ref), row)
    writeFileSync(this.file + '.tmp', JSON.stringify([...next.values()]), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.entries = next
    this.changed()
  }
  private pump() {
    while (this.active.size < 3) {
      const i = this.queue.findIndex((x) => !this.active.has(x.host))
      if (i < 0) return
      const item = this.queue.splice(i, 1)[0]
      this.active.add(item.host)
      item.start()
    }
  }
  private async serial<T>(ref: ProjectRef, fn: (signal: AbortSignal) => Promise<T>) {
    const h = host(ref)
    await new Promise<void>((start) => {
      this.queue.push({ host: h, start })
      this.pump()
    })
    try {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(1200000)])
      signal.throwIfAborted()
      return await fn(signal)
    } finally {
      this.active.delete(h)
      this.pump()
    }
  }
  private async read(ref: ProjectRef, signal: AbortSignal, wake = false): Promise<Entry> {
    const old = this.entries.get(key(ref))
    if (old?.disablePending) return old
    const { config } = await this.execute(ref, { action: 'read', wake }, signal)
    const current = this.entries.get(key(ref))
    if (current && current !== old) return current
    if (config) binding.parse(config)
    if (
      old &&
      old.ref.path === ref.path &&
      old.config?.repo === config?.repo &&
      old.config?.projectId === config?.projectId &&
      old.config?.enabled === config?.enabled
    )
      return old
    const error =
      old?.config && !config
        ? '汇报配置已丢失，请重新绑定'
        : old?.config && config && old.config.repo !== config.repo
          ? '汇报仓库已变更为 ' + config.repo + '，请重新确认'
          : undefined
    const row: Entry = {
      ref,
      config,
      owned: false,
      error,
      status: error ? (config ? '失败' : '配置已丢失') : undefined,
    }
    if (old || config || ref.kind === 'remote') this.save(row)
    return row
  }
  private run(ref: ProjectRef, manual: boolean): Promise<DailyRow> {
    const id = key(ref)
    const prior = this.running.get(id)
    if (prior) {
      // A manual click during an automatic reconciliation must not be swallowed.
      const pending = this.entries.get(id)?.pending
      if (manual && pending?.session)
        return prior.then((result) =>
          this.entries.get(id)?.pending?.runId === pending.runId ? this.run(ref, true) : result,
        )
      return prior
    }
    const task = this.serial(ref, async (signal) => {
      let row = this.entries.get(id) ?? { ref }
      try {
        if (!row.owned || !row.config?.enabled) return { ...row, error: '请重新绑定项目' }
        const today = date()
        if (!manual && !this.due(row, Date.now())) return row
        row = {
          ...row,
          day: today,
          attempts: manual || row.day !== today ? 0 : (row.attempts ?? 0),
          nextRetryAt: undefined,
          failure: undefined,
        }
        if (row.pending && manual && !row.pending.session) row.pending = undefined
        for (;;) {
          if (!row.pending && row.owned) {
            row.sessionId = undefined
            row.pending = {
              startedAt: Date.now(),
              runId: randomUUID(),
              date: date(manual ? 0 : -1),
            }
          }
          this.save(row)
          if (row.pending && !row.pending.session && !manual && row.pending.date < date(-1)) {
            row.pending.date = date(-1)
            this.save(row)
          }
          if (!row.pending?.session) row = await this.read(ref, signal, true)
          if (!row.owned || !row.config?.enabled || !row.pending)
            throw Error(row.error ?? '项目配置已变更，请重新确认')
          const { runId, date: day, session } = row.pending
          const result = await this.execute(
            ref,
            {
              action: 'run',
              config: row.config,
              date: day,
              runId,
              ...(session
                ? {
                    replaceSession:
                      manual || Date.now() - (row.pending.startedAt ?? 0) >= sessionLifetime,
                  }
                : {}),
              startISO: new Date(day + 'T00:00:00').toISOString(),
              timezone: zone(),
            },
            signal,
            session,
            (id) => {
              if (row.pending && this.entries.get(key(ref))?.owned) {
                row.sessionId = id
                row.pending.session = id
                this.save(row)
              }
            },
          )
          // A recovered receipt may only cover the day before the interrupted dispatch.
          const latest = this.entries.get(id)
          if (latest && !latest.owned) return latest
          if (session && (result.retryDispatch || (result.coveredThrough ?? day) < date(-1))) {
            row.pending = undefined
            continue
          }
          row = {
            ...row,
            sessionId: undefined,
            reportedAt: result.reportedAt,
            status: result.status,
            error: undefined,
            day: today,
            attempts: 0,
            notice: result.notice,
            pending: undefined,
          }
          break
        }
      } catch (e) {
        const latest = this.entries.get(id)
        if (latest && !latest.owned) return latest
        if (this.stop.signal.aborted && row.pending) {
          this.save({ ...row, nextRetryAt: undefined })
          return row
        }
        const error = message(e)
        const waiting = error === '等待主机上线' || error === '远端仍在运行'
        const network =
          error === '网络暂时不可用' ||
          error.startsWith('AI 采编') ||
          error.startsWith('远端汇报暂不可用')
        const uncertain =
          error.startsWith('结果待核对') ||
          (!!row.pending?.session &&
            (signal.aborted ||
              (waiting && Date.now() - (row.pending.startedAt ?? 0) >= sessionLifetime)))
        const attempts = (row.attempts ?? 0) + (waiting && !uncertain ? 0 : 1)
        const expires = (row.pending?.startedAt ?? 0) + sessionLifetime
        const retry = !uncertain && (waiting || (network && attempts < 5))
        row = {
          ...row,
          day: row.day ?? date(),
          attempts,
          ...(/^(项目配置|汇报配置已丢失|汇报仓库已变更)/.test(error) ? { owned: false } : {}),
          error:
            uncertain && signal.aborted
              ? '结果待核对：远端汇报已中断'
              : uncertain && waiting
                ? '结果待核对：等待远端会话完成'
                : error,
          status: error.startsWith('汇报配置已丢失')
            ? '配置已丢失'
            : uncertain
              ? '结果待核对'
              : waiting
                ? '等待主机上线'
                : '失败',
          failure: uncertain
            ? 'unverified'
            : waiting
              ? 'waiting-host'
              : network
                ? 'network'
                : 'permanent',
          pending: retry || uncertain ? row.pending : undefined,
          nextRetryAt: uncertain
            ? Date.now() + 60000 * Math.min(60, 2 ** Math.min(6, attempts - 1))
            : retry
              ? Date.now() + 60000 * (waiting ? 1 : 2 ** (attempts - 1))
              : undefined,
        }
        if (row.pending?.session && row.nextRetryAt && expires > Date.now())
          row.nextRetryAt = Math.min(row.nextRetryAt, expires)
      }
      const current = this.entries.get(id)
      if (current && !current.owned) return current
      this.save(row)
      if (row.nextRetryAt) this.refresh()
      return row
    }).finally(() => this.running.delete(id))
    this.running.set(id, task)
    return task
  }
  private readonly syncing = new Map<string, Promise<DailyRow>>()
  private syncOff(row: Entry) {
    const { ref, config } = row,
      id = key(ref)
    const prior = this.syncing.get(id)
    if (prior) return prior
    const task = this.serial(ref, async (signal) => {
      if (this.entries.get(id) !== row) return this.entries.get(id)!
      try {
        await this.execute(ref, { action: 'bind', config, wake: true }, signal)
        const result = await this.execute(ref, { action: 'read' }, signal)
        if (
          !result.config ||
          result.config.enabled ||
          result.config.repo !== config?.repo ||
          result.config.projectId !== config.projectId
        )
          throw Error('项目配置已变更，请重新确认')
        row = { ...row, disablePending: false, notice: undefined, nextRetryAt: undefined }
      } catch (e) {
        const error = message(e)
        const retry = ['等待主机上线', '网络暂时不可用'].includes(error) || this.stop.signal.aborted
        row = {
          ...row,
          disablePending: retry,
          nextRetryAt: retry ? Date.now() + 300000 : undefined,
          notice: retry ? '本机定时已关闭，等待主机同步' : '本机定时已关闭，主机配置尚未更新',
          error: retry ? undefined : error,
        }
      }
      this.save(row)
      return row
    }).finally(() => {
      this.syncing.delete(id)
      this.refresh()
    })
    this.syncing.set(id, task)
    return task
  }
  async command(input: DailyCommand): Promise<DailyRow[]> {
    if (input.action === 'list')
      return [...this.entries.values()]
        .filter(
          (x) => x.config || x.status === '配置已丢失' || x.error?.startsWith('汇报配置已丢失'),
        )
        .map(({ ref, config, status, reportedAt, error, owned, sessionId, pending }) => ({
          sessionId: sessionId ?? pending?.session,
          ref,
          config,
          status,
          reportedAt,
          error,
          owned,
        }))
    const refs = new Map(
      [...[...this.entries.values()].map((x) => x.ref), ...this.refs()].map((r) => [key(r), r]),
    )
    if (input.action === 'match' && input.ref) {
      const { ref, repo } = input
      if (refs.get(key(ref))?.path !== ref.path) throw Error('请先打开项目')
      if (this.fixed(ref)) return [{ ref }]
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
      try {
        const registry = await this.cachedRegistry(repo).catch(() => undefined)
        const { match } = await this.execute(ref, { action: 'match', repo, registry }, signal)
        return [{ ref, match }]
      } catch {
        // Background prefill: offline, non-Git and unauthorized all mean "no match".
        return [{ ref }]
      }
    }
    if (input.action === 'match')
      return Promise.all(
        [...refs.values()]
          .filter((ref) => !this.fixed(ref))
          .map(async (ref) => {
            const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(30000)])
            try {
              return {
                ref,
                ...(await this.execute(ref, { action: 'match', repo: input.repo }, signal)),
              }
            } catch (e) {
              return { ref, error: message(e) }
            }
          }),
      )
    const ref = input.ref
    if (refs.get(key(ref))?.path !== ref.path) throw Error('请先打开项目')
    if (input.action === 'run') return [await this.run(ref, true)]
    const old = this.entries.get(key(ref))
    if (input.action === 'read' || input.action === 'preview') {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(30000)])
      try {
        if (input.action === 'read') return [await this.read(ref, signal)]
        if (!old?.config) return [{ ref, error: '暂无已生成的日报' }]
        return [
          { ref, ...(await this.execute(ref, { action: 'preview', config: old.config }, signal)) },
        ]
      } catch (e) {
        return [
          input.action === 'preview'
            ? {
                ref,
                error:
                  e instanceof Error && e.message === 'not-found'
                    ? '暂无已生成的日报'
                    : signal.aborted
                      ? '网络暂时不可用'
                      : message(e),
              }
            : { ...this.entries.get(key(ref)), ref, error: message(e) },
        ]
      }
    }
    if (!('config' in input)) throw Error('请重新绑定')
    const config = input.config
    if (
      input.action === 'bind' &&
      !config.enabled &&
      ref.kind === 'remote' &&
      old?.config?.repo === config.repo &&
      old.config.projectId === config.projectId
    ) {
      const off: Entry = {
        ref,
        config,
        owned: false,
        disablePending: true,
        reportedAt: old.reportedAt,
        day: old.day,
        status: old.status,
        nextRetryAt: Date.now(),
        notice: '本机定时已关闭，等待主机同步',
      }
      this.save(off)
      this.refresh()
      if (this.active.has(host(ref))) {
        void this.syncOff(off).catch(() => {})
        return [off]
      }
      return [await this.syncOff(off)]
    }
    return [
      await this.serial(ref, async (signal) => {
        let sessionId: string | undefined
        try {
          const previous = this.entries.get(key(ref))
          const keep =
            previous?.config?.repo === config.repo &&
            previous.config.projectId === config.projectId &&
            ['已汇报', '昨日无新进展'].includes(previous.status ?? '')
          await this.execute(ref, { action: input.action, config }, signal, undefined, (id) => {
            sessionId = id
          })
          if (previous?.disablePending)
            this.save({ ...previous, disablePending: false, nextRetryAt: undefined })
          const verified = await this.read(ref, signal)
          if (
            config.repo !== verified.config?.repo ||
            config.projectId !== verified.config.projectId ||
            config.enabled !== verified.config.enabled
          )
            throw Error('项目配置已变更，请重新确认')
          const row: Entry = {
            ref,
            config,
            owned: config.enabled,
            reportedAt: keep ? previous.reportedAt : verified.reportedAt,
            day: keep ? previous.day : undefined,
            status: keep ? previous.status : undefined,
          }
          this.save(row)
          this.refresh()
          return row
        } catch (e) {
          return {
            ...this.entries.get(key(ref)),
            ref,
            error: message(e),
            ...(sessionId ? { sessionId, status: '失败' } : {}),
          }
        }
      }),
    ]
  }
  private due(row: Entry, now: number) {
    if (row.day !== date()) return true
    if (row.nextRetryAt !== undefined) return row.nextRetryAt <= now
    return !!row.pending
  }
  beforeRollup(flow: BuiltInDailyFlow, limit = 20 * 60000): BuiltInDailyFlow {
    return {
      ...flow,
      trigger: async (trigger, time) => {
        // Both scheduled occurrences may fire on the same wake. Never block the scheduler loop.
        let timer: ReturnType<typeof setTimeout>
        void Promise.race([
          this.catchUp().catch(() => {}),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, limit)
          }),
        ])
          .finally(() => clearTimeout(timer))
          .then(() => {
            if (!this.stop.signal.aborted) return flow.trigger(trigger, time)
          })
          .catch(() => {})
      },
    }
  }
  catchUp() {
    for (const row of this.entries.values())
      if (row.disablePending && (row.nextRetryAt ?? 0) <= Date.now())
        void this.syncOff(row).catch(() => {})
    if (!this.sweep)
      this.sweep = Promise.all(
        [...this.entries.values()]
          .filter(
            (x) =>
              x.owned &&
              x.config?.enabled &&
              (this.running.has(key(x.ref)) || this.due(x, Date.now())),
          )
          .map((x) => this.run(x.ref, false)),
      )
        .then(() => {})
        .finally(() => {
          this.sweep = undefined
        })
    return this.sweep
  }
  readonly flow: BuiltInDailyFlow = {
    id: 'project-daily-reporting',
    readSchedule: async () =>
      [...this.entries.values()].some((x) => x.owned)
        ? { time: '00:00', timezone: zone(), catchUp: true }
        : null,
    trigger: async () => {
      void this.catchUp().catch(() => {})
    },
    nextWakeAt: () =>
      [...this.entries.values()]
        .filter(
          (x) =>
            (x.owned || x.disablePending) &&
            !this.syncing.has(key(x.ref)) &&
            !this.running.has(key(x.ref)),
        )
        .flatMap((x) => (x.nextRetryAt ? [x.nextRetryAt] : []))
        .sort((a, b) => a - b)[0],
    onWake: (now) => {
      for (const row of this.entries.values())
        if (row.disablePending && row.nextRetryAt && row.nextRetryAt <= now)
          void this.syncOff(row).catch(() => {})
        else if (row.owned && row.nextRetryAt && row.nextRetryAt <= now)
          void this.run(row.ref, false).catch(() => {})
    },
  }
  async close() {
    this.stop.abort()
    await Promise.allSettled([...this.running.values(), ...this.syncing.values()])
  }
}
