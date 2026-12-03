/**
 * My Space's 心理 page (docs/design/my-space-mind-2026-11-30/mockup.html). Mood and energy are only
 * ever what the user wrote: AI drafts never fill them, and the page's record file stays on this
 * machine and out of scheduled tasks.
 */

/**
 * The page's record file in My Space's root. My Space sync only shares the diary and plan folders,
 * so it never leaves this machine; scheduled tasks are refused when they try to read it.
 */
export const MIND_RECORD_FILE = '心理.md'

/** Diary header fields (今日心情：… / 昨日精力：…) only the user writes. */
export const SELF_REPORTED_FIELDS = ['心情', '精力'] as const

const selfReportedLine = new RegExp(
  `^(\\s*(?:[-*]\\s+)?(?:今日|昨日)?\\s*(?:${SELF_REPORTED_FIELDS.join('|')})\\s*[：:])(.*)$`,
)

/**
 * The draft with every 心情 / 精力 header line (before the first `##` section) kept but emptied,
 * so a generated diary leaves them for the user to fill.
 */
export function blankSelfReportedLines(markdown: string): string {
  const lines = markdown.split('\n')
  for (let index = 0; index < lines.length; index++) {
    if (/^##\s/.test(lines[index])) break
    const match = selfReportedLine.exec(lines[index])
    if (match && match[2].trim()) lines[index] = match[1]
  }
  return lines.join('\n')
}
