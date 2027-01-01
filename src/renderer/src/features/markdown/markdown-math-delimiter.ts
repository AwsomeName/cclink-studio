// Ignore the arguments of TeX commands when looking for prose in numeric expressions,
// including nested groups such as 1 + \text{第{一}项}.
function containsBareChinese(body: string): boolean {
  if (!/[\p{Script=Han}，。；：、！？]/u.test(body)) return false
  let depth = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '\\') {
      if (/[a-zA-Z]/.test(body.charAt(i + 1))) {
        while (/[a-zA-Z]/.test(body.charAt(i + 1))) i++
        while (/\s/.test(body.charAt(i + 1))) i++
        if (body[i + 1] === '{') {
          depth++
          i++
        }
      } else i++
    } else if (depth) {
      if (c === '{') depth++
      if (c === '}') depth--
    } else if (/[\p{Script=Han}，。；：、！？]/u.test(c)) return true
  }
  return false
}

export function isInlineMathBody(body: string, following: string): boolean {
  if (!body || /^\s|\s$|[\n`]/.test(body) || /^\p{Nd}/u.test(following)) return false
  if (/^[A-Z_][A-Z_0-9]*[/、，,;；:：-]+$/.test(body)) return false
  if (/^[A-Z_][A-Z_0-9]*$/.test(body) && /^[A-Z_]/.test(following)) return false
  return !/^\p{Nd}/u.test(body) || (!/[-~–—/,，、;；:：]$/.test(body) && !containsBareChinese(body))
}

export function isTypedInlineMathBody(body: string, following: string): boolean {
  return (
    isInlineMathBody(body, following) &&
    (!/^\p{Nd}/u.test(body) || /[+*/=^_<>-]\s*[^\s+*/=^_<>-]|\\[a-zA-Z]+/.test(body))
  )
}

// Both Tiptap and markdown-it pass the unescaped source starting at the opener.
export function matchDollarMath(src: string) {
  const display = src.startsWith('$$')
  const match = display
    ? /^\$\$((?:\\[\s\S]|(?!\$\$)[^\\])*?)\$\$/.exec(src)
    : /^\$(?!\$|\s)((?:\\[^\n]|[^$`\n\\])+?)\$(?!\$)/.exec(src)
  if (!match || !match[1].trim()) return
  if (!display && !isInlineMathBody(match[1], src.charAt(match[0].length))) return
  return { raw: match[0], text: match[1], display }
}
