import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { z } from 'zod'
import {
  journalDay,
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
import { pendingSources } from './hub-journal-evidence'
import {
  JournalDocuments,
  JournalError,
  normalizeJournalRules,
  readRegular,
  renderDefaultJournalRules,
  renderJournalMarkdown,
  writeAtomic,
} from './hub-journal-markdown'
import { RollupStore } from '../project-rollup/rollup-store'
import { filterAgentEvidence } from './workspace-brief-ai'

type Context = {
  timezone?: string
  board: Pick<HubOverview, 'readAt' | 'projects' | 'revision' | 'repository' | 'directory'>
  workspace: string
  check: () => void
  generate: (prompt: string) => Promise<string>
  signal: AbortSignal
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

export function journalSourceKey(workspace: string, source: string) {
  return createHash('sha256')
    .update(JSON.stringify([workspace, source]))
    .digest('hex')
}
export class HubJournal {
  private queue = Promise.resolve()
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
    const key = journalSourceKey(ctx.workspace, source)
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
          const text =
            last === undefined
              ? undefined
              : await new RollupStore(this.root, key, check).carry(documents, last, today)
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
    if (action.kind !== 'suggest') return view
    const day = view.day!
    const latestTexts = () => texts(today, view.dates, day.nodes)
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
