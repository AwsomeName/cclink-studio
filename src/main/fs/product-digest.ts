import { createHash } from 'node:crypto'

// 与 Python 产品台 screen_workflow.py 保持一致的归一化结构摘要算法。
const COPY_CHARS =
  '[\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\u{20000}-\\u{2fa1f}\\u{30000}-\\u{3347f}\\u3001-\\u3003\\u3008-\\u301f\\uff01-\\uff0f\\uff1a-\\uff20\\uff3b-\\uff40\\uff5b-\\uff65“”‘’…—]'
const COPY_RE = new RegExp(`${COPY_CHARS}+(?:\\s+${COPY_CHARS}+)*`, 'gu')
const QUOTED_RE = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gs
const CSS_CONTENT_RE = new RegExp(`(?<![\\w-])(content\\s*:\\s*)(${QUOTED_RE.source})`, 'gis')
const PATH_CHAR = `[^\\s'"<>()\`=]`
const IMAGE_OR_COPY_RE = new RegExp(
  `(?<!${PATH_CHAR})(${PATH_CHAR}+\\.(?:png|jpe?g|webp|svg|gif|avif|ico)\\b)|${COPY_RE.source}`,
  'giu',
)

const COPY_ATTRS = new Set(['alt', 'title', 'placeholder', 'aria-label', 'value'])

function literalText(value: string): string {
  return value.replace(IMAGE_OR_COPY_RE, (_m, img: string | undefined) => img || '')
}

function scriptText(source: string): string {
  return source.replace(QUOTED_RE, (m) => literalText(m))
}

function styleText(source: string): string {
  return source.replace(CSS_CONTENT_RE, (_m, prefix: string, quoted: string) => {
    return prefix + quoted.replace(COPY_RE, '')
  })
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  middot: '·',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  copy: '©',
  times: '×',
  lsaquo: '‹',
  rsaquo: '›',
  laquo: '«',
  raquo: '»',
  rarr: '→',
  larr: '←',
  uarr: '↑',
  darr: '↓',
  check: '✓',
  bull: '•',
}

function decodeHtmlEntities(input: string): string {
  if (!input.includes('&')) return input
  return input.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z]+));/g, (raw, dec, hex, name) => {
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : raw
    }
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : raw
    }
    return NAMED_ENTITIES[name] ?? raw
  })
}

/** 模拟 Python json.dumps(value, sort_keys=True, ensure_ascii=False) 的确定性序列化。 */
function pyJsonDumps(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => pyJsonDumps(item)).join(', ')}]`
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}: ${pyJsonDumps(record[k])}`).join(', ')}}`
  }
  return 'null'
}

export function fingerprint(value: unknown): string {
  return createHash('sha256').update(pyJsonDumps(value), 'utf8').digest('hex')
}

export function sha256Text(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

type StructurePart =
  | ['decl', string]
  | ['open', string, Array<[string, string | null]>]
  | ['close', string]
  | ['text', string]

const ATTR_RE = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gs

function parseAttributes(raw: string, version: 1 | 2): Array<[string, string | null]> {
  const fields: Array<[string, string | null]> = []
  ATTR_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = ATTR_RE.exec(raw)) !== null) {
    const key = match[1].toLowerCase()
    const hasValue = match[2] !== undefined || match[3] !== undefined || match[4] !== undefined
    let value: string | null = hasValue
      ? decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
      : null
    if (value && version === 1) {
      if (COPY_ATTRS.has(key) || key.startsWith('data-')) {
        value = literalText(value)
      } else if (key.startsWith('on')) {
        value = scriptText(value)
      } else if (key === 'style') {
        value = styleText(value)
      }
    }
    fields.push([key, value])
  }
  return fields
}

/**
 * HTML 结构摘要。默认沿用 v1 的中文剥离规则，v2 保留文本、属性与脚本样式中的文案。
 */
export function mockupDigest(html: string, version: 1 | 2 = 1): string {
  const parts: StructurePart[] = []
  let textBuffer: string[] = []

  const flushText = (): void => {
    if (textBuffer.length === 0) return
    const text = textBuffer.join('').trim().replace(/\s+/g, ' ')
    if (text) parts.push(['text', text])
    textBuffer = []
  }

  let i = 0
  const len = html.length
  let cdataTag: 'script' | 'style' | null = null

  while (i < len) {
    if (cdataTag) {
      const closeRe = new RegExp(`</${cdataTag}\\s*>`, 'ig')
      closeRe.lastIndex = i
      const closeMatch = closeRe.exec(html)
      const end = closeMatch ? closeMatch.index : len
      const rawBody = html.slice(i, end)
      if (rawBody) {
        textBuffer.push(
          version === 2
            ? rawBody
            : cdataTag === 'script'
              ? scriptText(rawBody)
              : styleText(rawBody),
        )
      }
      if (!closeMatch) {
        i = len
        break
      }
      flushText()
      parts.push(['close', cdataTag])
      i = closeMatch.index + closeMatch[0].length
      cdataTag = null
      continue
    }

    const lt = html.indexOf('<', i)
    if (lt === -1) {
      const rest = decodeHtmlEntities(html.slice(i))
      if (rest) textBuffer.push(version === 2 ? rest : rest.replace(COPY_RE, ''))
      break
    }
    if (lt > i) {
      const text = decodeHtmlEntities(html.slice(i, lt))
      if (text) textBuffer.push(version === 2 ? text : text.replace(COPY_RE, ''))
    }

    // Comment <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      i = end === -1 ? len : end + 3
      continue
    }
    // Declaration <!DOCTYPE ...>
    if (html.startsWith('<!', lt)) {
      const gt = html.indexOf('>', lt + 2)
      if (gt === -1) break
      flushText()
      parts.push(['decl', html.slice(lt + 2, gt)])
      i = gt + 1
      continue
    }
    // Processing instruction <? ... ?>
    if (html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2)
      i = gt === -1 ? len : gt + 1
      continue
    }
    // End tag </tag>
    if (html.startsWith('</', lt)) {
      const gt = html.indexOf('>', lt + 2)
      if (gt === -1) break
      const tag = html
        .slice(lt + 2, gt)
        .trim()
        .toLowerCase()
      if (tag) {
        flushText()
        parts.push(['close', tag])
      }
      i = gt + 1
      continue
    }
    // Start tag <tag ...>
    const tagMatch = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt))
    if (!tagMatch) {
      textBuffer.push('<')
      i = lt + 1
      continue
    }
    const tag = tagMatch[1].toLowerCase()
    // Find closing '>' outside quoted attribute values
    let pos = lt + tagMatch[0].length
    let quote: string | null = null
    while (pos < len) {
      const ch = html[pos]
      if (quote) {
        if (ch === quote) quote = null
      } else if (ch === '"' || ch === "'") {
        quote = ch
      } else if (ch === '>') {
        break
      }
      pos += 1
    }
    if (pos >= len) break
    let attrRaw = html.slice(lt + tagMatch[0].length, pos)
    const selfClosing = attrRaw.trimEnd().endsWith('/')
    if (selfClosing) attrRaw = attrRaw.trimEnd().slice(0, -1)

    flushText()
    parts.push(['open', tag, parseAttributes(attrRaw, version)])
    if (selfClosing) {
      parts.push(['close', tag])
    } else if (tag === 'script' || tag === 'style') {
      cdataTag = tag
    }
    i = pos + 1
  }

  flushText()
  return fingerprint(parts)
}

// 未关联具体页面的决策属于整个功能；显式关联的决策只影响列出的页面。
export function designDigest(
  html: string | null,
  spec: Record<string, unknown>,
  screenId: string,
  node: Record<string, unknown> = {},
  answers: Record<string, unknown> = {},
): string {
  const links =
    node.askLinks && typeof node.askLinks === 'object' ? Object.entries(node.askLinks) : []
  const decisions = (Array.isArray(node.asks) ? node.asks : []).flatMap((ask: unknown, index) => {
    const owners = links.filter(([, ids]) => Array.isArray(ids) && ids.includes(index))
    if (owners.length && !owners.some(([id]) => id === screenId)) return []
    return [[index, ask, answers[index] ?? null]]
  })
  return fingerprint([2, html === null ? null : mockupDigest(html, 2), spec, decisions])
}
