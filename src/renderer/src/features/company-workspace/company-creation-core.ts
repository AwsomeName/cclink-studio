import { FINAL_DRAFT_HEADER } from '@shared/article-publishing/final-draft'
/** 创作与适配的纯逻辑：候选、平台适配、定稿路径。只使用用户输入，不捏造内容或数字。 */

export type CreationPlatformId = 'csdn' | 'zhihu' | 'xiaohongshu'

export interface CreationInput {
  title: string
  points: string[]
  source: string
}

export interface CreationCandidate {
  id: string
  label: string
  title: string
  body: string
}

export interface PlatformSpec {
  id: CreationPlatformId
  label: string
  titleMax: number
  bodyMax: number | null
  needsSummary: boolean
  needsTags: boolean
}

export const PLATFORM_SPECS: PlatformSpec[] = [
  { id: 'csdn', label: 'CSDN', titleMax: 100, bodyMax: null, needsSummary: true, needsTags: true },
  { id: 'zhihu', label: '知乎', titleMax: 50, bodyMax: null, needsSummary: false, needsTags: true },
  {
    id: 'xiaohongshu',
    label: '小红书',
    titleMax: 20,
    bodyMax: 1000,
    needsSummary: false,
    needsTags: true,
  },
]

export interface PlatformFields {
  title: string
  summary: string
  tags: string[]
}

export interface PlatformIssue {
  platform: CreationPlatformId
  message: string
}

export function splitPoints(raw: string): string[] {
  return raw
    .split(/\r?\n/u)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/u, '').trim())
    .filter(Boolean)
}

export function generateCandidates(input: CreationInput): CreationCandidate[] {
  const title = input.title.trim()
  const points = input.points.map((p) => p.trim()).filter(Boolean)
  const source = input.source.trim()
  if (!title && !points.length && !source) return []
  const head = title || points[0] || '未命名稿件'
  const sourceBlock = source ? `\n\n> 原稿摘录\n\n${source}\n` : ''
  const list = points.map((p) => `- ${p}`).join('\n')
  const candidates: CreationCandidate[] = [
    {
      id: 'checklist',
      label: '要点清单型',
      title: head,
      body: `# ${head}\n\n${list ? `核心要点：\n\n${list}` : ''}${sourceBlock}`.trim() + '\n',
    },
    {
      id: 'qa',
      label: '问答型',
      title: head,
      body:
        `# ${head}\n\n` +
        (points.length
          ? points.map((p, i) => `## 问题 ${i + 1}：${p}？\n\n（在此补充你的回答）`).join('\n\n')
          : '## 问题\n\n（在此补充你的回答）') +
        sourceBlock,
    },
    {
      id: 'story',
      label: '场景叙述型',
      title: head,
      body:
        `# ${head}\n\n先从一个场景说起：（在此补充真实场景）\n\n` +
        (points.length
          ? `这件事可以分几步看：\n\n${points.map((p, i) => `${i + 1}. ${p}`).join('\n')}\n`
          : '') +
        sourceBlock,
    },
  ]
  return candidates.map((c) => ({ ...c, body: c.body.trim() + '\n' }))
}

/** 汉字按单字计数。 */
export function textLength(text: string): number {
  return Array.from(text).length
}

export function validatePlatform(
  spec: PlatformSpec,
  fields: PlatformFields,
  body: string,
): PlatformIssue[] {
  const issues: PlatformIssue[] = []
  const add = (message: string): void => void issues.push({ platform: spec.id, message })
  if (!fields.title.trim()) add('缺少标题')
  else if (textLength(fields.title) > spec.titleMax) add(`标题超过 ${spec.titleMax} 字`)
  if (spec.needsSummary && !fields.summary.trim()) add('缺少摘要')
  if (spec.needsTags && fields.tags.length === 0) add('缺少标签')
  if (spec.bodyMax !== null && textLength(body) > spec.bodyMax) add(`正文超过 ${spec.bodyMax} 字`)
  if (!body.trim()) add('正文为空')
  return issues
}

/** 一键补齐：仅用已有标题和正文推导，不虚构；标题过长直接截断。 */
export function autoFillPlatform(
  spec: PlatformSpec,
  fields: PlatformFields,
  body: string,
): PlatformFields {
  const title = Array.from(fields.title.trim()).slice(0, spec.titleMax).join('')
  const plain = body
    .replace(/^#+\s.*$/gmu, '')
    .replace(/[>*`#!\[\]]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
  const summary =
    fields.summary.trim() || (spec.needsSummary ? Array.from(plain).slice(0, 100).join('') : '')
  return { title, summary, tags: fields.tags }
}

export function parseTags(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，、\s]+/u)
        .map((t) => t.replace(/^#/u, '').trim())
        .filter(Boolean),
    ),
  )
}

function yamlQuote(value: string): string {
  return JSON.stringify(value)
}

export interface FinalDocumentInput {
  title: string
  body: string
  platforms: Array<{ spec: PlatformSpec; fields: PlatformFields }>
  version: number
}

export function buildFinalMarkdown(input: FinalDocumentInput): string {
  const lines = [
    FINAL_DRAFT_HEADER.trimEnd(),
    `title: ${yamlQuote(input.title)}`,
    `version: ${input.version}`,
  ]
  if (input.platforms.length) {
    lines.push('platforms:')
    for (const { spec, fields } of input.platforms) {
      lines.push(`  ${spec.id}:`, `    title: ${yamlQuote(fields.title)}`)
      if (fields.summary) lines.push(`    summary: ${yamlQuote(fields.summary)}`)
      lines.push(`    tags: [${fields.tags.map(yamlQuote).join(', ')}]`)
    }
  }
  lines.push('---', '')
  return `${lines.join('\n')}\n${input.body.trim()}\n`
}

export function slugify(title: string): string {
  const slug = title
    .trim()
    .replace(/[\\/:*?"<>|\s#]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 40)
  return slug || '定稿'
}

/** 在已有文件名中找下一个版本号，旧版不覆盖。 */
export function nextVersion(slug: string, existingNames: string[]): number {
  const re = new RegExp(`^${slug.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}-v(\\d+)\\.md$`, 'u')
  let max = 0
  for (const name of existingNames) {
    const m = re.exec(name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max + 1
}

export function finalFileName(slug: string, version: number): string {
  return `${slug}-v${version}.md`
}

export function uniqueName(base: string, ext: string, existing: string[]): string {
  const set = new Set(existing)
  let name = `${base}.${ext}`
  for (let i = 2; set.has(name); i++) name = `${base}-${i}.${ext}`
  return name
}

/** 从 fromDir 指向 target 的 Markdown 相对路径，逐段转义空格与括号等特殊字符。 */
export function markdownRelativePath(fromDir: string, target: string): string {
  const from = fromDir.split('/').filter(Boolean)
  const to = target.split('/').filter(Boolean)
  let i = 0
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++
  const parts = [...Array(from.length - i).fill('..'), ...to.slice(i)]
  return parts
    .map((p) =>
      p === '..'
        ? p
        : encodeURIComponent(p).replace(
            /[()]/gu,
            (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
          ),
    )
    .join('/')
}

function escapeXml(s: string): string {
  return s.replace(
    /[&<>"]/gu,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!,
  )
}

/** 图卡 SVG：仅排版用户给定标题与要点。 */
export function buildCardSvg(title: string, points: string[]): string {
  const rows = points
    .slice(0, 5)
    .map(
      (p, i) =>
        `<text x="60" y="${240 + i * 56}" font-size="30" fill="#334155">• ${escapeXml(Array.from(p).slice(0, 24).join(''))}</text>`,
    )
    .join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="600" viewBox="0 0 900 600"><rect width="900" height="600" fill="#f8fafc"/><rect x="0" y="0" width="900" height="12" fill="#2563eb"/><text x="60" y="130" font-size="48" font-weight="700" fill="#0f172a">${escapeXml(Array.from(title).slice(0, 18).join(''))}</text>${rows}</svg>\n`
}
