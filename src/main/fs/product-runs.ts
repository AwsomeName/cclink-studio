import { preserveLegacySignoffs } from './product-signoffs'
import { dirname, join } from 'node:path'
import { ProductTreeChange } from './product-tree-change'
import type { SessionOpenCoordinator } from '../agent/session-open-coordinator'
import {
  withProductFeatureLock,
  isRecord,
  readJsonFileStrict,
  resolveSafeSubdir,
  type JsonRecord,
} from './product-fs-guard'

export const unreported = '已结束，未回传'
export const unknownRun = '运行待核对'
export interface ProductTask {
  kind: 'develop' | 'redraw' | 'cases' | 'iterate'
  iterate?: {
    action: 'repair' | 'retest' | 'compare' | 'install'
    device?: string
    baseline: string
    screens: string[]
    cases: string[]
    issues: string[]
  }
  caseScope?: ReadonlyMap<string, string>
  workspacePath: string
  productReal: string
  featurePath: string
  jobId: string
  screenId?: string
  members?: { featurePath: string; jobId: string }[]
}
export type ProductBinding = ProductTask & { conversationId: string; runId: string }

export function runFields(job: JsonRecord) {
  return {
    ...(typeof job.conversationId === 'string' ? { conversationId: job.conversationId } : {}),
    ...(typeof job.runId === 'string' ? { runId: job.runId } : {}),
    ...(typeof job.reportedAt === 'string' ? { reportedAt: job.reportedAt } : {}),
  }
}

// Only the host can issue a binding. Disk ids alone never authorize abort or report.
// Run state stays in AgentRuntimeStateStore, product results stay in the feature ledger.
export class ProductRuns {
  private readonly preparing = new Set<string>()
  private readonly issued = new Map<string, ProductBinding>()
  constructor(
    readonly sessions: SessionOpenCoordinator,
    readonly device?: () =>
      | {
          serial: string
          capture: () => Promise<{ png: Buffer; logcat: string }>
          acquire: (owner: string) => Promise<void>
          release: (owner: string) => Promise<void>
        }
      | undefined,
  ) {}

  private readonly releases = new Map<string, () => Promise<void>>()
  releaseMirror(runId: string) {
    const release = this.releases.get(runId)
    this.releases.delete(runId)
    void release?.().catch(() => {})
  }

  private status(b: ProductBinding) {
    return this.sessions.backgroundStatus(b.workspacePath, b.conversationId, b.runId)
  }
  current(id: string, runId: string, path: string) {
    const b = this.issued.get(id)
    if (b?.runId === runId && b.workspacePath === path && this.status(b) === 'running') return b
    return undefined
  }
  // A UI cancel holds the product lock while abort drains pending tool calls.
  // Release a waiting call on abort, and never let its queued callback write later.
  async withReportLock<T>(
    binding: ProductBinding,
    featureReal: string,
    signal: AbortSignal | undefined,
    write: () => Promise<T>,
  ) {
    if (!signal) return withProductFeatureLock(binding.productReal, featureReal, write)
    signal.throwIfAborted()
    let abort: () => void
    const stopped = new Promise<never>((_, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
    })
    const locked = withProductFeatureLock(binding.productReal, featureReal, async () => {
      signal.removeEventListener('abort', abort)
      signal.throwIfAborted()
      return write()
    })
    try {
      return await Promise.race([locked, stopped])
    } finally {
      signal.removeEventListener('abort', abort!)
    }
  }

  assertReport(binding: ProductBinding, job: JsonRecord) {
    const { conversationId, runId, workspacePath } = binding
    if (
      this.current(conversationId, runId, workspacePath) !== binding ||
      job.conversationId !== conversationId ||
      job.runId !== runId ||
      job.reportedAt
    )
      throw Error('任务已结束或回传身份不符')
  }
  assertAvailable(task: ProductTask) {
    for (const [id, b] of this.issued) {
      if (b.productReal !== task.productReal) continue
      const status = this.status(b)
      if (status !== 'running' && status !== 'cancelling') {
        this.issued.delete(id)
        continue
      }
      if (task.kind === 'cases' && b.kind === 'cases' && b.featurePath === task.featurePath)
        throw Error('本功能已有验收清单任务运行中')
      if (
        task.kind === 'iterate' &&
        b.kind === 'iterate' &&
        (task.featurePath === b.featurePath ||
          (task.iterate?.device && b.iterate?.device === task.iterate.device))
      )
        throw Error('已有实机迭代任务运行中')
      const writesCode = (t: ProductTask) => t.kind === 'develop' || t.iterate?.action === 'repair'
      if (writesCode(task) && writesCode(b))
        throw Error('本项目已有写码开发任务运行中，请先完成或取消该任务')
      if (
        task.kind === 'redraw' &&
        b.featurePath === task.featurePath &&
        b.screenId === task.screenId
      )
        throw Error('本页已有重画任务运行中')
    }
  }

  // Called inside the product root lock, including the initial durable queue write.
  async dispatch(
    task: ProductTask,
    job: JsonRecord,
    title: string,
    prompt: string,
    save: (assertCurrent?: () => void) => Promise<void>,
    assertCurrent?: () => void,
  ) {
    this.assertAvailable(task)
    for (const key of ['conversationId', 'runId', 'reportedAt', 'completedAt', 'evidence'])
      delete job[key]
    job.background = true
    const pending = task.members?.map((m) => m.jobId) ?? [task.jobId]
    for (const id of pending) this.preparing.add(id)
    try {
      await save(assertCurrent)
      const field = task.kind === 'redraw' ? 'state' : 'status'
      try {
        assertCurrent?.()
        const device = task.iterate?.device ? this.device?.() : undefined
        if (task.iterate?.device && device?.serial !== task.iterate.device)
          throw Error('真机已切换')
        const owner = 'agent:' + task.jobId
        if (device) await device.acquire(owner).catch(() => {}) // ADB-only fallback
        try {
          assertCurrent?.()
          if (device && this.device?.()?.serial !== device.serial)
            throw Error('投屏连接期间真机已切换')
          await this.sessions.startBackgroundSession(
            task.workspacePath,
            title,
            prompt,
            (conversationId, runId) => {
              const binding = { ...task, conversationId, runId }
              this.issued.set(conversationId, binding)
              if (device) this.releases.set(runId, () => device.release(owner))
              Object.assign(job, { conversationId, runId })
            },
          )
        } catch (error) {
          if (device && !job.runId) await device.release(owner)
          throw error
        }
        job[field] =
          task.kind === 'develop' ? '开发中' : task.kind === 'cases' ? '写作中' : 'running'
        await save()
      } catch (error) {
        const reason = error instanceof Error ? error.message : '启动失败'
        if (typeof job.conversationId === 'string') {
          const b = this.issued.get(job.conversationId)
          if (b && this.status(b)) await this.cancel(task, job)
          this.releaseMirror(String(job.runId))
          this.issued.delete(job.conversationId)
        }
        job[field] = '执行失败'
        job.detail = '后台派发失败，' + reason.slice(0, 500)
        await save()
        throw Error(String(job.detail))
      }
    } finally {
      for (const id of pending) this.preparing.delete(id)
    }
  }

  async cancel(task: ProductTask, job: JsonRecord) {
    if (!job.background && !job.runId) return
    const b = typeof job.conversationId === 'string' && this.issued.get(job.conversationId)
    if (
      !b ||
      b.runId !== job.runId ||
      b.workspacePath !== task.workspacePath ||
      b.kind !== task.kind ||
      b.productReal !== task.productReal ||
      !(b.members ?? [b]).some(
        (m) => m.jobId === task.jobId && m.featurePath === task.featurePath,
      ) ||
      b.screenId !== task.screenId
    )
      throw Error('无法核对后台任务归属，请刷新')
    await this.sessions.stopBackgroundSession(b.workspacePath, b.conversationId, b.runId)
    this.releaseMirror(b.runId)
    return b.members
  }

  // Project a terminal turn even if the app quit before an MCP receipt. Never redispatch on read.
  reconcile(path: string, jobs: unknown, kind: ProductTask['kind']) {
    if (!isRecord(jobs)) return
    const field = kind === 'redraw' ? 'state' : 'status'
    for (const [id, job] of Object.entries(jobs)) {
      if (
        !isRecord(job) ||
        (!job.background && !job.runId) ||
        job.reportedAt ||
        !['排队中', '开发中', '写作中', 'queued', 'running'].includes(String(job[field]))
      )
        continue
      if (this.preparing.has(String(job.turnId ?? job.jobId ?? id))) continue
      const { conversationId, runId } = runFields(job)
      const state =
        conversationId && runId && this.sessions.backgroundStatus(path, conversationId, runId)
      if (state === 'running' || state === 'cancelling') continue
      job[field] = state ? unreported : unknownRun
    }
  }
}

export async function assertProductIdle(
  ws: string,
  features: Set<string>,
  pathKey: string,
  runs?: ProductRuns,
) {
  for (const path of features) {
    const feature = await resolveSafeSubdir(ws, path.split('/'), false)
    if (!feature) throw Error('功能目录已变化')
    const redraw = await readJsonFileStrict(feature, ['runs', '1-define'], 'redraw.json')
    runs?.reconcile(pathKey, redraw, 'redraw')
    if (Object.values(redraw).some((job) => isRecord(job) && job.state === 'running'))
      throw Error(path + ' 正在重画，请先停止任务')
    for (const [station, file] of [
      ['2-develop', 'screens.json'],
      ['3-cases', 'authoring.json'],
      ['4-iterate', 'screens.json'],
      ['4-iterate', 'station.json'],
    ]) {
      const state = await readJsonFileStrict(feature, ['runs', station], file)
      if (station === '3-cases') runs?.reconcile(pathKey, { authoring: state }, 'cases')
      if (station === '4-iterate') runs?.reconcile(pathKey, state.jobs, 'iterate')
      if (station === '2-develop') runs?.reconcile(pathKey, state.jobs, 'develop')
      if (state.jobs !== undefined && !isRecord(state.jobs))
        throw Error('任务状态格式异常，请先核对 ' + path)
      const jobs = isRecord(state.jobs) ? Object.values(state.jobs) : []
      for (const job of [state, ...jobs]) {
        if (!isRecord(job)) throw Error('任务记录损坏，请先核对 ' + path)
        if (
          ['排队中', '开发中', '待审查', '写作中', '检查中', 'running'].includes(String(job.status))
        )
          throw Error(path + ' 有任务' + job.status + '，请先停止任务再操作')
      }
    }
  }
}

// Reuse the product journal when a single state transition spans multiple files.
export async function saveProductRecords(
  productReal: string,
  entries: [string, JsonRecord | string | Uint8Array][],
  check = () => {},
) {
  const change = new ProductTreeChange(dirname(productReal), check)
  await change.run(async () => {
    for (const [file, data] of entries) {
      // 归档只能排他新建。ProductTreeChange 在暂存与发布两次核验目标不存在。
      const previous = file.includes('/runs/4-iterate/signoffs/')
        ? undefined
        : await change.revision(file)
      const ledger = '/runs/4-iterate/screens.json'
      if (previous && file.endsWith(ledger)) {
        const feature = file.slice(0, -ledger.length)
        await preserveLegacySignoffs(change, join(dirname(productReal), feature), feature)
      }
      await change.write(
        file,
        typeof data === 'string' || data instanceof Uint8Array
          ? data
          : JSON.stringify(data, null, 2) + '\n',
        previous ? file : undefined,
        previous,
      )
    }
  })
}
