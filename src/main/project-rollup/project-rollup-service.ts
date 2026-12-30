import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { readdir } from 'node:fs/promises'
import { localJournalDate, journalDay, standaloneJournal } from '../../shared/hub-journal'
import { defaultDiaryTimezone } from '../../shared/personal-diary-source'
import { diffLines } from '../../shared/diary-change-report'
import type { FixedSpaces } from '../../shared/ipc/workspace-state'
import type {
  RollupInput,
  RollupState,
  RollupRun,
  RollupView,
  RollupChange,
  RollupCandidate,
  InsertBlock,
  ConsumedReport,
} from '../../shared/project-rollup'
import type { TextSlot } from '../../shared/runtime-order'
import type { EditorSessionState } from '../../shared/ipc/editor'
import type { FileService } from '../fs/file-service'
import type { BuiltInDailyFlow } from '../scheduled-task/built-in-daily-flow'
import { TextRuntimeFailure, type TextRequest, type TextResult } from '../agent/text-runtime'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import { journalSourceKey } from '../workspace/hub-journal'
import {
  JournalDocuments,
  readRegular,
  renderJournalMarkdown,
} from '../workspace/hub-journal-markdown'
import { readHubBinding } from '../workspace/project-hub'
import type { HubMirror, Snapshot } from './hub-mirror'
import { localSnapshot, readReports, recent, unconsumed } from './report-reader'
import { hash, mergeBlocks, catalog } from './rollup-document'
import { rewrite } from './rollup-rewrite'
import { synthesis } from './rollup-synthesis'
import { RollupStore } from './rollup-store'

interface Host {
  hasRunningReports?: () => boolean
  root: string
  spaces: () => FixedSpaces
  editor: (path: string) => Promise<EditorSessionState>
  files: Pick<FileService, 'withAccess' | 'saveTextDocument'>
  mirror: Pick<HubMirror, 'sync'>
  order: () => TextSlot[]
  generate: (input: TextRequest) => Promise<TextResult>
  changed: (change: RollupChange) => void
  refresh: () => void
}
function blocksAutoRetry(state: RollupState, today: string) {
  return (
    state.run?.date === today &&
    ['cancelled', 'interrupted', 'blocked'].includes(state.run.reason?.code ?? '')
  )
}
type Context = Awaited<ReturnType<ProjectRollupService['context']>>
type Job = { id: string; controller: AbortController; done: Promise<void> }
function removeProcessed(state: RollupState, reports: { projectId: string }[]) {
  for (const { projectId } of reports) {
    const i = state.late.indexOf(projectId)
    if (i >= 0) state.late.splice(i, 1)
  }
}
export class ProjectRollupService {
  private jobs = new Map<string, Job>()
  private revision = 0
  private stopped = false
  private waiting?: { at: number; resolve: () => void }
  private retryAt?: number
  private probes = new Map<string, { controller: AbortController; done: Promise<void> }>()
  private probeWrites = new Map<string, Promise<void>>()
  private busy = new Set<string>()
  private storageErrors = new Set<string>()
  constructor(private host: Host) {}
  private notify(source: string) {
    if (!this.stopped) this.host.changed({ source, revision: ++this.revision })
  }
  async context(expected?: string) {
    const fixed = this.host.spaces()
    const workspace = fixed.hub?.workspacePath
    if (!workspace || this.stopped) throw Error('项目管理未就绪')
    const binding = fixed.hubRepository ?? fixed.hubDirectory
    const source = binding ?? (await readHubBinding(this.host.root)) ?? standaloneJournal
    if (expected !== undefined && source !== expected) throw Error('汇总来源已变化')
    const local = fixed.hubRepository ? undefined : fixed.hubDirectory
    const timezone = fixed.personal
      ? ((await readWorkspaceSettings(fixed.personal.workspacePath, 'diary')).settings.diary
          ?.timezone ?? defaultDiaryTimezone)
      : defaultDiaryTimezone
    const today = localJournalDate(new Date(), timezone)
    const key = journalSourceKey(workspace, source)
    const check = () => {
      if (this.stopped) throw Error('应用退出')
      const spaces = this.host.spaces()
      if (
        spaces.hub?.workspacePath !== workspace ||
        (spaces.hubRepository ?? spaces.hubDirectory) !== binding ||
        today !== localJournalDate(new Date(), timezone)
      )
        throw Error('汇总来源或日期已变化')
    }
    check()
    const store = new RollupStore(this.host.root, key, check)
    const docs = await JournalDocuments.at(workspace, key, local)
    return { key, store, workspace, source, local, today, timezone, docs, check }
  }
  private async recover(c: Context) {
    const revision = this.revision
    const state = await c.store.state()
    const run = state.run
    if (run && !run.endedAt && !this.jobs.has(c.key)) {
      // A job can finish after the file was read but before this continuation.
      // Its completion notification invalidates the in-flight snapshot.
      if (revision !== this.revision) return c.store.state()
      run.state = 'failed'
      run.endedAt = Date.now()
      run.reason = { code: 'interrupted', message: '应用退出', next: 'retry' }
      await c.store.saveState(state)
    }
    return state
  }
  readonly flow: BuiltInDailyFlow = {
    id: 'project-daily-rollup',
    readSchedule: async () => {
      if (!this.host.spaces().hub || this.stopped) return null
      const c = await this.context()
      const settings = await c.store.settings()
      const state = await this.recover(c)
      const retry = state.fetchRetry?.date === c.today ? state.fetchRetry : undefined
      this.retryAt = settings.autoEnabled && state.completed !== c.today ? retry?.at : undefined
      if (!settings.autoEnabled || c.source === standaloneJournal) return null
      return {
        time: settings.time,
        timezone: c.timezone,
        catchUp:
          state.completed !== c.today && (!retry || !!retry.at) && !blocksAutoRetry(state, c.today),
      }
    },
    trigger: async (trigger) => {
      const c = await this.context()
      const state = await c.store.state()
      if (
        (await c.store.settings()).autoEnabled &&
        state.completed !== c.today &&
        (trigger === 'scheduled' ||
          (!blocksAutoRetry(state, c.today) &&
            (state.fetchRetry?.date !== c.today ||
              (!!state.fetchRetry.at && state.fetchRetry.at <= Date.now())))) &&
        !(await c.store.pending(c.today))
      )
        this.start(c, trigger)
    },
    nextWakeAt: () => this.waiting?.at ?? this.retryAt,
    onWake: (now) => {
      if (this.waiting && now >= this.waiting.at) this.waiting.resolve()
      if (this.stopped || !this.host.spaces().hub) return
      if (this.retryAt && now >= this.retryAt) this.retryAt = undefined
      void this.onWake(now).catch(() => {})
    },
  }
  private async onWake(now: number) {
    const c = await this.context()
    if (!(await c.store.settings()).autoEnabled || this.jobs.has(c.key) || this.busy.has(c.key))
      return
    const state = await c.store.state()
    if (state.completed !== c.today) {
      const retry = state.fetchRetry
      if (
        retry?.date === c.today &&
        retry.at &&
        now >= retry.at &&
        !(await c.store.pending(c.today))
      ) {
        this.start(c, 'wake-retry')
        return
      }
    }
    if (now - (state.checkedAt ?? 0) >= 1800000) this.checkReports(c, now)
  }
  // Opening a page must never wait for Git, generate text or publish a branch.
  private checkReports(c: Context, now = Date.now()) {
    if (
      this.stopped ||
      c.source === standaloneJournal ||
      this.probes.has(c.key) ||
      this.jobs.has(c.key) ||
      this.busy.has(c.key)
    )
      return
    const controller = new AbortController()
    const signal = AbortSignal.any([this.stopSignal.signal, controller.signal])
    const done = this.checkLate(c, now, signal)
      .catch(() => {})
      .finally(() => this.probes.delete(c.key))
    this.probes.set(c.key, { controller, done })
  }
  private async checkLate(c: Context, now: number, signal: AbortSignal) {
    const state = await c.store.state()
    signal.throwIfAborted()
    const snapshot = await this.snapshot(c, signal, false)
    signal.throwIfAborted()
    if (this.jobs.has(c.key) || this.busy.has(c.key) || this.stopped) return
    const latest = await c.store.state()
    const pending = await c.store.pending(c.today)
    if (
      signal.aborted ||
      latest.run?.id !== state.run?.id ||
      latest.written?.hash !== state.written?.hash ||
      this.jobs.has(c.key) ||
      this.busy.has(c.key)
    )
      return
    latest.checkWarning = snapshot.fetchWarning
    if (latest.lateDate !== c.today) latest.late = []
    latest.lateDate = c.today
    if (!snapshot.fetchWarning || snapshot.snapshotAt) {
      latest.late = unconsumed(snapshot, c.today, latest.consumed)
        .filter(
          (x) =>
            !pending?.blocks?.some(
              (b) =>
                b.projectId === x.projectId &&
                b.reportDate === x.reportDate &&
                b.reportBlob === x.file.blob,
            ),
        )
        .map((x) => x.projectId)
    }
    if (latest.run?.date === c.today) {
      for (const b of snapshot.branches) {
        if (
          latest.late.includes(b.projectId) &&
          !latest.run.branches.some((item) => item.projectId === b.projectId)
        )
          latest.run.branches.push(b)
      }
    }
    latest.checkedAt = now
    // A manual action waits only for the atomic state write, never for the network probe.
    const writing = c.store.saveState(latest)
    this.probeWrites.set(c.key, writing)
    try {
      await writing
    } finally {
      this.probeWrites.delete(c.key)
    }
    this.notify(c.source)
  }
  private readonly stopSignal = new AbortController()
  async close() {
    this.stopped = true
    this.stopSignal.abort()
    for (const job of this.jobs.values()) job.controller.abort()
    await Promise.allSettled([
      ...[...this.probes.values()].map((probe) => probe.done),
      ...[...this.jobs.values()].map((j) => j.done),
    ])
  }
  async saveSettings(input: RollupInput<'saveSettings'>) {
    const c = await this.context(input.source)
    await c.store.saveSettings({
      version: 1,
      autoEnabled: input.autoEnabled,
      time: '01:00',
      preferredEngine: input.preferredEngine,
    })
    this.host.refresh()
    this.notify(c.source)
  }
  private preview(base: string, candidate: RollupCandidate, state: RollupState) {
    const merged =
      candidate.mode === 'rewrite'
        ? { text: candidate.markdown!, consumed: [], conflict: false }
        : mergeBlocks(base, candidate.blocks!, state.consumed, candidate.date)
    return { ...merged, diffHash: hash(JSON.stringify([candidate.id, base, merged.text])) }
  }
  async getView(input: RollupInput<'getView'>): Promise<RollupView> {
    const c = await this.context(input.source)
    const state = await this.recover(c)
    const pending = await c.store.pending(c.today)
    let candidate: RollupView['candidate']
    if (pending) {
      const { baseText: _baseText, markdown: _markdown, ...data } = pending
      try {
        const base = (await c.docs.read(c.today)) ?? ''
        const { diffHash, text, conflict } = this.preview(base, pending, state)
        candidate = {
          ...data,
          diffHash,
          diff: diffLines(base, text, true).diff,
          changed: hash(base) !== pending.baseHash,
          conflict,
        }
      } catch {
        candidate = {
          ...data,
          diffHash: '',
          diff: [],
          changed: true,
          conflict: true,
          previewError:
            '候选预览异常，请检查正文是否可读、代码块是否闭合，保存后重新读取或放弃候选。',
        }
      }
    }
    const { consumed: _consumed, ...status } = state
    if (status.run?.date !== c.today) status.run = undefined
    if (status.lateDate !== c.today) {
      status.late = []
      status.checkWarning = undefined
    }
    if (input.checkReports) this.checkReports(c)
    if (this.storageErrors.has(c.key) && status.run) {
      status.run.state = 'failed'
      status.run.reason = {
        code: 'storage',
        message: '读取或保存汇总状态失败，请检查本机存储后重试',
        next: 'retry',
      }
    }
    return {
      date: c.today,
      settings: await c.store.settings(),
      recoveryWarning: await c.store.recoveryWarning(c.today),
      order: this.host.order(),
      documentState: pending
        ? 'pending-apply'
        : state.written?.date === c.today
          ? state.written.rewrite && status.late.length
            ? 'unprocessed'
            : 'synthesized'
          : 'carried-over',
      state: status,
      candidate,
    }
  }
  async run(input: RollupInput<'run'>) {
    const c = await this.context(input.source)
    const job = this.jobs.get(c.key)
    if (job) return job.id
    if (input.kind !== 'rewrite' && (await c.store.pending(c.today)))
      throw Error('请先应用或放弃已有候选')
    return this.start(c, input.kind === 'incremental' ? 'manual' : input.kind, input.projectIds)
  }
  async retryArchive(input: RollupInput<'retryArchive'>) {
    return this.start(await this.context(input.source), 'archive')
  }
  async cancel(input: RollupInput<'cancel'>) {
    const c = await this.context(input.source)
    const job = this.jobs.get(c.key)
    if (job?.id === input.runId) job.controller.abort()
  }
  private start(c: Context, origin: RollupRun['trigger'] | 'wake-retry', ids?: string[]) {
    c.check()
    const current = this.jobs.get(c.key)
    if (current) return current.id
    if (this.busy.has(c.key)) throw Error('正在处理候选')
    if (!c.local && origin !== 'rewrite') this.probes.get(c.key)?.controller.abort()
    this.storageErrors.delete(c.key)
    const id = randomUUID(),
      controller = new AbortController()
    const run: RollupRun = {
      id,
      trigger: origin === 'wake-retry' ? 'scheduled' : origin,
      date: c.today,
      startedAt: Date.now(),
      state: 'collecting',
      branches: [],
      attempts: [],
    }
    const done = this.execute(c, run, controller.signal, origin === 'scheduled', ids)
      .catch(() => {
        // A failing disk cannot reliably persist its own failure. Show it until a retry succeeds.
        if (!this.stopped) this.storageErrors.add(c.key)
      })
      .finally(() => {
        this.jobs.delete(c.key)
        this.notify(c.source)
      })
    this.jobs.set(c.key, { id, controller, done })
    return id
  }
  private async snapshot(
    c: Context,
    signal: AbortSignal,
    archive: boolean,
    archiving?: () => Promise<void>,
  ): Promise<Snapshot> {
    c.check()
    if (c.source === standaloneJournal) throw Error('请先连接汇总仓库或选择本机目录')
    return c.local
      ? localSnapshot(c.local, c.today, signal)
      : this.host.mirror.sync(c.source, signal, archive, archiving)
  }
  private pause(at: number, signal: AbortSignal) {
    signal.throwIfAborted()
    return new Promise<void>((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish)
        this.waiting = undefined
        resolve()
      }
      this.waiting = { at, resolve: finish }
      signal.addEventListener('abort', finish, { once: true })
      this.host.refresh()
    })
  }
  private async write(c: Context, before: string | undefined, content: string, check: () => void) {
    const filePath = c.docs.path(c.today)
    const editor = await this.host.editor(filePath).catch(() => null)
    if (!editor || editor.dirty || editor.conflict) return 'dirty'
    check()
    const response = await this.host.files.withAccess(
      {
        assertCurrent: check,
        preserveMarkdown: true,
        trustedWorkspace: {
          kind: 'local',
          rootPath: c.workspace,
          writeBoundary: { root: c.workspace, protectedPaths: [] },
        },
      },
      () =>
        this.host.files.saveTextDocument({
          filePath,
          content,
          expectedHash: before === undefined ? null : hash(before),
        }),
    )
    return response.status
  }
  private record(state: RollupState, c: Context, text: string, consumed: ConsumedReport[]) {
    state.consumed.push(...consumed)
    state.written = { date: c.today, hash: hash(text) }
    state.completed = c.today
  }
  async apply(input: RollupInput<'apply'>) {
    if (!input.diffHash) throw Error('请先重新读取并核对候选差异')
    return this.resolveCandidate(input, input.diffHash)
  }
  async discard(input: RollupInput<'discard'>) {
    return this.resolveCandidate(input)
  }
  private async resolveCandidate(input: RollupInput<'discard'>, diffHash?: string) {
    const c = await this.context(input.source)
    if (this.jobs.has(c.key) || this.busy.has(c.key)) throw Error('正在处理汇总')
    this.busy.add(c.key)
    let recheck = false
    try {
      await this.probeWrites.get(c.key)
      const candidate = await c.store.pending(c.today)
      if (!candidate || candidate.date !== c.today || candidate.id !== input.candidateId)
        throw Error('候选已更新')
      const state = await c.store.state()
      if (diffHash) {
        const latest = await c.docs.read(c.today)
        const result = this.preview(latest ?? '', candidate, state)
        if (result.diffHash !== diffHash) throw Error('正文已变化，请重新核对差异')
        if ((await this.write(c, latest, result.text, c.check)) !== 'saved')
          throw Error('正文有草稿或冲突，请保存后重新核对差异')
        if (candidate.mode === 'incremental') {
          // These blocks were excluded from the pending count when the candidate was saved.
          this.record(state, c, result.text, result.consumed)
        } else {
          state.written = { date: c.today, hash: hash(result.text), rewrite: true }
        }
      }
      if (!diffHash && candidate.mode === 'incremental') {
        if (state.lateDate !== c.today) state.late = []
        state.lateDate = c.today
        state.late.push(...(candidate.blocks ?? []).map((block) => block.projectId))
      }
      if (state.run) state.run.step = diffHash ? '已应用候选' : '已放弃候选'
      await c.store.saveState(state)
      await c.store.discard(c.today)
      recheck = diffHash ? candidate.mode === 'rewrite' : candidate.mode === 'incremental'
    } finally {
      this.busy.delete(c.key)
      if (recheck) {
        const probing = this.probes.get(c.key)
        if (probing) void probing.done.then(() => this.checkReports(c))
        else this.checkReports(c)
      }
      this.notify(c.source)
    }
  }
  private async execute(
    c: Context,
    run: RollupRun,
    signal: AbortSignal,
    resetRetry: boolean,
    ids?: string[],
  ) {
    await this.probeWrites.get(c.key)
    const state = await c.store.state()
    const prior = state.run?.date === c.today ? state.run : undefined
    if (state.lateDate !== c.today) state.late = []
    state.run = run
    const { store, today, docs } = c
    const check = () => {
      signal.throwIfAborted()
      c.check()
    }
    const progress = async (status: RollupRun['state']) => {
      check()
      run.state = status
      await store.saveState(state)
      this.notify(c.source)
    }
    const issues: string[] = []
    let fetchFailed = false,
      generationFailed = false,
      blocked = false
    const incremental = run.trigger !== 'rewrite' && run.trigger !== 'archive'
    // Only the daily occurrence starts a fresh budget. Wake retries and startup
    // catch-ups share the count persisted by the preceding attempt.
    const retry = !resetRetry && state.fetchRetry?.date === today ? state.fetchRetry : undefined
    if (incremental) {
      this.retryAt = undefined
      state.fetchRetry = undefined
    }
    try {
      await progress('collecting')
      const settings = await store.settings()
      const order = [
        ...new Set([
          ...(settings.preferredEngine === 'follow' ? [] : [settings.preferredEngine]),
          ...this.host.order(),
        ]),
      ]
      if (run.trigger === 'rewrite') {
        const base = await docs.read(today)
        const rules = await docs.readRules()
        if (!base?.trim() || !rules?.trim()) throw Error('请先打开今日正文并保存生成规则')
        run.branches = prior?.branches ?? []
        const result = await rewrite({
          base,
          rules,
          order,
          signal,
          run,
          generate: (request) => this.host.generate(request),
          progress: () => progress('synthesizing'),
        })
        check()
        const replaced = await store.pending(today)
        check()
        await store.savePending({
          id: randomUUID(),
          date: today,
          mode: 'rewrite',
          baseHash: hash(base),
          baseText: base,
          runId: run.id,
          branches: run.branches,
          engine: run.engine,
          createdAt: Date.now(),
          ...result,
        })
        // A replaced candidate has never been consumed. Keep its count even while offline.
        if (replaced?.blocks) {
          state.lateDate = today
          state.late.push(...replaced.blocks.map((b) => b.projectId))
        }
        run.step = '重写候选已保存，请核对差异'
        run.state = result.warnings.length ? 'partial' : 'succeeded'
        return
      }
      if (run.trigger === 'catch-up') {
        const end = run.startedAt + 900000
        while (Date.now() < end && this.host.hasRunningReports?.()) {
          run.step = '等待本机汇报，最多 15 分钟'
          await progress('collecting')
          await this.pause(Math.min(end, Date.now() + 120000), signal)
          check()
          if (!(await store.settings()).autoEnabled) {
            run.state = 'skipped'
            run.step = '本机自动汇总已关闭'
            return
          }
        }
      }
      run.step = undefined
      const snapshot = await this.snapshot(c, signal, true, () => {
        return progress('archiving')
      })
      check()
      run.branches = snapshot.branches
      state.archive = snapshot.archive
      state.snapshotAt = snapshot.snapshotAt
      state.checkedAt = Date.now()
      state.checkWarning = undefined
      if (snapshot.fetchWarning) {
        fetchFailed = true
        issues.push(snapshot.fetchWarning)
      }
      if (snapshot.archiveWarning) issues.push(snapshot.archiveWarning)
      if (snapshot.branches.some((b) => b.result === 'rejected')) issues.push('部分分支已拒收')
      if (run.trigger === 'archive') {
        for (const b of run.branches) {
          const prev = prior?.branches.find((p) => p.projectId === b.projectId)
          if (prev) Object.assign(b, { ...prev, ...b })
        }
        run.state = issues.length ? 'partial' : 'succeeded'
        return
      }
      const requestedLate = new Set(state.late)
      const fresh = unconsumed(snapshot, today, state.consumed)
      if (!fetchFailed || snapshot.snapshotAt) {
        state.late = fresh.map((x) => x.projectId)
        state.lateDate = today
      }
      if (fetchFailed && !fresh.length) {
        run.state = 'failed'
        return
      }
      const previous = (await docs.dates()).filter((d) => d < today).at(-1)
      const carry = previous ? await docs.carry(previous, today) : undefined
      let before = await docs.read(today)
      if (before === undefined && carry === undefined) {
        run.state = 'skipped'
        run.reason = { code: 'missing', message: '请先打开一次项目文档', next: 'open-document' }
        return
      }
      if (before === undefined && carry !== undefined) {
        if ((await this.write(c, undefined, carry, check)) !== 'saved') {
          before = await docs.read(today)
        } else before = carry
      }
      const base = before ?? carry!
      const rules = await docs.readRules()
      if (!rules?.trim()) {
        blocked = true
        throw Error('请先打开项目文档并保存生成规则')
      }
      const dir = join(this.host.root, 'project-panorama', c.key)
      const last = (await readdir(dir))
        .filter((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n) && n.slice(0, 10) <= today)
        .sort()
        .at(-1)
      const nodes = last
        ? journalDay.parse(JSON.parse(await readRegular(join(dir, last)))).nodes
        : []
      const items = catalog(base, nodes)
      const selected = fresh.filter(
        (x) =>
          (!ids || ids.includes(x.projectId)) &&
          (run.trigger !== 'late' || requestedLate.has(x.projectId)),
      )
      for (const b of run.branches) {
        const last = prior?.branches.find((x) => x.projectId === b.projectId)
        if (last && b.result === 'accepted' && !selected.some((x) => x.projectId === b.projectId))
          Object.assign(b, {
            summary: last.summary,
            target: last.target,
            receipt: last.receipt,
            images: last.images,
            reportDate: last.reportDate,
          })
      }
      const data = await readReports(snapshot, selected, docs, check, c.local)
      issues.push(...data.issues)
      if (data.issues.some((issue) => issue.includes('敏感'))) blocked = true
      if (!selected.length) {
        run.state = issues.length ? 'partial' : 'skipped'
        if (!issues.length) run.step = '没有新汇报'
        if (!fetchFailed) state.completed = today
        else run.state = 'failed'
        return
      }
      await progress('synthesizing')
      const blocks: InsertBlock[] = []
      for (const report of data.reports.reverse()) {
        check()
        const branch = run.branches.find((b) => b.projectId === report.projectId)!
        let request: ReturnType<typeof synthesis>
        try {
          request = synthesis(rules, items, report)
        } catch {
          branch.synthesisFailed = true
          blocked = true
          branch.reason = '生成规则或相关事项含敏感信息，未发送'
          issues.push(report.projectId + ' ' + branch.reason)
          continue
        }
        let result: TextResult
        let unsafe = false
        try {
          result = await this.host.generate({
            purpose: 'project-rollup',
            order,
            signal,
            prompt: request.prompt,
            validate: (text) => {
              try {
                return request.validate(text)
              } catch (error) {
                if (error instanceof Error && error.message.includes('敏感')) unsafe = true
                throw error
              }
            },
          })
        } catch (e) {
          check()
          if (unsafe || (e instanceof Error && /敏感|取消|规则/.test(e.message))) blocked = true
          else generationFailed = true
          if (!(e instanceof TextRuntimeFailure)) throw e
          run.attempts.push(...e.attempts)
          branch.synthesisFailed = true
          branch.reason = [branch.reason, report.reportDate + ' ' + e.message]
            .filter(Boolean)
            .join('，')
          issues.push(report.projectId + ' ' + branch.reason)
          continue
        }
        check()
        run.engine = result.engine
        run.attempts.push(...result.attempts)
        const block = request.parse(result.text)
        blocks.push(block)
        branch.summary = block.text
        const target = block.target
        branch.target =
          target.kind === 'item' ? items.find((i) => i.key === target.key)?.title : '待归类进展'
      }
      check()
      if (blocks.length < selected.length || issues.length)
        issues.unshift(
          '成功 ' + blocks.length + ' 份，失败 ' + (selected.length - blocks.length) + ' 份',
        )
      if (!blocks.length) {
        run.state = 'failed'
        return
      }
      // Baseline only the history omitted on first use. Never mask a failed older report.
      const firstProjects = new Set(blocks.map((b) => b.projectId))
      for (const entry of state.consumed) firstProjects.delete(entry.projectId)
      for (const old of recent(snapshot, today)) {
        if (
          firstProjects.has(old.projectId) &&
          blocks.some((b) => b.projectId === old.projectId && b.reportDate > old.reportDate)
        )
          state.consumed.push({
            projectId: old.projectId,
            reportDate: old.reportDate,
            blob: old.file.blob,
            inserted: '',
            documentDate: today,
          })
      }
      const candidate: RollupCandidate = {
        id: randomUUID(),
        date: today,
        mode: 'incremental',
        baseHash: hash(base),
        baseText: base,
        blocks,
        runId: run.id,
        branches: run.branches,
        engine: run.engine,
        createdAt: Date.now(),
        warnings: [],
      }
      for (let n = 0; n < 2; n++) {
        let merged
        try {
          merged = mergeBlocks(before ?? base, blocks, state.consumed, today)
        } catch {
          // Keep the candidate available for review or discard after a document repair.
          break
        }
        const unchanged =
          before !== undefined &&
          (before === carry ||
            (state.written?.date === today && hash(before) === state.written.hash) ||
            (!previous && before === renderJournalMarkdown(nodes)))
        if (!unchanged || merged.conflict) break
        const status = await this.write(c, before, merged.text, check)
        if (status === 'saved') {
          this.record(state, c, merged.text, merged.consumed)
          removeProcessed(state, merged.consumed)
          run.state = issues.length ? 'partial' : 'succeeded'
          return
        }
        if (status !== 'conflict') break
        before = await docs.read(today)
      }
      check()
      await store.savePending(candidate)
      state.completed = today
      removeProcessed(state, blocks)
      run.step = '正文有手改、草稿或冲突，等待确认应用'
      run.state = issues.length ? 'partial' : 'succeeded'
    } catch (e) {
      run.state = 'failed'
      if (e instanceof TextRuntimeFailure) run.attempts.push(...e.attempts)
      const cancelled = signal.aborted || (e instanceof Error && e.name === 'AbortError')
      const message = cancelled
        ? '已取消'
        : e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : '汇总资料读取或保存失败，请核对目录和连接'
      run.reason = {
        code: cancelled ? 'cancelled' : blocked ? 'blocked' : 'failed',
        message,
        next:
          c.source === standaloneJournal || /GitHub|gh 登录/.test(message)
            ? 'open-settings'
            : 'retry',
      }
    } finally {
      if (issues.length && !run.reason)
        run.reason = {
          code: blocked ? 'blocked' : fetchFailed ? 'fetch' : run.state,
          message: issues.join('，'),
          next: fetchFailed ? 'open-settings' : run.trigger === 'archive' ? undefined : 'retry',
        }
      run.endedAt = Date.now()
      if (!this.stopped) {
        if (
          incremental &&
          (fetchFailed || generationFailed) &&
          !blocked &&
          state.completed !== today &&
          run.reason?.code !== 'cancelled' &&
          (await store.settings()).autoEnabled
        ) {
          const failures = (retry?.failures ?? 0) + 1
          const at = failures <= 3 ? run.endedAt + failures * 300_000 : undefined
          state.fetchRetry = { date: today, failures, at }
          run.step = at
            ? '将在 ' + failures * 5 + ' 分钟后重试'
            : '今日自动重试已达上限，请手动整理'
        }
        await store.saveState(state)
        if (incremental && state.fetchRetry) {
          this.retryAt = state.fetchRetry.at
          this.host.refresh()
        }
      }
    }
  }
}
