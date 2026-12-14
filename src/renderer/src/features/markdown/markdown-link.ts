export function hasBalancedParentheses(value: string): boolean {
  let depth = 0
  for (let index = 0; index < value.length; index += 1) {
    const ch = value[index]
    if (ch === '\\') {
      index += 1
      continue
    }
    if (ch === '(') depth += 1
    else if (ch === ')') {
      if (depth === 0) return false
      depth -= 1
    }
  }
  return depth === 0
}

/** `marked` strips the angle brackets of `<path with spaces.md>`; put them back when writing. */
export function formatMarkdownLinkHref(rawHref: string): string {
  if (!rawHref) return ''
  if (/[\s<>]/.test(rawHref) || !hasBalancedParentheses(rawHref)) {
    return `<${rawHref.replace(/[<>\\]/g, '\\$&')}>`
  }
  return rawHref
}
