import MarkdownIt from 'markdown-it'

// Only top-level headings delimit pages. Keep source offsets for the v2 editor.
export const homeMarkdown = new MarkdownIt({ html: false, linkify: false }).disable([
  'image',
  'autolink',
])
export function homeHeadings(text: string) {
  const headings = homeMarkdown
    .parse(text, {})
    .flatMap((t, i, tokens) =>
      t.type === 'heading_open' && t.level === 0 && t.tag === 'h2' && t.map
        ? [{ name: tokens[i + 1].content.trim(), start: t.map[0], end: t.map[1] }]
        : [],
    )
  const counts = new Map<string, number>()
  return headings.map((h, i) => {
    const n = (counts.get(h.name) ?? 0) + 1
    counts.set(h.name, n)
    return {
      ...h,
      key: JSON.stringify([h.name, n]),
      label: (h.name || '未命名') + (n > 1 ? ' (' + n + ')' : ''),
      until: headings[i + 1]?.start,
    }
  })
}
