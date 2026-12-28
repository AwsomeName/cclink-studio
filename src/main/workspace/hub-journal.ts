import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, readdir, stat } from 'node:fs/promises'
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
import {
  JournalDocuments,
  JournalError,
  normalizeJournalRules,
  readRegular,
  renderDefaultJournalRules,
  renderJournalMarkdown,
  writeAtomic,
} from './hub-journal-markdown'
import { type HubTransport } from './project-hub-github'
import { filterAgentEvidence } from './workspace-brief-ai'

type Context = {
  timezone?: string
  board: Pick<HubOverview, 'readAt' | 'projects' | 'revision' | 'repository' | 'directory'>
  workspace: string
  check: () => void
  connect: () => Promise<HubTransport>
  generate: (prompt: string) => Promise<string>
  confirm: (detail: string) => Promise<boolean>
  signal: AbortSignal
  /** Time for reading and AI together. Must end before `signal` does, see `withinBudget`. */
  budgetMs?: number
}
// The caller aborts the whole request after 180 seconds.
const defaultBudgetMs = 165_000

/** A slow model may only cost its own answer. Evidence already read is still saved afterwards. */
async function withinBudget<T>(deadline: number, task: () => Promise<T>): Promise<T> {
  const left = deadline - Date.now()
  if (left <= 0) throw new JournalError('AI 整理超时')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      task(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new JournalError('AI 整理超时')), left)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
async function read<T>(file: string, schema: z.ZodType<T>) {
  return schema.parse(JSON.parse(await readRegular(file)))
}
async function save(file: string, value: unknown, check: () => void) {
  await writeAtomic(file, JSON.stringify(value), check)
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

// Evidence and plan advice find a document row through these nodes. Projects registered after the
// first day need one too; existing nodes and the document itself are never changed by this.
function newlyRegistered(nodes: JournalNode[], seed: JournalNode[]) {
  const ids = new Set(nodes.map((n) => n.id))
  // The same project can acquire a second product. Keep both links so the renderer
  // knows that a commit alone cannot identify one product's integration row.
  const items = seed.filter(
    (n) =>
      n.parent &&
      n.links.length > 0 &&
      !ids.has(n.id) &&
      !nodes.some(
        (x) =>
          x.parent === n.parent &&
          (x.title === n.title || n.links.some((id) => x.links.includes(id))),
      ),
  )
  const sections = seed.filter(
    (n) => !n.parent && !ids.has(n.id) && items.some((item) => item.parent === n.id),
  )
  return structuredClone([...sections, ...items])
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
    const today = localJournalDate(this.clock(), ctx.timezone)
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
        throw new JournalError('来源已切换，请重新打开项目文档')
      if (localJournalDate(this.clock(), ctx.timezone) !== today)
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
    check()
    const documents = await JournalDocuments.at(ctx.workspace, key, board.directory)
    const recorded = async () =>
      (await readdir(dir))
        .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
        .map((n) => n.slice(0, 10))
        .sort()
    // Always read again: the shared editor and other programs change these files directly.
    const texts = async (date: string, dates: string[], nodesForRules?: JournalNode[]) => {
      const converted = async (d: string) =>
        d < today && dates.includes(d) && (await recorded()).includes(d)
          ? renderJournalMarkdown((await load(d)).nodes)
          : undefined
      const own = await documents.read(date)
      const markdown = own ?? (await converted(date))
      const previous = markdown === undefined ? undefined : dates.filter((d) => d < date).at(-1)
      const rulesMarkdown = await documents.readRules()
      const defaultRules = renderDefaultJournalRules(nodesForRules ?? [])
      const rulesCustomized =
        rulesMarkdown !== undefined &&
        normalizeJournalRules(rulesMarkdown) !== normalizeJournalRules(defaultRules)
      return {
        todayPath: documents.path(today),
        markdownPath: own === undefined ? undefined : documents.path(date),
        markdown,
        previousMarkdown:
          previous && ((await documents.read(previous)) ?? (await converted(previous))),
        rulesPath: rulesMarkdown === undefined ? undefined : documents.rulesPath(),
        rulesMarkdown,
        defaultRulesMarkdown: rulesMarkdown === undefined ? undefined : defaultRules,
        rulesCustomized,
      }
    }
    const view = await this.serial(async (): Promise<JournalView> => {
      check()
      await mkdir(dir, { recursive: true, mode: 0o700 })
      const dates = await recorded()
      const date = action.kind === 'open' ? (action.date ?? today) : action.date
      const access = await policy()
      let day = dates.includes(date) ? await load(date) : undefined
      if (action.kind === 'open') {
        // Opening order for today: its own file (even empty) > the last saved document >
        // the latest structured record, rendered once as it was before today's update > seed.
        // Old records are only read here; `commit` writes today's JSON alone and `create` never
        // replaces a file, so repeated or concurrent opens cannot import twice or overwrite.
        const fresh = date === today && (await documents.read(today)) === undefined
        const last = fresh ? (await documents.dates()).filter((d) => d < today).at(-1) : undefined
        const legacy = fresh && !last ? dates.filter((d) => d <= today).at(-1) : undefined
        let pending = false
        const legacyText = legacy ? renderJournalMarkdown((await load(legacy)).nodes) : undefined
        if (date === today && action.seed && action.reports) {
          const ids = new Set(board.projects.map((p) => p.id))
          const reports = action.reports.filter((p) => ids.has(p.id))
          const added = day ? newlyRegistered(day.nodes, action.seed) : []
          if (!day) {
            const previous = dates.filter((d) => d < today).at(-1)
            const last = previous ? await load(previous) : undefined
            day = {
              date,
              previous,
              version: 1,
              saved: 0,
              revision: 0,
              nodes: last
                ? [...last.nodes, ...newlyRegistered(last.nodes, action.seed)]
                : structuredClone(action.seed),
              history: [],
              reports,
              sources: pendingSources(board.projects, last?.sources ?? []),
              revisionId: board.revision,
            }
            updateReports(day, last?.reports ?? [])
            pending = true
            dates.push(date)
            dates.sort()
          } else if (
            added.length ||
            day.revisionId !== board.revision ||
            JSON.stringify(day.reports) !== JSON.stringify(reports)
          ) {
            day.nodes.push(...added)
            const previousReports = day.reports
            day.reports = reports
            updateReports(day, previousReports)
            day.revisionId = board.revision
            day.sources = pendingSources(board.projects, day.sources).map((s) => {
              const prior = day!.sources.find((x) => x.repo === s.repo)
              return prior ? { ...prior, projects: s.projects } : s
            })
            pending = true
          }
        }
        // Validate before creating the document, then persist the new reports. A failed
        // creation must leave the original structured record available for an identical retry.
        if (fresh && day) {
          if (pending) validateNodes(journalDay.parse(day).nodes)
          const text = last === undefined ? undefined : await documents.carry(last, today)
          await documents.create(
            today,
            text ?? legacyText ?? renderJournalMarkdown(day.nodes),
            check,
          )
        }
        if (pending && day) await commit(day)
        if (date === today && day && (await documents.readRules()) === undefined) {
          const defaultNodes = day.nodes.length ? day.nodes : (action.seed ?? [])
          await documents
            .createRules(renderDefaultJournalRules(defaultNodes), check)
            .catch((err) => {
              if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
            })
        }
      } else if (action.kind === 'reset-rules') {
        const fallbackDate = dates.includes(today) ? today : dates.at(-1)
        const latestDay = fallbackDate ? await load(fallbackDate) : day
        await documents.writeRules(renderDefaultJournalRules(latestDay?.nodes ?? []), check)
      } else if (action.kind === 'synthesis') {
        if (!day || day.date !== today) throw new JournalError('历史记录只读')
        if (day.synthesis) {
          day.synthesis = {
            ...day.synthesis,
            status: action.status,
            ...(action.detail ? { detail: action.detail } : {}),
          }
          await commit(day)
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
      // Since the first document, only documents are records. A removed file must not come back as
      // a conversion of structured data that the user never saw on that day.
      const written = await documents.dates()
      const legacyDates = dates.filter((d) => !written.length || d < written[0])
      const all = [...new Set([...legacyDates, ...written])].sort()
      const latestRulesDate = dates.includes(today) ? today : dates.at(-1)
      const rulesNodes =
        latestRulesDate === date && day
          ? day.nodes
          : latestRulesDate
            ? (await load(latestRulesDate)).nodes
            : day?.nodes
      return {
        today,
        timezone: ctx.timezone,
        dates: all,
        day,
        ...(await texts(date, all, rulesNodes)),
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
    if (
      action.kind === 'open' ||
      action.kind === 'edit' ||
      action.kind === 'undo' ||
      action.kind === 'synthesis' ||
      action.kind === 'reset-rules'
    )
      return view
    const day = view.day!
    const latestTexts = () => texts(today, view.dates, day.nodes)
    if (action.kind === 'policy') {
      const allowed = registeredRepos(board.projects)
      if (action.policy.repos.some((r) => !allowed.has(r))) throw new JournalError('仓库登记已改变')
      if (
        action.policy.repos.length &&
        !(await ctx.confirm(
          '每个有记录日首次进入时只读获取以下仓库默认分支的近期提交、变更文件、最新发布及关键文档（STUDIO_HOME.md、README.md、CHANGELOG.md、docs/README.md），不会写回仓库。' +
            (action.policy.ai
              ? '上述资料与当前项目正文（脱敏后）将交给当前 Agent 模型，用于综合整理今日项目文档。'
              : '仅在本地展示于更新依据，不发给 AI。') +
            '\n' +
            source +
            '\n' +
            action.policy.repos.join('\n'),
        ))
      )
        return { ...view, ...(await latestTexts()) }
      return this.serial(async () => {
        check()
        await save(settings, action.policy, check)
        return {
          ...view,
          ...(await latestTexts()),
          day: await load(today),
          policy: action.policy,
        }
      })
    }
    if (action.kind === 'suggest') {
      const n = day.nodes.find((n) => n.id === action.id)
      if (!n || !n.parent) throw new JournalError('事项不存在')
      const input = JSON.stringify({
        事项: n.title,
        计划: action.plan ?? n.plan,
        要求: action.instruction,
      })
      const prompt = filterAgentEvidence(input)
      if (!prompt || prompt !== input) throw new JournalError('存在敏感内容，未发送')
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
      return { ...view, ...(await latestTexts()), suggestion }
    }
    if (!view.policy.repos.length || (!action.manual && day.collected)) return view
    if (this.jobs.has(key)) throw new JournalError('正在读取项目更新')
    this.jobs.add(key)
    try {
      const sources = pendingSources(board.projects, day.sources).map((s) => {
        const prior = day.sources.find((x) => x.repo === s.repo)
        return {
          ...s,
          before: prior?.status === '首次读取' ? undefined : (prior?.before ?? s.head),
        }
      })
      const deadline = Date.now() + (ctx.budgetMs ?? defaultBudgetMs)
      const baseMarkdown = (await documents.read(today)) ?? ''
      const rulesMarkdown = await documents.readRules()
      const defaultRules = renderDefaultJournalRules(day.nodes)
      const normalizedRules =
        rulesMarkdown !== undefined ? normalizeJournalRules(rulesMarkdown) : ''
      const rulesCustomized =
        rulesMarkdown !== undefined && normalizedRules !== normalizeJournalRules(defaultRules)
      const rulesHash = normalizedRules
        ? createHash('sha256').update(normalizedRules).digest('hex').slice(0, 16)
        : undefined
      const rulesChanged = Boolean(
        action.reapplyRules ||
        (rulesHash &&
          (day.synthesis?.rulesHash ? rulesHash !== day.synthesis.rulesHash : rulesCustomized)),
      )
      const {
        sources: collected,
        synthesizedMarkdown,
        synthesis,
      } = await collectEvidence(
        sources,
        view.policy,
        ctx.connect,
        async (prompt) => {
          check()
          if (JSON.stringify(await policy()) !== JSON.stringify(view.policy))
            throw new JournalError('读取范围已改变')
          return withinBudget(deadline, () => ctx.generate(prompt))
        },
        ctx.signal,
        today,
        {
          baseMarkdown,
          nodes: day.nodes,
          reports: day.reports,
          manual: action.manual,
          alreadySynthesized: day.synthesis?.status === 'applied',
          rulesMarkdown,
          rulesCustomized,
          rulesHash,
          rulesChanged,
        },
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
              detail: (row.detail + '。下方保留上次成功读取的记录。').slice(0, 500),
            }
          if (row.status === '无新提交' && !row.commits.length && prior?.commits.length) {
            return {
              ...row,
              commits: prior.commits,
              changedFiles: row.changedFiles?.length ? row.changedFiles : prior.changedFiles,
              summary: row.summary || prior.summary,
              lastUpdate: prior.lastUpdate ?? row.lastUpdate,
            }
          }
          if (row.status === '有更新' || row.status === '首次读取' || row.status === '部分记录') {
            if (prior && prior.head === row.head) {
              return {
                ...row,
                summary: row.summary || prior.summary,
                lastUpdate: row.summary ? row.lastUpdate : prior.lastUpdate,
              }
            }
            if (row.status === '有更新' || (row.status === '首次读取' && row.summary))
              addProgress(latest.nodes, row.projects, journalBrief(row))
          }
          return row
        })
        if (synthesis) latest.synthesis = synthesis
        latest.collected = this.clock().getTime()
        await commit(latest)
        return {
          ...view,
          ...(await latestTexts()),
          day: latest,
          // The text the AI started from. The file may have been saved again in the meantime.
          ...(synthesizedMarkdown ? { synthesizedMarkdown, synthesizedBase: baseMarkdown } : {}),
        }
      })
    } finally {
      this.jobs.delete(key)
    }
  }
}
export function journalMessage(error: unknown) {
  return error instanceof JournalError
    ? error.message
    : '无法安全读取或保存项目文档，请检查本机存储、工作空间及数据来源后重试。'
}
function undo(day: JournalDay, index: number) {
  try {
    return undoJournalChange(day, index)
  } catch (error) {
    throw new JournalError(error instanceof Error ? error.message : '撤销失败')
  }
}
