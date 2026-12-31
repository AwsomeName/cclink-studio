import { homeHeadings } from './home-markdown'
import { z } from 'zod'
import { hubRepo } from './project-hub'
import { studioHomeLimit, validHomePath } from './studio-home'

export const homeTabs = [
  '项目概览',
  '研发进度',
  '功能清单',
  '研发动态',
  '技术架构',
  '质量与风险',
  '未来规划',
  '知识与决策',
] as const
export type HomeTab = (typeof homeTabs)[number]
export type HomeFocus = HomeTab | 'done' | 'todo' | 'risk' | 'daily' | 'releases'
export const phaseNames = {
  unknown: '待确认',
  research: '调研',
  design: '设计',
  development: '开发',
  testing: '测试',
  launch: '上线阶段',
  maintenance: '维护',
}
const id = z.string().regex(/^[a-z][a-z0-9-]{0,99}$/)
const day = z.iso.date()
const metaSchema = z
  .object({
    schema: z.literal('studio-home/v2'),
    project: id,
    repo: hubRepo.optional(),
    updated: day,
    reviewed: day.optional(),
    phase: z.string().optional(),
    dev: z.string().max(100).optional(),
    kind: z.enum(['app', 'tool', 'library', 'service', 'other']).optional(),
  })
  .strict()
export const receiptSchema = z
  .object({
    project: id,
    repo: hubRepo.nullable(),
    reportedAt: z.iso.datetime({ offset: true }),
    revision: z
      .string()
      .regex(/^[a-f0-9]{40}$/)
      .nullable(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    evidence: z.array(z.string().max(1024).refine(validHomePath)).max(512),
  })
  .strict()
export type HomeReceipt = z.infer<typeof receiptSchema>
export const homeStates = {
  unknown: '待核实',
  planned: '已计划',
  doing: '进行中',
  blocked: '阻塞',
  done: '待验收',
  verified: '已验证',
}
const kinds = { issue: '问题', debt: '技术债', milestone: '里程碑', task: '工作' }
export const results = { pass: '通过', partial: '部分通过', fail: '未通过' }
export type ProjectLink = { label: string; target: string }
export const hasV2Header = (text: string) =>
  /^\uFEFF?---\r?\n/.test(text) && /^\s*schema:\s*studio-home\//m.test(text.slice(0, 2048))
export function projectLink(text: string): ProjectLink | undefined {
  const m = /^\[([^\]\n]+)\]\(([^()\s]+)\)$/.exec(text.trim())
  if (!m || m[2].length > 1024) return
  const target = m[2].replace(/^\.\//, '')
  if (/^https:\/\//i.test(target)) {
    try {
      const u = new URL(target)
      if (u.username || u.password || u.protocol !== 'https:') return
    } catch {
      return
    }
  } else if (!validHomePath(target)) return
  return { label: m[1], target: /^https:\/\//i.test(target) ? new URL(target).href : target }
}
export function isRisk(w: { status: string; kind: string }, latest?: { result: string | null }) {
  return (
    w.status === 'blocked' ||
    (w.status !== 'verified' && ['issue', 'debt'].includes(w.kind)) ||
    latest?.result === 'fail'
  )
}
const ids = (v: string) => v.trim().split(/\s+/).filter(Boolean)
const fields = (v: string) =>
  v
    .slice(1, -1)
    .split('|')
    .map((s) => s.trim())
type Row = { line: number; text: string }
function invalid(message: string, line?: number): never {
  throw Error((line ? '第 ' + line + ' 行 · ' : '') + message)
}
function lookup<T extends Record<string, string>>(items: T, v: string, line?: number) {
  const key = Object.keys(items).find((k) => items[k] === v)
  if (!key) invalid('未知字段值「' + v + '」', line)
  return key as keyof T & string
}
function checkDate(v: string, line: number) {
  if (!day.safeParse(v).success) invalid('日期请用 YYYY-MM-DD', line)
  return v
}
export function parsePlanItem(value: string) {
  const marker = /^\[([xX ])\] +(.+)$/.exec(value)
  return { text: (marker?.[2] ?? value).trim(), done: !!marker && marker[1] !== ' ' }
}

export function parseProjectHome(raw: string, available?: ReadonlySet<string>) {
  if (new TextEncoder().encode(raw).length > studioHomeLimit || raw.includes('\0'))
    invalid('请使用不超过 128 KB 的 UTF-8 文本')
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  const end = lines.indexOf('---', 1)
  if (lines[0] !== '---' || end < 1 || end > 20) invalid('请检查首页文件头')
  const body = lines.slice(end + 1)
  const pages = homeHeadings(body.join('\n')).map(
    ({ name, key, label, start, end: after, until }) => {
      const builtin = homeTabs.find((t) => t === name)
      if (builtin) {
        // Normalize only the heading, preserving the original row numbers for source links.
        lines[end + 1 + start] = '## ' + builtin
        lines.fill('', end + 2 + start, end + 1 + after)
        return { name, key, label, builtin }
      }
      // Extra sections remain Markdown. Never shift a business record or date edit to another line.
      const markdown = body.slice(after, until).join('\n')
      lines.fill('', end + 1 + start, end + 1 + (until ?? body.length))
      return { name, key, label, markdown }
    },
  )
  const header = new Map<string, string>()
  for (let i = 1; i < end; i++) {
    const m = /^([a-z]+):\s*(.+)$/.exec(lines[i])
    if (!m || header.has(m[1])) invalid('文件头格式错误或重复', i + 1)
    header.set(m[1], m[2].trim())
  }
  const parsed = metaSchema.safeParse(Object.fromEntries(header))
  if (!parsed.success)
    invalid(
      '文件头字段无效 · ' +
        parsed.error.issues.map((i) => i.path.join('.') || i.message).join('、'),
    )
  const meta = parsed.data
  if (meta.reviewed && meta.reviewed > meta.updated) invalid('核实日期晚于资料日期')
  const phase = lookup(phaseNames, meta.phase || '待确认')
  const warnings: string[] = []
  const blocks = new Map<string, Row[]>()
  const sections: Record<string, string[]> = {
    研发动态: ['进展', '发布'],
    技术架构: ['依赖'],
    质量与风险: ['测试'],
    知识与决策: ['决策', '常用资料', '项目约定', '快捷入口'],
  }
  let title = '',
    section = '',
    key = ''
  const stages: { name: string; date: string; current: boolean; line: number; heading: string }[] =
    []
  for (let i = end + 1; i < lines.length; i++) {
    const line = i + 1,
      text = lines[i].trim()
    if (!text) continue
    if (text.startsWith('# ')) {
      if (title || key) invalid('只能有一个项目标题', line)
      title = text.slice(2).trim()
      continue
    }
    if (!title) invalid('请先填写项目标题', line)
    if (text.startsWith('## ')) {
      section = key = text.slice(3).trim()
      if (!homeTabs.some((t) => t === key) || blocks.has(key))
        invalid('未知或重复栏目 ' + key, line)
    } else if (text.startsWith('### ')) {
      key = text.slice(4).trim()
      if (section === '未来规划') {
        const [date, name, mark, ...extra] = key.split(/\s*·\s*/)
        if (
          !name ||
          extra.length ||
          (mark && mark !== '当前') ||
          stages.some((p) => p.name === name || (mark && p.current))
        )
          invalid('请核对阶段名或当前标记', line)
        if (date !== '待排期') checkDate(date, line)
        stages.push({ name, date, current: !!mark, line, heading: lines[i] })
      } else if (!sections[section]?.includes(key)) invalid('未知小节 ' + key, line)
      if (blocks.has(key)) invalid('小节重复', line)
    } else {
      if (key === section && ['研发动态', '质量与风险', '未来规划', '知识与决策'].includes(section))
        invalid(section + ' 下的记录需要三级标题', line)
      const rows = blocks.get(key) ?? []
      rows.push({ line, text })
      blocks.set(key, rows)
      continue
    }
    blocks.set(key, [])
  }
  const get = (name: string) => blocks.get(name) ?? []
  const summary = get('')
    .map((r) => r.text)
    .join(' ')
  if (!title || !summary) invalid('请填写项目名和简介')
  const table = (name: string, labels: string) => {
    const rows = get(name)
    if (!rows.length) return []
    const cols = labels.split(' ')
    if (
      !rows[1] ||
      rows.slice(0, 2).some(({ text }) => !text.startsWith('|') || !text.endsWith('|')) ||
      fields(rows[0].text).length !== cols.length ||
      fields(rows[0].text).some((v, i) => v !== cols[i]) ||
      fields(rows[1].text).length !== cols.length ||
      !fields(rows[1].text).every((s) => /^:?-{3,}:?$/.test(s))
    )
      invalid(name + ' 表头应为 ' + labels, rows[0].line)
    return rows.slice(2).map(({ text, line }) => {
      const values = fields(text)
      if (
        !text.startsWith('|') ||
        !text.endsWith('|') ||
        values.length !== cols.length ||
        values.some((v) => !v)
      )
        invalid(name + ' 表的列数或内容有误', line)
      return { line, values }
    })
  }
  const info = new Map<string, string>()
  for (const { line, text } of get('项目概览')) {
    const m = /^- ([^：:]+)[：:]\s*(.+)$/.exec(text)
    if (!m || info.has(m[1])) invalid('请用「- 字段：内容」，不要重复', line)
    info.set(m[1], m[2].trim())
  }
  const paths = new Set<string>()
  function proof(text: string, line: number) {
    const link = projectLink(text)
    if (link && !link.target.startsWith('https://')) paths.add(link.target)
    if (
      !link ||
      (available && !link.target.startsWith('https://') && !available.has(link.target))
    ) {
      warnings.push('第 ' + line + ' 行 · 依据缺失或不可用')
      return []
    }
    return [link.target]
  }
  function recorded(date: string, line: number) {
    checkDate(date, line)
    if (date > meta.updated) invalid('记录日期晚于资料更新日期', line)
    return date
  }
  const tests = table('测试', '日期 ID 结果 范围与结论 依据')
    .map(({ line, values: [date, item, value, summary, ref] }) => ({
      id: 'test-' + line,
      date: recorded(date, line),
      item,
      result: lookup(results, value, line),
      scope: summary,
      summary,
      evidence: proof(ref, line),
      ref,
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
  const latest = new Map(tests.map((t) => [t.item, t]))
  const keys = new Set<string>()
  const work = table('研发进度', 'ID 工作项 类别 优先级 状态 下一步 依据').map(
    ({ line, values: [id, title, category, priority, state, next, ref] }) => {
      if (!/^[A-Z][A-Z0-9-]{0,99}$/.test(id) || keys.has(id))
        invalid('工作编号非法或重复 ' + id, line)
      keys.add(id)
      if (!/^P[0123]$/.test(priority)) invalid('优先级应为 P0 到 P3', line)
      const kind = category === '工程' ? 'task' : lookup(kinds, category, line)
      let status = lookup(homeStates, state, line)
      if (status !== 'verified' && next === '—') invalid('请填写下一步', line)
      const evidence = ref === '—' ? [] : proof(ref, line)
      const test = latest.get(id)
      if (
        status === 'verified' &&
        (!evidence.length || test?.result !== 'pass' || !test.evidence.length)
      ) {
        status = 'unknown'
        warnings.push(id + ' 缺少已通过的最新测试或依据，待核实')
      }
      return {
        id,
        title,
        category,
        kind,
        priority: priority as 'P0' | 'P1' | 'P2' | 'P3',
        status,
        next: next === '—' ? (status === 'verified' ? null : '补充核验记录') : next,
        evidence,
        ref,
        line,
        risk: isRisk({ status, kind }, test),
      }
    },
  )
  const pins = ids(info.get('精选') ?? '')
  const features = table('功能清单', '功能 用户要做的事 验收方式 关联').map(
    ({ values: [name, goal, acceptance, refs] }) => ({ name, goal, acceptance, items: ids(refs) }),
  )
  for (const refs of [pins, ...features.map((f) => f.items)]) {
    if (refs.length !== new Set(refs).size) invalid('工作项关联重复')
    for (const id of refs) if (!keys.has(id)) invalid('找不到工作项 ' + id)
  }
  for (const t of tests) if (!keys.has(t.item)) invalid('测试指向未知工作项 ' + t.item)
  const events = table('进展', '日期 进展 依据')
    .map(({ line, values: [date, title, ref] }) => ({ date: recorded(date, line), title, ref }))
    .sort((a, b) => b.date.localeCompare(a.date))
  const releases = table('发布', '日期 渠道 版本 事件 依据')
    .map(({ line, values: [date, scope, version, state, ref] }) => ({
      date: recorded(date, line),
      version,
      scope,
      status: lookup({ published: '已上线', withdrawn: '已撤回' }, state, line),
      summary: state,
      ref,
      evidence: proof(ref, line),
    }))
    .sort((a, b) => a.date.localeCompare(b.date))
  const deps = table('依赖', '服务 关系 边界 依据').map(
    ({ values: [name, relation, description, ref] }) => ({ name, relation, description, ref }),
  )
  const plans = stages
    .map((stage) => {
      const rows = get(stage.heading.trim().slice(4).trim())
      const acceptance = rows.filter((r) => r.text.startsWith('**验收**'))
      if (acceptance.length !== 1 || !acceptance[0].text.slice(6).trim())
        invalid('每个阶段需要一条验收方式', stage.line)
      const items = rows.filter((r) => r.text.startsWith('- '))
      return {
        ...stage,
        acceptance: acceptance[0].text.slice(6).trim(),
        acceptanceLine: acceptance[0].line,
        jobLines: items.map(({ line }) => lines[line - 1]),
        jobs: items.map(({ line, text }) => ({
          line,
          ...parsePlanItem(text.slice(2)),
        })),
        refs: rows.filter((r) => r.text.startsWith('[')).flatMap((r) => r.text.split(' · ')),
      }
    })
    .sort((a, b) =>
      (a.date === '待排期' ? 'z' : a.date).localeCompare(b.date === '待排期' ? 'z' : b.date),
    )
  const list = (name: string) => get(name).map((r) => r.text.replace(/^- /, ''))
  if (paths.size > 512 || work.length > 1000 || tests.length > 2000)
    invalid('工作项、测试或依据过多，请归档历史记录')
  return {
    meta,
    pages,
    phase,
    title,
    summary,
    info,
    pins,
    work,
    features,
    events,
    releases,
    deps,
    tests,
    plans,
    paths,
    warnings,
    architecture: list('技术架构'),
    decisions: list('决策'),
    rules: list('项目约定'),
    files: list('常用资料'),
    shortcuts: list('快捷入口'),
  }
}
export type ProjectHome = ReturnType<typeof parseProjectHome>
export type HomeWork = ProjectHome['work'][number]
// Both the preview and the project-side writer must reject stale or misrouted reports.
export function checkPreviousHome(raw: string, next: ProjectHome, repo: string) {
  const { meta } = parseProjectHome(raw)
  if (meta.project !== next.meta.project || (meta.repo && meta.repo !== repo))
    throw Error('已有汇报与项目登记不符，请先核对。')
  if (meta.updated > next.meta.updated) throw Error('Hub 资料较新，请先同步并核对本地原文。')
}
export function readProjectHome(raw: string, available?: ReadonlySet<string>) {
  try {
    return { home: parseProjectHome(raw, available) }
  } catch (e) {
    return { error: e instanceof Error ? e.message : '首页格式无效' }
  }
}
