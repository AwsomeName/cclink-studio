import { stripCclinkMarkdownMetadata } from '@shared/markdown-document'
import type { JournalView } from '@shared/hub-journal'
import { useEditorStore } from '../../stores/editor-store'
import { useToastStore } from '../../components/common/Toast'
import {
  analyzeEditableMarkdown,
  normalizeMarkdownSource,
  scanMarkdownBlocks,
} from '../markdown/markdown-codec'
import { revealReadingLine } from '../markdown/markdown-reading-position'
import { appendJournalEvidence } from './journal-increments'

/** A manual refresh can start long after the initial open, including after one or more saves. */
export function journalReadBase(view: JournalView, manual: boolean) {
  const disk = stripCclinkMarkdownMetadata(view.markdown ?? '')
  const file = view.markdownPath ? useEditorStore.getState().files[view.markdownPath] : undefined
  if (file && (file.dirty || file.saving || file.error || file.externalContent !== undefined))
    return undefined
  // On automatic collect right after open, EditorStore may still be loading or holding a stale
  // unmounted snapshot from an earlier visit; rely on the fresh disk text from main process.
  if (!manual) {
    return { content: disk, version: undefined }
  }
  if (file?.loading) {
    return { content: disk, version: undefined }
  }
  return {
    content: file?.savedContent ?? disk,
    version: file?.versionHash,
  }
}

/** A background read is allowed to enrich only the exact untouched document it started with. */
export async function applyJournalEvidence(
  before: JournalView,
  view: JournalView,
  current: () => boolean,
  snapshot: ReturnType<typeof journalReadBase>,
): Promise<{
  view: JournalView
  message?: string
  pendingSynthesis?: { markdown: string; baseContent?: string }
  synthesisApplied?: boolean
  synthesisRejected?: boolean
}> {
  const path = before.markdownPath
  const rawSynthesized =
    view.synthesizedMarkdown !== undefined
      ? stripCclinkMarkdownMetadata(view.synthesizedMarkdown)
      : undefined
  const synthesized =
    rawSynthesized !== undefined && analyzeEditableMarkdown(rawSynthesized).safeToSave
      ? rawSynthesized
      : undefined
  const diskBase = stripCclinkMarkdownMetadata(view.markdown ?? '')
  const baseContent = snapshot?.content ?? diskBase
  // The document may have been saved while the AI was working, so `diskBase` can be newer.
  const synthesisBase = stripCclinkMarkdownMetadata(view.synthesizedBase ?? view.markdown ?? '')
  const cleanView = (): JournalView => ({
    ...view,
    synthesizedMarkdown: undefined,
    synthesizedBase: undefined,
  })
  if (rawSynthesized !== undefined && !synthesized) {
    return {
      view: cleanView(),
      synthesisRejected: true,
      message: 'AI 返回的 Markdown 存在结构异常，已保留原正文，请在「更新依据」中核对。',
    }
  }
  if (
    !current() ||
    !path ||
    path !== view.markdownPath ||
    !before.day ||
    !view.day ||
    before.day.date !== view.today ||
    view.day.date !== view.today
  )
    return synthesized
      ? {
          view: cleanView(),
          pendingSynthesis: { markdown: synthesized, baseContent: synthesisBase },
        }
      : { view }
  try {
    const base = baseContent
    const updated = synthesized ?? appendJournalEvidence(base, before.day, view.day)
    if (base === updated)
      return {
        view: cleanView(),
        ...(synthesized ? { synthesisApplied: true } : {}),
      }
    // The first read can finish before the shared editor has mounted.
    for (let frame = 0; current() && frame < 60; frame++) {
      const file = useEditorStore.getState().files[path]
      if (file && !file.loading) break
      await new Promise(requestAnimationFrame)
    }
    if (!current())
      return synthesized
        ? {
            view: cleanView(),
            pendingSynthesis: { markdown: synthesized, baseContent: synthesisBase },
          }
        : { view }
    const store = useEditorStore.getState()
    const file = store.files[path]
    if (
      !snapshot ||
      base !== diskBase ||
      (synthesized !== undefined && base !== synthesisBase) ||
      (snapshot.version !== undefined && file?.versionHash !== snapshot.version) ||
      !file?.versionHash ||
      file.loading ||
      file.error ||
      file.dirty ||
      file.saving ||
      file.externalContent !== undefined ||
      file.currentContent !== base ||
      document.activeElement?.closest('.pj-doc .tiptap, .pj-doc textarea')
    ) {
      return {
        view: cleanView(),
        ...(synthesized
          ? { pendingSynthesis: { markdown: synthesized, baseContent: synthesisBase } }
          : { message: '正文正在编辑或已变化，新增提交只保留在「更新依据」中。' }),
      }
    }
    store.updateContent(path, updated)
    if (await saveJournalDocument(path)) {
      if (synthesized)
        useToastStore.getState().show('已基于各仓库近期提交与文档完成 AI 综合整理', 'success')
      return {
        view: {
          ...cleanView(),
          markdown: useEditorStore.getState().files[path]?.savedContent ?? updated,
        },
        ...(synthesized ? { synthesisApplied: true } : {}),
      }
    }
    // Never leave an unseen generated edit in the editor on a failed save.
    const latest = useEditorStore.getState().files[path]
    if (latest?.sessionId === file.sessionId && latest?.currentContent === updated && latest.dirty)
      store.updateContent(path, base)
  } catch {
    // Evidence remains available even if this file cannot be updated.
  }
  return {
    view: cleanView(),
    ...(synthesized
      ? { pendingSynthesis: { markdown: synthesized, baseContent: synthesisBase } }
      : { message: '未能自动补入进展，请在「更新依据」中核对。' }),
  }
}

/** What a manual run did when it left the document alone. Never call a failure "nothing new". */
export function journalReadNotice(
  before: JournalView,
  after: JournalView,
): { text: string; failed: boolean } {
  const synthesis = after.day?.synthesis
  if (
    synthesis &&
    synthesis.at !== before.day?.synthesis?.at &&
    (synthesis.status === 'failed' || synthesis.status === 'skipped')
  )
    return { text: synthesis.detail, failed: true }
  const read = after.day?.sources.filter((s) => after.policy.repos.includes(s.repo)) ?? []
  const failed = read.filter((s) => s.status === '读取失败')
  if (failed.length)
    return {
      text: failed.length + ' 个仓库读取失败，请在「更新依据」中查看原因后重试。',
      failed: true,
    }
  const updated = read.some(
    (s) => s.head !== before.day?.sources.find((x) => x.repo === s.repo)?.head,
  )
  return {
    text: updated ? '已读取新增提交，可在「更新依据」中核对' : '已检查授权仓库，暂无新增提交',
    failed: false,
  }
}

/** Explicitly apply a deferred AI synthesis to the currently open today document. */
export async function applyPendingSynthesisDocument(
  path: string,
  markdown: string,
  baseContent?: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (!analyzeEditableMarkdown(markdown).safeToSave) {
    return { ok: false, reason: 'AI 整理结果存在 Markdown 结构异常，未覆盖正文。' }
  }
  const store = useEditorStore.getState()
  const file = store.files[path]
  if (!file || file.loading || file.saving) {
    return { ok: false, reason: '编辑器尚未就绪，请稍后重试。' }
  }
  if (file.dirty || file.error || file.externalContent !== undefined) {
    return {
      ok: false,
      reason: '当前正文有未保存的编辑或外部冲突，请先保存后再应用或重新点击「AI 整理今日文档」。',
    }
  }
  if (baseContent !== undefined && file.savedContent !== baseContent) {
    return {
      ok: false,
      reason:
        '正文在 AI 整理后已保存新改动，为避免覆盖你的内容，请改点「更多 → AI 整理今日文档」基于最新正文重新整理。',
    }
  }
  if (file.savedContent === markdown) {
    return { ok: true }
  }
  const prev = file.currentContent
  store.updateContent(path, markdown)
  if (await saveJournalDocument(path)) {
    useToastStore.getState().show('已应用 AI 综合整理结果并保存', 'success')
    return { ok: true }
  }
  const latest = useEditorStore.getState().files[path]
  if (latest?.sessionId === file.sessionId && latest.currentContent === markdown && latest.dirty)
    store.updateContent(path, prev)
  return { ok: false, reason: '无法保存 AI 整理结果，请先处理编辑器中的保存提示。' }
}

/** Write the open day before leaving it. The draft and its error stay in EditorStore on failure. */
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
