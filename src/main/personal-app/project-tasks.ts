import { randomUUID } from 'node:crypto'
import { lstat, opendir, realpath } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { z } from 'zod'
import type {
  FrontendRequest,
  ProjectTaskId,
  ProjectTaskList,
  ProjectTaskRun,
} from '../../shared/ipc/personal-app'
import {
  snapshotSchema,
  taskIdSchema,
  taskRevisionSchema,
  workspaceTasks,
  ignoredTaskDirectories,
} from './workspace-task-definitions'
import { qualityReport, type QualityRun } from './quality-report'
import { digest, ProjectProblem, type AppChoice } from './personal-project'

type Command = Extract<FrontendRequest, { taskId: string } | { action: 'listTasks' }>
type Cancel = 'switch' | 'close' | 'exit' | 'manual'
const count = z.number().int().nonnegative().safe()
const runSchema = z
  .object({
    definition: snapshotSchema.optional(),
    report: qualityReport.optional(),
    results: z
      .array(z.object({ files: count, bytes: count, passed: z.boolean() }).strict())
      .max(12)
      .optional(),
    runId: z.string().uuid(),
    started: count,
    ended: count.optional(),
    phase: z.enum(['running', 'completed', 'cancelled', 'failed']),
    reason: z
      .enum([
        'switch',
        'close',
        'exit',
        'manual',
        'interrupted',
        'limit',
        'scan',
        'storage',
        'checks',
        'service',
        'timeout',
        'denied',
        'no_batch',
      ])
      .optional(),
    files: count,
    folders: count,
    bytes: count,
    diff: z.object({ added: count, changed: count, removed: count }).strict().optional(),
  })
  .strict()
const recordSchema = z
  .object({
    runs: z.array(runSchema).max(5),
    indexRevision: taskRevisionSchema.optional(),
    index: z.record(z.string().regex(/^[0-9a-f]{64}$/), z.string().max(64)).optional(),
  })
  .strict()
type RecordFile = z.infer<typeof recordSchema>
type Active = {
  root: string
  controller: AbortController
  record: RecordFile
  done?: Promise<void>
}
const ids = ['report', 'index'] as const
const recentIds = z.array(taskIdSchema).max(16)
const declaredId = (id: string): ProjectTaskId => `workspace:${id}`
class Limit extends Error {}

// Only Studio-owned metadata operations. No commands, working directories, file contents
// or output locations come from the renderer or the checked-out project.
async function scan(task: ProjectTaskId, active: Active, verify: () => Promise<void>) {
  const { root, controller, record } = active
  const signal = controller.signal
  const run = record.runs[0]
  const rules = run.definition?.checks
  const results = rules?.map(() => ({ files: 0, bytes: 0, passed: true }))
  const pending = [root]
  const index: Record<string, string> = {}
  const tracking = task === 'index' || run.definition?.trackChanges
  const previous = record.indexRevision === run.definition?.revision ? (record.index ?? {}) : {}
  let added = 0,
    changed = 0,
    visited = 0
  const check = () => {
    signal.throwIfAborted()
    if (Date.now() - run.started > 120000) throw new Limit()
  }
  while (pending.length) {
    check()
    const dir = pending.pop()!
    if ((await realpath(dir)) !== dir) throw Error()
    check()
    const stream = await opendir(dir)
    for await (const entry of stream) {
      check()
      if (++visited > 50000) throw new Limit()
      if (visited % 512 === 0) {
        await verify()
        check()
      }
      if (entry.name.startsWith('.') || entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (ignoredTaskDirectories.has(entry.name)) continue
        const prefix = relative(root, path).split(sep).join('/') + '/'
        if (
          !rules ||
          rules.some(
            ({ directory }) =>
              !directory ||
              prefix.startsWith(directory + '/') ||
              (directory + '/').startsWith(prefix),
          )
        ) {
          pending.push(path)
          run.folders++
        }
        continue
      }
      if (!entry.isFile()) continue
      const name = relative(root, path).split(sep).join('/')
      const matches = rules?.map(
        ({ directory, suffixes }) =>
          (!directory || name.startsWith(directory + '/')) &&
          (!suffixes || suffixes.some((suffix) => entry.name.endsWith(suffix))),
      )
      const stat = await lstat(path)
      check()
      if (!stat.isFile() || stat.isSymbolicLink() || (await realpath(path)) !== path) throw Error()
      check()
      run.files++
      run.bytes += stat.size
      if (!Number.isSafeInteger(run.bytes)) throw new Limit()
      if (matches && !matches.includes(true)) continue
      if (matches && results) {
        matches.forEach((matched, i) => {
          if (!matched) return
          results[i].files++
          results[i].bytes += stat.size
        })
      }
      if (tracking) {
        const key = digest(relative(root, path))
        const stamp = String(stat.size) + '/' + stat.mtimeMs
        index[key] = stamp
        if (previous[key] === undefined) added++
        else if (previous[key] !== stamp) changed++
      }
    }
  }
  await verify()
  check()
  if (rules && results) {
    rules.forEach(({ minFiles, maxFiles, maxBytes }, i) => {
      const row = results[i]
      row.passed =
        row.files >= (minFiles ?? 0) &&
        row.files <= (maxFiles ?? Infinity) &&
        row.bytes <= (maxBytes ?? Infinity)
    })
  }
  if (tracking) {
    const removed = Object.keys(previous).length - (Object.keys(index).length - added)
    return { results, index, diff: { added, changed, removed } }
  }
  return { results }
}

// Serialize registration and publication, not the scan. Leaving the workspace aborts
// synchronously, including while an initial record or an identity check is in flight.
export class ProjectTasks {
  private queue = Promise.resolve()
  private active = new Map<string, Active>()
  private unsaved = new Map<string, RecordFile>()
  constructor(private storage: AppChoice) {}
  private serialize<T>(fn: () => Promise<T>) {
    const next = this.queue.then(fn)
    this.queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
  hasReport(root: string) {
    return [...this.active.values()].some(
      (j) => j.root === root && !!j.record.runs[0].definition?.operation,
    )
  }
  leave(root: string | null, reason: Cancel) {
    for (const job of this.active.values())
      if (root === null || job.root === root) job.controller.abort(reason)
  }
  async drain() {
    await this.queue
    await Promise.all([...this.active.values()].map((job) => job.done))
    await this.queue
  }
  private async read(key: string) {
    const state = this.active.get(key)?.record ?? this.unsaved.get(key)
    if (state) return state
    const text = await this.storage.read(key)
    if (!text) return
    const record = recordSchema.parse(JSON.parse(text))
    const latest = record.runs[0]
    if (latest?.phase === 'running') {
      latest.phase = 'failed'
      latest.reason = 'interrupted'
      await this.storage.set(key, JSON.stringify(record))
    }
    return record
  }
  private async execute(
    key: string,
    task: ProjectTaskId,
    job: Active,
    verify: () => Promise<void>,
    generate?: QualityRun,
  ) {
    const definition = job.record.runs[0].definition
    let report: ProjectTaskRun['report']
    let result: Awaited<ReturnType<typeof scan>>
    let failure: ProjectTaskRun['reason']
    try {
      if (definition?.operation) {
        if (!generate) throw Error()
        const check = async () => {
          await verify()
          const { definitions } = await workspaceTasks(job.root)
          if (!definitions.some((d) => d.revision === definition.revision)) throw Error()
          await verify()
        }
        const response = await generate(definition.revision, job.controller.signal, check)
        if ('error' in response) failure = response.error
        else {
          await check()
          report = qualityReport.parse(response.report)
        }
      } else result = await scan(task, job, verify)
    } catch (e) {
      failure = definition?.operation ? 'service' : e instanceof Limit ? 'limit' : 'scan'
    }
    await this.serialize(async () => {
      const { record, controller } = job
      const run = record.runs[0]
      run.ended = Date.now()
      if (controller.signal.aborted) {
        run.phase = 'cancelled'
        run.reason = controller.signal.reason as Cancel
      } else if (failure) {
        run.phase = 'failed'
        run.reason = failure
      } else {
        if (report) run.report = report
        if (result?.results) run.results = result.results
        if (run.results?.some((row) => !row.passed)) {
          run.phase = 'failed'
          run.reason = 'checks'
        } else {
          run.phase = 'completed'
          if (result?.diff) run.diff = result.diff
        }
      }
      try {
        // Publish the new baseline and successful run together. A cancelled or
        // failed scan must never replace the last complete index.
        const next =
          run.phase === 'completed' && result?.index
            ? { ...record, index: result.index, indexRevision: run.definition?.revision }
            : record
        await this.storage.set(key, JSON.stringify(next))
      } catch {
        run.phase = 'failed'
        run.reason = 'storage'
        delete run.diff
        delete run.results
        delete run.report
        this.unsaved.set(key, record)
      } finally {
        this.active.delete(key)
      }
    })
  }
  handle(
    input: Command,
    generation: number,
    identity: string,
    verify: () => Promise<void>,
    generate?: QualityRun,
  ): Promise<ProjectTaskList> {
    return this.serialize(async () => {
      await verify()
      const root = input.workspacePath
      const keyFor = (id: ProjectTaskId) => JSON.stringify(['project-task-v1', identity, root, id])
      const { definitions, issue } = await workspaceTasks(root)
      // Keep started tasks discoverable after a checkout deletes or breaks the
      // manifest. Like the run records, this small directory lives outside Git.
      const directoryKey = JSON.stringify(['workspace-task-history-v1', identity, root])
      const recent = await this.storage.read(directoryKey)
      let history = recent ? recentIds.parse(JSON.parse(recent)) : []
      if (input.action !== 'listTasks') {
        const key = keyFor(input.taskId)
        const record = await this.read(key)
        await verify()
        if (input.action === 'addTask') {
          if (!record) await this.storage.set(key, JSON.stringify({ runs: [] }))
        } else if (input.action === 'cancelTask') {
          const job = this.active.get(key)
          if (!job || job.record.runs[0].runId !== input.runId)
            throw new ProjectProblem('本次任务已结束，请查看最新记录')
          job.controller.abort('manual')
        } else {
          const definition = definitions.find((d) => declaredId(d.id) === input.taskId)
          if (input.taskId !== 'report' && input.taskId !== 'index') {
            if (!definition || !('revision' in input) || input.revision !== definition.revision)
              throw new ProjectProblem('项目任务已变化，请重新检查并确认任务内容')
          } else if (!record) throw new ProjectProblem('请先添加托管任务')
          if (definition?.operation && !generate)
            throw new ProjectProblem('请先启动支持质量报告的管理端。旧版项目请用新副本验证。')
          if (this.active.has(key)) throw new ProjectProblem('任务正在运行')
          if (this.active.size >= 4) throw new ProjectProblem('最多同时运行 4 项任务，请稍后再试')
          if (definition) {
            const rest = history.filter((id) => id !== definition.id)
            history = [
              definition.id,
              ...rest.filter((id) => this.active.has(keyFor(declaredId(id)))),
              ...rest.filter((id) => !this.active.has(keyFor(declaredId(id)))),
            ].slice(0, 16)
            await this.storage.set(directoryKey, JSON.stringify(history))
            await verify()
          }
          const run: ProjectTaskRun = {
            ...(definition && { definition }),
            runId: randomUUID(),
            phase: 'running',
            started: Date.now(),
            files: 0,
            folders: 0,
            bytes: 0,
          }
          const next = { ...record, runs: [run, ...(record?.runs.slice(0, 4) ?? [])] }
          const job: Active = { root, record: next, controller: new AbortController() }
          this.active.set(key, job)
          try {
            await this.storage.set(key, JSON.stringify(next))
          } catch {
            this.active.delete(key)
            throw new ProjectProblem('任务记录写入失败，未启动任务')
          }
          this.unsaved.delete(key)
          job.done = this.execute(key, input.taskId, job, verify, generate)
        }
      }
      const items: ProjectTaskList['items'] = []
      const current = new Map(definitions.map((d) => [d.id, d]))
      for (const id of new Set([...current.keys(), ...history])) {
        const taskId = declaredId(id)
        const definition = current.get(id)
        const record = await this.read(keyFor(taskId))
        if (definition || record?.runs.length)
          items.push({ taskId, definition, runs: structuredClone(record?.runs ?? []) })
      }
      for (const taskId of ids) {
        const record = await this.read(keyFor(taskId))
        if (record) items.push({ taskId, runs: structuredClone(record.runs) })
      }
      await verify()
      return { generation, items, issue }
    })
  }
}
