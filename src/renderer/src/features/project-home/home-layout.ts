import type Token from 'markdown-it/lib/token.mjs'
import { homeHeadings, homeMarkdown as md } from '@shared/home-markdown'
import { studioHomeLimit } from '@shared/studio-home'
import { homeTarget } from '../workspace-open/studio-home-document'
import type { ProjectHome } from '@shared/project-home-v2'

const views = new Map([
  ['表格', ['表格', '卡片']],
  ['日期列表', ['时间轴', '列表']],
  ['任务列表', ['清单', '列表']],
  ['普通列表', ['列表']],
  ['概览模块', ['主栏', '侧栏']],
])
const main = ['当前重点', '进度统计', '开发计划', '精选待办', '最近进展'] as const
const side = ['项目资料', '版本与上线', '常用资料'] as const
type Module = (typeof main)[number] | (typeof side)[number]
type Rule = { view: string; line: number; used: boolean }
function tableRows(tokens: Token[]) {
  const rows: { line: number; cells: string[] }[] = []
  for (const t of tokens) {
    if (t.type === 'tr_open') rows.push({ line: (t.map?.[0] ?? 0) + 1, cells: [] })
    if (t.type === 'inline') rows.at(-1)?.cells.push(t.content.trim())
  }
  return rows
}
function parseRules(text: string | null | undefined, warnings: string[]) {
  const rules = new Map<string, Rule>()
  if (
    text === null ||
    (text && (text.includes('\0') || new TextEncoder().encode(text).length > studioHomeLimit))
  ) {
    warnings.push('无法读取 STUDIO_HOME.rules.md，已用默认展示。')
    return rules
  }
  if (!text?.trim()) return rules
  const tokens = md.parse(text, {})
  const tables = tokens.filter((t) => t.type === 'table_open' && t.level === 0)
  const [head, ...rows] = tableRows(
    tokens.slice(
      tokens.indexOf(tables[0]),
      tokens.findIndex((t) => t.type === 'table_close' && t.level === 0),
    ),
  )
  if (tables.length !== 1 || head?.cells.join('|') !== '页签|小节|内容|显示为') {
    warnings.push('展示规则需要一张表，表头为「页签 | 小节 | 内容 | 显示为」，已用默认展示。')
    return rules
  }
  for (const { line, cells } of rows) {
    const [tab, section, kind, view] = cells
    if (!tab || !section || !views.get(kind)?.includes(view)) {
      warnings.push('展示规则第 ' + line + ' 行无效，已跳过。')
      continue
    }
    rules.set(JSON.stringify([tab, section, kind]), { view, line, used: false })
  }
  return rules
}

// Markdown never supplies a navigation URL to Chromium. Use the same bounded opening
// callbacks as v2, including the Hub's read-only evidence checks.
md.renderer.rules.link_open = (tokens, i) => {
  const target = homeTarget(tokens[i].attrGet('href') ?? '')
  return target && !/^http:\/\//i.test(target)
    ? '<button type="button" class="ph-link" data-target="' + md.utils.escapeHtml(target) + '">'
    : '<button disabled>'
}
md.renderer.rules.link_close = () => '</button>'

export function renderHomeInline(text: string) {
  return md.renderInline(text)
}

const task = /^\[([xX ])\]\s+(.+)$/
const date = /^(\d{4}-\d{2}-\d{2})\s*·\s*(.+)$/
function describe(tokens: Token[]) {
  if (tokens[0].type === 'table_open')
    return { kind: '表格', rows: tableRows(tokens).map((r) => r.cells) }
  if (tokens[0].type.endsWith('_list_open')) {
    const items = tokens.filter((t) => t.type === 'inline').map((t) => t.content)
    if (
      items.length &&
      items.length === tokens.filter((t) => t.type === 'list_item_open' && t.level === 1).length &&
      tokens.every((t) => t.level < 4 && ['ul', 'ol', 'li', 'p', ''].includes(t.tag))
    ) {
      if (items.every((s) => task.test(s)))
        return { kind: '任务列表', items: items.map((s) => s.match(task)!.slice(1)) }
      if (
        items.every((s) => {
          const m = s.match(date)
          return (
            m && Number.isFinite(Date.parse(m[1])) && new Date(m[1]).toISOString().startsWith(m[1])
          )
        })
      )
        return { kind: '日期列表', items: items.map((s) => s.match(date)!.slice(1)) }
    }
    return { kind: '普通列表' }
  }
  return { kind: '' }
}

export function homeLayout(rulesText: string | null | undefined, source: ProjectHome | string) {
  const warnings: string[] = []
  const rules = parseRules(rulesText, warnings)
  function match(tab: string, section: string, kind: string) {
    if (!kind || !rules.size) return
    let best: Rule | undefined,
      score = -1
    for (const t of [tab, '*'])
      for (const s of [section, '*']) {
        const r = rules.get(JSON.stringify([t, s, kind]))
        if (!r) continue
        r.used = true
        const n = Number(t !== '*') + Number(s !== '*')
        if (n > score || (n === score && r.line > (best?.line ?? 0))) {
          best = r
          score = n
        }
      }
    return best
  }
  function blocks(text: string, tab: string) {
    const tokens = md.parse(text, {})
    let section = ''
    return tokens.flatMap((t, i) => {
      if (t.level !== 0 || !t.map || t.nesting === -1) return []
      if (t.type === 'heading_open' && t.tag === 'h3') section = tokens[i + 1].content.trim()
      let end = i + 1
      if (t.nesting === 1) {
        while (end < tokens.length && tokens[end].level !== 0) end++
        end++
      }
      const group = tokens.slice(i, end)
      const data = describe(group)
      const view = match(tab, section, data.kind)?.view ?? views.get(data.kind)?.[0]
      return [{ ...data, view, html: md.renderer.render(group, md.options, {}) }]
    })
  }
  const columns: { 主栏: Module[]; 侧栏: Module[] } = { 主栏: [], 侧栏: [] }
  if (typeof source !== 'string') {
    const modules: Module[] = [...main, ...side]
    const ordered = modules.map((name) => ({ name, rule: match('项目概览', name, '概览模块') }))
    ordered.sort(
      (a, b) =>
        (a.rule?.line ?? Number.MAX_SAFE_INTEGER) - (b.rule?.line ?? Number.MAX_SAFE_INTEGER),
    )
    for (const { name, rule } of ordered) {
      const column = rule?.view ?? (modules.indexOf(name) < main.length ? '主栏' : '侧栏')
      columns[column === '主栏' ? '主栏' : '侧栏'].push(name)
    }
  }
  function plain(text: string) {
    const lines = text.split(/\r?\n/)
    const headings = homeHeadings(text)
    return {
      intro: blocks(lines.slice(0, headings[0]?.start).join('\n'), ''),
      pages: headings.map((h) => ({
        key: h.key,
        label: h.label,
        blocks: blocks(lines.slice(h.end, h.until).join('\n'), h.name),
      })),
    }
  }
  const content =
    typeof source === 'string'
      ? plain(source)
      : {
          intro: [],
          pages: source.pages.map((p) => ({
            key: p.builtin ?? p.key,
            label: p.label,
            blocks: p.builtin ? undefined : blocks(p.markdown ?? '', p.name),
          })),
        }
  for (const r of rules.values())
    if (!r.used) warnings.push('展示规则第 ' + r.line + ' 行没有匹配内容。')
  return { ...content, columns, warnings }
}
export type HomeLayout = ReturnType<typeof homeLayout>
