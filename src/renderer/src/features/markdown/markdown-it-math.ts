import type MarkdownIt from 'markdown-it'
import { matchDollarMath } from './markdown-math-delimiter'

function matchMath(src: string) {
  if (src[0] === '$') return matchDollarMath(src)
  // Explicit TeX delimiters are unambiguous, including \( x \) next to digits.
  const display = src.startsWith('\\[')
  const match = display
    ? /^\\\[((?:\\(?![[\]])[\s\S]|[^\\])*)\\\]/.exec(src)
    : /^\\\(((?:\\(?![()])[^\n]|[^\\\n])*)\\\)/.exec(src)
  if (!match || !match[1].trim()) return
  return { raw: match[0], text: match[1], display }
}

export function markdownItMath(md: MarkdownIt): void {
  // Consume TeX before Markdown escapes, emphasis, URLs and command detection.
  md.inline.ruler.before('escape', 'math', (state, silent) => {
    const { src, pos, posMax } = state
    if (src[pos] !== '$' && !(src[pos] === '\\' && '(['.includes(src[pos + 1]))) return false
    const rest = src.slice(pos, posMax)
    const match = matchMath(rest)
    if (!match) {
      // Don't lose the leading slash to markdown-it, or reopen the second $ of $$.
      const marker = rest.startsWith('$$') || rest[0] === '\\' ? rest.slice(0, 2) : '$'
      const tail = rest.slice(marker.length)
      // Preserve TeX escapes (\%, \\, \{) while streaming. A lone currency
      // symbol must not take over subsequent Markdown, code or another formula.
      if (
        (marker !== '$' || (/^\S/.test(tail) && tail.includes('\\'))) &&
        !/[$`]|\\[(\[]|\]\(/.test(tail) &&
        (marker === '$$' || marker === '\\[' || !tail.includes('\n'))
      ) {
        if (!silent) state.push('math_pending', 'span', 0).content = rest
        state.pos = posMax
        return true
      }
      if (!silent) state.pending += marker
      state.pos += marker.length
      return true
    }
    if (!silent) {
      const token = state.push(match.display ? 'math_display' : 'math_inline', 'span', 0)
      token.content = match.text
    }
    state.pos += match.raw.length
    return true
  })

  // Standalone displays may span blank lines or contain Markdown block markers.
  // Use the container's line offsets so list and quote prefixes stay outside TeX.
  md.block.ruler.before(
    'fence',
    'math_display',
    (state, start, end, silent) => {
      if (state.sCount[start] - state.blkIndent >= 4) return false
      const pos = state.bMarks[start] + state.tShift[start]
      const opener = state.src.slice(pos, pos + 2)
      if (opener !== '$$' && opener !== '\\[') return false
      const closer = opener === '$$' ? '$$' : '\\]'
      for (let line = start; line < end; line++) {
        if (!state.isEmpty(line) && state.sCount[line] < state.blkIndent) break
        const from = line === start ? pos + 2 : state.bMarks[line] + state.tShift[line]
        const content = state.src.slice(from, state.eMarks[line])
        if (/^(?:```|~~~)/.test(content)) break
        if (opener === '\\[' && content.startsWith(opener)) break
        if (!content.includes(closer)) continue
        const raw = state.getLines(start, line + 1, state.blkIndent, false).trim()
        const match = matchMath(raw)
        if (!match || match.raw !== raw) return false
        if (!silent) {
          const token = state.push('math_display', 'span', 0)
          token.content = match.text
          token.map = [start, line + 1]
          state.line = line + 1
        }
        return true
      }
      return false
    },
    { alt: ['paragraph', 'reference', 'blockquote', 'list'] },
  )
}
