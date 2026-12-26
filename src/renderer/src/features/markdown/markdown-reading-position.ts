import { useTabStore } from '../../stores/tab-store'
import { markdownEditorBlocks, normalizeMarkdownSource } from './markdown-codec'

// Only the last departing view can hand its position to the next presentation of the same tab.
let departing: { key: string; mode: 'source' | 'rich'; line: number } | undefined
export function leaveMarkdownView(key: string, mode: 'source' | 'rich', line: number): void {
  departing = { key, mode, line }
}
export function takeMarkdownLine(key: string, mode: 'source' | 'rich'): number | undefined {
  if (departing?.key !== key || departing.mode === mode) return undefined
  const { line } = departing
  departing = undefined
  return line
}

/** Sample the still-mounted view when its tab changes presentation. React also tears down
 * views for loading, StrictMode and tab switches, none of which is a reading-position handoff. */
export function trackMarkdownModeSwitch(
  tabId: string,
  filePath: string,
  mode: 'rich' | 'source',
  readLine: () => number,
): () => void {
  const presentation = mode === 'rich' ? 'markdown' : 'source'
  return useTabStore.subscribe((next, previous) => {
    if (next.tabs === previous.tabs) return
    const before = previous.tabs.find((tab) => tab.id === tabId)
    const after = next.tabs.find((tab) => tab.id === tabId)
    if (
      before?.filePath === filePath &&
      after?.filePath === filePath &&
      (before.editorPresentation ?? 'markdown') === presentation &&
      (after.editorPresentation ?? 'markdown') !== presentation
    ) {
      leaveMarkdownView(JSON.stringify([tabId, filePath]), mode, readLine())
    }
  })
}

/** Only consume the line once the incoming view actually gets its layout frame. */
export function restoreMarkdownLine(
  key: string,
  mode: 'rich' | 'source',
  reveal: (line: number) => void,
): (() => void) | undefined {
  if (departing?.key !== key || departing.mode === mode) return
  const frame = requestAnimationFrame(() => {
    const line = takeMarkdownLine(key, mode)
    if (line !== undefined) reveal(line)
  })
  return () => cancelAnimationFrame(frame)
}

export function richReadingLine(
  container: HTMLElement,
  content: HTMLElement,
  source: string,
): number {
  const blocks = markdownEditorBlocks(normalizeMarkdownSource(source))
  const top = container.getBoundingClientRect().top
  for (let i = 0; i < content.children.length; i++) {
    const rect = content.children[i].getBoundingClientRect()
    if (rect.bottom <= top) continue
    const block = blocks[Math.min(i, blocks.length - 1)]
    if (!block) return 1
    const fraction = Math.max(0, (top - rect.top) / Math.max(1, rect.height))
    return block.startLine + Math.floor(fraction * (block.endLine - block.startLine + 1))
  }
  return blocks.at(-1)?.endLine ?? 1
}
export function revealReadingLine(
  container: HTMLElement,
  content: HTMLElement,
  source: string,
  line: number,
  options?: { highlight?: boolean },
): void {
  const blocks = markdownEditorBlocks(normalizeMarkdownSource(source))
  const index = blocks.findIndex((block) => line <= block.endLine)
  const block = blocks[index]
  const element =
    content.children[Math.min(index < 0 ? blocks.length - 1 : index, content.children.length - 1)]
  if (!element) return
  const rect = element.getBoundingClientRect()
  const fraction = block
    ? Math.max(
        0,
        (line - block.startLine + (line > block.startLine ? 0.5 : 0)) /
          (block.endLine - block.startLine + 1),
      )
    : 0
  container.scrollTop += rect.top - container.getBoundingClientRect().top + fraction * rect.height
  if (options?.highlight && element instanceof HTMLElement) {
    element.classList.remove('markdown-reveal-pulse')
    void element.offsetWidth
    element.classList.add('markdown-reveal-pulse')
    window.setTimeout(() => element.classList.remove('markdown-reveal-pulse'), 1600)
  }
}
