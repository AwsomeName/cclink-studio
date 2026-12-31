import { stripCclinkMarkdownMetadata } from '@shared/markdown-document'
import type { JournalView } from '@shared/hub-journal'
import { useEditorStore } from '../../stores/editor-store'
import { useToastStore } from '../../components/common/Toast'
import { normalizeMarkdownSource, scanMarkdownBlocks } from '../markdown/markdown-codec'
import { revealReadingLine } from '../markdown/markdown-reading-position'
export function journalSavedText(view: JournalView) {
  const file = view.markdownPath ? useEditorStore.getState().files[view.markdownPath] : undefined
  return file?.savedContent ?? view.markdown
}

export async function saveJournalDocument(path?: string): Promise<boolean> {
  if (!path) return true
  // Typing during a write leaves the file dirty again; include it, but never loop forever.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!useEditorStore.getState().files[path]?.dirty) return true
    try {
      if ((await useEditorStore.getState().saveFile(path)) !== 'saved') return false
    } catch {
      return false
    }
  }
  return !useEditorStore.getState().files[path]?.dirty
}

/** The live editor text for today, or the file text of a past day. */
export function useJournalText(view: JournalView | undefined, selected: string): string {
  const path = view && selected === view.today ? view.markdownPath : undefined
  const file = useEditorStore((s) => (path ? s.files[path] : undefined))
  if (file && !file.loading && file.sessionId !== undefined && (file.versionHash || file.dirty))
    return file.currentContent
  return stripCclinkMarkdownMetadata(view?.markdown ?? '')
}

/** The live editor text for the generation rules file (`生成规则.md`). */
export function useJournalRulesText(view: JournalView | undefined): string {
  const path = view?.rulesPath
  const file = useEditorStore((s) => (path ? s.files[path] : undefined))
  if (file && !file.loading && file.sessionId !== undefined && (file.versionHash || file.dirty))
    return file.currentContent
  return stripCclinkMarkdownMetadata(view?.rulesMarkdown ?? '')
}

export interface JournalHeading {
  title: string
  level: number
  line: number
}
export function journalOutline(source: string): JournalHeading[] {
  return scanMarkdownBlocks(normalizeMarkdownSource(source)).flatMap((block) => {
    const match = block.kind === 'heading' && /^ {0,3}(#{1,6})\s+(.*)$/.exec(block.raw)
    if (!match) return []
    const title = match[2]
      .replace(/\s+#+\s*$/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\*\*|__|~~|`/g, '')
      .trim()
    return [{ title: title || '无标题', level: match[1].length, line: block.startLine }]
  })
}

/** The document may still be mounting when its tab or panel has just been opened. */
function whenReady(
  reveal: (container: HTMLElement, content: HTMLElement) => void,
  attempts = 60,
): void {
  requestAnimationFrame(() => {
    const container = document.querySelector<HTMLElement>('.pj-doc:not([hidden]) .tiptap-editor')
    const content = container?.querySelector<HTMLElement>('.tiptap')
    if (container && content?.textContent?.trim()) reveal(container, content)
    else if (attempts > 0) whenReady(reveal, attempts - 1)
  })
}
export function revealJournalLine(source: string, line: number): void {
  whenReady((container, content) => revealReadingLine(container, content, source, line))
}
/** Briefly point out table rows without touching the editor's own DOM state. */
export function flashJournalRows(titles: string[]): void {
  if (!titles.length || matchMedia('(prefers-reduced-motion: reduce)').matches) return
  whenReady((_container, content) => {
    for (const row of content.querySelectorAll('tr')) {
      if (titles.includes(row.cells?.[0]?.textContent?.trim() ?? ''))
        row.animate(
          [{ background: 'color-mix(in srgb, var(--text-accent) 32%, transparent)' }, {}],
          { duration: 2600, easing: 'ease-out' },
        )
    }
  })
}
export function revealJournalText(title: string): void {
  whenReady((_container, content) => {
    const blocks = Array.from(
      content.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, td, th, li, p'),
    )
    const target =
      blocks.find((el) => el.textContent?.trim() === title) ??
      blocks.find((el) => el.textContent?.includes(title))
    if (target) target.scrollIntoView({ block: 'center' })
    else useToastStore.getState().show('正文中没有找到「' + title + '」', 'info')
  })
}
