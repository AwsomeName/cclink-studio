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
import type { LocalSlot } from '../../shared/runtime-order'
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
  root: string
  spaces: () => FixedSpaces
  editor: (path: string) => Promise<EditorSessionState>
  files: Pick<FileService, 'withAccess' | 'saveTextDocument'>
  mirror: Pick<HubMirror, 'sync'>
  order: () => LocalSlot[]
  generate: (input: TextRequest) => Promise<TextResult>
  changed: (change: RollupChange) => void
  refresh: () => void
}
type Context = Awaited<ReturnType<ProjectRollupService['context']>>
type Job = { id: string; controller: AbortController; done: Promise<void> }
export class ProjectRollupService {
  private jobs = new Map<string, Job>()
  private revision = 0
  private stopped = false
  private waiting?: { at: number; resolve: () => void }
  private checking = false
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
    const state = await c.store.state()
    const run = state.run
    if (run && !run.endedAt && !this.jobs.has(c.key)) {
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
      if (!settings.autoEnabled || c.source === standaloneJournal) return null
      return {
        time: settings.time,
        timezone: c.timezone,
        catchUp:
          state.completed !== c.today &&
          !(state.run?.date === c.today && state.run.reason?.code === 'interrupted'),
      }
    },
    trigger: async (trigger) => {
      const c = await this.context()
      const state = await c.store.state()
      if (
        (await c.store.settings()).autoEnabled &&
        state.completed !== c.today &&
        !(await c.store.pending(c.today))
      )
        this.start(c, trigger)
    },
    nextWakeAt: () => this.waiting?.at,
    onWake: (now) => {
      if (this.waiting && now >= this.waiting.at) this.waiting.resolve()
      if (!this.stopped && !this.checking && this.host.spaces().hub) {
        this.checking = true
        void this.checkLate(now)
          .catch(() => {})
          .finally(() => {
            this.checking = false
          })
      }
    },
  }
  private async checkLate(now: number) {
    const c = await this.context()
    if (!(await c.store.settings()).autoEnabled || this.jobs.has(c.key) || this.busy.has(c.key))
      return
    const state = await c.store.state()
    if (state.completed !== c.today || now - (state.checkedAt ?? 0) < 1800000) return
    const snapshot = await this.snapshot(c, this.stopSignal.signal, false)
    if (this.jobs.has(c.key) || this.busy.has(c.key) || this.stopped) return
    const latest = await c.store.state()
    const pending = await c.store.pending(c.today)
    if (
      latest.run?.id !== state.run?.id ||
      latest.written?.hash !== state.written?.hash ||
      this.jobs.has(c.key) ||
      this.busy.has(c.key)
    )
      return
    latest.late = unconsumed(snapshot, c.today, latest.consumed)
      .filter(
        (x) =>
          !pending?.blocks?.some(
            (b) => b.projectId === x.projectId && b.reportBlob === x.file.blob,
          ),
      )
      .map((x) => x.projectId)
    if (latest.run) {
      for (const b of snapshot.branches) {
        if (
          latest.late.includes(b.projectId) &&
          !latest.run.branches.some((item) => item.projectId === b.projectId)
        )
          latest.run.branches.push(b)
      }
    }
    latest.checkedAt = now
    this.busy.add(c.key)
    try {
      await c.store.saveState(latest)
    } finally {
      this.busy.delete(c.key)
    }
    this.notify(c.source)
  }
  private readonly stopSignal = new AbortController()
  async close() {
    this.stopped = true
    this.stopSignal.abort()
    for (const job of this.jobs.values()) job.controller.abort()
    await Promise.allSettled([...this.jobs.values()].map((j) => j.done))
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
      const base = (await c.docs.read(c.today)) ?? ''
      const { diffHash, text, conflict } = this.preview(base, pending, state)
      const { baseText: _baseText, markdown: _markdown, ...data } = pending
      candidate = {
        ...data,
        diffHash,
        diff: diffLines(base, text, true).diff,
        changed: hash(base) !== pending.baseHash,
        conflict,
      }
    }
    const { consumed: _consumed, ...status } = state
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
      order: this.host.order(),
      documentState: pending
        ? 'pending-apply'
        : state.written?.date === c.today
          ? 'synthesized'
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
  private start(c: Context, trigger: RollupRun['trigger'], ids?: string[]) {
    c.check()
    const current = this.jobs.get(c.key)
    if (current) return current.id
    if (this.busy.has(c.key)) throw Error('正在处理候选')
    this.storageErrors.delete(c.key)
    const id = randomUUID(),
      controller = new AbortController()
    const run: RollupRun = {
      id,
      trigger,
      date: c.today,
      startedAt: Date.now(),
      state: 'collecting',
      branches: [],
      attempts: [],
    }
    const done = this.execute(c, run, controller.signal, ids)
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
    state.late = state.late.filter((id) => !consumed.some((b) => b.projectId === id))
  }
  async apply(input: RollupInput<'apply'>) {
    return this.resolveCandidate(input, input.diffHash)
  }
  async discard(input: RollupInput<'discard'>) {
    return this.resolveCandidate(input)
  }
  private async resolveCandidate(input: RollupInput<'discard'>, diffHash?: string) {
    const c = await this.context(input.source)
    if (this.jobs.has(c.key) || this.busy.has(c.key)) throw Error('正在处理汇总')
    this.busy.add(c.key)
    try {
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
        if (candidate.mode === 'incremental') this.record(state, c, result.text, result.consumed)
        else state.written = { date: c.today, hash: hash(result.text) }
      }
      if (state.run) state.run.step = diffHash ? '已应用候选' : '已放弃候选'
      await c.store.saveState(state)
      await c.store.discard(c.today)
    } finally {
      this.busy.delete(c.key)
      this.notify(c.source)
    }
  }
  private async execute(c: Context, run: RollupRun, signal: AbortSignal, ids?: string[]) {
    const state = await c.store.state()
    const prior = state.run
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
        run.step = '重写候选已保存，请核对差异'
        run.state = result.warnings.length ? 'partial' : 'succeeded'
        return
      }
      if (run.trigger === 'catch-up') {
        const end = run.startedAt + 900000
        while (Date.now() < end) {
          const probe = await this.snapshot(c, signal, false)
          check()
          const active = recent(probe, today)
          const fresh = unconsumed(probe, today, state.consumed)
          if (probe.warning || active.every((x) => fresh.some((y) => x.projectId === y.projectId)))
            break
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
      if (snapshot.warning) issues.push(snapshot.warning)
      if (snapshot.branches.some((b) => b.result === 'rejected')) issues.push('部分分支已拒收')
      if (run.trigger === 'archive') {
        for (const b of run.branches) {
          const prev = prior?.branches.find((p) => p.projectId === b.projectId)
          if (prev) Object.assign(b, { ...prev, ...b })
        }
        run.state = issues.length ? 'partial' : 'succeeded'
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
      if (!rules?.trim()) throw Error('请先打开项目文档并保存生成规则')
      const dir = join(this.host.root, 'project-panorama', c.key)
      const last = (await readdir(dir))
        .filter((n) => /^\d{4}-\d\d-\d\d\.json$/.test(n) && n.slice(0, 10) <= today)
        .sort()
        .at(-1)
      const nodes = last
        ? journalDay.parse(JSON.parse(await readRegular(join(dir, last)))).nodes
        : []
      const items = catalog(base, nodes)
      const selected = unconsumed(snapshot, today, state.consumed).filter(
        (x) =>
          (!ids || ids.includes(x.projectId)) &&
          (run.trigger !== 'late' || state.late.includes(x.projectId)),
      )
      // Baseline older, already present reports once. A subsequent new blob is still eligible.
      for (const old of recent(snapshot, today)) {
        if (
          selected.some((x) => x.projectId === old.projectId && x.reportDate > old.reportDate) &&
          !state.consumed.some((b) => b.projectId === old.projectId && b.inserted)
        )
          if (
            !state.consumed.some(
              (b) =>
                b.projectId === old.projectId &&
                b.blob === old.file.blob &&
                b.reportDate === old.reportDate,
            )
          )
            state.consumed.push({
              projectId: old.projectId,
              reportDate: old.reportDate,
              blob: old.file.blob,
              inserted: '',
              documentDate: today,
            })
      }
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
      if (!data.reports.length) {
        run.state = issues.length ? 'partial' : 'skipped'
        if (!issues.length) run.step = '没有新汇报'
        state.completed = today
        return
      }
      await progress('synthesizing')
      const blocks: InsertBlock[] = []
      let available = order
      for (const report of data.reports.reverse()) {
        check()
        const request = synthesis(rules, items, report)
        const result = await this.host.generate({
          purpose: 'project-rollup',
          order: available,
          signal,
          prompt: request.prompt,
          validate: request.validate,
        })
        check()
        run.engine = result.engine
        run.attempts.push(...result.attempts)
        available = result.attempts.some((a) => a.outcome === 'failed')
          ? [result.engine.slot]
          : available.slice(available.indexOf(result.engine.slot))
        const block = request.parse(result.text)
        blocks.push(block)
        const branch = run.branches.find((b) => b.projectId === block.projectId)!
        branch.summary = block.text
        const target = block.target
        branch.target =
          target.kind === 'item' ? items.find((i) => i.key === target.key)?.title : '待归类进展'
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
        const merged = mergeBlocks(before ?? base, blocks, state.consumed, today)
        const unchanged =
          before !== undefined &&
          (before === carry ||
            (state.written?.date === today && hash(before) === state.written.hash) ||
            (!previous && before === renderJournalMarkdown(nodes)))
        if (!unchanged || merged.conflict) break
        const status = await this.write(c, before, merged.text, check)
        if (status === 'saved') {
          this.record(state, c, merged.text, merged.consumed)
          run.state = issues.length ? 'partial' : 'succeeded'
          return
        }
        if (status !== 'conflict') break
        before = await docs.read(today)
      }
      check()
      await store.savePending(candidate)
      state.completed = today
      state.late = state.late.filter((id) => !blocks.some((b) => b.projectId === id))
      run.step = '正文有手改、草稿或冲突，等待确认应用'
      run.state = issues.length ? 'partial' : 'succeeded'
    } catch (e) {
      run.state = 'failed'
      if (e instanceof TextRuntimeFailure) run.attempts.push(...e.attempts)
      const message = signal.aborted
        ? '已取消'
        : e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)
          ? e.message
          : '汇总资料读取或保存失败，请核对目录和连接'
      run.reason = { code: signal.aborted ? 'cancelled' : 'failed', message, next: 'retry' }
    } finally {
      if (issues.length && !run.reason)
        run.reason = { code: 'partial', message: issues.join('，'), next: 'retry' }
      run.endedAt = Date.now()
      if (!this.stopped) await store.saveState(state)
    }
  }
}
