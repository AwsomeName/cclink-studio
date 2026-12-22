import { homeHeadings } from '@shared/home-markdown'
import MarkdownIt from 'markdown-it'
import { validHomePath } from '@shared/studio-home'

const markdown = new MarkdownIt({ html: false, linkify: false })
export type HomeLink = { label: string; target: string }
export type HomeItem = { text: string; links: HomeLink[]; command?: string }
export type HomeStage = {
  name: string
  date: string
  current: boolean
  work: string[]
  acceptance: string
  links: HomeLink[]
}
export function homeTarget(raw: string) {
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw)
      if (!url.username && !url.password) return url.href
    } catch {
      return
    }
    return
  }
  try {
    const path = decodeURIComponent(raw).replace(/^\.\//, '').replace(/\/$/, '')
    return validHomePath(path) ? path : undefined
  } catch {
    return
  }
}

const legacyHomeSections = ['开发计划', '项目待办', '常用资料', '项目约定', '快捷入口']
export function isLegacyHome(text: string) {
  const pages = homeHeadings(text)
  return pages.length > 0 && pages.every((p) => legacyHomeSections.includes(p.label))
}

/** Read only the agreed blocks. No HTML rendering, image loads or executable directives. */
export function parseStudioHome(source: string) {
  const tokens = markdown.parse(source, {})
  const groups = new Map<string, HomeItem[]>()
  const stages: HomeStage[] = []
  let section = '',
    title = '',
    summary = '',
    note = '',
    stage: HomeStage | undefined
  let hasCurrent = false
  const warnings: string[] = []
  const warn = (line: number, text: string) => warnings.push('第 ' + line + ' 行 · ' + text)
  for (const [index, t] of tokens.entries()) {
    if (t.type !== 'inline') continue
    const line = (t.map?.[0] ?? 0) + 1
    const tag = tokens[index - 1]?.tag
    const parts = t.children ?? []
    let label = '',
      target: string | undefined,
      command: string | undefined,
      body = ''
    const links: HomeLink[] = []
    for (const part of parts) {
      if (part.type === 'link_open') {
        target = homeTarget(part.attrGet('href') ?? '')
        if (!target) warn(line, '链接不可用')
        label = ''
      } else if (part.type === 'link_close') {
        if (target) links.push({ label: label || target, target })
        target = undefined
      } else if (part.type === 'code_inline' && section === '快捷入口' && !target) {
        command = part.content
      } else if (['text', 'code_inline', 'softbreak', 'hardbreak', 'image'].includes(part.type)) {
        const text = part.type.endsWith('break') ? ' ' : part.content
        if (target) label += text
        else body += text
      }
    }
    const text = body.trim()
    if (tag === 'h1') {
      if (title) warn(line, '多个项目标题')
      else title = text
      continue
    }
    if (tag === 'h2') {
      stage = undefined
      section = text
      if (!legacyHomeSections.includes(section)) warn(line, '未识别的栏目，请查看原文')
      continue
    }
    if (!section) {
      summary += (summary ? ' ' : '') + text
      continue
    }
    if (section !== '开发计划') {
      const list = groups.get(section) ?? []
      list.push({ text: text.replace(/^\s*·\s*|\s*·\s*$/g, ''), links, command })
      groups.set(section, list)
      continue
    }
    if (tag === 'h3') {
      const [date, name, marker, ...rest] = text.split('·').map((x) => x.trim())
      const validDate =
        /^\d{4}-\d\d-\d\d$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date
      if (!validDate && date !== '待排期') warn(line, '日期请用 YYYY-MM-DD 或待排期')
      if (!name || rest.length || (marker && marker !== '当前'))
        warn(line, '请用「日期 · 阶段名 · 当前」或「日期 · 阶段名」')
      const current = marker === '当前'
      if (current && hasCurrent) warn(line, '只能标记一个当前阶段')
      stage = {
        date: validDate ? date : '',
        name: name || text,
        current: current && !hasCurrent,
        work: [],
        acceptance: '',
        links: [],
      }
      if (current) hasCurrent = true
      stages.push(stage)
    } else if (!stage) note += (note ? ' ' : '') + text
    else {
      stage.links.push(...links)
      if (/^验收(?:方式)?(?:\s|[：:])/.test(text))
        stage.acceptance = text.replace(/^验收(?:方式)?[\s：:]+/, '')
      else if (text && text !== '·') stage.work.push(text)
    }
  }
  if (!title) warnings.unshift('请在文件开头写「# 项目名称」')
  if (!title && !summary && !stages.length && !groups.size) warnings.push('没有可展示的内容')
  stages.sort((a, b) => (a.date || 'z').localeCompare(b.date || 'z'))
  return { title, summary, note, stages, groups, warnings }
}
export type HomeDocument = ReturnType<typeof parseStudioHome>
