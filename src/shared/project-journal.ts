/**
 * Project journal (docs/features/project-journal.md): one Markdown file per active day under the
 * project's own `.cclink-studio/shared/journal/`, tracked by Git. The files are the only source of
 * the 进度 board; Studio keeps no index or other copy.
 */

export const PROJECT_JOURNAL_DIR = '.cclink-studio/shared/journal'
export const JOURNAL_FILE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\.md$/
export const JOURNAL_DONE_SECTION = '今天做了什么'
export const JOURNAL_PROGRESS_SECTION = '项目进度与计划'
export const JOURNAL_ISSUES_SECTION = '问题与决定'

/** Project-relative path of one day's journal. */
export const journalRelativePath = (date: string): string => `${PROJECT_JOURNAL_DIR}/${date}.md`

export const isJournalPath = (relativePath: string): boolean => {
  const prefix = PROJECT_JOURNAL_DIR + '/'
  return (
    relativePath.startsWith(prefix) && JOURNAL_FILE_PATTERN.test(relativePath.slice(prefix.length))
  )
}

/**
 * A new day's journal. With the previous journal it carries 「项目进度与计划」 forward, so items
 * stay listed on a day that only touches some of them (like a diary continues from yesterday).
 */
export function journalTemplate(date: string, previous?: string): string {
  const carried = previous ? progressSection(previous) : ''
  return [
    `# ${date}`,
    '',
    `## ${JOURNAL_DONE_SECTION}`,
    '',
    `## ${JOURNAL_PROGRESS_SECTION}`,
    '',
    ...(carried ? [carried, ''] : []),
    `## ${JOURNAL_ISSUES_SECTION}`,
    '',
  ].join('\n')
}

/** Body of 「项目进度与计划」 without its heading; '' when absent. */
function progressSection(content: string): string {
  const lines = content.split('\n')
  const start = lines.findIndex((text) => text.trim() === `## ${JOURNAL_PROGRESS_SECTION}`)
  if (start < 0) return ''
  let end = start + 1
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++
  return lines
    .slice(start + 1, end)
    .join('\n')
    .trim()
}

/**
 * Adds one line to 「今天做了什么」. A journal without the section gets it after the title; the
 * rest of the file stays as written.
 */
export function appendJournalDone(content: string, line: string): string {
  const entry = `- ${line.replace(/\s*\n\s*/g, ' ').trim()}`
  const lines = content.split('\n')
  const start = lines.findIndex((text) => text.trim() === `## ${JOURNAL_DONE_SECTION}`)
  if (start < 0) {
    const title = lines.findIndex((text) => /^#\s/.test(text))
    const at = title < 0 ? 0 : title + 1
    lines.splice(at, 0, ...(at ? [''] : []), `## ${JOURNAL_DONE_SECTION}`, '', entry)
    return lines.join('\n')
  }
  let end = start + 1
  while (end < lines.length && !/^#{1,2}\s/.test(lines[end])) end++
  let last = end
  while (last > start + 1 && !lines[last - 1].trim()) last--
  const insert = last === start + 1 ? ['', entry] : [entry]
  lines.splice(last, 0, ...insert)
  // Keep one blank line before the next section.
  const after = last + insert.length
  if (after < lines.length && lines[after].trim()) lines.splice(after, 0, '')
  return lines.join('\n')
}

/** Lines of 「今天做了什么」 without the list markers. */
export function journalDoneItems(content: string): string[] {
  const lines = content.split('\n')
  const start = lines.findIndex((text) => text.trim() === `## ${JOURNAL_DONE_SECTION}`)
  if (start < 0) return []
  const items: string[] = []
  for (let index = start + 1; index < lines.length; index++) {
    if (/^#{1,2}\s/.test(lines[index])) break
    const match = /^\s*[-*+]\s+(.*)$/.exec(lines[index])
    if (match?.[1].trim()) items.push(match[1].trim())
  }
  return items
}

export const AGENT_BLOCK_START = '<!-- cclink:journal -->'
export const AGENT_BLOCK_END = '<!-- /cclink:journal -->'
export const AGENT_INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md'] as const
export type AgentInstructionFile = (typeof AGENT_INSTRUCTION_FILES)[number]

export const AGENT_BLOCK_BODY = [
  '## 项目日志',
  '',
  `每次 commit 前，在 \`${PROJECT_JOURNAL_DIR}/<今天 YYYY-MM-DD>.md\` 的「${JOURNAL_DONE_SECTION}」追加一句这次提交做了什么（不写提交哈希），`,
  `并更新「${JOURNAL_PROGRESS_SECTION}」里相关事项的进展；日志和代码放进同一个提交。`,
  `今天的日志不存在时按「${JOURNAL_DONE_SECTION} / ${JOURNAL_PROGRESS_SECTION} / ${JOURNAL_ISSUES_SECTION}」三节新建；`,
  '进度表按 `### 分组` 写 `| 事项 | 目标 | 进展 | 计划 |`，目标由人确定，不要自行改写。',
].join('\n')

export const agentBlock = (): string =>
  `${AGENT_BLOCK_START}\n${AGENT_BLOCK_BODY}\n${AGENT_BLOCK_END}`

export const hasAgentBlock = (content: string): boolean =>
  content.includes(AGENT_BLOCK_START) && content.includes(AGENT_BLOCK_END)

/** The file with Studio's block written: replaced in place when present, else appended. */
export function upsertAgentBlock(content: string): string {
  const start = content.indexOf(AGENT_BLOCK_START)
  const end = content.indexOf(AGENT_BLOCK_END)
  if (start >= 0 && end > start)
    return content.slice(0, start) + agentBlock() + content.slice(end + AGENT_BLOCK_END.length)
  const head = content.replace(/\s+$/, '')
  return (head ? head + '\n\n' : '') + agentBlock() + '\n'
}
