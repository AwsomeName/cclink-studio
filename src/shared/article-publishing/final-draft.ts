/** Metadata from Studio's own final drafts is for the form, never the public body. */
export const FINAL_DRAFT_HEADER = '---\nstudioDraft: 1\n'
export function finalDraftBody(text: string): string {
  if (!text.startsWith(FINAL_DRAFT_HEADER)) return text
  const end = text.indexOf('\n---\n', FINAL_DRAFT_HEADER.length)
  return end < 0 ? text : text.slice(end + 5).replace(/^\n/u, '')
}

/** Same hostname rules as ArticlePublishingTab's account filter; null = no web publisher. */
export function articlePlatformForOrigin(origin: string) {
  let host = ''
  try {
    host = new URL(origin).hostname.toLowerCase()
  } catch {
    return null
  }
  const is = (domain: string) => host === domain || host.endsWith('.' + domain)
  if (is('csdn.net')) return 'csdn'
  if (is('zhihu.com')) return 'zhihu'
  if (host === 'juejin.cn') return 'juejin'
  if (is('xiaohongshu.com')) return 'xiaohongshu'
  if (host === 'weibo.com') return 'weibo'
  if (['toutiao.com', 'www.toutiao.com', 'mp.toutiao.com'].includes(host)) return 'toutiao'
  if (['passport.bilibili.com', 't.bilibili.com', 'space.bilibili.com'].includes(host))
    return 'bilibili'
  if (host === 'web.okjike.com') return 'jike'
  return null
}

export interface FinalDraftFields {
  title?: string
  summary?: string
  tags?: string[]
}

const unquote = (raw: string): string => {
  const value = raw.trim()
  try {
    return value.startsWith('"') ? (JSON.parse(value) as string) : value
  } catch {
    return value
  }
}

/**
 * Reads the platform block written by buildFinalMarkdown. CSDN gets title/summary/tags; other
 * platforms only the title, which every publishing form already supports.
 */
export function readFinalDraftFields(content: string, platform: string): FinalDraftFields {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(content)
  if (!match || !content.startsWith(FINAL_DRAFT_HEADER)) return {}
  const lines = match[1].split(/\r?\n/u)
  const start = lines.findIndex((line) => line === `  ${platform}:`)
  if (start < 0) return {}
  const fields: FinalDraftFields = {}
  for (const line of lines.slice(start + 1)) {
    const item = /^ {4}(title|summary|tags):\s*(.*)$/u.exec(line)
    if (!item) break
    const [, key, value] = item
    if (key === 'title') fields.title = unquote(value)
    else if (key === 'summary') fields.summary = unquote(value)
    else {
      const inner = value.trim().replace(/^\[|\]$/gu, '')
      try {
        const tags: unknown = JSON.parse(`[${inner}]`)
        fields.tags = Array.isArray(tags) && tags.every((t) => typeof t === 'string') ? tags : []
      } catch {
        fields.tags = []
      }
    }
  }
  return platform === 'csdn' ? fields : fields.title ? { title: fields.title } : {}
}
