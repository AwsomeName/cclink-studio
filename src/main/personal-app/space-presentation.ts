import { ProjectProblem } from './personal-project'

// Only reconstruct a small layout vocabulary. Never copy a stylesheet, selector
// expression or a URL from the workspace into the workbench. @scope is rooted
// at the style element's parent in both the workbench and the sample view.
const length = /^(?:0|(?:\d{1,4}(?:\.\d{1,3})?|\.\d{1,3})(?:px|em|rem|%|ch))$/
const number = /^\d{1,3}(?:\.\d{1,3})?$/
const choices: Record<string, string[]> = {
  display: ['block', 'flex', 'inline-flex', 'grid', 'inline-grid'],
  'flex-direction': ['row', 'column', 'row-reverse', 'column-reverse'],
  'flex-wrap': ['wrap', 'nowrap', 'wrap-reverse'],
  'align-items': ['start', 'end', 'flex-start', 'flex-end', 'center', 'stretch', 'baseline'],
  'align-self': ['auto', 'start', 'end', 'flex-start', 'flex-end', 'center', 'stretch'],
  'justify-content': [
    'start',
    'end',
    'center',
    'flex-start',
    'flex-end',
    'space-between',
    'space-around',
    'space-evenly',
  ],
  'text-align': ['left', 'right', 'start', 'end', 'center', 'justify'],
  'box-sizing': ['border-box', 'content-box'],
}

export function validLayoutValue(property: string, value: string) {
  if (Object.hasOwn(choices, property)) return choices[property].includes(value)
  if (property === 'order') return /^-?\d{1,3}$/.test(value)
  if (/^flex-(grow|shrink)$/.test(property)) return number.test(value)
  if (property === 'line-height') return length.test(value) || number.test(value)
  if (/^(?:font-size|letter-spacing|row-gap|column-gap)$/.test(property)) return length.test(value)
  if (/^(?:(?:max-|min-)?(?:width|height)|flex-basis)$/.test(property))
    return (
      length.test(value) || value === 'auto' || (property.startsWith('max-') && value === 'none')
    )
  const parts = value.split(' ')
  if (/^grid-template-(columns|rows)$/.test(property))
    return (
      parts.length <= 8 &&
      parts.every((v) => length.test(v) || v === 'auto' || /^\d{1,2}fr$/.test(v))
    )
  if (property === 'gap') return parts.length <= 2 && parts.every((v) => length.test(v))
  if (
    /^(?:margin|padding)(?:-(?:inline|block|top|left|bottom|right))?$/.test(property) ||
    property === 'border-radius'
  ) {
    const count = /-(inline|block)$/.test(property)
      ? 2
      : /-(top|left|bottom|right)$/.test(property)
        ? 1
        : 4
    return (
      parts.length <= count &&
      parts.every((v) => length.test(v) || (property.startsWith('margin') && v === 'auto'))
    )
  }
  return false
}

function rules(input: string): string {
  if (input.length > 8192) throw Error('文件超过 8 KB')
  const text = input.replace(/\/\*[\s\S]*?\*\//g, ' ').trim()
  if (!text) return ''
  const blocks = text.split('}')
  if (blocks.pop() || blocks.length > 32) throw Error('请使用不超过 32 个完整的样式块')
  return blocks
    .map((block) => {
      const pair = block.split('{')
      if (pair.length !== 2) throw Error('不支持嵌套规则')
      const targets = pair[0].trim().split(',')
      if (targets.length > 8) throw Error('请减少选择器数量')
      const selectors = targets.map((raw) => {
        const selector = raw.trim().replace(/\s+/g, ' ')
        const tokens = selector.replace(/\s*>\s*/g, ' ').split(' ')
        if (
          tokens.length > 6 ||
          tokens.some((token) => !/^(?:\.[a-zA-Z][\w-]{0,63}){1,3}$/.test(token))
        )
          throw Error('只支持类名、后代和子元素选择器')
        return ':scope > .personal-workspace-home > .personal-diary-home ' + selector
      })
      const declarations = pair[1]
        .split(';')
        .filter((s) => s.trim())
        .map((line) => {
          const [property, value, extra] = line
            .trim()
            .replace(/\s+/g, ' ')
            .split(':')
            .map((v) => v.trim())
          if (extra !== undefined || !value || !validLayoutValue(property, value))
            throw Error('不支持的布局属性或值 · ' + property.slice(0, 40))
          return property + ':' + value
        })
      return selectors.join(',') + '{' + declarations.join(';') + '}'
    })
    .join('\n')
}

// Recover only simple edits in a reviewed stylesheet. Existing declarations
// must stay in order. Never promote a deletion, selector change, nested rule
// or an unrecognized declaration into the workbench.
function layoutDelta(base: string, edited: string) {
  const source = edited.replace(/^\s*\/\*\s*@space-pages\s+[^*]+\*\//, '').trim()
  if (source.startsWith(base.trim())) return source.slice(base.trim().length)
  if (base.includes('@') || source.length > base.length + 8192) return null
  const split = (css: string) => css.trim().split('}')
  const before = split(base)
  const after = split(source)
  if (after.pop() || before.pop() || after.length < before.length) return null
  const delta: string[] = []
  for (let i = 0; i < before.length; i++) {
    if (before[i] === after[i]) continue
    const previous = before[i].split('{')
    const next = after[i].split('{')
    if (previous.length !== 2 || next.length !== 2 || previous[0] !== next[0]) return null
    const declarations = (body: string) =>
      body
        .split(';')
        .map((v) => v.trim())
        .filter(Boolean)
    const old = declarations(previous[1])
    const current = declarations(next[1])
    if (current.length < old.length) return null
    const changes = []
    for (const [index, value] of current.entries()) {
      if (value === old[index]) continue
      if (index < old.length && value.split(':')[0] !== old[index].split(':')[0]) return null
      changes.push(value)
    }
    if (changes.length) delta.push(next[0] + '{' + changes.join(';') + '}')
  }
  return delta.concat(after.slice(before.length).map((block) => block + '}')).join('\n')
}

export function spacePresentation(
  files: Record<string, string>,
  pages: string[],
  originals = new Map<string, { source: string; pages: string[] }>(),
) {
  const styles: Record<string, string> = {}
  const local = new Set<string>()
  const business = pages.filter((id) => id !== '应用' && !id.startsWith('custom:'))
  // Standalone apps own all their stylesheets, including names ending in -布局.css.
  if (!business.length) return { styles, local }
  for (const [name, source] of Object.entries(files)) {
    const original = originals.get(name)
    if (!name.endsWith('.css') || (name.includes('/') && !original)) continue
    const dedicated = name.endsWith('-布局.css')
    // Accept existing page-scoped overrides too. Legacy styles outside this
    // vocabulary keep their original sandbox behavior.
    const directive = source.match(/^\s*\/\*\s*@space-pages\s+([^*]+)\*\//)
    if (!dedicated && !directive && !original) continue
    const allowed = original && !original.pages.includes('*') ? original.pages : business
    const ids = dedicated
      ? [name.slice(0, -'-布局.css'.length)]
      : directive
        ? directive[1].trim().split(/\s+/)
        : allowed.filter((id) => business.includes(id))
    if (directive && original && ids.some((id) => !allowed.includes(id)))
      throw new ProjectProblem(name + ' 的 @space-pages 超出了该文件的适用页面')
    if (ids.some((id) => !business.includes(id))) {
      if (dedicated) throw new ProjectProblem(name + ' 请使用已启用的业务页面 id')
      continue
    }
    let css
    try {
      const delta = original ? layoutDelta(original.source, source) : source
      if (delta === null) continue
      css = rules(delta)
    } catch (error) {
      if (!dedicated) continue
      throw new ProjectProblem(
        name + ' · ' + (error instanceof Error ? error.message : '布局格式错误'),
      )
    }
    local.add(name)
    if (!css) continue
    for (const id of new Set(ids)) {
      styles[id] = (styles[id] ?? '') + '@scope {' + css + '}\n'
      if (styles[id].length > 16384) throw new ProjectProblem(id + ' 的布局规则过多')
    }
  }
  return { styles, local }
}
