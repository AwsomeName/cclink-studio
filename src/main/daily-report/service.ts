import { z } from 'zod'
import { diagnostic, ReportFailure, withSignal } from './diagnostic'
import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  binding,
  dailyRef,
  type DailyRows,
  type Binding,
  type DailyCommand,
  type DailyRow,
  type DailyProgress,
  type DailyUpdate,
} from '../../shared/daily-report'
import { dailyErrorLimit, dailyNoticeLimit, dailyUpdate } from '../../shared/daily-report-update'
import { workspaceRefKey, type ProjectRef } from '../../shared/workspace-ref'
import { scheduleDay, type BuiltInDailyFlow } from '../scheduled-task/built-in-daily-flow'
import type { Job, RegisteredProject, ReportProgress, Result } from './host'

const dayStamp = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine((v) => Number.isFinite(Date.parse(v)))
const entry = dailyUpdate
  .omit({ progress: true, failedTarget: true })
  .extend({
    ref: dailyRef,
    day: dayStamp.optional(),
    attempts: z.number().int().nonnegative().optional(),
    nextRetryAt: z.number().nonnegative().optional(),
    failure: z.enum(['waiting-host', 'network', 'permanent', 'unverified']).optional(),
    pending: z
      .object({
        startedAt: z.number().optional(),
        runId: z.string().min(1),
        date: dayStamp,
        session: z.string().min(1).optional(),
        verifyOnly: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((row) => !row.owned || row.config?.enabled)
  .refine((row) => !row.disablePending || row.config?.enabled === false)
export type Entry = z.infer<typeof entry>
export type Execute = (
  ref: ProjectRef,
  job: Job,
  signal: AbortSignal,
  session?: string,
  remember?: (id: string) => void,
  progress?: ReportProgress,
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
  const s = diagnostic(e, dailyErrorLimit + 1)
  return /^(读取日报失败|仓库不存在|AI 采编|主机未安装 Node|暂无已生成的日报|gh(?:：|$)|gh-missing(?:：|$)|网络暂时不可用|项目标识|远程文件|结果待核对|远端汇报|主机没有|汇报仓库已变更|不是私有|当前账号|项目配置|汇报配置|项目已变化|请选择 Git|日报为空|项目记录|汇报过长|等待主机上线|远端仍在运行|请重新绑定|汇报分支|主机未|汇报记录|每日汇报已关闭)/.test(
    s,
  )
    ? bounded(s, dailyErrorLimit)!
    : '操作失败：' + s.slice(0, 240)
}
function bounded(value: string | undefined, limit: number) {
  if (!value || value.length <= limit) return value
  return value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…'
}
export class ProjectDailyReportService {
  private entries = new Map<string, Entry>()
  private operations = new Map<
    string,
    { ref: ProjectRef; progress: DailyProgress; closing?: DailyProgress; localRun?: Entry }
  >()
  private bindingFailures = new Map<
    string,
    {
      ref: ProjectRef
      error: string
      sessionId?: string
      failedTarget: Pick<Binding, 'repo' | 'projectId'>
    }
  >()
  private warning?: string
  private storageBlocked = false
  private partialBackup?: string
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
    private changed: (row: DailyUpdate) => void = () => {},
    private fixed: (ref: ProjectRef) => boolean = () => false,
    private cachedRegistry: (repo: string) => Promise<RegisteredProject[] | undefined> = async () =>
      undefined,
  ) {
    const dir = join(root, 'daily-reporting')

    this.file = join(dir, 'projects.json')
    try {
      const original = readFileSync(this.file)
      const rows: unknown = JSON.parse(original.toString('utf8'))
      if (!Array.isArray(rows)) throw new SyntaxError()
      let damaged = false
      for (const raw of rows) {
        const row = entry.safeParse(raw)
        if (!row.success) {
          damaged = true
          continue
        }
        this.entries.set(key(row.data.ref), row.data)
      }
      if (damaged) this.backupPartial(original)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return
      if (e instanceof SyntaxError) {
        const backup = this.file + '.corrupt-' + Date.now()
        try {
          renameSync(this.file, backup)
          this.warning = '每日汇报配置损坏，已备份至 ' + backup
          return
        } catch {
          /* Never replace unreadable data. */
        }
      }
      this.storageBlocked = true
      this.warning = '每日汇报配置无法读取或备份，请检查文件权限'
    }
  }
  private backupPartial(source?: Buffer) {
    // Leave projects.json in place and recheck the same backup before the first replacement.
    try {
      const original = source ?? readFileSync(this.file)
      const backup = this.file + '.corrupt-' + createHash('sha256').update(original).digest('hex')
      if (this.partialBackup && this.partialBackup !== backup) throw Error('原件已变更')
      const existing = lstatSync(backup, { throwIfNoEntry: false })
      if (!existing) {
        writeFileSync(backup, original, { flag: 'wx', mode: 0o600, flush: true })
      } else if (!existing.isFile() || !readFileSync(backup).equals(original)) {
        throw Error('备份与原件不一致')
      }
      this.partialBackup = backup
      this.warning = '部分每日汇报配置损坏，已跳过异常记录，原件已备份至 ' + backup
    } catch {
      this.storageBlocked = true
      this.warning = '每日汇报配置备份失败，已停止写入，原件保留在 ' + this.file
    }
  }
  private save(row: Entry, notify = true) {
    if (this.partialBackup && !this.storageBlocked) this.backupPartial()
    if (this.storageBlocked) throw Error(this.warning)
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 })
    const next = new Map(this.entries).set(key(row.ref), row)
    writeFileSync(this.file + '.tmp', JSON.stringify([...next.values()]), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.partialBackup = undefined
    this.entries = next
    if (notify && !this.operations.has(key(row.ref))) this.changed(this.snapshot(row))
  }
  private snapshot(row: Entry): DailyUpdate {
    const id = key(row.ref)
    const failure = this.bindingFailures.get(id)
    const operation = this.operations.get(id)
    // The local run still owns its displayed binding until the queued close takes over.
    const { ref, config, status, reportedAt, error, notice, owned, sessionId, pending } =
      operation?.localRun ?? row
    return {
      ref,
      config,
      failedTarget: failure?.failedTarget,
      status: failure ? '失败' : status,
      reportedAt,
      error: bounded(failure?.error ?? error, dailyErrorLimit),
      notice: bounded(notice, dailyNoticeLimit),
      owned,
      disablePending: row.disablePending,
      sessionId: failure ? failure.sessionId : (sessionId ?? pending?.session),
      progress: operation?.closing
        ? { ...operation.progress, disableQueued: true }
        : operation?.progress,
    }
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
  private firstStep(ref: ProjectRef, action: DailyProgress['action']) {
    if (ref.kind === 'remote') {
      if (action !== 'run') return '连接远端主机'
      return this.entries.get(key(ref))?.pending?.session
        ? '核对上次远端汇报回执'
        : '连接远端主机并读取配置'
    }
    if (action === 'run') return '读取配置与上次汇报记录'
    return action === 'disable' ? '同步关闭配置' : '检查 Git 项目与配置文件'
  }
  private async serial(
    ref: ProjectRef,
    kind: DailyProgress['action'] | 'catchUp',
    fn: (signal: AbortSignal, progress: ReportProgress) => Promise<Entry>,
    target?: Binding,
  ): Promise<DailyUpdate> {
    const id = key(ref),
      h = host(ref)
    const action = kind === 'catchUp' ? 'run' : kind
    const skipCatchUp = () => {
      if (kind !== 'catchUp') return false
      const current = this.operations.get(id)
      return current?.progress.action === 'disable' || !!current?.closing
    }
    const sameHost = this.active.has(h)
    const queued = sameHost || this.active.size >= 3
    const prior = this.operations.get(id)
    const closingAfterRun = action === 'disable' && prior?.progress.action === 'run'
    const offset = queued && (!prior || closingAfterRun) ? 1 : 0
    const total = action === 'disable' && ref.kind === 'local' ? 2 : 4
    let finished = false
    const progress: ReportProgress = (step, count, label) => {
      if (finished) return
      const current = this.operations.get(id)
      const next = { action, target, step: step + offset, total: count + offset, label }
      if (step === 0 && closingAfterRun && current) {
        current.closing = next
      } else {
        const previous = current?.progress
        if (
          previous?.action === action &&
          previous.label === label &&
          previous.step === next.step &&
          previous.total === next.total
        )
          return
        this.operations.set(id, {
          ref,
          progress: next,
          closing: current?.closing,
          localRun: current?.localRun,
        })
      }
      this.bindingFailures.delete(id)
      this.changed(this.snapshot(this.entries.get(id) ?? { ref }))
    }
    // An automatic wake can queue behind a manual change to the same project.
    if (offset) progress(0, total, sameHost ? '等待同主机队列' : '等待可用执行名额')
    await new Promise<void>((resolve) => {
      this.queue.push({
        host: h,
        start: () => {
          // A preceding change may have disabled this project while the wake was queued.
          const row = this.entries.get(id)
          if (action !== 'run' || (row?.owned && row.config?.enabled && !skipCatchUp()))
            progress(1, total, this.firstStep(ref, action))
          resolve()
        },
      })
      this.pump()
    })
    let result: Entry | undefined
    try {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(1200000)])
      signal.throwIfAborted()
      result = skipCatchUp() ? (this.entries.get(id) ?? { ref }) : await fn(signal, progress)
    } finally {
      finished = true
      const operation = this.operations.get(id)
      // A hidden catch-up must not finish the close that owns the visible progress.
      this.active.delete(h)
      if (operation?.progress.action === action) {
        if (operation.closing) this.operations.set(id, { ref, progress: operation.closing })
        else this.operations.delete(id)
        this.changed(this.snapshot(result ?? this.entries.get(id) ?? { ref }))
      }
      this.pump()
    }
    return this.snapshot(result)
  }
  private async read(ref: ProjectRef, signal: AbortSignal, wake = false): Promise<Entry> {
    const old = this.entries.get(key(ref))
    if (old?.disablePending) return old
    const { config } = await withSignal(signal, this.execute(ref, { action: 'read', wake }, signal))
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
          pending.date < date() && !this.entries.get(id)?.pending && result.status === '已汇报'
            ? this.run(ref, true)
            : result,
        )
      return prior
    }
    const task = this.serial(ref, manual ? 'run' : 'catchUp', async (signal, progress) => {
      let row = this.entries.get(id) ?? { ref }
      try {
        if (!row.owned || !row.config?.enabled)
          return !manual || row.disablePending ? row : { ...row, error: '请重新绑定项目' }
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
          if (!row.pending?.session) {
            if (ref.kind === 'remote') progress(1, 4, '连接远端主机并读取配置')
            row = await this.read(ref, signal, true)
          }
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
              verifyOnly: row.pending.verifyOnly,
              ...(session
                ? {
                    replaceSession:
                      Date.now() - (row.pending.startedAt ?? Date.now()) >= sessionLifetime,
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
            progress,
          )
          // A recovered receipt may only cover the day before the interrupted dispatch.
          const latest = this.entries.get(id)
          if (latest && !latest.owned) return latest
          if (
            session &&
            (result.retryDispatch || (result.coveredThrough ?? day) < date(manual ? 0 : -1))
          ) {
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
            notice: bounded(result.notice, dailyNoticeLimit),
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
        const kind = e instanceof ReportFailure ? e.kind : undefined
        if (kind === 'unknown' && row.pending) row.pending.verifyOnly = true
        const active = kind === 'running' || error.startsWith('远端仍在运行')
        const waiting = active || kind === 'offline' || error.startsWith('等待主机上线')
        const network =
          kind === 'transient' ||
          error.startsWith('网络暂时不可用') ||
          error.startsWith('AI 采编') ||
          error.startsWith('远端汇报暂不可用')
        const uncertain =
          kind === 'unknown' ||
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
              : active
                ? '运行中'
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
    const task = this.serial(ref, 'disable', async (signal, progress) => {
      if (this.entries.get(id) !== row) return this.entries.get(id)!
      try {
        await this.execute(
          ref,
          { action: 'bind', config, wake: true },
          signal,
          undefined,
          (sessionId) => {
            row = { ...row, sessionId }
            this.save(row)
          },
          progress,
        )
        if (ref.kind === 'remote') progress(4, 4, '核验远端关闭配置')
        else progress(2, 2, '核验关闭配置')
        const result = await withSignal(signal, this.execute(ref, { action: 'read' }, signal))
        if (
          !result.config ||
          result.config.enabled ||
          result.config.repo !== config?.repo ||
          result.config.projectId !== config.projectId
        )
          throw Error('项目配置已变更，请重新确认')
        row = {
          ...row,
          disablePending: false,
          error: undefined,
          status: row.status === '失败' ? undefined : row.status,
          sessionId: undefined,
          notice: undefined,
          nextRetryAt: undefined,
        }
      } catch (e) {
        const error = message(e)
        const retry =
          /^(等待主机上线|网络暂时不可用|远端汇报暂不可用)/.test(error) || this.stop.signal.aborted
        row = {
          ...row,
          disablePending: true,
          status: '失败',
          nextRetryAt: retry ? Date.now() + 300000 : undefined,
          notice: retry ? '本机定时已关闭，等待主机同步' : '本机定时已关闭，主机配置尚未更新',
          error,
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
  async command(input: DailyCommand): Promise<DailyRows> {
    if (input.action === 'list') {
      const rows = new Map(this.entries)
      for (const [id, { ref }] of this.bindingFailures) if (!rows.has(id)) rows.set(id, { ref })
      for (const [id, { ref }] of this.operations) if (!rows.has(id)) rows.set(id, { ref })
      const list = [...rows.values()]
        .filter(
          (x) =>
            this.bindingFailures.has(key(x.ref)) ||
            this.operations.has(key(x.ref)) ||
            x.config ||
            x.status === '配置已丢失' ||
            x.error?.startsWith('汇报配置已丢失'),
        )
        .map((row) => this.snapshot(row))
      return this.warning ? Object.assign(list, { warning: this.warning }) : list
    }
    if (this.storageBlocked) throw Error(this.warning)
    const refs = new Map(
      [...[...this.entries.values()].map((x) => x.ref), ...this.refs()].map((r) => [key(r), r]),
    )
    if (input.action === 'match') {
      const { ref: single } = input
      if (single && refs.get(key(single))?.path !== single.path) throw Error('请先打开项目')
      if (single && this.fixed(single)) return [{ ref: single }]
      const targets = single ? [single] : [...refs.values()].filter((ref) => !this.fixed(ref))
      const rows: DailyRow[] = []
      const registry = await withSignal(
        AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)]),
        this.cachedRegistry(input.repo),
      ).catch(() => undefined)
      let next = 0
      const worker = async () => {
        while (next < targets.length) {
          const index = next++,
            ref = targets[index]
          const signal = AbortSignal.any([
            this.stop.signal,
            AbortSignal.timeout(single ? 15000 : 30000),
          ])
          try {
            const result = await withSignal(
              signal,
              this.execute(ref, { action: 'match', repo: input.repo, registry }, signal),
            )
            rows[index] = { ref, ...result }
          } catch (e) {
            rows[index] = single ? { ref } : { ref, error: message(e) }
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, worker))
      return rows
    }
    const ref = input.ref
    if (refs.get(key(ref))?.path !== ref.path) throw Error('请先打开项目')
    const id = key(ref)
    const old = this.entries.get(id)
    if (this.operations.has(id) && input.action !== 'preview') {
      const row = this.snapshot(old ?? { ref })
      if (input.action === 'read') return [row]
      const sameBinding =
        input.action === 'bind' &&
        !input.config.enabled &&
        input.config.repo === old?.config?.repo &&
        input.config.projectId === old.config.projectId
      if (
        row.progress?.action !== 'run' ||
        row.progress.disableQueued ||
        (input.action !== 'run' && !sameBinding)
      )
        return [{ ...row, error: '该项目正在执行每日汇报操作' }]
    }
    if (input.action === 'run') return [await this.run(ref, true)]
    if (input.action === 'read' || input.action === 'preview') {
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(30000)])
      try {
        if (input.action === 'read') return [this.snapshot(await this.read(ref, signal))]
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
            : this.snapshot({ ...this.entries.get(id), ref, error: message(e) }),
        ]
      }
    }
    if (!('config' in input)) throw Error('请重新绑定')
    const config = input.config
    if (
      input.action === 'bind' &&
      !config.enabled &&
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
      const operation = this.operations.get(id)
      const closingLocalRun = ref.kind === 'local' && operation?.progress.action === 'run'
      this.save(off, false)
      if (closingLocalRun) operation.localRun = old
      this.refresh()
      if (!closingLocalRun && (this.active.has(host(ref)) || this.active.size >= 3)) {
        void this.syncOff(off).catch(() => {})
        return [this.snapshot(off)]
      }
      return [await this.syncOff(off)]
    }
    const action = input.action === 'take' ? 'take' : config.enabled ? 'enable' : 'disable'
    return [
      await this.serial(
        ref,
        action,
        async (signal, progress) => {
          let sessionId: string | undefined
          try {
            const previous = this.entries.get(key(ref))
            const keep =
              previous?.config?.repo === config.repo &&
              previous.config.projectId === config.projectId &&
              ['已汇报', '昨日无新进展'].includes(previous.status ?? '')
            await this.execute(
              ref,
              { action: input.action, config },
              signal,
              undefined,
              (id) => {
                sessionId = id
              },
              progress,
            )
            if (ref.kind === 'remote')
              progress(4, 4, config.enabled ? '核验远端项目配置' : '核验远端关闭配置')
            else if (!config.enabled) progress(2, 2, '核验关闭配置')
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
              day: date(),
              status: keep ? previous.status : undefined,
            }
            this.save(row)
            this.refresh()
            return row
          } catch (e) {
            this.bindingFailures.set(id, {
              ref,
              failedTarget: { repo: config.repo, projectId: config.projectId },
              error: bounded(message(e), dailyErrorLimit)!,
              sessionId,
            })
            return this.entries.get(id) ?? { ref }
          }
        },
        config,
      ),
    ]
  }
  private due(row: Entry, now: number) {
    if (row.day !== date()) return true
    if (row.nextRetryAt !== undefined) return row.nextRetryAt <= now
    return !!row.pending
  }
  hasRunningReports() {
    return (
      this.running.size > 0 ||
      [...this.entries.values()].some(
        (row) =>
          row.owned &&
          row.status === '运行中' &&
          !!row.pending?.session &&
          Date.now() - (row.pending.startedAt ?? 0) < sessionLifetime,
      )
    )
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
  private scheduledEntries() {
    return this.storageBlocked ? [] : [...this.entries.values()]
  }
  catchUp() {
    const rows = this.scheduledEntries()
    for (const row of rows)
      if (row.disablePending && (row.nextRetryAt ?? Infinity) <= Date.now())
        void this.syncOff(row).catch(() => {})
    if (!this.sweep)
      this.sweep = Promise.all(
        rows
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
      this.scheduledEntries().some((x) => x.owned)
        ? { time: '00:00', timezone: zone(), catchUp: true }
        : null,
    trigger: async () => {
      void this.catchUp().catch(() => {})
    },
    nextWakeAt: () =>
      this.scheduledEntries()
        .filter(
          (x) =>
            (x.owned || x.disablePending) &&
            !this.syncing.has(key(x.ref)) &&
            !this.running.has(key(x.ref)),
        )
        .flatMap((x) => (x.nextRetryAt ? [x.nextRetryAt] : []))
        .sort((a, b) => a - b)[0],
    onWake: (now) => {
      for (const row of this.scheduledEntries())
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
