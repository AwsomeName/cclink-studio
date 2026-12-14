import {
  decodeMarkdownPath,
  isExternalMarkdownDestination,
  splitMarkdownDestinationSuffix,
} from '@shared/markdown-document'
import {
  formatMarkdownSizedImage,
  matchMarkdownSizedImageAtStart,
} from '@shared/markdown-sized-image'
import { hasBalancedParentheses } from './markdown-link'

/**
 * Rewrites relative Markdown link and image destinations when copying/recording Markdown snippets
 * from `sourceFilePath` (e.g. a diary file) into `targetFilePath` (e.g. a long-term plan file),
 * so every relative link/image continues to resolve to the original target file without copying
 * assets. External URLs (`http(s):`, `mailto:`, `data:`, etc.), absolute paths, pure `#anchor`
 * targets, fenced/indented code blocks, and inline code spans are left untouched.
 */
export function rewriteMarkdownRelativePaths(
  markdown: string,
  sourceFilePath: string,
  targetFilePath: string,
): string {
  if (!markdown || !sourceFilePath || !targetFilePath) return markdown
  const sourceDir = normalizeDirectoryPath(sourceFilePath)
  const targetDir = normalizeDirectoryPath(targetFilePath)
  if (!sourceDir || !targetDir || sourceDir === targetDir) return markdown

  const protectedRanges = collectCodeRanges(markdown)
  const isProtected = (offset: number): boolean => {
    let low = 0
    let high = protectedRanges.length - 1
    while (low <= high) {
      const mid = (low + high) >> 1
      const range = protectedRanges[mid]
      if (offset < range.start) {
        high = mid - 1
      } else if (offset >= range.end) {
        low = mid + 1
      } else {
        return true
      }
    }
    return false
  }

  const replacements: Array<{ start: number; end: number; text: string }> = []

  // 1. Reference link definitions on non-code lines: `[label]: destination`
  let lineOffset = 0
  for (const line of markdown.split('\n')) {
    if (!isProtected(lineOffset)) {
      const refMatch = /^( {0,3}\[[^\]\n]+\]:[ \t]*)(?:<([^>\n]+)>|([^\s\n]+))/.exec(line)
      if (refMatch) {
        const prefixLen = refMatch[1].length
        const wrapped = refMatch[2] !== undefined
        const rawInner = wrapped ? unescapeAngleDestination(refMatch[2]) : (refMatch[3] ?? '')
        const spanStart = lineOffset + prefixLen
        const spanEnd = spanStart + (wrapped ? refMatch[2].length + 2 : (refMatch[3]?.length ?? 0))
        if (!isProtected(spanStart)) {
          const rewritten = rewriteSingleDestination(rawInner, sourceDir, targetDir, wrapped)
          if (rewritten !== null) {
            replacements.push({ start: spanStart, end: spanEnd, text: rewritten })
          }
        }
      }
    }
    lineOffset += line.length + 1
  }

  // 2. Inline links `[]()`, images `![]()`, and sized images `<img src="..." alt="..." width="...">`
  for (let index = 0; index < markdown.length; index += 1) {
    if (isProtected(index)) continue
    const ch = markdown[index]
    if (ch === '\\') {
      index += 1
      continue
    }

    if (ch === '<' && markdown.slice(index, index + 5).toLowerCase() === '<img ') {
      const sized = matchMarkdownSizedImageAtStart(markdown.slice(index))
      if (sized && !isProtected(index + sized.raw.length - 1)) {
        const nextSrc = rewriteRawPathOnly(sized.src, sourceDir, targetDir)
        if (nextSrc !== null && nextSrc !== sized.src) {
          replacements.push({
            start: index,
            end: index + sized.raw.length,
            text: formatMarkdownSizedImage({ ...sized, src: nextSrc }),
          })
        }
        index += sized.raw.length - 1
        continue
      }
    }

    if (ch === '[') {
      const closeBracket = findMatchingCloseBracket(markdown, index, isProtected)
      if (
        closeBracket > index &&
        markdown[closeBracket + 1] === '(' &&
        !isProtected(closeBracket + 1)
      ) {
        const parsedDest = parseInlineLinkDestination(markdown, closeBracket + 1, isProtected)
        if (parsedDest) {
          const rewritten = rewriteSingleDestination(
            parsedDest.value,
            sourceDir,
            targetDir,
            parsedDest.wrapped,
          )
          if (rewritten !== null) {
            replacements.push({
              start: parsedDest.start,
              end: parsedDest.end,
              text: rewritten,
            })
          }
        }
      }
    }
  }

  if (replacements.length === 0) return markdown

  const uniqueSorted = replacements
    .sort((a, b) => a.start - b.start || b.end - a.end)
    .filter((item, idx, arr) => idx === 0 || item.start >= arr[idx - 1].end)

  let output = ''
  let cursor = 0
  for (const item of uniqueSorted) {
    output += markdown.slice(cursor, item.start) + item.text
    cursor = item.end
  }
  output += markdown.slice(cursor)
  return output
}

function rewriteSingleDestination(
  rawDestination: string,
  sourceDir: string,
  targetDir: string,
  wasWrapped: boolean,
): string | null {
  const rewrittenPathWithSuffix = rewriteRawPathOnly(rawDestination, sourceDir, targetDir)
  if (rewrittenPathWithSuffix === null) return null

  const needsAngleBrackets =
    wasWrapped ||
    /[\s<>]/.test(rewrittenPathWithSuffix) ||
    !hasBalancedParentheses(rewrittenPathWithSuffix)

  if (needsAngleBrackets) {
    return `<${rewrittenPathWithSuffix.replace(/[<>\\]/g, '\\$&')}>`
  }
  return rewrittenPathWithSuffix
}

function rewriteRawPathOnly(
  rawDestination: string,
  sourceDir: string,
  targetDir: string,
): string | null {
  const trimmed = rawDestination.trim()
  if (!trimmed || isExternalMarkdownDestination(trimmed)) return null

  const { path: rawPath, suffix } = splitMarkdownDestinationSuffix(trimmed)
  if (!rawPath) return null

  const normalizedSlashes = rawPath.replace(/\\/g, '/')
  if (normalizedSlashes.startsWith('/') || /^[a-z]:\//i.test(normalizedSlashes)) {
    return null
  }

  const decodedPath = decodeRelativePathSegments(normalizedSlashes)
  if (decodedPath.startsWith('/') || /^[a-z]:\//i.test(decodedPath)) {
    return null
  }

  const hadTrailingSlash = normalizedSlashes.endsWith('/')
  const absoluteTarget = resolvePosixPath(sourceDir, decodedPath)
  if (!absoluteTarget) return null
  let nextRelative = relativePosixPath(targetDir, absoluteTarget)
  if (nextRelative === null) return null

  if (nextRelative === '') {
    nextRelative = hadTrailingSlash ? './' : '.'
  } else if (hadTrailingSlash && !nextRelative.endsWith('/')) {
    nextRelative += '/'
  }

  const escapedPath = nextRelative.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\?/g, '%3F')
  return `${escapedPath}${suffix}`
}

function decodeRelativePathSegments(pathValue: string): string {
  return pathValue
    .split('/')
    .map((segment) => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return decodeMarkdownPath(segment)
      }
    })
    .join('/')
}

function unescapeAngleDestination(inner: string): string {
  return inner.replace(/\\([<>\\])/g, '$1')
}

function findMatchingCloseBracket(
  source: string,
  openIndex: number,
  isProtected: (offset: number) => boolean,
): number {
  let depth = 0
  for (let index = openIndex; index < source.length; index += 1) {
    if (isProtected(index)) continue
    const ch = source[index]
    if (ch === '\\') {
      index += 1
      continue
    }
    if (ch === '\n' && /^\n[ \t]*\n/.test(source.slice(index))) {
      return -1
    }
    if (ch === '[') {
      depth += 1
    } else if (ch === ']') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function parseInlineLinkDestination(
  source: string,
  openParenIndex: number,
  isProtected: (offset: number) => boolean,
): { start: number; end: number; value: string; wrapped: boolean } | null {
  let cursor = openParenIndex + 1
  while (cursor < source.length && /[ \t\n]/.test(source[cursor])) {
    if (source[cursor] === '\n' && /^\n[ \t]*\n/.test(source.slice(cursor))) return null
    cursor += 1
  }
  if (cursor >= source.length || source[cursor] === ')' || isProtected(cursor)) return null

  if (source[cursor] === '<') {
    const start = cursor
    cursor += 1
    let inner = ''
    while (cursor < source.length) {
      const ch = source[cursor]
      if (ch === '\n' || ch === '<') return null
      if (ch === '\\' && cursor + 1 < source.length && source[cursor + 1] !== '\n') {
        inner += source[cursor + 1]
        cursor += 2
        continue
      }
      if (ch === '>') {
        const end = cursor + 1
        if (!hasValidOptionalLinkTitleBeforeClosingParen(source, end)) return null
        return { start, end, value: inner, wrapped: true }
      }
      inner += ch
      cursor += 1
    }
    return null
  }

  const start = cursor
  let parenDepth = 0
  while (cursor < source.length) {
    const ch = source[cursor]
    if (/[ \t\n]/.test(ch)) break
    if (ch === '\\' && cursor + 1 < source.length && source[cursor + 1] !== '\n') {
      cursor += 2
      continue
    }
    if (ch === '(') {
      parenDepth += 1
      cursor += 1
      continue
    }
    if (ch === ')') {
      if (parenDepth === 0) break
      parenDepth -= 1
      cursor += 1
      continue
    }
    cursor += 1
  }
  if (parenDepth !== 0 || cursor === start) return null
  const end = cursor
  if (!hasValidOptionalLinkTitleBeforeClosingParen(source, end)) return null
  return {
    start,
    end,
    value: source.slice(start, end),
    wrapped: false,
  }
}

function hasValidOptionalLinkTitleBeforeClosingParen(source: string, afterDest: number): boolean {
  let cursor = afterDest
  let sawWhitespace = false
  while (cursor < source.length && /[ \t\n]/.test(source[cursor])) {
    if (source[cursor] === '\n' && /^\n[ \t]*\n/.test(source.slice(cursor))) return false
    sawWhitespace = true
    cursor += 1
  }
  if (cursor >= source.length) return false
  if (source[cursor] === ')') return true
  if (!sawWhitespace) return false

  const openQuote = source[cursor]
  if (openQuote !== '"' && openQuote !== "'" && openQuote !== '(') return false
  const closeQuote = openQuote === '(' ? ')' : openQuote
  cursor += 1
  while (cursor < source.length) {
    const ch = source[cursor]
    if (ch === '\n' && /^\n[ \t]*\n/.test(source.slice(cursor))) return false
    if (ch === '\\' && cursor + 1 < source.length) {
      cursor += 2
      continue
    }
    if (openQuote === '(' && ch === '(') return false
    if (ch === closeQuote) {
      cursor += 1
      while (cursor < source.length && /[ \t\n]/.test(source[cursor])) {
        if (source[cursor] === '\n' && /^\n[ \t]*\n/.test(source.slice(cursor))) return false
        cursor += 1
      }
      return source[cursor] === ')'
    }
    cursor += 1
  }
  return false
}

interface CodeRange {
  start: number
  end: number
}

function collectCodeRanges(source: string): CodeRange[] {
  const ranges: CodeRange[] = []
  const lines = source.split('\n')

  let activeFence: { char: '`' | '~'; length: number } | null = null
  const listIndentStack: number[] = []
  let inParagraph = false
  let inIndentedCode = false
  const codeLineFlags = new Array<boolean>(lines.length).fill(false)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const trimmed = line.trim()

    if (activeFence) {
      codeLineFlags[i] = true
      const closeRe = new RegExp(
        `^[ ]{0,3}${activeFence.char === '`' ? '`' : '~'}{${activeFence.length},}[ \\t]*$`,
      )
      const strippedForList =
        listIndentStack.length > 0
          ? stripIndentColumns(line, listIndentStack[listIndentStack.length - 1])
          : line
      if (closeRe.test(line) || (strippedForList !== null && closeRe.test(strippedForList))) {
        activeFence = null
      }
      continue
    }

    if (trimmed.length === 0) {
      if (inIndentedCode) codeLineFlags[i] = true
      inParagraph = false
      continue
    }

    const leadingCols = countLeadingIndentColumns(line)
    while (
      listIndentStack.length > 0 &&
      leadingCols < listIndentStack[listIndentStack.length - 1]
    ) {
      listIndentStack.pop()
    }

    const currentBaseIndent =
      listIndentStack.length > 0 ? listIndentStack[listIndentStack.length - 1] : 0
    const relativeCols = leadingCols - currentBaseIndent
    const lineFromBase = stripIndentColumns(line, currentBaseIndent) ?? line

    if (listIndentStack.length === 0 && !inParagraph && leadingCols >= 4) {
      inIndentedCode = true
      codeLineFlags[i] = true
      continue
    }
    inIndentedCode = false

    if (relativeCols <= 3) {
      const fenceMatch = /^ {0,3}(`{3,}(?!.*`)|~{3,})/.exec(lineFromBase)
      if (fenceMatch) {
        const marker = fenceMatch[1]
        activeFence = { char: marker[0] as '`' | '~', length: marker.length }
        codeLineFlags[i] = true
        inParagraph = false
        continue
      }

      const listMatch = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/.exec(lineFromBase)
      if (listMatch) {
        const sepRaw = listMatch[3]
        const sepWidth = sepRaw.length === 0 ? 1 : countLeadingIndentColumns(sepRaw) || 1
        const itemIndent = currentBaseIndent + listMatch[1].length + listMatch[2].length + sepWidth
        listIndentStack.push(itemIndent)
        inParagraph = listMatch[4].trim().length > 0
        continue
      }

      if (
        /^ {0,3}#{1,6}(?:[ \t]+|$)/.test(lineFromBase) ||
        /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(lineFromBase) ||
        /^ {0,3}>/.test(lineFromBase)
      ) {
        inParagraph = false
        continue
      }
    }

    inParagraph = true
  }

  let offset = 0
  for (let i = 0; i < lines.length; i += 1) {
    const lineEnd = offset + lines[i].length
    if (codeLineFlags[i]) {
      if (ranges.length > 0 && ranges[ranges.length - 1].end + 1 === offset) {
        ranges[ranges.length - 1].end = lineEnd
      } else {
        ranges.push({ start: offset, end: lineEnd })
      }
    }
    offset = lineEnd + 1
  }

  // Scan inline code spans outside block code ranges
  let index = 0
  let rangePtr = 0
  while (index < source.length) {
    while (rangePtr < ranges.length && index >= ranges[rangePtr].end) {
      rangePtr += 1
    }
    if (rangePtr < ranges.length && index >= ranges[rangePtr].start) {
      index = ranges[rangePtr].end
      continue
    }
    const ch = source[index]
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '`') {
      let runEnd = index
      while (runEnd < source.length && source[runEnd] === '`') runEnd += 1
      const runLen = runEnd - index

      let search = runEnd
      let closedEnd = -1
      while (search < source.length) {
        if (rangePtr < ranges.length && search >= ranges[rangePtr].start) {
          break
        }
        if (source[search] === '\n' && /^\n[ \t]*\n/.test(source.slice(search))) {
          break
        }
        if (source[search] === '`') {
          let candidateEnd = search
          while (candidateEnd < source.length && source[candidateEnd] === '`') candidateEnd += 1
          if (candidateEnd - search === runLen) {
            closedEnd = candidateEnd
            break
          }
          search = candidateEnd
          continue
        }
        search += 1
      }

      if (closedEnd !== -1) {
        ranges.push({ start: index, end: closedEnd })
        index = closedEnd
        continue
      }
      index = runEnd
      continue
    }
    index += 1
  }

  return ranges.sort((a, b) => a.start - b.start)
}

function countLeadingIndentColumns(line: string): number {
  let cols = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === ' ') cols += 1
    else if (ch === '\t') cols += 4 - (cols % 4)
    else break
  }
  return cols
}

function stripIndentColumns(line: string, targetCols: number): string | null {
  if (targetCols <= 0) return line
  let cols = 0
  let idx = 0
  while (idx < line.length && cols < targetCols) {
    const ch = line[idx]
    if (ch === ' ') {
      cols += 1
      idx += 1
    } else if (ch === '\t') {
      const nextCols = cols + (4 - (cols % 4))
      idx += 1
      if (nextCols > targetCols) {
        return ' '.repeat(nextCols - targetCols) + line.slice(idx)
      }
      cols = nextCols
    } else {
      return null
    }
  }
  return cols >= targetCols ? line.slice(idx) : null
}

function parseRootAndSegments(rawPath: string): { root: string; segments: string[] } | null {
  const normalized = rawPath.replace(/\\/g, '/')
  let root = ''
  let rest = normalized
  const driveMatch = /^([a-z]:)\/(.*)$/i.exec(normalized)
  if (driveMatch) {
    root = `${driveMatch[1].toLowerCase()}/`
    rest = driveMatch[2]
  } else if (normalized.startsWith('/')) {
    root = '/'
    rest = normalized.slice(1)
  } else {
    return null
  }

  const segments: string[] = []
  for (const part of rest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      segments.pop()
    } else {
      segments.push(part)
    }
  }
  return { root, segments }
}

function normalizeDirectoryPath(filePath: string): string | null {
  const parsed = parseRootAndSegments(filePath)
  if (!parsed) return null
  parsed.segments.pop()
  return `${parsed.root}${parsed.segments.join('/')}`
}

function resolvePosixPath(baseDir: string, relativeTarget: string): string | null {
  const parsed = parseRootAndSegments(baseDir)
  if (!parsed) return null
  const segments = [...parsed.segments]
  for (const part of relativeTarget.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      segments.pop()
    } else {
      segments.push(part)
    }
  }
  return `${parsed.root}${segments.join('/')}`
}

function relativePosixPath(fromDir: string, toPath: string): string | null {
  const fromParsed = parseRootAndSegments(fromDir)
  const toParsed = parseRootAndSegments(toPath)
  if (!fromParsed || !toParsed || fromParsed.root !== toParsed.root) return null

  let common = 0
  while (
    common < fromParsed.segments.length &&
    common < toParsed.segments.length &&
    fromParsed.segments[common] === toParsed.segments[common]
  ) {
    common += 1
  }

  const upCount = fromParsed.segments.length - common
  const parts: string[] = []
  for (let i = 0; i < upCount; i += 1) parts.push('..')
  for (let i = common; i < toParsed.segments.length; i += 1) {
    parts.push(toParsed.segments[i])
  }
  return parts.join('/')
}
