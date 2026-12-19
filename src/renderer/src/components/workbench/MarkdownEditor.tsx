import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import { macKeyboard } from '@shared/keybindings'
import {
  nextMarkdownSelection,
  syncMarkdownTextSelection,
} from '../../features/markdown/markdown-select-all'
import type { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import {
  MarkdownCodeBlock,
  MarkdownInlineMath,
  MarkdownDisplayMath,
  discardPreviewDraft,
  previewDraftChanged,
  previewDraftDocument,
} from '../../features/markdown/markdown-preview'
import Placeholder from '@tiptap/extension-placeholder'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TextSelection, type EditorState } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import type { EditorView } from '@tiptap/pm/view'
import Link from '@tiptap/extension-link'
import { common, createLowlight } from 'lowlight'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { EditorLoadErrorBody } from './linked-directory-load-error'
import { useTabStore } from '../../stores/tab-store'
import { useSettingsStore } from '../../stores/settings-store'
import { useCommandStore } from '../../stores/command-store'
import { useCommandShortcutLabel } from '../../features/shortcuts/use-command-shortcut-label'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useToastStore } from '../common/Toast'
import { useEscapeDismiss } from '../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../common/floating-surface-registry'
import { EditorToolbar } from './EditorToolbar'
import {
  analyzeEditableMarkdown,
  hashMarkdownSnapshot,
  mapTopLevelSelectionToSource,
  scanMarkdownBlocks,
  type MarkdownDiagnostic,
  type MarkdownSourceRange,
} from '../../features/markdown/markdown-codec'
import {
  MARKDOWN_REVEAL_RANGE_EVENT,
  type MarkdownRevealRange,
} from '../../features/markdown/markdown-navigation'
import {
  MarkdownImage,
  MarkdownInlineImage,
  resolveMarkdownImageSource,
} from '../../features/markdown/MarkdownImage'
import { MarkdownTableControls } from '../../features/markdown/MarkdownTableControls'
import { markdownTableSelectionToTsv } from '../../features/markdown/markdown-table-ops'
import {
  applyMarkdownLink,
  MarkdownKeyboardShortcuts,
  MarkdownMigratedShortcutBoundary,
  markdownTableContext,
  runMarkdownEditorAction,
} from '../../features/markdown/markdown-editor-shortcuts'
import { createMarkdownDiagnosticReport } from '../../features/markdown/markdown-diagnostic-report'
import { MarkdownParagraph } from '../../features/markdown/markdown-paragraph'
import { MarkdownListItem } from '../../features/markdown/markdown-list-item'
import { MarkdownCode } from '../../features/markdown/markdown-code-mark'
import { MarkdownCellBreak } from '../../features/markdown/markdown-table-breaks'
import { MarkdownLiteralBlock } from '../../features/markdown/markdown-literal-block'
import {
  parseMarkdownEditorDocument,
  serializeMarkdownEditorDocument,
} from '../../features/markdown/markdown-editor-document'
import { inspectMarkdownEditorBeforeSave } from '../../features/markdown/markdown-save-guard'
import {
  findMarkdownTextMatches,
  MarkdownSearchHighlights,
  setMarkdownSearchHighlights,
  type MarkdownSearchMatch,
} from '../../features/markdown/markdown-search'
import { registerEditorSaveGuard } from '../../features/editor-save-guard'
import {
  resetMarkdownUndoHistory,
  isMarkdownHydrationPending,
  setMarkdownEditorEditable,
  shouldApplyMarkdownDocumentUpdate,
} from '../../features/markdown/markdown-editor-hydration'
import type { FsMarkdownDocumentInspection } from '@shared/ipc/fs'
import { workspaceRefKey } from '@shared/workspace-ref'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  registerEditorContextSurface,
  SEND_SELECTION_COMMAND_ID,
} from '../../features/context-actions/editor-context-surface'
import {
  markdownMenuClipboardText,
  markdownSelectionText,
  selectionRecordMarkdown,
} from '../../features/markdown/markdown-selection-text'
import { copyTextToClipboard } from '../../utils/clipboard'
import { saveEditorAs } from '../../utils/save-editor-as'
import { copyImageBlobToClipboard } from '../../utils/image-clipboard'
import {
  canCopyMarkdownImageBytes,
  loadMarkdownImageBlob,
  selectedMarkdownImageSource,
} from '../../features/markdown/markdown-image-clipboard'
import {
  clearMarkdownDiagnosticReport,
  publishMarkdownDiagnosticReport,
  recordRendererDiagnosticLog,
} from '../../features/diagnostics/renderer-diagnostic-log'
import {
  openHttpUrlInNewBrowserTab,
  resolveBrowserLinkClick,
} from '../../features/browser/browser-link-navigation'
import { registerMarkdownViewStateFlusher } from '../../features/markdown/markdown-view-state-lifecycle'
import {
  applyMarkdownTableColumnWidths,
  isMarkdownTableWidthOnlyChange,
  readMarkdownTableColumnWidths,
} from '../../features/markdown/markdown-table-widths'
import { getWorkspaceStateKey } from '../../utils/workspace-state'
import {
  EditorPersistenceStatus,
  useEditorPersistenceStatus,
} from '../../features/markdown/EditorPersistenceStatus'
import { openAs } from './ContentPresentationBar'
import { isMarkdownDocumentPath } from '@shared/markdown-document'

import { MarkdownOutline } from '../../features/markdown/markdown-outline'
import {
  trackMarkdownModeSwitch,
  restoreMarkdownLine,
  richReadingLine,
  revealReadingLine,
} from '../../features/markdown/markdown-reading-position'
import { MarkdownClipboard, pasteFromMarkdownMenu } from '../../features/markdown/markdown-paste'
import { MarkdownInput } from '../../features/markdown/markdown-input'
import { MarkdownRecordDates } from '../../features/markdown/markdown-record-dates'

const MarkdownSourcePane = lazy(async () => ({
  default: (await import('../../features/markdown/markdown-source-pane')).MarkdownSourcePane,
}))
const lowlight = createLowlight(common)

interface MarkdownEditorProps {
  filePath?: string
  tabId: string
  /** Slim toolbar for an editor embedded in a page (the My Space today page). */
  compact?: boolean
  /** Page-owned status and actions shown at the right of the compact toolbar. */
  toolbarExtra?: React.ReactNode
  /** Page-owned controls at the left of the compact toolbar. */
  toolbarLead?: React.ReactNode
  /**
   * Shown inside a page (My Space 今天 / 日记 / 计划) rather than a tab of its own, so page
   * shortcuts (Markdown actions, ⌘S, ⌘L) reach it. Defaults to `compact`.
   */
  embedded?: boolean
  /**
   * Optional view-only inline date decoration & click callback enabled exclusively for the Home
   * long-term plan editor (`- YYYY-MM-DD …`). Omitted everywhere else so other editors have zero
   * behavior change.
   */
  onRecordDateClick?: (date: string) => void
  /**
   * Optional level-2 heading title (e.g. `'计划'`) under which a newly created document places
   * an in-editor empty paragraph and initial caret on first hydration. View-only until the user
   * types (keeps `dirty === false` and disk file unchanged); skipped if the user has already
   * interacted with or focused the editor.
   */
  initialFocusHeading?: string
  onInitialFocusApplied?: () => void
}

interface ImageDraft {
  source: string
  alt: string
  title: string
}

export function MarkdownEditor({
  filePath,
  tabId,
  compact,
  toolbarExtra,
  toolbarLead,
  embedded = compact,
  onRecordDateClick,
  initialFocusHeading,
  onInitialFocusApplied,
}: MarkdownEditorProps): React.ReactElement {
  const fileKey = filePath ?? `virtual:${tabId}`
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(null)
  const attachScrollContainer = useCallback((node: HTMLDivElement | null) => {
    scrollContainerRef.current = node
    setScrollContainer(node)
  }, [])
  const scrollSaveTimerRef = useRef<number | null>(null)
  const latestScrollTopRef = useRef(0)
  const restoringScrollRef = useRef(false)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const readingKey = JSON.stringify([tabId, fileKey])
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const fileKeyRef = useRef(fileKey)
  const filePathRef = useRef(filePath)
  const tiptapEditorRef = useRef<Editor | null>(null)
  const saveRef = useRef<() => void | Promise<void>>(() => undefined)
  const onRecordDateClickRef = useRef(onRecordDateClick)
  onRecordDateClickRef.current = onRecordDateClick
  const initialFocusHeadingRef = useRef(initialFocusHeading)
  initialFocusHeadingRef.current = initialFocusHeading
  const onInitialFocusAppliedRef = useRef(onInitialFocusApplied)
  onInitialFocusAppliedRef.current = onInitialFocusApplied
  const userInteractedRef = useRef(false)
  const emptySelectionRef = useRef<EditorState['selection'] | null>(null)
  const consumedInitialFocusKeyRef = useRef<string | null>(null)
  const pendingInitialFocusVersionRef = useRef<string | null>(null)
  const recordDatesEnabled = Boolean(onRecordDateClick)
  fileKeyRef.current = fileKey
  filePathRef.current = filePath

  const fileState = useEditorStore((state) => state.files[fileKey])
  const executeCommand = useCommandStore((state) => state.executeCommand)
  const sendShortcut = useCommandShortcutLabel(SEND_SELECTION_COMMAND_ID)
  const editorFontFamily = useSettingsStore((state) => state.settings.editorFontFamily)
  const editorFontSize = useSettingsStore((state) => state.settings.editorFontSize)
  const editorTabSize = useSettingsStore((state) => state.settings.editorTabSize)
  const editorWordWrap = useSettingsStore((state) => state.settings.editorWordWrap)
  const markdownAutoSave = useSettingsStore((state) => state.settings.markdownAutoSave)
  const persistenceStatus = useEditorPersistenceStatus(
    fileKey,
    Boolean(filePath && isMarkdownDocumentPath(filePath) && markdownAutoSave),
  )
  const showToast = useToastStore((state) => state.show)
  // A clicked image copies as the picture itself (pastes into chat apps, Feishu, Finder previews).
  // Network images keep the native copy: the renderer does not fetch other origins.
  const copySelectedImage = useCallback(
    (state: EditorState): boolean => {
      const source = selectedMarkdownImageSource(state, filePathRef.current ?? undefined)
      if (!source || !canCopyMarkdownImageBytes(source)) return false
      void copyImageBlobToClipboard(loadMarkdownImageBlob(source)).catch((error: unknown) => {
        showToast(
          error instanceof Error ? `复制图片失败：${error.message}` : '复制图片失败',
          'error',
        )
      })
      return true
    },
    [showToast],
  )
  const copySelectedImageRef = useRef(copySelectedImage)
  copySelectedImageRef.current = copySelectedImage
  const activeWorkspaceKey = useWorkspaceStore((state) => workspaceRefKey(state.activeWorkspaceRef))
  const dirty = fileState?.dirty ?? false
  const diagnostics = fileState?.diagnostics ?? []
  const loadError =
    fileState?.error && !fileState.savedContent && !fileState.currentContent
      ? fileState.error
      : null
  const linkGrantVersion = useFsStore((state) => state.linkGrantVersion)
  const [selectionRange, setSelectionRange] = useState<MarkdownSourceRange | null>(null)
  // ProseMirror keeps a selection after the editor loses focus, but nothing shows it any more;
  // the 添加到会话 bar only belongs to a selection the user can see.
  const [editorFocused, setEditorFocused] = useState(false)
  const [resourceInspection, setResourceInspection] = useState<FsMarkdownDocumentInspection | null>(
    null,
  )
  const [parseBlockedReason, setParseBlockedReason] = useState<string | null>(null)
  const embeddedSource = Boolean(compact && filePath && parseBlockedReason)
  const [protectedPreviewAvailable, setProtectedPreviewAvailable] = useState(false)
  const [markdownDiagnosticLog, setMarkdownDiagnosticLog] = useState<string | null>(null)
  const [hydratedVersion, setHydratedVersion] = useState<string | null>(null)
  const [imageDraft, setImageDraft] = useState<ImageDraft | null>(null)
  const [linkDraft, setLinkDraft] = useState<string | null>(null)
  useFloatingSurfaceRegistration(linkDraft !== null || imageDraft !== null)
  useEscapeDismiss(linkDraft !== null, () => setLinkDraft(null))
  useEscapeDismiss(imageDraft !== null, () => setImageDraft(null))
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [activeFindIndex, setActiveFindIndex] = useState(0)
  const loadedVersionRef = useRef<{ fileKey: string; version: string } | undefined>(undefined)
  const reloadGenerationRef = useRef(0)
  const hydratingRef = useRef(false)
  const selectionMappingWarningRef = useRef<string | null>(null)

  useEffect(() => {
    selectionMappingWarningRef.current = null
    userInteractedRef.current = false
  }, [fileKey])

  useEffect(() => {
    if (markdownDiagnosticLog) {
      publishMarkdownDiagnosticReport({
        key: tabId,
        filePath,
        report: markdownDiagnosticLog,
      })
    } else {
      clearMarkdownDiagnosticReport(tabId)
    }
  }, [filePath, markdownDiagnosticLog, tabId])

  const openLinkEditor = useCallback((targetEditor: Editor): boolean => {
    const previous = targetEditor.getAttributes('link').href as string | undefined
    setLinkDraft(previous ?? 'https://')
    return true
  }, [])

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        paragraph: false,
        codeBlock: false,
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        listItem: false,
        link: false,
        underline: false,
        // Replaced by MarkdownCode, which can share text with bold, italic, strike and links.
        code: false,
      }),
      MarkdownCode,
      MarkdownInlineMath,
      MarkdownDisplayMath,
      MarkdownCellBreak,
      Markdown,
      MarkdownParagraph,
      MarkdownListItem,
      MarkdownLiteralBlock,
      MarkdownCodeBlock.configure({
        lowlight,
        defaultLanguage: null,
        enableTabIndentation: true,
        tabSize: editorTabSize,
      }),
      Placeholder.configure({ placeholder: '开始输入，或让 AI 帮你写...' }),
      MarkdownImage.configure({ documentPath: filePath, inline: false, allowBase64: true }),
      MarkdownInlineImage.configure({ documentPath: filePath, inline: true, allowBase64: true }),
      TaskList,
      TaskItem.configure({ nested: true }),
      // Markdown has no column widths: a dragged width is remembered by Studio on this machine
      // for this document and never written to the file (design D1, revised 2026-11-26).
      Table.configure({ resizable: true, cellMinWidth: 48 }),
      TableRow,
      TableCell,
      TableHeader,
      Link.configure({ openOnClick: false, autolink: true }),
      MarkdownClipboard,
      MarkdownInput,
      MarkdownKeyboardShortcuts.configure({ openLinkEditor, tabSize: editorTabSize }),
      MarkdownMigratedShortcutBoundary,
      MarkdownSearchHighlights,
      ...(recordDatesEnabled ? [MarkdownRecordDates] : []),
    ],
    [editorTabSize, filePath, openLinkEditor, recordDatesEnabled],
  )

  const editor = useEditor(
    {
      extensions,
      // Tiptap shares one injected <style> across editors and removes it when an editor
      // unmounts while no other editor is attached yet (tab switches). Without it the
      // editor falls back to white-space: normal, trailing spaces become NBSP and
      // space-triggered shortcuts stop matching. markdown-editor.css owns these rules.
      injectCSS: false,
      editorProps: {
        attributes: { class: 'tiptap' },
        // A copied cell range pastes into Feishu or Excel as a grid; the HTML flavor is the table.
        clipboardTextSerializer: (slice, view) =>
          markdownTableSelectionToTsv(view.state) ?? markdownSelectionText(slice, '\n\n'),
        handlePaste: (_view, event) => {
          const image = Array.from(event.clipboardData?.files ?? []).find((file) =>
            file.type.startsWith('image/'),
          )
          if (!image) return false
          event.preventDefault()
          void saveClipboardImage(image)
          return true
        },
        handleDrop: (_view, event) => {
          const image = Array.from(event.dataTransfer?.files ?? []).find((file) =>
            file.type.startsWith('image/'),
          )
          if (!image) return false
          event.preventDefault()
          void saveClipboardImage(image)
          return true
        },
        handleDOMEvents: {
          copy: (view, event) => {
            if (!copySelectedImageRef.current(view.state)) return false
            event.preventDefault()
            return true
          },
          cut: (view, event) => {
            if (!view.editable || !copySelectedImageRef.current(view.state)) return false
            event.preventDefault()
            view.dispatch(view.state.tr.deleteSelection().scrollIntoView())
            return true
          },
          click: (view, event) => {
            if (
              onRecordDateClickRef.current &&
              event.button === 0 &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey &&
              view.state.selection.empty
            ) {
              const targetElement =
                event.target instanceof Element
                  ? event.target
                  : event.target instanceof Node
                    ? event.target.parentElement
                    : null
              const date = targetElement
                ?.closest('[data-record-date]')
                ?.getAttribute('data-record-date')
              if (date) {
                event.preventDefault()
                onRecordDateClickRef.current(date)
                return true
              }
            }
            const link = resolveBrowserLinkClick(event)
            if (!link) return false
            event.preventDefault()
            void openHttpUrlInNewBrowserTab({ ...link, sourceTabId: tabId })
            return true
          },
          contextmenu: (view, event) => {
            const element = event.target instanceof Element ? event.target : null
            placeSelectionInClickedTableCell(view, event, element)
            const range = currentWysiwygSelection()
            const linkUrl = element?.closest('a')?.getAttribute('href') ?? null
            const imageSrc = element?.closest('img')?.getAttribute('src') ?? null
            event.preventDefault()
            const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
            useContextMenuStore.getState().show({
              target: {
                kind: 'editor',
                workspaceKey: workspaceRefKey(activeWorkspaceRef),
                tabId,
                filePath: filePathRef.current ?? '',
                editorKind: 'markdown',
                range,
                dirty: useEditorStore.getState().files[fileKeyRef.current]?.dirty ?? false,
                linkUrl,
                imageSrc,
                table: tiptapEditorRef.current
                  ? markdownTableContext(tiptapEditorRef.current)
                  : null,
              },
              x: event.clientX,
              y: event.clientY,
              focusReturn: event.target instanceof HTMLElement ? event.target : null,
            })
            return true
          },
        },
      },
      onTransaction: ({ editor: currentEditor, transaction }) => {
        if (transaction.getMeta('preventUpdate')) return
        // A column drag is view state: remember it, but the document text did not change.
        if (!hydratingRef.current && isMarkdownTableWidthOnlyChange(transaction)) {
          useEditorStore
            .getState()
            .updateMarkdownTableColumnWidths(
              fileKeyRef.current,
              readMarkdownTableColumnWidths(currentEditor.state.doc),
            )
          return
        }
        const previewChanged = transaction.getMeta(previewDraftChanged) === true
        if (
          !shouldApplyMarkdownDocumentUpdate(
            hydratingRef.current,
            transaction.docChanged || previewChanged,
          )
        )
          return
        const reference = useEditorStore.getState().files[fileKeyRef.current]?.currentContent
        const markdown = serializeMarkdownEditorDocument(
          currentEditor,
          reference,
          previewDraftDocument(currentEditor)?.toJSON(),
        )
        useEditorStore.getState().updateContent(fileKeyRef.current, markdown)
        const analysis = analyzeEditableMarkdown(markdown)
        useEditorStore.getState().setDiagnostics(fileKeyRef.current, analysis.diagnostics)
      },
      onSelectionUpdate: () => {
        setSelectionRange(currentWysiwygSelection())
      },
      onFocus: () => setEditorFocused(true),
      onBlur: () => setEditorFocused(false),
    },
    [extensions],
  )
  tiptapEditorRef.current = editor

  const findMatches = useMemo(
    () => (editor ? findMarkdownTextMatches(editor.state.doc, findQuery) : []),
    [editor, fileState?.currentContent, findQuery],
  )

  const revealFindMatch = useCallback(
    (match: MarkdownSearchMatch): void => {
      if (!editor) return
      editor.commands.setTextSelection(match)
      editor.commands.scrollIntoView()
    },
    [editor],
  )

  const moveFindSelection = useCallback(
    (direction: 1 | -1): void => {
      if (findMatches.length === 0) return
      const nextIndex = (activeFindIndex + direction + findMatches.length) % findMatches.length
      setActiveFindIndex(nextIndex)
      revealFindMatch(findMatches[nextIndex])
    },
    [activeFindIndex, findMatches, revealFindMatch],
  )

  const closeFind = useCallback((): void => {
    setFindOpen(false)
    window.requestAnimationFrame(() => editor?.commands.focus())
  }, [editor])

  const openFind = useCallback((): void => {
    setFindOpen(true)
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])

  useEffect(() => {
    if (!findOpen || !findQuery || findMatches.length === 0) {
      setActiveFindIndex(0)
      return
    }
    setActiveFindIndex(0)
    revealFindMatch(findMatches[0])
  }, [findMatches, findOpen, findQuery, revealFindMatch])

  useEffect(() => {
    if (!editor) return
    setMarkdownSearchHighlights(editor, findOpen ? findMatches : [], activeFindIndex)
  }, [activeFindIndex, editor, findMatches, findOpen])

  useEffect(() => {
    setFindOpen(false)
    setFindQuery('')
    setActiveFindIndex(0)
  }, [fileKey])

  useEffect(() => {
    if (!editor || embeddedSource) return
    return registerEditorSaveGuard(fileKey, () => {
      const current = useEditorStore.getState().files[fileKey]
      const inspection = inspectMarkdownEditorBeforeSave(editor, current?.currentContent)
      useEditorStore.getState().setDiagnostics(fileKey, inspection.diagnostics)
      if (!inspection.safeToSave) {
        throw new Error(
          inspection.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
            '当前 Markdown 无法安全保存',
        )
      }
    })
  }, [editor, fileKey, embeddedSource])

  // Source tabs persist the user-edited buffer directly. A stale rich-parser diagnostic
  // belongs to the inactive rich view, including after a disk reload.
  useEffect(() => {
    if (embeddedSource && fileState?.diagnostics?.length)
      useEditorStore.getState().setDiagnostics(fileKey, [])
  }, [embeddedSource, fileKey, fileState?.diagnostics])

  const currentWysiwygSelection = useCallback((): MarkdownSourceRange | null => {
    if (!editor) return null
    const { from, to } = editor.state.selection
    if (from === to) return null
    let startIndex = 0
    let endIndex = 0
    let foundStart = false
    editor.state.doc.forEach((node, offset, index) => {
      const nodeStart = offset
      const nodeEnd = offset + node.nodeSize
      if (!foundStart && to > nodeStart && from < nodeEnd) {
        startIndex = index
        foundStart = true
      }
      if (to > nodeStart && from < nodeEnd) endIndex = index
    })
    const reference = useEditorStore.getState().files[fileKeyRef.current]?.currentContent
    const markdown = serializeMarkdownEditorDocument(editor, reference)
    const selectedText = markdownSelectionText(editor.state.selection.content())
    const mapped = mapTopLevelSelectionToSource(
      markdown,
      startIndex,
      endIndex,
      selectedText,
      editor.state.doc.childCount,
    )
    const mappingWarning = mapped.diagnostics.find(
      (diagnostic) => diagnostic.code === 'source-map-mismatch',
    )
    if (mappingWarning) {
      const warningKey = `${fileKeyRef.current}:${mappingWarning.message}`
      if (selectionMappingWarningRef.current !== warningKey) {
        selectionMappingWarningRef.current = warningKey
        recordRendererDiagnosticLog('warn', [
          '[MarkdownEditor] 选区源码映射已降级',
          {
            filePath: filePathRef.current,
            message: mappingWarning.message,
          },
        ])
      }
    }
    if (!mapped.range) return null
    const sourceLineOffset =
      useEditorStore.getState().files[fileKeyRef.current]?.sourceLineOffset ?? 0
    return sourceLineOffset > 0
      ? {
          ...mapped.range,
          startLine: mapped.range.startLine + sourceLineOffset,
          endLine: mapped.range.endLine + sourceLineOffset,
        }
      : mapped.range
  }, [editor])

  useEffect(() => {
    if (!editor || embeddedSource) return
    return registerEditorContextSurface(
      tabId,
      {
        isFocused: () => editor.isFocused && editor.isEditable,
        focus: () => {
          if (!editor.view.hasFocus()) editor.view.focus()
        },
        getSelectionTarget: () => ({
          kind: 'editor',
          workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
          tabId,
          filePath: filePathRef.current ?? '',
          editorKind: 'markdown',
          range: currentWysiwygSelection(),
          dirty: useEditorStore.getState().files[fileKeyRef.current]?.dirty ?? false,
        }),
        getSelectionRect: () => {
          const { from, to, empty } = editor.state.selection
          if (empty) return null
          try {
            const start = editor.view.coordsAtPos(from)
            const end = editor.view.coordsAtPos(to)
            return {
              left: Math.min(start.left, end.left),
              top: Math.min(start.top, end.top),
              bottom: Math.max(start.bottom, end.bottom),
            }
          } catch {
            const rect = wrapperRef.current?.getBoundingClientRect()
            return rect ? { left: rect.left + 28, top: rect.top + 60, bottom: rect.top + 88 } : null
          }
        },
        getSelectionRecordMarkdown: () => selectionRecordMarkdown(editor),
        getSelectionText: () => {
          const { from, to } = editor.state.selection
          return from === to ? '' : markdownSelectionText(editor.state.selection.content())
        },
        copy: async () => {
          if (copySelectedImage(editor.state)) return
          if (editor.state.selection instanceof CellSelection) {
            copyMarkdownTableCells(editor, 'copy')
            return
          }
          const { from, to } = editor.state.selection
          if (from !== to)
            await copyTextToClipboard(markdownMenuClipboardText(editor.state.selection.content()))
        },
        cut: async () => {
          if (copySelectedImage(editor.state)) {
            editor.chain().focus().deleteSelection().run()
            return
          }
          if (editor.state.selection instanceof CellSelection) {
            copyMarkdownTableCells(editor, 'cut')
            return
          }
          const { from, to } = editor.state.selection
          if (from === to) return
          const { doc, selection } = editor.state
          await copyTextToClipboard(markdownMenuClipboardText(selection.content()))
          if (
            !editor.isDestroyed &&
            editor.state.doc === doc &&
            selection.eq(editor.state.selection)
          )
            editor.chain().focus().deleteSelection().run()
        },
        paste: () => pasteFromMarkdownMenu(editor),
        selectAll: () => {
          if (!macKeyboard() || !editor.isEditable) {
            editor.chain().focus().selectAll().run()
            return
          }
          if (editor.view.composing) return
          syncMarkdownTextSelection(editor.view)
          const { state, view } = editor
          const next = nextMarkdownSelection(state, emptySelectionRef.current === state.selection)
          emptySelectionRef.current = next ? null : state.selection
          if (!next) {
            showToast('当前段落为空，再按 ⌘A 扩大选区', 'info')
          } else if (!next.eq(state.selection)) {
            view.dispatch(state.tr.setSelection(next).setMeta('addToHistory', false))
          }
          if (!view.hasFocus()) view.focus()
        },
        openFind,
        moveFind: findOpen && findMatches.length ? moveFindSelection : undefined,
        closeFind,
        save: () => saveRef.current(),
        runMarkdownAction: (action) => runMarkdownEditorAction(editor, action, openLinkEditor),
      },
      { embedded },
    )
  }, [
    closeFind,
    copySelectedImage,
    findOpen,
    findMatches.length,
    moveFindSelection,
    currentWysiwygSelection,
    showToast,
    editor,
    embeddedSource,
    embedded,
    openFind,
    openLinkEditor,
    tabId,
  ])

  const saveClipboardImage = useCallback(
    async (image: File) => {
      const currentPath = filePathRef.current
      if (!currentPath || !editor) {
        showToast('请先保存 Markdown 文件，再粘贴或拖入本地图片', 'info')
        return
      }
      try {
        const content = arrayBufferToBase64(await image.arrayBuffer())
        const asset = await window.cclinkStudio.fs.saveDocumentAsset({
          documentPath: currentPath,
          fileName: image.name || `pasted-${Date.now()}.png`,
          mimeType: image.type || 'image/png',
          content,
          encoding: 'base64',
        })
        insertImageNode(editor, asset.path, asset.relativePath)
      } catch (error) {
        showToast(error instanceof Error ? error.message : '图片导入失败', 'error')
      }
    },
    [editor, showToast],
  )

  const refreshResourceInspection = useCallback(async () => {
    if (!filePath) {
      setResourceInspection(null)
      return
    }
    try {
      setResourceInspection(await window.cclinkStudio.fs.inspectMarkdownDocument(filePath))
    } catch (error) {
      console.warn('[MarkdownEditor] 资源完整性检查失败:', error)
      setResourceInspection(null)
    }
  }, [filePath])

  useEffect(() => {
    if (filePath) void useEditorStore.getState().openFile(filePath)
    else {
      const seed = useTabStore.getState().tabs.find((tab) => tab.id === tabId)?.initialContent ?? ''
      useEditorStore.getState().initVirtualFile(fileKey, seed)
    }
  }, [fileKey, filePath, tabId])

  useEffect(() => {
    if (!fileState?.loading && fileState?.versionHash) void refreshResourceInspection()
  }, [fileState?.loading, fileState?.versionHash, refreshResourceInspection])

  useEffect(() => {
    if (!editor || !fileState || fileState.loading) return
    const version = `${fileKey}:${fileState.versionHash ?? hashMarkdownSnapshot(fileState.savedContent)}`
    if (loadedVersionRef.current?.version === version && hydratedVersion === version) return
    if (
      loadedVersionRef.current?.fileKey === fileKey &&
      serializeMarkdownEditorDocument(
        editor,
        fileState.currentContent,
        previewDraftDocument(editor)?.toJSON(),
      ) === fileState.currentContent
    ) {
      loadedVersionRef.current = { fileKey, version }
      setParseBlockedReason(null)
      setProtectedPreviewAvailable(false)
      setMarkdownDiagnosticLog(null)
      setHydratedVersion(version)
      setMarkdownEditorEditable(editor, true)
      return
    }
    discardPreviewDraft(editor)
    loadedVersionRef.current = { fileKey, version }
    setHydratedVersion(null)
    setParseBlockedReason(null)
    setProtectedPreviewAvailable(false)
    setMarkdownEditorEditable(editor, false)
    const analysis = analyzeEditableMarkdown(fileState.currentContent)
    const initialDiagnostics = analysis.diagnostics
    useEditorStore.getState().setDiagnostics(fileKey, initialDiagnostics)
    if (!analysis.safeToEdit) {
      const reason =
        initialDiagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
        '当前文件包含暂不支持的 Markdown 语法'
      setParseBlockedReason(reason)
      setProtectedPreviewAvailable(false)
      const report = createMarkdownDiagnosticReport({
        filePath,
        stage: 'preflight',
        trigger: reloadGenerationRef.current > 0 ? 'reload' : 'open',
        source: fileState.currentContent,
        diagnostics: initialDiagnostics,
        versionHash: fileState.versionHash,
        modifiedAt: fileState.modifiedAt,
        dirty: fileState.dirty,
        reloadGeneration: reloadGenerationRef.current,
      })
      setMarkdownDiagnosticLog(report)
      setHydratedVersion(version)
      console.error('[MarkdownEditor] Markdown 预检查失败\n' + report)
      return
    }

    // savedContent 是旧的磁盘基线，草稿中的结构变化本来就可能与它不同。
    // 安全性应由下方的 currentContent -> serialized 回转检查判断。
    hydratingRef.current = true
    let serialized = ''
    try {
      // Opening a file is the starting point for undo, including a cut immediately after load.
      editor
        .chain()
        .setMeta('addToHistory', false)
        .setContent(parseMarkdownEditorDocument(editor, fileState.currentContent), {
          emitUpdate: false,
        })
        .run()
      // A freshly hydrated disk document owns a new undo/redo history. The
      // equal-content save acknowledgement above keeps the live plugin state.
      resetMarkdownUndoHistory(editor)
      const rememberedWidths =
        useEditorStore.getState().markdownViewStates[fileKey]?.tableColumnWidths ?? []
      const widthTransaction = editor.state.tr
      if (applyMarkdownTableColumnWidths(widthTransaction, rememberedWidths)) {
        editor.view.dispatch(widthTransaction.setMeta('addToHistory', false))
      }
      serialized = serializeMarkdownEditorDocument(editor, fileState.currentContent)
    } catch (error) {
      const parserDiagnostics: MarkdownDiagnostic[] = [
        {
          code: 'parser-runtime-error',
          severity: 'error',
          message: `Markdown 解析器运行失败：${error instanceof Error ? error.message : String(error)}`,
        },
      ]
      const reason = parserDiagnostics[0].message
      useEditorStore.getState().setDiagnostics(fileKey, parserDiagnostics)
      setParseBlockedReason(reason)
      setProtectedPreviewAvailable(false)
      const report = createMarkdownDiagnosticReport({
        filePath,
        stage: 'hydrate',
        trigger: reloadGenerationRef.current > 0 ? 'reload' : 'open',
        source: fileState.currentContent,
        diagnostics: parserDiagnostics,
        versionHash: fileState.versionHash,
        modifiedAt: fileState.modifiedAt,
        dirty: fileState.dirty,
        reloadGeneration: reloadGenerationRef.current,
        editorJson: editor.getJSON(),
        error,
      })
      setMarkdownDiagnosticLog(report)
      setHydratedVersion(version)
      console.error('[MarkdownEditor] Markdown 解析器运行失败\n' + report)
      return
    } finally {
      hydratingRef.current = false
    }
    const roundTrip = analyzeEditableMarkdown(fileState.currentContent, serialized)
    useEditorStore.getState().setDiagnostics(fileKey, roundTrip.diagnostics)
    if (!roundTrip.safeToSave) {
      const reason =
        roundTrip.diagnostics.find((diagnostic) => diagnostic.severity === 'error')?.message ??
        'Markdown 解析结果不安全'
      setParseBlockedReason(reason)
      setProtectedPreviewAvailable(true)
      const report = createMarkdownDiagnosticReport({
        filePath,
        stage: 'roundtrip',
        trigger: reloadGenerationRef.current > 0 ? 'reload' : 'open',
        source: fileState.currentContent,
        serialized,
        diagnostics: roundTrip.diagnostics,
        versionHash: fileState.versionHash,
        modifiedAt: fileState.modifiedAt,
        dirty: fileState.dirty,
        reloadGeneration: reloadGenerationRef.current,
        editorJson: editor.getJSON(),
      })
      setMarkdownDiagnosticLog(report)
      setHydratedVersion(version)
      console.error('[MarkdownEditor] Markdown 往返检查失败\n' + report)
    } else {
      const targetHeading = initialFocusHeadingRef.current
      if (
        targetHeading &&
        consumedInitialFocusKeyRef.current !== fileKey &&
        !userInteractedRef.current &&
        !editor.view.hasFocus()
      ) {
        consumedInitialFocusKeyRef.current = fileKey
        if (placeCaretUnderSectionHeading(editor, targetHeading)) {
          pendingInitialFocusVersionRef.current = version
        }
      }
      setParseBlockedReason(null)
      setProtectedPreviewAvailable(false)
      setMarkdownDiagnosticLog(null)
      setHydratedVersion(version)
      setMarkdownEditorEditable(editor, true)
    }
  }, [
    editor,
    fileKey,
    fileState?.loading,
    fileState?.savedContent,
    fileState?.dirty,
    fileState?.modifiedAt,
    fileState?.versionHash,
    filePath,
    hydratedVersion,
  ])

  useEffect(() => {
    if (!editor) return
    setMarkdownEditorEditable(editor, !parseBlockedReason)
  }, [editor, parseBlockedReason])
  // Content the rich editor cannot round-trip opens in source mode instead of
  // being refused, so the user can still edit the original Markdown (my-space design §8).
  const switchedToSourceRef = useRef(false)
  useEffect(() => {
    if (!parseBlockedReason || switchedToSourceRef.current) return
    // Scoped to diary projects; other Studio documents keep their protected preview.
    if (useWorkspaceStore.getState().settingsSnapshot?.settings.type !== 'diary') return
    const tab = useTabStore.getState().tabs.find((item) => item.id === tabId)
    if (!tab) return
    switchedToSourceRef.current = true
    openAs(tab, 'source')
  }, [parseBlockedReason, tabId])

  useEffect(() => {
    if (!filePath) return
    const directory = filePath.slice(0, filePath.lastIndexOf('/')) || '/'
    let stop: (() => void) | undefined
    let disposed = false
    void window.cclinkStudio.fs
      .watchDir(directory, (event) => {
        if (event.filePath !== filePath) return
        void useEditorStore
          .getState()
          .checkExternalChange(filePath)
          .then((result) => {
            if (!disposed && result === 'reloaded') {
              loadedVersionRef.current = undefined
              setHydratedVersion(null)
            }
          })
      })
      .then((unsubscribe) => {
        if (disposed) unsubscribe()
        else stop = unsubscribe
      })
      .catch((error: unknown) => {
        // 目录不可访问（如链接目录授权失效）时不监听外部变更；授权后 linkGrantVersion 变化会重建
        console.warn('[MarkdownEditor] 外部变更监听启动失败:', directory, error)
      })
    return () => {
      disposed = true
      stop?.()
    }
  }, [filePath, linkGrantVersion])

  useEffect(() => {
    const reveal = (event: Event): void => {
      const detail = (event as CustomEvent<MarkdownRevealRange>).detail
      const matchesFile = Boolean(filePath && detail.filePath === filePath)
      const matchesVirtualTab = Boolean(!filePath && detail.tabId === tabId)
      if (!editor || (!matchesFile && !matchesVirtualTab)) return
      const markdown = useEditorStore.getState().files[fileKey]?.currentContent ?? ''
      const sourceLineOffset = useEditorStore.getState().files[fileKey]?.sourceLineOffset ?? 0
      const requestedStartLine = Math.max(1, detail.startLine - sourceLineOffset)
      const requestedEndLine = Math.max(requestedStartLine, detail.endLine - sourceLineOffset)
      const blocks = scanMarkdownBlocks(markdown)
      const startIndex = Math.max(
        0,
        blocks.findIndex((block) => block.endLine >= requestedStartLine),
      )
      const endMatch = blocks.findIndex((block) => block.endLine >= requestedEndLine)
      const endIndex = endMatch >= 0 ? endMatch : Math.max(0, blocks.length - 1)
      let from = 1
      let to = editor.state.doc.content.size
      editor.state.doc.forEach((node, offset, index) => {
        if (index === startIndex) from = offset + 1
        if (index === endIndex) to = Math.min(editor.state.doc.content.size, offset + node.nodeSize)
      })
      editor.commands.setTextSelection({ from, to })
      editor.commands.scrollIntoView()
      editor.commands.focus()
    }
    window.addEventListener(MARKDOWN_REVEAL_RANGE_EVENT, reveal)
    return () => window.removeEventListener(MARKDOWN_REVEAL_RANGE_EVENT, reveal)
  }, [editor, fileKey, filePath, tabId])

  useEffect(() => {
    if (!editor) return
    const offRead = window.cclinkStudio.editor.onReadRequest((request) => {
      const content =
        useEditorStore.getState().files[fileKeyRef.current]?.currentContent ??
        serializeMarkdownEditorDocument(editor, undefined)
      window.cclinkStudio.editor.readResponse(request.id, content)
    })
    return () => {
      offRead()
    }
  }, [editor])

  const handleSaveAs = useCallback(() => saveEditorAs({ tabId, filePath }), [filePath, tabId])
  const ownsTab = useTabStore((state) =>
    state.tabs.some((tab) => tab.id === tabId && tab.type === 'editor'),
  )

  const handleSave = useCallback(async () => {
    try {
      if (!filePath) {
        await handleSaveAs()
        return
      }
      const result = await useEditorStore.getState().saveFile(filePath)
      if (result === 'conflict') {
        showToast('文件已被外部修改，请选择重新载入、另存为或覆盖', 'error')
      } else if (result === 'moved') {
        showToast('文件在保存期间已移动，请在新位置重新保存', 'error')
      } else {
        showToast('已保存', 'success')
        await refreshResourceInspection()
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', 'error')
    }
  }, [filePath, handleSaveAs, refreshResourceInspection, showToast])
  saveRef.current = handleSave

  useEffect(() => {
    useTabStore.getState().updateTabDirty(tabId, dirty)
  }, [dirty, tabId])

  const handleInsertLink = useCallback(() => {
    if (!editor) return
    openLinkEditor(editor)
  }, [editor, openLinkEditor])

  const handleApplyLink = useCallback(() => {
    if (!editor || linkDraft === null) return
    applyMarkdownLink(editor, linkDraft)
    setLinkDraft(null)
  }, [editor, linkDraft])

  const handleRemoveLink = useCallback(() => {
    if (!editor) return
    applyMarkdownLink(editor, '')
    setLinkDraft(null)
  }, [editor])

  const handleInsertImage = useCallback(async () => {
    if (!editor || !filePath) {
      showToast('请先保存 Markdown 文件，再插入本地图片', 'info')
      return
    }
    const result = await window.cclinkStudio.dialog.showOpenDialog({
      title: '插入图片',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] }],
    })
    const sourcePath = result.filePaths[0]
    if (result.canceled || !sourcePath) return
    try {
      const asset = await window.cclinkStudio.fs.importDocumentAsset(filePath, sourcePath)
      insertImageNode(editor, asset.path, asset.relativePath)
    } catch (error) {
      showToast(error instanceof Error ? error.message : '图片导入失败', 'error')
    }
  }, [editor, filePath, showToast])

  const handleInsertTable = useCallback(() => {
    editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
  }, [editor])

  const handleEditImage = useCallback(() => {
    if (!editor || !editor.isActive('image')) return
    const attributes = editor.getAttributes('image')
    setImageDraft({
      source: String(attributes.markdownSrc ?? attributes.src ?? ''),
      alt: String(attributes.alt ?? ''),
      title: String(attributes.title ?? ''),
    })
  }, [editor])

  const handleApplyImage = useCallback(() => {
    if (!editor || !imageDraft) return
    const source = imageDraft.source.trim()
    if (!source) {
      showToast('图片地址不能为空', 'error')
      return
    }
    editor
      .chain()
      .focus()
      .updateAttributes('image', {
        src: resolveMarkdownImageSource(source, filePath),
        markdownSrc: source,
        alt: imageDraft.alt.trim() || null,
        title: imageDraft.title.trim() || null,
      })
      .run()
    setImageDraft(null)
  }, [editor, filePath, imageDraft, showToast])

  /** Row/column grips open the same editor context menu a right-click in the table opens. */
  const showTableMenu = useCallback(
    (x: number, y: number, anchor: HTMLElement) => {
      if (!editor) return
      useContextMenuStore.getState().show({
        target: {
          kind: 'editor',
          workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
          tabId,
          filePath: filePathRef.current ?? '',
          editorKind: 'markdown',
          range: currentWysiwygSelection(),
          dirty: useEditorStore.getState().files[fileKeyRef.current]?.dirty ?? false,
          linkUrl: null,
          imageSrc: null,
          table: markdownTableContext(editor),
        },
        x,
        y,
        focusReturn: anchor,
      })
    },
    [currentWysiwygSelection, editor, tabId],
  )

  const sendSelectionToConversation = useCallback(
    (range: MarkdownSourceRange) => {
      const workspaceKey = workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef)
      void executeCommand(SEND_SELECTION_COMMAND_ID, {
        source: 'toolbar',
        target: {
          kind: 'markdown-selection',
          workspaceKey,
          tabId,
          filePath: filePath ?? '',
          range,
          dirty,
        },
      }).then((result) => {
        if (!result.ok) showToast(result.message ?? '无法发送选区', 'error')
      })
    },
    [dirty, executeCommand, filePath, showToast, tabId],
  )

  const handleReload = useCallback(async () => {
    if (!filePath) return
    try {
      await useEditorStore.getState().reloadFile(filePath)
      reloadGenerationRef.current += 1
      loadedVersionRef.current = undefined
      setHydratedVersion(null)
      showToast('已重新读取磁盘版本，正在重新检查', 'info')
    } catch (error) {
      const current = useEditorStore.getState().files[filePath]
      const report = createMarkdownDiagnosticReport({
        filePath,
        stage: 'reload',
        trigger: 'reload',
        source: current?.currentContent ?? '',
        diagnostics: current?.diagnostics ?? [],
        versionHash: current?.versionHash,
        modifiedAt: current?.modifiedAt,
        dirty: current?.dirty ?? false,
        reloadGeneration: reloadGenerationRef.current,
        error,
      })
      setMarkdownDiagnosticLog(report)
      console.error('[MarkdownEditor] Markdown 重新读取失败\n' + report)
      showToast(error instanceof Error ? error.message : '重新读取失败', 'error')
    }
  }, [filePath, showToast])

  const handleCopyDiagnosticLog = useCallback(async () => {
    const current = useEditorStore.getState().files[fileKey]
    const currentDiagnostics = current?.diagnostics ?? []
    if (!markdownDiagnosticLog && currentDiagnostics.length === 0) return
    let serialized: string | undefined
    try {
      serialized = editor
        ? serializeMarkdownEditorDocument(editor, current?.currentContent)
        : undefined
    } catch {
      serialized = undefined
    }
    const report =
      markdownDiagnosticLog ??
      createMarkdownDiagnosticReport({
        filePath,
        stage: serialized === undefined ? 'preflight' : 'roundtrip',
        trigger: reloadGenerationRef.current > 0 ? 'reload' : 'open',
        source: current?.currentContent ?? '',
        serialized,
        diagnostics: currentDiagnostics,
        versionHash: current?.versionHash,
        modifiedAt: current?.modifiedAt,
        dirty: current?.dirty ?? false,
        reloadGeneration: reloadGenerationRef.current,
        editorJson: editor?.getJSON(),
      })
    try {
      await copyTextToClipboard(report)
      showToast('Markdown 诊断日志已复制', 'success')
    } catch {
      showToast('诊断日志复制失败', 'error')
    }
  }, [editor, fileKey, filePath, markdownDiagnosticLog, showToast])

  const handleOverwrite = useCallback(async () => {
    if (!filePath) return
    const result = await useEditorStore.getState().saveFile(filePath, { force: true })
    if (result === 'moved') {
      showToast('文件在保存期间已移动，请在新位置重新保存', 'error')
      return
    }
    showToast('已覆盖磁盘版本', 'success')
  }, [filePath, showToast])

  const expectedVersion = fileState
    ? `${fileKey}:${fileState.versionHash ?? hashMarkdownSnapshot(fileState.savedContent)}`
    : ''
  const hydrationPending =
    !fileState ||
    fileState.loading ||
    isMarkdownHydrationPending({
      hasEditor: Boolean(editor),
      hydratedVersion,
      expectedVersion,
      loadedFileKey: loadedVersionRef.current?.fileKey,
      fileKey,
    })

  const persistScrollPosition = useCallback((key: string, scrollTop: number): void => {
    useEditorStore.getState().updateMarkdownViewState(key, scrollTop)
  }, [])

  const cancelScrollRestoration = useCallback((): void => {
    if (restoringScrollRef.current && scrollContainerRef.current) {
      latestScrollTopRef.current = scrollContainerRef.current.scrollTop
    }
    restoringScrollRef.current = false
  }, [])

  const handleEditorScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>): void => {
      if (restoringScrollRef.current) return
      latestScrollTopRef.current = event.currentTarget.scrollTop
      if (scrollSaveTimerRef.current !== null) {
        window.clearTimeout(scrollSaveTimerRef.current)
      }
      scrollSaveTimerRef.current = window.setTimeout(() => {
        scrollSaveTimerRef.current = null
        persistScrollPosition(fileKeyRef.current, latestScrollTopRef.current)
      }, 750)
    },
    [persistScrollPosition],
  )

  const flushScrollPosition = useCallback((): void => {
    if (scrollSaveTimerRef.current !== null) {
      window.clearTimeout(scrollSaveTimerRef.current)
      scrollSaveTimerRef.current = null
    }
    if (!restoringScrollRef.current && scrollContainerRef.current) {
      latestScrollTopRef.current = scrollContainerRef.current.scrollTop
    }
    persistScrollPosition(fileKeyRef.current, latestScrollTopRef.current)
  }, [persistScrollPosition])

  useEffect(() => registerMarkdownViewStateFlusher(flushScrollPosition), [flushScrollPosition])

  useEffect(() => {
    const savedScrollTop = useEditorStore.getState().markdownViewStates[fileKey]?.scrollTop ?? 0
    latestScrollTopRef.current = savedScrollTop
    const ownerWorkspaceKey = activeWorkspaceKey
    return () => {
      if (scrollSaveTimerRef.current !== null) {
        window.clearTimeout(scrollSaveTimerRef.current)
        scrollSaveTimerRef.current = null
      }
      // 项目切换在 React 卸载旧编辑器前已 hydrate 新项目 Store。
      // 切换边界会主动 flush，此时不能再把旧项目位置写入新项目。
      if (getWorkspaceStateKey() === ownerWorkspaceKey) {
        persistScrollPosition(fileKey, latestScrollTopRef.current)
      }
    }
  }, [activeWorkspaceKey, fileKey, persistScrollPosition])

  useEffect(() => {
    if (!editor || hydrationPending) return
    const container = scrollContainerRef.current
    if (!container) return
    const cancel = restoreMarkdownLine(readingKey, 'rich', (line) => {
      revealReadingLine(
        container,
        editor.view.dom,
        useEditorStore.getState().files[fileKey]?.currentContent ?? '',
        line,
      )
      latestScrollTopRef.current = container.scrollTop
    })
    if (cancel) return cancel
    const savedScrollTop = latestScrollTopRef.current
    if (savedScrollTop <= 0) {
      container.scrollTop = 0
      latestScrollTopRef.current = 0
      restoringScrollRef.current = false
      return
    }

    restoringScrollRef.current = true
    latestScrollTopRef.current = savedScrollTop
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        container.scrollTop = savedScrollTop
      })
    })
    const content = editor.view.dom
    const observer = new ResizeObserver(() => {
      if (!restoringScrollRef.current) return
      container.scrollTop = savedScrollTop
      if (Math.abs(container.scrollTop - savedScrollTop) < 1) {
        restoringScrollRef.current = false
        observer.disconnect()
      }
    })
    observer.observe(content)
    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      restoringScrollRef.current = false
    }
  }, [editor, fileKey, hydrationPending, readingKey])

  useLayoutEffect(() => {
    if (!editor || !scrollContainer) return
    const content = editor.view.dom
    return trackMarkdownModeSwitch(tabId, fileKey, 'rich', () => {
      const source = useEditorStore.getState().files[fileKey]?.currentContent ?? ''
      return richReadingLine(scrollContainer, content, source)
    })
  }, [editor, fileKey, tabId, scrollContainer])

  useLayoutEffect(() => {
    if (!editor || hydrationPending || !hydratedVersion) return
    // Untitled drafts have no heading or file-load request to place their caret.
    if (
      !filePath &&
      !embedded &&
      !parseBlockedReason &&
      consumedInitialFocusKeyRef.current !== fileKey &&
      useTabStore.getState().activeTabId === tabId
    ) {
      // EditorContent attaches the contenteditable node after layout. Do not
      // steal the focus back if the user has already left the draft.
      const frame = requestAnimationFrame(() => {
        if (
          editor.isDestroyed ||
          !editor.view.dom.isConnected ||
          useTabStore.getState().activeTabId !== tabId ||
          userInteractedRef.current
        )
          return
        consumedInitialFocusKeyRef.current = fileKey
        if (!editor.view.hasFocus()) editor.view.focus()
      })
      return () => cancelAnimationFrame(frame)
    }
    if (pendingInitialFocusVersionRef.current !== hydratedVersion) return
    pendingInitialFocusVersionRef.current = null
    if (!userInteractedRef.current && !editor.view.hasFocus()) {
      editor.view.focus()
    }
    onInitialFocusAppliedRef.current?.()
  }, [
    editor,
    hydrationPending,
    hydratedVersion,
    fileKey,
    filePath,
    tabId,
    embedded,
    parseBlockedReason,
  ])

  if (fileState?.loading || !fileState) {
    return (
      <div className="markdown-editor-wrapper">
        <div className="editor-loading">加载中...</div>
      </div>
    )
  }

  return (
    <div
      className="markdown-editor-wrapper"
      ref={wrapperRef}
      onPointerDownCapture={() => {
        emptySelectionRef.current = null
        userInteractedRef.current = true
      }}
      onMouseDownCapture={() => {
        userInteractedRef.current = true
      }}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') emptySelectionRef.current = null
        userInteractedRef.current = true
      }}
    >
      {embeddedSource ? (
        <div className="editor-toolbar compact">
          {toolbarLead}
          <span className="toolbar-file-name muted">源码模式</span>
          {toolbarExtra}
          <button
            type="button"
            title="保存"
            aria-label="保存"
            onClick={() => void handleSave()}
            disabled={fileState.saving}
          >
            {fileState.dirty ? '保存·' : '保存'}
          </button>
        </div>
      ) : (
        <EditorToolbar
          tabId={tabId}
          compact={compact}
          extra={
            <>
              {editor &&
                !hydrationPending &&
                (!parseBlockedReason || protectedPreviewAvailable) && (
                  <button
                    type="button"
                    title="大纲"
                    aria-label="大纲"
                    aria-expanded={outlineOpen}
                    onClick={() => setOutlineOpen(!outlineOpen)}
                  >
                    大纲
                  </button>
                )}
              {toolbarExtra}
            </>
          }
          lead={toolbarLead}
          editor={parseBlockedReason || hydrationPending ? null : editor}
          filePath={filePath}
          dirty={dirty}
          saving={fileState.saving}
          persistenceStatus={persistenceStatus}
          diagnosticsCount={diagnostics.length}
          find={
            compact
              ? undefined
              : {
                  open: findOpen,
                  query: findQuery,
                  matchCount: findMatches.length,
                  activeIndex: activeFindIndex,
                  inputRef: findInputRef,
                  onOpen: openFind,
                  onClose: closeFind,
                  onQueryChange: setFindQuery,
                  onMove: moveFindSelection,
                }
          }
          onCopyDiagnostics={() => void handleCopyDiagnosticLog()}
          onSave={() => void handleSave()}
          onSaveAs={ownsTab && filePath ? () => void handleSaveAs() : undefined}
          onInsertLink={handleInsertLink}
          onInsertImage={() => void handleInsertImage()}
          onInsertTable={handleInsertTable}
          onEditImage={handleEditImage}
        />
      )}
      {embeddedSource && (
        <EditorPersistenceStatus fileKey={fileKey} onSave={() => void handleSave()} />
      )}
      {compact && findOpen && !embeddedSource && (
        <div className="markdown-find-bar" role="search" aria-label="在 Markdown 中查找">
          <input
            ref={findInputRef}
            type="text"
            value={findQuery}
            aria-label="查找 Markdown 文本"
            placeholder="查找"
            spellCheck={false}
            onChange={(event) => setFindQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                moveFindSelection(event.shiftKey ? -1 : 1)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                closeFind()
              }
            }}
          />
          <span
            className={`markdown-find-count ${findQuery && findMatches.length === 0 ? 'empty' : ''}`}
            role="status"
            aria-live="polite"
          >
            {findQuery && findMatches.length === 0
              ? '无结果'
              : `${findMatches.length === 0 ? 0 : activeFindIndex + 1}/${findMatches.length}`}
          </span>
          <button
            type="button"
            aria-label="上一个匹配项"
            title="上一个匹配项（Shift+Enter）"
            disabled={findMatches.length === 0}
            onClick={() => moveFindSelection(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label="下一个匹配项"
            title="下一个匹配项（Enter）"
            disabled={findMatches.length === 0}
            onClick={() => moveFindSelection(1)}
          >
            ↓
          </button>
          <button type="button" aria-label="关闭查找" title="关闭（Esc）" onClick={closeFind}>
            ×
          </button>
        </div>
      )}

      {fileState.externalContent !== undefined && (
        <div className="markdown-conflict-banner">
          <div>
            <strong>磁盘文件已在外部修改</strong>
            <span>当前草稿尚未覆盖磁盘版本。</span>
          </div>
          <details>
            <summary>查看源码差异</summary>
            <div className="markdown-conflict-diff">
              <pre>{fileState.currentContent}</pre>
              <pre>{fileState.externalContent}</pre>
            </div>
          </details>
          <button type="button" onClick={() => void handleReload()}>
            重新载入
          </button>
          <button type="button" onClick={() => void handleSaveAs()}>
            另存为
          </button>
          <button type="button" onClick={() => void handleOverwrite()}>
            覆盖
          </button>
        </div>
      )}

      {outlineOpen && editor && scrollContainer && (
        <MarkdownOutline editor={editor} doc={editor.state.doc} container={scrollContainer} />
      )}
      <div className="markdown-editor-body">
        {loadError ? (
          <EditorLoadErrorBody
            title="无法打开文档"
            error={loadError}
            retryLabel="重试"
            onRetry={filePath ? () => void useEditorStore.getState().openFile(filePath) : undefined}
          />
        ) : embeddedSource && filePath ? (
          <Suspense fallback={<div className="editor-loading">正在打开源码…</div>}>
            <MarkdownSourcePane
              filePath={filePath}
              tabId={tabId}
              embedded
              onSave={handleSave}
              onRecordDateClick={onRecordDateClick}
            />
          </Suspense>
        ) : hydrationPending ? (
          <div className="editor-loading">正在渲染 Markdown...</div>
        ) : parseBlockedReason && !protectedPreviewAvailable ? (
          <div className="markdown-parse-blocked">
            <strong>文档未被改写</strong>
            <span>{parseBlockedReason}</span>
            {filePath && (
              <button type="button" onClick={() => void handleReload()}>
                重新载入磁盘版本
              </button>
            )}
            {markdownDiagnosticLog && (
              <button type="button" onClick={() => void handleCopyDiagnosticLog()}>
                复制诊断日志
              </button>
            )}
          </div>
        ) : (
          <div
            ref={attachScrollContainer}
            className={`tiptap-editor${editorWordWrap ? '' : ' no-wrap'}${parseBlockedReason ? ' protected' : ''}`}
            onScroll={handleEditorScroll}
            onWheelCapture={cancelScrollRestoration}
            onTouchStartCapture={cancelScrollRestoration}
            onPointerDownCapture={cancelScrollRestoration}
            onKeyDownCapture={cancelScrollRestoration}
            style={
              {
                '--markdown-font-family': editorFontFamily,
                '--markdown-font-size': `${editorFontSize}px`,
              } as React.CSSProperties
            }
          >
            {editor && <EditorContent editor={editor} />}
            {editor && scrollContainer && !parseBlockedReason && (
              <MarkdownTableControls
                editor={editor}
                container={scrollContainer}
                onOpenMenu={showTableMenu}
              />
            )}
          </div>
        )}
      </div>

      {resourceInspection && resourceInspection.warnings.length > 0 && (
        <details className="markdown-diagnostics markdown-resource-diagnostics">
          <summary>资源完整性提示 ({resourceInspection.warnings.length})</summary>
          {resourceInspection.warnings.map((warning) => (
            <div key={warning} className="warning">
              {warning}
            </div>
          ))}
          {resourceInspection.missingAssets.map((asset) => (
            <div key={`missing-${asset}`} className="error">
              缺失: {asset}
            </div>
          ))}
          <button type="button" onClick={() => void refreshResourceInspection()}>
            重新检查
          </button>
        </details>
      )}

      {linkDraft !== null && (
        <div className="markdown-inspector-backdrop" onPointerDown={() => setLinkDraft(null)}>
          <form
            className="markdown-inspector-panel"
            role="dialog"
            aria-modal="true"
            aria-label="编辑链接"
            onPointerDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              handleApplyLink()
            }}
          >
            <header>插入或编辑链接</header>
            <label>
              <span>地址</span>
              <input
                autoFocus
                aria-label="链接地址"
                value={linkDraft}
                onChange={(event) => setLinkDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setLinkDraft(null)
                }}
              />
            </label>
            <footer>
              {editor?.isActive('link') && (
                <button type="button" onClick={handleRemoveLink}>
                  移除链接
                </button>
              )}
              <button type="button" onClick={() => setLinkDraft(null)}>
                取消
              </button>
              <button type="submit" className="primary">
                应用
              </button>
            </footer>
          </form>
        </div>
      )}

      {imageDraft && (
        <div className="markdown-inspector-backdrop" onPointerDown={() => setImageDraft(null)}>
          <section
            className="markdown-inspector-panel"
            role="dialog"
            aria-modal="true"
            aria-label="编辑图片"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <header>编辑图片</header>
            <label>
              <span>地址</span>
              <input
                value={imageDraft.source}
                onChange={(event) =>
                  setImageDraft((current) =>
                    current ? { ...current, source: event.target.value } : current,
                  )
                }
              />
            </label>
            <label>
              <span>替代文本</span>
              <input
                value={imageDraft.alt}
                onChange={(event) =>
                  setImageDraft((current) =>
                    current ? { ...current, alt: event.target.value } : current,
                  )
                }
              />
            </label>
            <label>
              <span>标题</span>
              <input
                value={imageDraft.title}
                onChange={(event) =>
                  setImageDraft((current) =>
                    current ? { ...current, title: event.target.value } : current,
                  )
                }
              />
            </label>
            <footer>
              <button type="button" onClick={() => setImageDraft(null)}>
                取消
              </button>
              <button type="button" className="primary" onClick={handleApplyImage}>
                应用
              </button>
            </footer>
          </section>
        </div>
      )}

      {selectionRange && editorFocused && (
        // Pressing the bar must not blur the editor, or the bar would vanish before its click.
        <div className="markdown-selection-toolbar" onMouseDown={(event) => event.preventDefault()}>
          <span>
            L{selectionRange.startLine}-L{selectionRange.endLine}
          </span>
          {editor?.state.selection instanceof CellSelection && editor.isEditable && (
            <>
              <button type="button" onClick={() => copyMarkdownTableCells(editor, 'copy')}>
                复制
              </button>
              <button type="button" onClick={() => copyMarkdownTableCells(editor, 'cut')}>
                剪切
              </button>
              <button
                type="button"
                onClick={() => runMarkdownEditorAction(editor, 'table-clear-cells', () => false)}
              >
                清空内容
              </button>
            </>
          )}
          <button
            type="button"
            title={sendShortcut ? `添加到会话（${sendShortcut}）` : '添加到会话'}
            onClick={() => sendSelectionToConversation(selectionRange)}
          >
            添加到会话
            {sendShortcut && <kbd>{sendShortcut}</kbd>}
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * Copy or cut a cell range through the editor's own clipboard handler, which writes the HTML
 * table and (via clipboardTextSerializer) tab-separated text.
 */
function copyMarkdownTableCells(editor: Editor, mode: 'copy' | 'cut'): void {
  editor.view.focus()
  document.execCommand(mode)
}

function placeCaretUnderSectionHeading(editor: Editor, headingText: string): boolean {
  const { doc, schema } = editor.state
  const paragraphType = schema.nodes.paragraph
  if (!paragraphType) return false

  let headingEndPos = -1
  let nextIsBody = false
  doc.forEach((node, offset, index) => {
    if (headingEndPos !== -1) return
    if (
      node.type.name === 'heading' &&
      node.attrs.level === 2 &&
      node.textContent.trim() === headingText
    ) {
      headingEndPos = offset + node.nodeSize
      nextIsBody = index + 1 < doc.childCount && doc.child(index + 1).type.name !== 'heading'
    }
  })
  if (headingEndPos < 0) return false

  const tr = editor.state.tr.setMeta('preventUpdate', true).setMeta('addToHistory', false)
  if (!nextIsBody) {
    tr.insert(headingEndPos, paragraphType.create())
    tr.setSelection(TextSelection.create(tr.doc, headingEndPos + 1))
  } else {
    tr.setSelection(TextSelection.near(tr.doc.resolve(headingEndPos), 1))
  }
  editor.view.dispatch(tr)
  return true
}

/**
 * A right-click in a table cell acts on that cell: move the caret there unless the click falls
 * inside the current selection (a dragged cell selection keeps its rows).
 */
function placeSelectionInClickedTableCell(
  view: EditorView,
  event: MouseEvent,
  element: Element | null,
): void {
  if (!element?.closest('td, th')) return
  const hit = view.posAtCoords({ left: event.clientX, top: event.clientY })
  if (!hit) return
  const { selection } = view.state
  if (selection instanceof CellSelection) {
    let inside = false
    selection.forEachCell((_cell, pos) => {
      const resolved = view.state.doc.resolve(pos)
      if (hit.pos > pos && hit.pos < pos + (resolved.nodeAfter?.nodeSize ?? 0)) inside = true
    })
    if (inside) return
  } else if (!selection.empty && hit.pos >= selection.from && hit.pos <= selection.to) {
    return
  }
  view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(hit.pos))))
}

function insertImageNode(
  editor: NonNullable<ReturnType<typeof useEditor>>,
  path: string,
  relativePath: string,
): void {
  editor
    .chain()
    .focus()
    .insertContent({
      type: 'image',
      attrs: {
        src: resolveMarkdownImageSource(path),
        markdownSrc: relativePath,
        alt: path.split('/').pop() ?? 'image',
      },
    })
    .run()
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}
