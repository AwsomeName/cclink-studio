import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { z } from 'zod'
import {
  journalDay,
  journalBrief,
  journalPolicy,
  localJournalDate,
  undoJournalChange,
  type JournalCommand,
  type JournalDay,
  type JournalPolicy,
  type JournalView,
  type JournalNode,
} from '../../shared/hub-journal'
import type { HubOverview } from '../../shared/project-hub'
import { collectEvidence, pendingSources, registeredRepos } from './hub-journal-evidence'
import { type HubTransport } from './project-hub-github'
import { filterAgentEvidence } from './workspace-brief-ai'

type Context = {
  board: Pick<HubOverview, 'readAt' | 'projects' | 'revision' | 'repository' | 'directory'>
  workspace: string
  check: () => void
  connect: () => Promise<HubTransport>
  generate: (prompt: string) => Promise<string>
  confirm: (detail: string) => Promise<boolean>
  signal: AbortSignal
}
class JournalError extends Error {}
const limit = 24 * 1024 * 1024
async function read<T>(file: string, schema: z.ZodType<T>) {
  const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.size > limit)
      throw new JournalError('本机记录异常，请先检查存储文件')
    return schema.parse(JSON.parse(await fd.readFile('utf8')))
  } finally {
    await fd.close()
  }
}
async function save(file: string, value: unknown, check: () => void) {
  const text = JSON.stringify(value)
  if (Buffer.byteLength(text) > limit) throw new JournalError('当日内容超过存储上限，尚未保存')
  const tmp = file + '.' + randomUUID()
  const fd = await open(tmp, 'wx', 0o600)
  try {
    try {
      await fd.writeFile(text)
      await fd.sync()
    } finally {
      await fd.close()
    }
    check()
    await rename(tmp, file)
  } finally {
    await rm(tmp, { force: true }).catch(() => {})
  }
}
function validateNodes(nodes: JournalNode[]) {
  const ids = new Set(nodes.map((n) => n.id))
  const groups = new Set(nodes.filter((n) => !n.parent).map((n) => n.id))
  if (ids.size !== nodes.length || nodes.some((n) => n.parent && !groups.has(n.parent)))
    throw new JournalError('事项编号或所属分组无效')
}

// Materialize each new observation once. Subsequent renders, manual corrections
// and unchanged reads must all use the stored prose, never reconstruct it.
function addProgress(nodes: JournalNode[], projects: string[], text: string) {
  if (!text.trim()) return
  for (const node of nodes) {
    if (!node.parent || !node.links.some((id) => projects.includes(id))) continue
    if (node.progress === text || node.progress.startsWith(text + '\n')) continue
    const next = node.progress ? text + '\n' + node.progress : text
    // Long notes remain intact. The complete evidence is always available.
    if (next.length <= 32000) node.progress = next
  }
}

function updateReports(day: JournalDay, before: JournalDay['reports']) {
  for (const report of day.reports) {
    if (before.find((r) => r.id === report.id)?.summary !== report.summary)
      addProgress(day.nodes, [report.id], report.summary)
  }
}

export class HubJournal {
  private queue = Promise.resolve()
  private jobs = new Set<string>()
  constructor(
    private readonly root: string,
    private readonly clock = () => new Date(),
  ) {}
  private serial<T>(task: () => Promise<T>) {
    const result = this.queue.then(task)
    this.queue = result.then(
      () => {},
      () => {},
    )
    return result
  }

  async run(cmd: JournalCommand, ctx: Context): Promise<JournalView> {
    const { action, source, readAt } = cmd
    const { board } = ctx
    const today = localJournalDate(this.clock())
    const key = createHash('sha256')
      .update(JSON.stringify([ctx.workspace, source]))
      .digest('hex')
    const dir = join(this.root, 'project-panorama', key)
    const settings = join(dir, 'access.json')
    const file = (date: string) => join(dir, z.iso.date().parse(date) + '.json')
    const check = () => {
      ctx.check()
      if (
        ctx.signal.aborted ||
        source !== (board.repository ?? board.directory) ||
        board.readAt !== readAt
      )
        throw new JournalError('来源已切换，请重新打开全景')
      if (localJournalDate(this.clock()) !== today)
        throw new JournalError('日期已变化，请返回今天后重试')
    }
    const policy = async (): Promise<JournalPolicy> => {
      try {
        await stat(settings)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { repos: [], ai: false }
        throw err
      }
      return read(settings, journalPolicy)
    }
    const load = async (date: string) => {
      const day = await read(file(date), journalDay)
      if (day.date !== date) throw new JournalError('存储日期不一致，已停止写入')
      validateNodes(day.nodes)
      return day
    }
    const commit = async (day: JournalDay) => {
      if (day.date !== today) throw new JournalError('历史记录只读')
      validateNodes(day.nodes)
      day.revision++
      day.saved = this.clock().getTime()
      await save(file(today), journalDay.parse(day), check)
    }
    const view = await this.serial(async (): Promise<JournalView> => {
      check()
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const dates = (await readdir(dir))
        .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
        .map((n) => n.slice(0, 10))
        .sort()
      const date = action.kind === 'open' ? (action.date ?? today) : action.date
      const access = await policy()
      let day = dates.includes(date) ? await load(date) : undefined
      if (action.kind === 'open') {
        if (date === today && action.seed && action.reports) {
          const ids = new Set(board.projects.map((p) => p.id))
          const reports = action.reports.filter((p) => ids.has(p.id))
          if (!day) {
            const previous = dates.filter((d) => d < today).at(-1)
            const last = previous ? await load(previous) : undefined
            day = {
              date,
              previous,
              version: 1,
              saved: 0,
              revision: 0,
              nodes: last?.nodes ?? structuredClone(action.seed),
              history: [],
              reports,
              sources: pendingSources(board.projects, last?.sources ?? []),
              revisionId: board.revision,
            }
            updateReports(day, last?.reports ?? [])
            await commit(day)
            dates.push(date)
            dates.sort()
          } else if (
            day.revisionId !== board.revision ||
            JSON.stringify(day.reports) !== JSON.stringify(reports)
          ) {
            const previousReports = day.reports
            day.reports = reports
            updateReports(day, previousReports)
            day.revisionId = board.revision
            day.sources = pendingSources(board.projects, day.sources).map((s) => {
              const prior = day!.sources.find((x) => x.repo === s.repo)
              return prior ? { ...prior, projects: s.projects } : s
            })
            await commit(day)
          }
        }
      } else {
        if (!day || day.date !== today || day.revision !== action.revision)
          throw new JournalError('内容已变化，未覆盖其他修改。请重新读取后核对。')
        if (action.kind === 'edit' || action.kind === 'undo') {
          const current = day
          const change =
            action.kind === 'undo'
              ? undo(day, action.index)
              : {
                  before: current.nodes.find((n) => n.id === action.node.id) ?? null,
                  after: action.node,
                }
          const id = (change.before ?? change.after)!.id
          const node = change.after
          if (!node) day.nodes = day.nodes.filter((n) => n.id !== id)
          else if (change.before) day.nodes = day.nodes.map((n) => (n.id === id ? node : n))
          else day.nodes.push(node)
          day.history.push({
            ...change,
            time: this.clock().getTime(),
            undo: action.kind === 'undo',
          })
          await commit(day)
        }
      }
      check()
      const previous = day?.previous ? await load(day.previous) : undefined
      return {
        today,
        dates,
        day,
        policy: access,
        previous: previous && {
          sources: previous.sources,
          saved: previous.saved,
          reports: previous.reports,
          nodes: previous.nodes,
          date: previous.date,
        },
      }
    })
    if (action.kind === 'open' || action.kind === 'edit' || action.kind === 'undo') return view
    const day = view.day!
    if (action.kind === 'policy') {
      const allowed = registeredRepos(board.projects)
      if (action.policy.repos.some((r) => !allowed.has(r))) throw new JournalError('仓库登记已改变')
      if (
        action.policy.repos.length &&
        !(await ctx.confirm(
          '每个有记录日首次进入时读取以下仓库默认分支的提交编号、时间和标题。不会写回仓库。' +
            (action.policy.ai
              ? '新增提交标题将由当前 Agent 模型处理，不发送个人笔记。'
              : '仅在本地展示，不发给 AI。') +
            '\n' +
            source +
            '\n' +
            action.policy.repos.join('\n'),
        ))
      )
        return view
      return this.serial(async () => {
        check()
        await save(settings, action.policy, check)
        return { ...view, day: await load(today), policy: action.policy }
      })
    }
    if (action.kind === 'suggest') {
      const n = day.nodes.find((n) => n.id === action.id)
      if (!n || !n.parent) throw new JournalError('事项不存在')
      const prompt = filterAgentEvidence(
        JSON.stringify({ 事项: n.title, 计划: n.plan, 要求: action.instruction }),
      )
      if (
        !prompt ||
        prompt !== JSON.stringify({ 事项: n.title, 计划: n.plan, 要求: action.instruction })
      )
        throw new JournalError('存在敏感内容，未发送')
      let suggestion: string
      try {
        suggestion = filterAgentEvidence(
          (
            await ctx.generate(
              '根据要求改写该事项的下一步计划。只输出计划文本，不执行操作，不添加事实。' + prompt,
            )
          ).trim(),
        )
      } catch {
        throw new JournalError('AI 暂不可用，原计划未修改')
      }
      check()
      if (!suggestion || suggestion.length > 32000)
        throw new JournalError('建议内容无效，已保留原计划')
      return { ...view, suggestion }
    }
    if (!view.policy.repos.length || (!action.manual && day.collected)) return view
    if (this.jobs.has(key)) throw new JournalError('正在读取项目更新')
    this.jobs.add(key)
    try {
      const sources = pendingSources(board.projects, day.sources).map((s) => ({
        ...s,
        before: day.sources.find((x) => x.repo === s.repo)?.before ?? s.head,
      }))
      const collected = await collectEvidence(
        sources,
        view.policy,
        ctx.connect,
        async (prompt) => {
          check()
          if (JSON.stringify(await policy()) !== JSON.stringify(view.policy))
            throw new JournalError('读取范围已改变')
          return ctx.generate(prompt)
        },
        ctx.signal,
        today,
      )
      return await this.serial(async () => {
        check()
        if (JSON.stringify(await policy()) !== JSON.stringify(view.policy))
          throw new JournalError('读取范围已改变，已忽略本次结果')
        // Merge evidence into the most recent text even when an edit finished during collection.
        const latest = await load(today)
        latest.sources = collected.map((row) => {
          const prior = latest.sources.find((s) => s.repo === row.repo)
          if (prior?.commits.length && row.status === '读取失败')
            return {
              ...prior,
              checked: row.checked,
              status: row.status,
              detail: row.detail + '。下方保留上次成功读取的记录。',
            }
          if (row.status === '有更新') {
            if (prior && prior.head === row.head)
              return { ...row, summary: prior.summary, lastUpdate: prior.lastUpdate }
            addProgress(latest.nodes, row.projects, journalBrief(row))
          }
          return row
        })
        latest.collected = this.clock().getTime()
        await commit(latest)
        return { ...view, day: latest }
      })
    } finally {
      this.jobs.delete(key)
    }
  }
}
export function journalMessage(error: unknown) {
  return error instanceof JournalError
    ? error.message
    : '无法安全读取或保存全景，请检查本机存储、工作空间及数据来源后重试。'
}
function undo(day: JournalDay, index: number) {
  try {
    return undoJournalChange(day, index)
  } catch (error) {
    throw new JournalError(error instanceof Error ? error.message : '撤销失败')
  }
}
