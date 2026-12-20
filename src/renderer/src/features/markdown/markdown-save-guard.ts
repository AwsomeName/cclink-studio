import type { Editor } from '@tiptap/core'
import {
  analyzeMarkdown,
  analyzeEditableMarkdown,
  type MarkdownAnalysis,
  type MarkdownDiagnostic,
} from './markdown-codec'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from './markdown-editor-document'

import { previewDraftDocument, syncPreviewBeforeSave } from './markdown-preview'

export interface MarkdownSaveInspection extends MarkdownAnalysis {
  markdown: string
  reparsedMarkdown?: string
}

export function inspectMarkdownEditorBeforeSave(
  editor: Editor,
  referenceSource?: string,
): MarkdownSaveInspection {
  syncPreviewBeforeSave(editor)
  const markdown = serializeMarkdownEditorDocument(
    editor,
    referenceSource,
    previewDraftDocument(editor)?.toJSON(),
  )
  return inspectMarkdownBuffer(editor, markdown)
}

/** Recovered documents also need a durable verdict when an edit is followed by an
 * immediate tab switch. Autosave can run after the editor itself is unmounted. */
export function inspectMarkdownBuffer(editor: Editor, markdown: string): MarkdownSaveInspection {
  const analyze = editor.schema.nodes.markdownLiteralBlock
    ? analyzeEditableMarkdown
    : analyzeMarkdown
  const initial = analyze(markdown)
  if (!initial.safeToSave) return { ...initial, markdown }

  if (!editor.markdown) {
    return parserFailure(markdown, 'Markdown 解析器未初始化')
  }

  try {
    const reparsedDocument = parseMarkdownEditorDocument(editor, markdown)
    const reparsedMarkdown = serializeMarkdownEditorDocument(editor, markdown, reparsedDocument)
    const result = analyze(markdown, reparsedMarkdown)
    if (!result.safeToSave) {
      const before = result.blocks
      const after = analyze(reparsedMarkdown).blocks
      const block = before.find((item, index) => {
        const other = after[index]
        return !other || (item.raw !== other.raw && !analyze(item.raw, other.raw).safeToSave)
      })
      if (block)
        for (const diagnostic of result.diagnostics) {
          if (diagnostic.severity === 'error' && !diagnostic.startLine) {
            diagnostic.startLine = block.startLine
            diagnostic.endLine = block.endLine
          }
        }
    }
    return {
      ...result,
      markdown,
      reparsedMarkdown,
    }
  } catch (error) {
    return parserFailure(markdown, error instanceof Error ? error.message : String(error))
  }
}

function parserFailure(markdown: string, reason: string): MarkdownSaveInspection {
  const diagnostic: MarkdownDiagnostic = {
    code: 'parser-runtime-error',
    severity: 'error',
    message: `保存前复查 Markdown 失败：${reason}`,
  }
  return {
    markdown,
    blocks: [],
    diagnostics: [diagnostic],
    safeToEdit: false,
    safeToSave: false,
  }
}
