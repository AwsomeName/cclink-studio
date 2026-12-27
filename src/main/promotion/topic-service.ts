import { createHash, randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileService } from '../fs/file-service'
import { isFixedSpacePath } from '../../shared/fixed-spaces'
import {
  nextTopicDate,
  topicPlanSchema,
  type TopicCommand,
  type TopicPlan,
  type TopicSnapshot,
} from '../../shared/promotion-topics'
import {
  fileExistsSafe,
  isEnoent,
  readRegularTextStrict,
  resolveSafeFile,
  withFeatureLock,
} from '../fs/product-fs-guard'
import type { GitExecutor } from '../git-backup/git-executor'
import { scheduleDay } from '../scheduled-task/built-in-daily-flow'
import type { ScheduledTaskService } from '../scheduled-task/scheduled-task-service'
import { readWorkspaceSettings } from '../workspace/workspace-settings-files'
import type { WorkspaceStateService } from '../workspace/workspace-state-service'
import { generateTopics, readTopicFeatures, readTopicSources } from './topic-generator'

const folder = ['宣发']
const file = '选题与排期.json'
const maxBytes = 8 * 1024 * 1024
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone
type Scheduler = Pick<ScheduledTaskService, 'registerBuiltInFlow' | 'getRuntimeStatus'>
type Scope = Pick<WorkspaceStateService, 'getFixedSpaces' | 'assertWorkspaceOrigin'>

async function load(root: string): Promise<{ plan: TopicPlan; hash: string | null }> {
  const path = await resolveSafeFile(root, folder, file, false)
  const info =
    path &&
    (await lstat(path).catch((e) => {
      if (!isEnoent(e)) throw e
      return null
    }))
  if (!info)
    return {
      hash: null,
      plan: {
        version: 1,
        enabled: false,
        time: '09:00',
        lastGeneratedDate: null,
        lastSource: null,
        generation: 0,
        summary: '',
        candidates: [],
        scheduled: [],
        draftTopicId: null,
      },
    }
  if (info.size > maxBytes) throw Error('选题与排期文件超过 8 MB，已保留原文件。')
  const raw = await readRegularTextStrict(root, folder, file)
  try {
    if (raw === null) throw Error()
    return {
      plan: topicPlanSchema.parse(JSON.parse(raw)),
      hash: createHash('sha256').update(raw).digest('hex'),
    }
  } catch {
    throw Error('宣发/选题与排期.json 损坏或版本不支持。已保留原文件，请检查后重试。')
  }
}

function applyChange(
  plan: TopicPlan,
  cmd: Exclude<TopicCommand, { type: 'read' | 'generate' }>,
  today: string,
) {
  switch (cmd.type) {
    case 'settings':
      plan.enabled = cmd.enabled
      plan.time = cmd.time
      return
    case 'create':
      plan.scheduled.push({ ...cmd.topic, id: randomUUID(), status: 'ready' })
      return
    case 'adopt':
    case 'skip': {
      const index = plan.candidates.findIndex((c) => c.id === cmd.id)
      if (index < 0) throw Error('推荐题目已更新或处理，请刷新。')
      const [{ id, title, angle, feature, platforms }] = plan.candidates.splice(index, 1)
      if (cmd.type === 'adopt')
        plan.scheduled.push({
          id,
          title,
          angle,
          feature,
          platforms,
          date: nextTopicDate(today, plan.scheduled),
          status: 'ready',
        })
      return
    }
  }
  const topic = plan.scheduled.find((t) => t.id === cmd.id)
  if (!topic) throw Error('主题已移出排期，请刷新。')
  if (cmd.type === 'handoff') {
    if (!topic.platforms.length) throw Error('请先勾选目标平台。')
    topic.status = 'handed'
    plan.draftTopicId = topic.id
  } else if (cmd.type === 'remove') {
    plan.scheduled = plan.scheduled.filter((t) => t.id !== cmd.id)
    if (plan.draftTopicId === cmd.id) plan.draftTopicId = null
  } else {
    topic.date = cmd.date
    topic.platforms = cmd.platforms
  }
}

/** The scheduler owns time. Manual and scheduled commands share a single per-root mutation queue. */
export class TopicService {
  private readonly flows = new Map<string, () => void>()
  private readonly failures = new Map<string, string>()
  private disposed = false

  constructor(
    private readonly scope: Scope,
    private readonly scheduler: Scheduler,
    private readonly files: FileService,
    private readonly git: Pick<GitExecutor, 'run'>,
    private readonly changed: (root: string) => void,
    private readonly now = Date.now,
  ) {}

  dispose() {
    this.disposed = true
    for (const cancel of this.flows.values()) cancel()
    this.flows.clear()
  }

  private async check(root: string) {
    if (
      this.disposed ||
      isFixedSpacePath(this.scope.getFixedSpaces(), root) ||
      (await realpath(root)) !== root
    )
      throw Error('请打开普通本地项目。')
    await this.scope.assertWorkspaceOrigin(root)
    const { settings } = await readWorkspaceSettings(root)
    if (settings.type !== 'general' && settings.type !== 'electronics')
      throw Error('该空间不支持项目宣发。')
  }

  /** Restore enabled projects independently of whether their promotion tab is visible. */
  async restore(root: string) {
    if (this.disposed || this.flows.has(root)) return
    await withFeatureLock(join(root, '宣发', file), async () => {
      if ((await realpath(root)) !== root || !(await fileExistsSafe(root, folder, file))) return
      await this.check(root)
      const { plan } = await load(root)
      if (plan.enabled && !this.flows.has(root)) this.schedule(root, plan)
    })
  }

  private schedule(root: string, plan: TopicPlan) {
    this.flows.get(root)?.()
    this.flows.delete(root)
    if (!plan.enabled || this.disposed) return
    const id = 'promotion-topics-' + createHash('sha256').update(root).digest('hex')
    const cancel = this.scheduler.registerBuiltInFlow({
      id,
      readSchedule: async () => {
        await this.check(root)
        const { plan: current } = await load(root)
        return current.enabled ? { time: current.time, timezone: timezone(), catchUp: true } : null
      },
      trigger: async () => {
        // Do not hold the scheduler queue during directory scans or Git reads.
        void this.runDaily(root).catch((error) => {
          if (this.disposed) return
          this.failures.set(
            root,
            '自动出题失败，' + (error instanceof Error ? error.message : String(error)),
          )
          this.changed(root)
        })
      },
    })
    this.flows.set(root, cancel)
  }

  async runDaily(root: string) {
    const data = await this.execute(root, { type: 'daily' })
    if (data && !this.disposed) this.changed(root)
    return data
  }

  async command(
    root: string,
    cmd: TopicCommand,
    assertCurrent: () => void,
  ): Promise<TopicSnapshot> {
    const result = await this.execute(root, cmd, assertCurrent)
    if (!result) throw Error('选题暂不可用。')
    return result
  }

  private execute(root: string, cmd: TopicCommand | { type: 'daily' }, assertCurrent?: () => void) {
    return withFeatureLock(join(root, '宣发', file), async () => {
      const assertActive = () => {
        if (this.disposed) throw Error('选题服务已关闭。')
        assertCurrent?.()
      }
      assertActive()
      await this.check(root)
      const { plan, hash } = await load(root)
      const now = this.now()
      const today = scheduleDay(timezone(), now)
      if (
        cmd.type === 'daily' &&
        (!plan.enabled ||
          plan.lastGeneratedDate === today ||
          new Date(now).toTimeString().slice(0, 5) < plan.time)
      )
        return null
      if (plan.lastGeneratedDate !== today) plan.candidates = []
      const assets = await readTopicFeatures(this.files, root, assertActive)
      if (cmd.type === 'daily' || cmd.type === 'generate') {
        const feature = cmd.type === 'generate' ? cmd.feature : undefined
        const target = feature && assets.features.find((f) => f.name === feature)
        if (feature && !target) throw Error('功能目录已变化，请刷新。')
        const sources = target
          ? { features: [target], changes: [], headings: [] }
          : await readTopicSources(root, assets.features, this.git)
        const batch = generateTopics(
          sources,
          today,
          plan.generation,
          plan.scheduled.map((t) => t.title),
        )
        if (target) {
          batch.summary =
            target.name +
            ' · ' +
            (batch.candidates.length ? '生成 ' + batch.candidates.length + ' 条' : '相关选题已排期')
          batch.candidates.push(...plan.candidates.filter((item) => item.feature !== target.name))
        }
        Object.assign(plan, batch)
        plan.generation++
        plan.lastGeneratedDate = today
        plan.lastSource = cmd.type === 'daily' ? 'daily' : 'manual'
      } else if (cmd.type !== 'read') {
        if (
          cmd.type === 'create' &&
          cmd.topic.feature &&
          !assets.features.some((f) => f.name === cmd.topic.feature)
        )
          throw Error('功能目录已变化，请刷新。')
        applyChange(plan, cmd, today)
      }
      assertActive()
      if (cmd.type !== 'read') {
        if (!topicPlanSchema.safeParse(plan).success)
          throw Error('选题数据无效或排期已满，未保存。')
        const body = JSON.stringify(plan, null, 2) + '\n'
        if (Buffer.byteLength(body) > maxBytes) throw Error('排期文件过大，请先移出旧主题。')
        await this.scope.assertWorkspaceOrigin(root)
        assertActive()
        const target = await resolveSafeFile(root, folder, file, true)
        if (!target) throw Error('排期目录不可用。')
        const saved = await this.files.withAccess(
          { trustedWorkspace: { kind: 'local', rootPath: root }, assertCurrent: assertActive },
          () => this.files.saveTaskMarkdown(target, body, hash),
        )
        if (saved.status !== 'saved') throw Error('排期已在其他位置修改，请刷新后重试。')
        if (cmd.type === 'generate' || cmd.type === 'daily' || cmd.type === 'settings')
          this.failures.delete(root)
      }
      assertActive()
      if (cmd.type === 'settings' || (plan.enabled && !this.flows.has(root)))
        this.schedule(root, plan)
      const scheduleNotice =
        plan.enabled && this.scheduler.getRuntimeStatus().state !== 'ready'
          ? 'Studio 定时调度尚未就绪，可手动生成。'
          : this.failures.get(root)
      return { ...plan, ...assets, today, scheduleNotice }
    })
  }
}
