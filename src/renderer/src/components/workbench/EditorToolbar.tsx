import { useEffect, useRef, useState } from 'react'
import { MarkdownOpenAs } from './ContentPresentationBar'
import { PageBar } from './PageBar'
import { type Editor, useEditorState } from '@tiptap/react'
import { formatKeyChord, isMacPlatform } from '@shared/keybindings'
import { FloatingSurface } from '../common/FloatingSurface'
import { IconCheck, IconClose, IconFile, IconLink, IconSearch } from '../common/Icons'
import { useCommandStore } from '../../stores/command-store'
import { useResolvedOverrides } from '../../features/shortcuts/use-resolved-overrides'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { effectiveBindingsForCommand } from '../../features/shortcuts/keybinding-resolver'
import type { EditorPersistenceStatusView } from '../../features/markdown/EditorPersistenceStatus'

export interface EditorToolbarFindProps {
  open: boolean
  query: string
  matchCount: number
  activeIndex: number
  inputRef?: React.RefObject<HTMLInputElement | null>
  onOpen: () => void
  onClose: () => void
  onQueryChange: (query: string) => void
  onMove: (direction: 1 | -1) => void
}

interface EditorToolbarProps {
  tabId?: string
  /** A slim toolbar for an editor embedded in a page that shows save state itself. */
  compact?: boolean
  /** Page-owned status and actions, shown before the file name. */
  extra?: React.ReactNode
  /** Page-owned controls shown immediately before the save control in compact mode. */
  beforeSave?: React.ReactNode
  /** Page-owned controls at the left of the compact toolbar; replaces the file name at the right. */
  lead?: React.ReactNode
  editor: Editor | null
  filePath?: string
  dirty: boolean
  saving?: boolean
  persistenceStatus?: EditorPersistenceStatusView | null
  diagnosticsCount: number
  find?: EditorToolbarFindProps
  onCopyDiagnostics: () => void
  onSave: () => void
  /** Shown in the overflow menu for a saved file in its own tab; drafts use the save button. */
  onSaveAs?: () => void
  onInsertLink: () => void
  onInsertImage: () => void
  onInsertTable: () => void
  onEditImage: () => void
}

interface ToolbarButton {
  label: React.ReactNode
  title: string
  commandId?: string
  isActive?: () => boolean
  onClick: () => void
  disabled?: boolean
}

export interface EditorSaveControl {
  kind: 'action' | 'status'
  label: '保存' | '另存为' | '已保存' | '等待自动保存' | '保存中…' | '重试保存' | '存在冲突'
  title: string
}

export function resolveEditorSaveControl(
  filePath: string | undefined,
  dirty: boolean,
  persistenceStatus?: EditorPersistenceStatusView | null,
): EditorSaveControl {
  if (persistenceStatus?.kind === 'saving') {
    return { kind: 'status', label: '保存中…', title: persistenceStatus.title }
  }
  if (persistenceStatus?.kind === 'conflict') {
    return { kind: 'status', label: '存在冲突', title: persistenceStatus.title }
  }
  if (filePath && persistenceStatus?.kind === 'error') {
    return { kind: 'action', label: '重试保存', title: persistenceStatus.title }
  }
  if (filePath && persistenceStatus?.kind === 'pending') {
    return {
      kind: 'action',
      label: '等待自动保存',
      title: `${persistenceStatus.title} · 点击立即保存`,
    }
  }
  if (!dirty && filePath) {
    return { kind: 'status', label: '已保存', title: '所有更改均已保存' }
  }
  return {
    kind: 'action',
    label: filePath ? '保存' : '另存为',
    title: persistenceStatus?.title ?? (filePath ? '保存' : '另存为'),
  }
}

/** The compact toolbar's buttons, with plain-text labels instead of glyphs. */
const compactLabels: Record<string, string> = {
  粗体: 'B',
  斜体: 'I',
  无序列表: '• 列表',
  任务列表: '☐ 待办',
  插入或编辑链接: '链接',
  插入图片: '图片',
  插入表格: '表格',
}

const CORE_FORMAT_TITLES = new Set(['粗体', '斜体', '行内代码', '无序列表', '插入或编辑链接'])
const COMPACT_CORE_TITLES = new Set(['粗体', '斜体'])

export type EditorToolbarFormatTier = 'full' | 'core' | 'collapsed'

export interface EditorToolbarLayout {
  formatTier: EditorToolbarFormatTier
  showTableInline: boolean
  keepErrorSaveVisible: boolean
}

export function formatPageBarFilePath(
  filePath: string | undefined,
  workspacePath?: string | null,
): string {
  if (!filePath) return '未命名.md'
  const normalizedWorkspace = workspacePath ? workspacePath.replace(/\/+$/, '') : ''
  if (normalizedWorkspace && filePath.startsWith(`${normalizedWorkspace}/`)) {
    return filePath.slice(normalizedWorkspace.length + 1)
  }
  const parts = filePath.split('/').filter(Boolean)
  return parts.length > 3 ? parts.slice(-3).join('/') : filePath
}

export function resolveEditorToolbarLayout(
  width: number | null,
  options: { hasEditor: boolean; inTable: boolean; findOpen: boolean },
): EditorToolbarLayout {
  // Reserve room for the whole find field and save/mode controls before
  // allocating a row of table actions. A partially visible group is unusable.
  const available = (width ?? 960) - (options.findOpen ? 200 : 0)
  const showTableInline = options.inTable && available >= 560
  const effectiveWidth = available - (showTableInline ? 300 : 0)
  const formatTier: EditorToolbarFormatTier = !options.hasEditor
    ? 'collapsed'
    : effectiveWidth >= 900
      ? 'full'
      : effectiveWidth >= 580
        ? 'core'
        : 'collapsed'
  return {
    formatTier,
    showTableInline,
    keepErrorSaveVisible: true,
  }
}

export function EditorToolbar({
  tabId,
  compact,
  extra,
  beforeSave,
  lead,
  editor,
  filePath,
  dirty,
  saving,
  persistenceStatus,
  diagnosticsCount,
  find,
  onCopyDiagnostics,
  onSave,
  onSaveAs,
  onInsertLink,
  onInsertImage,
  onInsertTable,
  onEditImage,
}: EditorToolbarProps): React.ReactElement {
  const commands = useCommandStore((state) => state.commands)
  const overrides = useResolvedOverrides()
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspacePath = activeWorkspaceRef.kind === 'global' ? null : activeWorkspaceRef.path
  const mac = isMacPlatform(typeof navigator === 'undefined' ? '' : navigator.platform)
  const shortcutForCommand = (commandId?: string): string => {
    if (!commandId) return ''
    const command = commands.find((candidate) => candidate.id === commandId)
    if (!command) return ''
    return effectiveBindingsForCommand(command, overrides)
      .map((binding) => formatKeyChord(binding, mac))
      .join(' / ')
  }
  const titleWithShortcut = (title: string, commandId?: string): string => {
    const shortcut = shortcutForCommand(commandId)
    return shortcut ? `${title} (${shortcut})` : title
  }
  useEditorState({
    editor,
    selector: ({ transactionNumber }) => transactionNumber,
  })
  const buttons: ToolbarButton[] = editor
    ? [
        {
          label: '↶',
          title: '撤销',
          commandId: 'markdown.undo',
          onClick: () => editor.chain().focus().undo().run(),
          disabled: !editor.can().undo(),
        },
        {
          label: '↷',
          title: '重做',
          commandId: 'markdown.redo',
          onClick: () => editor.chain().focus().redo().run(),
          disabled: !editor.can().redo(),
        },
        {
          label: 'B',
          title: '粗体',
          commandId: 'markdown.bold',
          isActive: () => editor.isActive('bold'),
          onClick: () => editor.chain().focus().toggleBold().run(),
        },
        {
          label: 'I',
          title: '斜体',
          commandId: 'markdown.italic',
          isActive: () => editor.isActive('italic'),
          onClick: () => editor.chain().focus().toggleItalic().run(),
        },
        {
          label: 'S',
          title: '删除线',
          commandId: 'markdown.strike',
          isActive: () => editor.isActive('strike'),
          onClick: () => editor.chain().focus().toggleStrike().run(),
        },
        {
          label: '</>',
          title: '行内代码',
          commandId: 'markdown.inlineCode',
          isActive: () => editor.isActive('code'),
          onClick: () => editor.chain().focus().toggleCode().run(),
        },
        {
          label: '•',
          title: '无序列表',
          commandId: 'markdown.bulletList',
          isActive: () => editor.isActive('bulletList'),
          onClick: () => editor.chain().focus().toggleBulletList().run(),
        },
        {
          label: '1.',
          title: '有序列表',
          commandId: 'markdown.orderedList',
          isActive: () => editor.isActive('orderedList'),
          onClick: () => editor.chain().focus().toggleOrderedList().run(),
        },
        {
          label: '☐',
          title: '任务列表',
          commandId: 'markdown.taskList',
          isActive: () => editor.isActive('taskList'),
          onClick: () => editor.chain().focus().toggleTaskList().run(),
        },
        {
          label: '❝',
          title: '引用',
          commandId: 'markdown.blockquote',
          isActive: () => editor.isActive('blockquote'),
          onClick: () => editor.chain().focus().toggleBlockquote().run(),
        },
        {
          label: '{}',
          title: '代码块',
          commandId: 'markdown.codeBlock',
          isActive: () => editor.isActive('codeBlock'),
          onClick: () => editor.chain().focus().toggleCodeBlock().run(),
        },
        {
          label: '―',
          title: '插入分隔线',
          onClick: () => editor.chain().focus().setHorizontalRule().run(),
        },
        {
          label: <IconLink size={13} />,
          title: '插入或编辑链接',
          commandId: 'markdown.link',
          isActive: () => editor.isActive('link'),
          onClick: onInsertLink,
        },
        {
          label: '▧',
          title: '插入图片',
          onClick: onInsertImage,
        },
        {
          label: '▦',
          title: '插入表格',
          onClick: onInsertTable,
        },
      ]
    : []
  const headingLevel = editor?.getAttributes('heading').level as number | undefined
  const codeLanguage = (editor?.getAttributes('codeBlock').language as string | undefined) ?? ''
  // The compact toolbar shows table tools only while the cursor is really in a table.
  const [focused, setFocused] = useState(() => editor?.isFocused ?? false)
  useEffect(() => {
    if (!editor || !compact) return
    const onFocus = (): void => setFocused(true)
    const onBlur = ({ event }: { event: FocusEvent }): void => {
      const next = event.relatedTarget
      if (next instanceof Element && next.closest('.editor-toolbar, .editor-compact-tools')) return
      setFocused(false)
    }
    editor.on('focus', onFocus)
    editor.on('blur', onBlur)
    return () => {
      editor.off('focus', onFocus)
      editor.off('blur', onBlur)
    }
  }, [editor, compact])
  const inTable = (editor?.isActive('table') ?? false) && (!compact || focused)
  const imageSelected = Boolean(editor?.isActive('image') || editor?.isActive('inlineImage'))
  const inCodeBlock = editor?.isActive('codeBlock') ?? false
  const saveControl = resolveEditorSaveControl(filePath, dirty, persistenceStatus)
  const isSaveErrorOrConflict =
    persistenceStatus?.kind === 'error' || persistenceStatus?.kind === 'conflict'

  const barProbeRef = useRef<HTMLSpanElement>(null)
  const compactRef = useRef<HTMLDivElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const [toolbarWidth, setToolbarWidth] = useState<number | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const hasLead = Boolean(lead)

  useEffect(() => {
    const bar = compact ? compactRef.current : barProbeRef.current?.closest('.page-bar')
    if (!bar || typeof ResizeObserver === 'undefined') return
    // The diary, project and calendar leads have different lengths. Measure only fixed
    // siblings, never the formatting buttons whose visibility depends on this width.
    const start = compact && hasLead ? bar.firstElementChild : null
    const end = compact ? bar.querySelector(':scope > .toolbar-trailing') : null
    const measure = (): void => {
      const width = bar.getBoundingClientRect().width
      if (!width) return
      const next = Math.round(
        width -
          (start?.getBoundingClientRect().width ?? 0) -
          (end?.getBoundingClientRect().width ?? 0),
      )
      setToolbarWidth((prev) => (prev === next ? prev : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    if (start) observer.observe(start)
    if (end) observer.observe(end)
    return () => observer.disconnect()
  }, [compact, hasLead])

  const applyHeadingChange = (value: string): void => {
    if (!editor) return
    if (value === 'paragraph') editor.chain().focus().setParagraph().run()
    else {
      editor
        .chain()
        .focus()
        .setHeading({ level: Number(value) as 1 | 2 | 3 | 4 | 5 | 6 })
        .run()
    }
  }

  const applyCodeLanguageChange = (language: string): void => {
    if (!editor) return
    editor.chain().focus().updateAttributes('codeBlock', { language }).run()
  }

  const headingSelect = (className: string): React.ReactElement => (
    <select
      className={className}
      value={headingLevel ? String(headingLevel) : 'paragraph'}
      title={titleWithShortcut('正文与标题', 'markdown.paragraph')}
      aria-label="正文与标题"
      onChange={(event) => applyHeadingChange(event.target.value)}
    >
      <option value="paragraph">正文</option>
      <option value="1">H1</option>
      <option value="2">H2</option>
      <option value="3">H3</option>
      <option value="4">H4</option>
      <option value="5">H5</option>
      <option value="6">H6</option>
    </select>
  )

  const languageSelect = (className: string): React.ReactElement => (
    <select
      className={className}
      value={codeLanguage}
      title="代码块语言"
      aria-label="代码块语言"
      onChange={(event) => applyCodeLanguageChange(event.target.value)}
    >
      <option value="">纯文本</option>
      <option value="bash">Bash</option>
      <option value="css">CSS</option>
      <option value="html">HTML</option>
      <option value="javascript">JavaScript</option>
      <option value="json">JSON</option>
      <option value="markdown">Markdown</option>
      <option value="python">Python</option>
      <option value="sql">SQL</option>
      <option value="typescript">TypeScript</option>
      <option value="yaml">YAML</option>
    </select>
  )

  const tableControls = inTable && editor && (
    <div className="toolbar-context-group" role="group" aria-label="表格操作">
      <button
        type="button"
        title="前面插入列"
        aria-label="前面插入列"
        onClick={() => editor.chain().focus().addColumnBefore().run()}
      >
        +列←
      </button>
      <button
        type="button"
        title="后面插入列"
        aria-label="后面插入列"
        onClick={() => editor.chain().focus().addColumnAfter().run()}
      >
        列→+
      </button>
      <button
        type="button"
        title="前面插入行"
        aria-label="前面插入行"
        onClick={() => editor.chain().focus().addRowBefore().run()}
      >
        +行↑
      </button>
      <button
        type="button"
        title="后面插入行"
        aria-label="后面插入行"
        onClick={() => editor.chain().focus().addRowAfter().run()}
      >
        行↓+
      </button>
      <button
        type="button"
        title="删除当前列"
        aria-label="删除当前列"
        onClick={() => editor.chain().focus().deleteColumn().run()}
      >
        删列
      </button>
      <button
        type="button"
        title="删除当前行"
        aria-label="删除当前行"
        onClick={() => editor.chain().focus().deleteRow().run()}
      >
        删行
      </button>
      <button
        type="button"
        title="删除表格"
        aria-label="删除表格"
        onClick={() => editor.chain().focus().deleteTable().run()}
      >
        删表
      </button>
    </div>
  )

  const diagnosticsButton = diagnosticsCount > 0 && (
    <button
      type="button"
      className="toolbar-diagnostics"
      title="点击复制完整诊断日志"
      aria-label={`${diagnosticsCount} 项提示，点击复制完整诊断日志`}
      onClick={onCopyDiagnostics}
    >
      {diagnosticsCount} 项提示
    </button>
  )

  /** Formatting entries of an overflow menu, shared by the page bar and the compact toolbar. */
  const menuFormatting = (
    items: ToolbarButton[],
    { selects, image }: { selects: boolean; image: boolean },
  ): React.ReactNode => (
    <>
      {selects && (
        <label className="page-bar-menu-row">
          <span>标题级别</span>
          {headingSelect('')}
        </label>
      )}
      {selects && inCodeBlock && (
        <label className="page-bar-menu-row">
          <span>代码语言</span>
          {languageSelect('')}
        </label>
      )}
      {image && imageSelected && (
        <button
          type="button"
          role="menuitem"
          className="page-bar-menu-item"
          title="编辑图片"
          aria-label="编辑图片"
          onClick={() => {
            setMoreOpen(false)
            onEditImage()
          }}
        >
          <span className="page-bar-menu-item-lead">
            <span className="page-bar-menu-glyph">▧</span>
            <span>编辑图片</span>
          </span>
        </button>
      )}
      {items.map((button) => {
        const shortcut = shortcutForCommand(button.commandId)
        return (
          <button
            type="button"
            role="menuitem"
            key={button.title}
            title={titleWithShortcut(button.title, button.commandId)}
            aria-label={button.title}
            disabled={button.disabled}
            className={`page-bar-menu-item${button.isActive?.() ? ' active' : ''}`}
            onClick={() => {
              setMoreOpen(false)
              button.onClick()
            }}
          >
            <span className="page-bar-menu-item-lead">
              <span className="page-bar-menu-glyph">{button.label}</span>
              <span>{button.title}</span>
            </span>
            {shortcut && <span className="page-bar-menu-shortcut">{shortcut}</span>}
          </button>
        )
      })}
    </>
  )

  if (compact) {
    const compactButtons = buttons.filter((button) => button.title in compactLabels)

    const compactSaveBlock = (
      <div
        className={`toolbar-save-control${isSaveErrorOrConflict ? ' error' : ''}`}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {saveControl.kind === 'status' ? (
          <span className="toolbar-save-state" title={saveControl.title}>
            {saveControl.label === '已保存' && <IconCheck size={13} />}
            {saveControl.label}
          </span>
        ) : (
          <button
            type="button"
            className="toolbar-save-action"
            title={titleWithShortcut(saveControl.title, 'workbench.save')}
            aria-label={saving ? '保存中…' : saveControl.label}
            onClick={onSave}
            disabled={saving}
          >
            {saving ? '保存中…' : saveControl.label}
          </button>
        )}
      </div>
    )

    // Reserve padding and the tools trigger even when table commands appear mid-edit.
    const width = (toolbarWidth ?? 960) - (inCodeBlock ? 100 : 0)
    const tier: EditorToolbarFormatTier =
      width >= (imageSelected ? 510 : 455) ? 'full' : width >= 225 ? 'core' : 'collapsed'
    const inline = compactButtons.filter(
      (button) => tier === 'full' || (tier === 'core' && COMPACT_CORE_TITLES.has(button.title)),
    )
    const folded = compactButtons.filter((button) => !inline.includes(button))
    const tableInline = tier === 'full' && width >= 740
    const imageInline = tier === 'full'
    const hasToolsMenu =
      Boolean(editor) &&
      (folded.length > 0 || tier === 'collapsed' || (!tableInline && Boolean(tableControls)))
    // A menu closed by widening must not reopen by itself on the next narrowing.
    if (!hasToolsMenu && moreOpen) setMoreOpen(false)

    return (
      <div className="editor-toolbar compact" ref={compactRef}>
        {lead}
        {editor && tier !== 'collapsed' && (
          <div className="toolbar-group">
            {headingSelect('toolbar-select heading')}
            {inline.map((button) => (
              <button
                type="button"
                key={button.title}
                title={titleWithShortcut(button.title, button.commandId)}
                aria-label={button.title}
                className={button.isActive?.() ? 'is-active' : ''}
                onClick={button.onClick}
                disabled={button.disabled}
              >
                {compactLabels[button.title]}
              </button>
            ))}
            {inCodeBlock && languageSelect('toolbar-select language')}
          </div>
        )}
        {tableInline && tableControls}
        {imageInline && imageSelected && (
          <button
            type="button"
            className="toolbar-context-command"
            title="编辑图片"
            aria-label="编辑图片"
            onClick={onEditImage}
          >
            编辑图片
          </button>
        )}
        {hasToolsMenu && (
          <>
            <button
              type="button"
              ref={moreButtonRef}
              title="格式工具"
              aria-label="工具"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              工具
            </button>
            <FloatingSurface
              anchorRef={moreButtonRef}
              open={moreOpen}
              placement="bottom-start"
              className="page-bar-overflow-menu editor-compact-tools"
              role="menu"
              onRequestClose={() => setMoreOpen(false)}
            >
              {!tableInline && tableControls && (
                <div
                  className="editor-menu-tools"
                  onClick={(event) => {
                    if ((event.target as Element).closest('button:enabled')) setMoreOpen(false)
                  }}
                >
                  {tableControls}
                </div>
              )}
              {menuFormatting(folded, { selects: tier === 'collapsed', image: !imageInline })}
            </FloatingSurface>
          </>
        )}
        <div className="toolbar-trailing">
          {beforeSave}
          {diagnosticsButton}
          {compactSaveBlock}
          {extra}
          {filePath && !lead && (
            <span className="toolbar-file-name">{filePath.split('/').pop()}</span>
          )}
        </div>
      </div>
    )
  }

  const moveExtras = toolbarWidth !== null && toolbarWidth < (find?.open ? 440 : 340)
  const moveMode = find?.open && toolbarWidth !== null && toolbarWidth < 340
  const reserve =
    (diagnosticsButton && !moveExtras ? 84 : 0) + (inCodeBlock ? 96 : imageSelected ? 72 : 0)
  const layout = resolveEditorToolbarLayout(toolbarWidth === null ? null : toolbarWidth - reserve, {
    hasEditor: Boolean(editor),
    inTable,
    findOpen: Boolean(find?.open),
  })
  const inlineButtons =
    layout.formatTier === 'full'
      ? buttons
      : layout.formatTier === 'core'
        ? buttons.filter((button) => CORE_FORMAT_TITLES.has(button.title))
        : []
  const collapsedButtons =
    layout.formatTier === 'full'
      ? []
      : layout.formatTier === 'core'
        ? buttons.filter((button) => !CORE_FORMAT_TITLES.has(button.title))
        : buttons
  const collapseSelectsAndImage = Boolean(editor) && layout.formatTier === 'collapsed'
  const hasCollapsedFormatting = collapsedButtons.length > 0 || collapseSelectsAndImage
  const hasOverflowMenu =
    Boolean(find) ||
    Boolean(onSaveAs) ||
    hasCollapsedFormatting ||
    (moveExtras && Boolean(extra || diagnosticsButton))

  const pageBarSaveBlock = (
    <div
      className={`toolbar-save-control${isSaveErrorOrConflict ? ' error' : ''}`}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {saveControl.kind === 'status' ? (
        <span
          className={`page-bar-save-status${isSaveErrorOrConflict ? ' error' : ''}`}
          title={saveControl.title}
        >
          {saveControl.label === '已保存' ? (
            <>
              <IconCheck size={13} />
              <span className="page-bar-save-clean-label">{saveControl.label}</span>
            </>
          ) : (
            saveControl.label
          )}
        </span>
      ) : (
        <button
          type="button"
          className={`page-bar-button ${
            persistenceStatus?.kind === 'error' ? 'page-bar-save-error' : 'page-bar-save-action'
          }`}
          title={titleWithShortcut(saveControl.title, 'workbench.save')}
          aria-label={saving ? '保存中…' : saveControl.label}
          onClick={onSave}
          disabled={saving}
        >
          {saving ? '保存中…' : saveControl.label}
        </button>
      )}
    </div>
  )

  const displayPath = formatPageBarFilePath(filePath, workspacePath)

  return (
    <PageBar
      className="editor-page-bar"
      title={find?.open ? undefined : (filePath ?? '未命名.md')}
      right={
        <>
          <span ref={barProbeRef} className="editor-page-bar-probe" aria-hidden="true" />
          {editor && layout.formatTier !== 'collapsed' && (
            <div className="toolbar-group">
              {headingSelect('page-bar-select heading')}
              {inlineButtons.map((button) => (
                <button
                  type="button"
                  key={button.title}
                  title={titleWithShortcut(button.title, button.commandId)}
                  aria-label={button.title}
                  className={`page-bar-button editor-format-button${button.isActive?.() ? ' active' : ''}`}
                  onClick={button.onClick}
                  disabled={button.disabled}
                >
                  {button.label}
                </button>
              ))}
              {inCodeBlock && languageSelect('page-bar-select language')}
            </div>
          )}
          {editor && layout.formatTier !== 'collapsed' && imageSelected && (
            <button
              type="button"
              className="page-bar-button"
              title="编辑图片"
              aria-label="编辑图片"
              onClick={onEditImage}
            >
              编辑图片
            </button>
          )}
          {layout.showTableInline && tableControls}
          {!moveExtras && diagnosticsButton}
          {!moveExtras && extra && <div className="toolbar-trailing-extra">{extra}</div>}
          {pageBarSaveBlock}
          {tabId && !moveMode && <MarkdownOpenAs tabId={tabId} />}
          {hasOverflowMenu && (
            <>
              <button
                type="button"
                ref={moreButtonRef}
                className="page-bar-button"
                title="更多格式与操作"
                aria-label="更多格式与操作"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((open) => !open)}
              >
                <span aria-hidden="true">•••</span>
              </button>
              <FloatingSurface
                anchorRef={moreButtonRef}
                open={moreOpen}
                placement="bottom-end"
                className="page-bar-overflow-menu"
                role="menu"
                onRequestClose={() => setMoreOpen(false)}
              >
                {(!layout.showTableInline || moveExtras) && (
                  <div
                    className="editor-menu-tools"
                    onClick={(event) => {
                      if ((event.target as Element).closest('button:enabled')) setMoreOpen(false)
                    }}
                  >
                    {!layout.showTableInline && tableControls}
                    {moveExtras && diagnosticsButton}
                    {moveExtras && extra}
                    {tabId && moveMode && <MarkdownOpenAs tabId={tabId} />}
                  </div>
                )}
                {menuFormatting(collapsedButtons, {
                  selects: collapseSelectsAndImage,
                  image: collapseSelectsAndImage,
                })}
                {hasCollapsedFormatting && (find || onSaveAs) && (
                  <div className="page-bar-menu-divider" role="separator" />
                )}
                {find && (
                  <button
                    type="button"
                    role="menuitem"
                    className="page-bar-menu-item"
                    title={titleWithShortcut('查找', 'editor.find')}
                    aria-label="查找"
                    onClick={() => {
                      setMoreOpen(false)
                      find.onOpen()
                    }}
                  >
                    <span className="page-bar-menu-item-lead">
                      <span className="page-bar-menu-glyph">
                        <IconSearch size={13} />
                      </span>
                      <span>查找</span>
                    </span>
                    <span className="page-bar-menu-shortcut">
                      {shortcutForCommand('workbench.find')}
                    </span>
                  </button>
                )}
                {onSaveAs && (
                  <button
                    type="button"
                    role="menuitem"
                    className="page-bar-menu-item"
                    title={titleWithShortcut('另存为…', 'workbench.saveAs')}
                    aria-label="另存为…"
                    onClick={() => {
                      setMoreOpen(false)
                      onSaveAs()
                    }}
                  >
                    <span className="page-bar-menu-item-lead">
                      <span className="page-bar-menu-glyph">
                        <IconFile size={13} />
                      </span>
                      <span>另存为…</span>
                    </span>
                    {shortcutForCommand('workbench.saveAs') && (
                      <span className="page-bar-menu-shortcut">
                        {shortcutForCommand('workbench.saveAs')}
                      </span>
                    )}
                  </button>
                )}
              </FloatingSurface>
            </>
          )}
        </>
      }
    >
      {find?.open ? (
        <div className="page-bar-find" role="search" aria-label="在 Markdown 中查找">
          <IconSearch size={13} />
          <input
            ref={find.inputRef}
            type="text"
            value={find.query}
            aria-label="查找 Markdown 文本"
            placeholder="查找"
            spellCheck={false}
            onChange={(event) => find.onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                find.onMove(event.shiftKey ? -1 : 1)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                find.onClose()
              }
            }}
          />
          <span
            className={`page-bar-find-count${find.query && find.matchCount === 0 ? ' empty' : ''}`}
            role="status"
            aria-live="polite"
          >
            {find.query && find.matchCount === 0
              ? '无结果'
              : `${find.matchCount === 0 ? 0 : find.activeIndex + 1}/${find.matchCount}`}
          </span>
          <button
            type="button"
            className="page-bar-button"
            aria-label="上一个匹配项"
            title="上一个匹配项（Shift+Enter）"
            disabled={find.matchCount === 0}
            onClick={() => find.onMove(-1)}
          >
            ↑
          </button>
          <button
            type="button"
            className="page-bar-button"
            aria-label="下一个匹配项"
            title="下一个匹配项（Enter）"
            disabled={find.matchCount === 0}
            onClick={() => find.onMove(1)}
          >
            ↓
          </button>
          <button
            type="button"
            className="page-bar-button"
            aria-label="关闭查找"
            title="关闭（Esc）"
            onClick={find.onClose}
          >
            <IconClose size={12} />
          </button>
        </div>
      ) : (
        <span className="page-bar-text">{displayPath}</span>
      )}
    </PageBar>
  )
}
