import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { localJournalDate, standaloneJournal } from '../../shared/hub-journal'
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
  RollupWrite,
} from '../../shared/project-rollup'
import type { TextSlot } from '../../shared/runtime-order'
import type { EditorSessionState } from '../../shared/ipc/editor'
import type { FileService } from '../fs/file-service'
import type { BuiltInDailyFlow } from '../scheduled-task/built-in-daily-flow'
import { TextRuntimeFailure, type TextRequest, type TextResult } from '../agent/text-runtime'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import { journalSourceKey } from '../workspace/hub-journal'
import { JournalDocuments } from '../workspace/hub-journal-markdown'
import { readHubBinding } from '../workspace/project-hub'
import type { HubMirror, Snapshot } from './hub-mirror'
import { localSnapshot, readReports, recent, unconsumed } from './report-reader'
import {
  adoptPlan,
  groupTitles,
  hash,
  mentions,
  mergeBlocks,
  placed,
  undoWrite,
} from './rollup-document'
import { choosePhotos, legacyImages } from './rollup-images'
import { rewrite, preservesRewrite } from './rollup-rewrite'
import { readProfiles, sourceReport } from './rollup-synthesis'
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
  /** How long a write waits for an editor draft to be saved. */
  draftWaitMs?: number
}
function blocksAutoRetry(state: RollupState, today: string) {
  return (
    state.run?.date === today &&
    ['cancelled', 'interrupted', 'blocked'].includes(state.run.reason?.code ?? '')
  )
}
type Progress = (status: RollupRun['state'], step?: string) => Promise<void>
type Merged = ReturnType<typeof mergeBlocks>
type Context = Awaited<ReturnType<ProjectRollupService['context']>>
type Job = { id: string; controller: AbortController; done: Promise<void> }
function removeProcessed(state: RollupState, reports: { projectId: string }[]) {
  for (const { projectId } of reports) {
    const i = state.late.indexOf(projectId)
    if (i >= 0) state.late.splice(i, 1)
  }
}
/** One report can produce several entries. */
function reportsOf<T extends { projectId: string; reportDate: string }>(entries: T[]) {
  return [...new Map(entries.map((e) => [e.projectId + ':' + e.reportDate, e])).values()]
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
      candidate.mode !== 'incremental'
        ? {
            text: candidate.markdown!,
            consumed: candidate.merged?.consumed ?? [],
            entries: candidate.merged?.entries ?? [],
            unplaced: candidate.merged?.undecided ?? [],
            conflict: false,
          }
        : mergeBlocks(base, candidate.blocks!, state.consumed, candidate.date)
    return { ...merged, diffHash: hash(JSON.stringify([candidate.id, base, merged.text])) }
  }
  async getView(input: RollupInput<'getView'>): Promise<RollupView> {
    const c = await this.context(input.source)
    const state = await this.recover(c)
    const pending = await c.store.pending(c.today)
    let candidate: RollupView['candidate']
    const base = (await c.docs.read(c.today).catch(() => undefined)) ?? ''
    const last = await c.store.last()
    if (pending) {
      const { baseText: _baseText, markdown: _markdown, merged: _merged, ...data } = pending
      try {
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
    const { consumed: _consumed, undecided = [], homes, ...status } = state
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
      last: last && {
        date: last.date,
        mode: last.mode,
        at: last.at,
        runId: last.runId,
        entries: last.date === c.today ? last.entries : [],
        undone: last.undone,
        kept: last.kept,
        diff:
          last.mode && last.date === c.today && !last.undone
            ? diffLines(last.before, last.after, true).diff
            : undefined,
      },
      undecided: undecided.map((b) => ({
        id: b.id,
        projectId: b.projectId,
        title: b.title ?? b.projectId,
        text: b.text,
        suggested: homes?.[b.projectId],
      })),
      groups: groupTitles(base),
      state: status,
      candidate,
    }
  }
  async run(input: RollupInput<'run'>) {
    const c = await this.context(input.source)
    const job = this.jobs.get(c.key)
    if (job) return job.id
    if (await c.store.pending(c.today)) throw Error('请先应用或放弃已有候选')
    return this.start(c, input.kind === 'incremental' ? 'manual' : input.kind)
  }
  async retryArchive(input: RollupInput<'retryArchive'>) {
    return this.start(await this.context(input.source), 'archive')
  }
  async cancel(input: RollupInput<'cancel'>) {
    const c = await this.context(input.source)
    const job = this.jobs.get(c.key)
    if (job?.id === input.runId) job.controller.abort()
  }
  private start(c: Context, origin: RollupRun['trigger'] | 'wake-retry') {
    c.check()
    const current = this.jobs.get(c.key)
    if (current) return current.id
    if (this.busy.has(c.key)) throw Error('正在处理候选')
    if (!c.local) this.probes.get(c.key)?.controller.abort()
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
    const done = this.execute(c, run, controller.signal, origin === 'scheduled')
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
  /** Record a write that reached the document, with what is needed to take it back. */
  private async commit(
    c: Context,
    state: RollupState,
    write: {
      runId: string
      before: string
      merged: Pick<Merged, 'text' | 'consumed' | 'entries' | 'unplaced'>
      mode?: RollupWrite['mode']
      input?: string
      automaticImages?: string[]
      /** Continue the previous write, so that one undo covers both. */
      extend?: (text: string) => string | undefined
    },
  ) {
    const { before, merged, runId } = write
    const last = write.extend && (await c.store.last())
    const previous = last && last.date === c.today && !last.undone ? last : undefined
    let after = merged.text
    if (previous && previous.after !== before) {
      try {
        after = write.extend!(previous.after) ?? previous.after
      } catch {
        after = previous.after
      }
    }
    const next: RollupWrite = {
      date: c.today,
      at: Date.now(),
      runId,
      mode: write.mode ?? previous?.mode,
      before: previous?.before ?? before,
      after,
      consumed: previous?.consumed ?? [...state.consumed],
      undecided: previous?.undecided ?? [...(state.undecided ?? [])],
      entries: [...(previous?.entries ?? []), ...merged.entries],
    }
    if (write.mode === 'replay') {
      const replaced = new Set(merged.consumed.map((x) => x.projectId))
      state.consumed = state.consumed.filter(
        (x) => x.documentDate !== c.today || x.reportDate !== c.today || !replaced.has(x.projectId),
      )
      state.undecided = state.undecided?.filter(
        (x) => x.reportDate !== c.today || !replaced.has(x.projectId),
      )
    }
    if (write.input) {
      state.undecided = []
      state.consumed = state.consumed.filter(
        (x) =>
          !merged.consumed.some(
            (y) => y.projectId === x.projectId && y.reportDate === x.reportDate,
          ),
      )
    } else if (merged.unplaced.length) {
      state.undecided = [
        ...(state.undecided ?? []).filter(
          (b) => !merged.unplaced.some((entry) => entry.id === b.id),
        ),
        ...merged.unplaced,
      ]
    }
    state.consumed.push(...merged.consumed)
    state.written = {
      date: c.today,
      hash: hash(merged.text),
      input: write.input,
      automaticImages: write.automaticImages ?? state.written?.automaticImages,
    }
    state.completed = c.today
    if (write.mode || merged.entries.length || before !== merged.text) await c.store.saveLast(next)
  }
  private async exclusive(c: Context, task: () => Promise<void>) {
    if (this.jobs.has(c.key) || this.busy.has(c.key)) throw Error('正在处理汇总')
    this.busy.add(c.key)
    try {
      await this.probeWrites.get(c.key)
      await task()
    } finally {
      this.busy.delete(c.key)
      this.notify(c.source)
    }
  }
  private async save(c: Context, before: string, text: string) {
    if ((await this.write(c, before, text, c.check)) !== 'saved')
      throw Error('正文有草稿或冲突，请保存后重试')
  }
  private async lastWrite(c: Context, runId: string) {
    const last = await c.store.last()
    if (!last || last.date !== c.today || last.runId !== runId || last.undone)
      throw Error('这次更新已变化，请重新查看')
    if (await c.store.pending(c.today)) throw Error('请先处理待核对的内容')
    return last
  }
  async undo(input: RollupInput<'undo'>) {
    const c = await this.context(input.source)
    await this.exclusive(c, async () => {
      const last = await this.lastWrite(c, input.runId)
      const state = await c.store.state()
      const current = (await c.docs.read(c.today)) ?? ''
      const { text, kept } = undoWrite(last.before, last.after, current)
      if (text !== current) await this.save(c, current, text)
      const earlier = new Set(last.consumed.map((x) => JSON.stringify(x)))
      const added = state.consumed.filter((x) => !earlier.has(JSON.stringify(x)))
      // An entry the user edited stays in the document, so its report stays recorded.
      const stays =
        last.mode === 'replay' && !kept.length
          ? []
          : added.filter((x) => x.inserted && mentions(text, x.projectId, x.reportDate))
      state.consumed = [...last.consumed, ...stays]
      state.undecided = last.undecided
      if (state.lateDate !== c.today) state.late = []
      state.lateDate = c.today
      const back = added.filter(
        (x) =>
          !stays.some((s) => s.projectId === x.projectId) &&
          !last.consumed.some(
            (old) =>
              old.projectId === x.projectId &&
              old.reportDate === x.reportDate &&
              old.blob === x.blob,
          ),
      )
      state.late = [...new Set([...state.late, ...back.map((x) => x.projectId)])]
      state.written = undefined
      await c.store.saveState(state)
      await c.store.saveLast({ ...last, undone: true, kept })
    })
    this.recheck(c)
  }
  async adoptPlan(input: RollupInput<'adoptPlan'>) {
    const c = await this.context(input.source)
    await this.exclusive(c, async () => {
      const last = await this.lastWrite(c, input.runId)
      const entry = last.entries.find((e) => e.id === input.entryId)
      if (entry?.plan?.state !== 'suggested') throw Error('这条计划建议已处理')
      const current = (await c.docs.read(c.today)) ?? ''
      const next = adoptPlan(current, entry)
      if (next === undefined && entry.section) throw Error('原段落已变化，请重新整理后核对建议')
      if (next === undefined) throw Error('正文中找不到「' + entry.title + '」，请手动修改计划')
      await this.save(c, current, next)
      last.after = last.after === current ? next : (adoptPlan(last.after, entry) ?? last.after)
      entry.plan.state = 'adopted'
      await c.store.saveLast(last)
    })
  }
  async place(input: RollupInput<'place'>) {
    const c = await this.context(input.source)
    await this.exclusive(c, async () => {
      if (await c.store.pending(c.today)) throw Error('请先处理待核对的内容')
      const state = await c.store.state()
      const block = state.undecided?.find((b) => b.id === input.id)
      if (!block) throw Error('这条内容已处理')
      const { group } = input
      if (group) {
        const current = (await c.docs.read(c.today)) ?? ''
        if (!groupTitles(current).includes(group)) throw Error('正文中没有这个分组，请重新选择')
        const merge = (text: string) =>
          mergeBlocks(text, [placed(block, group)], state.consumed, c.today, true)
        const merged = merge(current)
        await this.save(c, current, merged.text)
        const completed = state.completed
        const last = await c.store.last()
        await this.commit(c, state, {
          runId: last?.date === c.today && !last.undone ? last.runId : randomUUID(),
          before: current,
          merged,
          extend: (text) => merge(text).text,
        })
        state.completed = completed
        if (input.remember) state.homes = { ...state.homes, [block.projectId]: group }
      }
      state.undecided = state.undecided?.filter((b) => b.id !== input.id)
      await c.store.saveState(state)
    })
  }
  private recheck(c: Context) {
    const probing = this.probes.get(c.key)
    if (probing) void probing.done.then(() => this.checkReports(c))
    else this.checkReports(c)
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
    await this.exclusive(c, async () => {
      const candidate = await c.store.pending(c.today)
      if (!candidate || candidate.date !== c.today || candidate.id !== input.candidateId)
        throw Error('候选已更新')
      const state = await c.store.state()
      if (diffHash) {
        const latest = (await c.docs.read(c.today)) ?? ''
        if (candidate.rulesHash && candidate.rulesHash !== hash((await c.docs.readRules()) ?? ''))
          throw Error('生成规则已变化，请取消后重新生成')
        if (candidate.mode !== 'incremental' && hash(latest) !== candidate.baseHash)
          throw Error('正文已变化，请取消预览后重新汇总')
        const result = this.preview(latest, candidate, state)
        if (result.diffHash !== diffHash) throw Error('正文已变化，请重新核对差异')
        if (
          candidate.mode !== 'incremental' &&
          !preservesRewrite(latest, result.text, candidate.retiredImages, candidate.automaticImages)
        )
          throw Error('重写结果含敏感信息、结构异常或缺少图片，请取消后重新生成')
        if ((await this.write(c, latest, result.text, c.check)) !== 'saved')
          throw Error('正文有草稿或冲突，请保存后重新核对差异')
        const { completed } = state
        // Blocks of an incremental candidate left the count of new reports when it was saved.
        await this.commit(c, state, {
          runId: candidate.runId,
          input: candidate.input,
          automaticImages: candidate.automaticImages,
          before: latest,
          merged: result,
          mode: candidate.mode === 'incremental' ? undefined : candidate.mode,
        })
        if (candidate.mode !== 'incremental') {
          if (!candidate.input) state.completed = completed
          removeProcessed(state, reportsOf(result.consumed))
        }
      } else if (candidate.mode === 'incremental') {
        if (state.lateDate !== c.today) state.late = []
        state.lateDate = c.today
        state.late.push(...reportsOf(candidate.blocks ?? []).map((block) => block.projectId))
      }
      if (state.run) state.run.step = diffHash ? '已写入核对后的内容' : '已放弃待核对的内容'
      await c.store.saveState(state)
      await c.store.discard(c.today)
    })
    this.recheck(c)
  }
  private async execute(c: Context, run: RollupRun, signal: AbortSignal, resetRetry: boolean) {
    await this.probeWrites.get(c.key)
    const state = await c.store.state()
    const previousRun = state.run
    const prior = state.run?.date === c.today ? state.run : undefined
    if (state.lateDate !== c.today) state.late = []
    state.run = run
    const { store, today, docs } = c
    const check = () => {
      signal.throwIfAborted()
      c.check()
    }
    const progress: Progress = async (status, step) => {
      check()
      run.state = status
      if (step) run.step = step
      await store.saveState(state)
      this.notify(c.source)
    }
    const issues: string[] = []
    let fetchFailed = false,
      generationFailed = false,
      blocked = false
    const replay = run.trigger === 'replay'
    const incremental = !replay && run.trigger !== 'rewrite' && run.trigger !== 'archive'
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
      const snapshot: Snapshot =
        run.trigger === 'rewrite' && c.source === standaloneJournal
          ? { files: [], branches: [], archive: 'not-applicable', snapshotAt: 0 }
          : await this.snapshot(c, signal, incremental || run.trigger === 'archive', () => {
              return progress('archiving')
            })
      check()
      run.branches = snapshot.branches
      if (incremental || run.trigger === 'archive') state.archive = snapshot.archive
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
      const fresh = unconsumed(snapshot, today, state.consumed)
      if (!fetchFailed || snapshot.snapshotAt) {
        state.late = fresh.map((x) => x.projectId)
        state.lateDate = today
      }
      if (fetchFailed && !snapshot.files.length && !snapshot.profiles?.length) {
        run.state = 'failed'
        return
      }
      const previous = (await docs.dates()).filter((d) => d < today).at(-1)
      const carry = previous ? await store.carry(docs, previous, today, previousRun) : undefined
      let before = await docs.read(today)
      if (!incremental && !before?.trim()) throw Error('请先打开今日正文并保存生成规则')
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
      if (!before?.trim()) throw Error('今日正文为空或有草稿，请保存后重试')
      const base = before
      const rules = await docs.readRules()
      if (!rules?.trim()) {
        blocked = true
        throw Error('请先打开项目文档并保存生成规则')
      }
      const selected = recent(snapshot, today)
      if (replay && !selected.some((r) => r.reportDate === today))
        throw Error('今天没有已接收的汇报，正文未改')
      await progress('synthesizing', '正在核对产品方向、已有计划和各项目汇报')
      const {
        reports,
        issues: readIssues,
        photos,
        testPaths,
      } = await readReports(snapshot, selected, today, docs, check, c.local)
      issues.push(...readIssues)
      if (selected.length && !reports.length) {
        blocked = true
        throw Error(readIssues.join('，') || '没有可安全读取的汇报')
      }
      const materials = {
        profiles: await readProfiles(snapshot, check),
        reports: reports
          .filter((r) => r.formalBody?.trim())
          .map(sourceReport)
          .sort((a, b) => a.path.localeCompare(b.path)),
        pending: (state.undecided ?? []).map((b) => ({ ...b, images: [] })),
        homes: state.homes,
      }
      // The ledger drives discovery only. Never deprive the writer of already-read evidence.
      const fingerprint = hash(
        JSON.stringify([
          'visual-1',
          order,
          today,
          rules,
          materials.profiles,
          materials.reports,
          materials.homes,
          photos.map((p) => p.path),
          [...testPaths],
        ]),
      )
      if (
        incremental &&
        !issues.length &&
        !materials.pending.length &&
        state.written?.hash === hash(base) &&
        !prior?.branches.some((b) =>
          Object.values(b.imageReasons ?? {}).some((reason) => reason.includes('视觉审核不可用')),
        ) &&
        state.written.input === fingerprint
      ) {
        run.state = 'skipped'
        run.step = '今日正文、生成规则和资料均未变化'
        run.branches = prior?.branches ?? run.branches
        state.completed = today
        return
      }
      const owned =
        (state.written?.date === today && state.written.hash === hash(base)) ||
        (!!previous &&
          state.written?.date === previous &&
          base === carry &&
          state.written.hash === hash((await docs.read(previous)) ?? ''))
      const evidencePaths = new Set(reports.flatMap((r) => r.images))
      const previousWrite =
        state.written?.automaticImages === undefined ? await store.last() : undefined
      const retired =
        state.written?.date === today && state.written.automaticImages !== undefined
          ? state.written.automaticImages
          : legacyImages(
              base,
              evidencePaths,
              testPaths,
              owned && previousWrite && !previousWrite.undone ? previousWrite.before : undefined,
            )
      if (photos.length) await progress('synthesizing', '正在查看候选配图，核对画面与项目进展')
      const { selected: chosen, reasons } = await choosePhotos(
        photos,
        rules,
        run,
        order,
        signal,
        (req) => this.host.generate(req),
      )
      check()
      await progress('synthesizing', '正在通读全部资料，编写整篇项目进度与计划')
      const result = await rewrite({
        base,
        retired,
        selected: chosen,
        testPaths,
        rules,
        run,
        materials,
        order,
        signal,
        generate: (req) => this.host.generate(req),
      })
      check()
      for (const branch of run.branches)
        for (const path of branch.images ?? []) {
          if (!reasons[path]) continue
          ;(branch.imageReasons ??= {})[path] = result.automaticImages.some((t) => t.includes(path))
            ? '已配入正文'
            : reasons[path] === '视觉审核通过'
              ? '正文未采用'
              : reasons[path]
        }
      const consumed = reports.map(({ projectId, reportDate, file }) => ({
        projectId,
        reportDate,
        blob: file.blob,
        inserted: '',
        documentDate: today,
      }))
      const lines = result.markdown.split('\n')
      const entries = result.sources.flatMap(({ projectId, targets, skip }) => {
        const branch = run.branches.find((b) => b.projectId === projectId)!
        branch.target = targets[0]
        branch.summary = targets.join('、') || skip || undefined
        branch.skipped = !targets.length
        return targets.map((title, i) => ({
          projectId,
          title,
          id: projectId + ':' + i,
          group: '综合编写',
          text: lines.find((line) => line.includes(title)) ?? title,
        }))
      })
      const merged = { text: result.markdown, entries, consumed, unplaced: [] }
      const warnings = [
        ...result.warnings,
        ...issues.map((message) => ({ heading: '资料', message })),
      ]
      if (incremental && !owned)
        warnings.push({ heading: '人工内容', message: '底稿有手写改动或首次整理，请核对全文差异' })
      if ((await docs.readRules()) !== rules) throw Error('生成规则已变化，请重新生成')
      await store.saveEvidence(run.id, {
        date: today,
        revision: snapshot.revision,
        materials,
        originalReports: reports
          .filter((r) => r.images.length || r.body.trim() !== r.formalBody?.trim())
          .map((r) => ({ path: r.file.path, body: r.body, images: r.images })),
        imageSelection: { chosen, reasons, used: result.automaticImages },
        sources: result.sources,
        checks: result.checks,
        warnings,
        rules,
        receipts: reports.map((r) => ({
          path: r.file.path,
          blob: r.file.blob,
          receipt: r.receipt,
        })),
      })
      const outcome = issues.length ? 'partial' : 'succeeded'
      if (
        incremental &&
        owned &&
        !result.warnings.length &&
        !readIssues.length &&
        !fetchFailed &&
        !snapshot.branches.some((b) => b.result === 'rejected')
      ) {
        const deadline = Date.now() + (this.host.draftWaitMs ?? 15000)
        for (;;) {
          check()
          if ((await docs.readRules()) !== rules) throw Error('生成规则已变化，请重新生成')
          const status = await this.write(c, before, result.markdown, check)
          if (status === 'saved') {
            await this.commit(c, state, {
              runId: run.id,
              before: base,
              merged,
              mode: 'rewrite',
              input: fingerprint,
              automaticImages: result.automaticImages,
            })
            removeProcessed(state, consumed)
            run.state = outcome
            run.step = '已更新全文'
            return
          }
          if (status !== 'dirty' || Date.now() >= deadline) break
          await setTimeout(500, undefined, { signal })
        }
        warnings.push({ heading: '人工内容', message: '编辑器有草稿或正文已变化，未覆盖原文' })
      }
      check()
      await store.savePending({
        id: randomUUID(),
        date: today,
        mode: replay ? 'replay' : 'rewrite',
        baseHash: hash(base),
        baseText: base,
        runId: run.id,
        branches: run.branches,
        engine: run.engine,
        createdAt: Date.now(),
        input: fingerprint,
        automaticImages: result.automaticImages,
        retiredImages: retired,
        rulesHash: hash(rules),
        merged: { consumed, undecided: [], entries },
        markdown: result.markdown,
        warnings,
      })
      run.step = '全文已备好，请核对后写入'
      run.state = outcome
    } catch (e) {
      run.state = 'failed'
      if (e instanceof TextRuntimeFailure) {
        generationFailed = true
        run.attempts.push(...e.attempts)
      }
      if (e instanceof Error && /敏感|规则/.test(e.message)) blocked = true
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
          message: [...new Set(issues)].join('，'),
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
