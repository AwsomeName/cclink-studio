// A final visibility check alone misses a stale preview briefly mounted during dispatch.
export async function watchPromptSuggestion(panel, text) {
  const watcher = await panel.evaluateHandle((root, text) => {
    const selector = '.agent-prompt-suggestion'
    const matches = (node) => node.matches(selector) && node.textContent.includes(text)
    let appeared = [...root.querySelectorAll(selector)].some(matches)
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (
            node instanceof Element &&
            (matches(node) || [...node.querySelectorAll(selector)].some(matches))
          )
            appeared = true
        }
      }
    })
    observer.observe(root, { childList: true, subtree: true })
    return () => {
      observer.disconnect()
      return appeared
    }
  }, text)
  return async () => {
    const appeared = await watcher.evaluate((stop) => stop())
    await watcher.dispose()
    return appeared
  }
}
