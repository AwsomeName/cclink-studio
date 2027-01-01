async function loadKatex() {
  const [{ default: katex }] = await Promise.all([
    import('katex'),
    import('katex/dist/katex.min.css'),
  ])
  return katex
}

let loading: ReturnType<typeof loadKatex> | undefined
// Keep detached templates only. Every mount owns its subtree, including during streaming.
const templates = new Map<string, HTMLSpanElement>()
const maxTemplates = 64

export async function renderMarkdownMath(
  source: string,
  displayMode: boolean,
): Promise<HTMLSpanElement> {
  const result = document.createElement('span')
  try {
    const katex = await (loading ??= loadKatex().catch((error) => {
      loading = undefined
      throw error
    }))
    const key = (displayMode ? 'block:' : 'inline:') + source
    const cached = templates.get(key)
    if (cached) return cached.cloneNode(true) as HTMLSpanElement

    katex.render(source, result, { displayMode, throwOnError: true, trust: false })
    if (source.length <= 1024) {
      if (templates.size >= maxTemplates) templates.delete(templates.keys().next().value!)
      templates.set(key, result.cloneNode(true) as HTMLSpanElement)
    }
  } catch (error) {
    result.className = 'markdown-math-error'
    result.title = error instanceof Error ? error.message : String(error)
    result.textContent = source
  }
  return result
}
