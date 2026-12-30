import type { MarkdownSourceRange } from '../../features/markdown/markdown-codec'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSettingsStore } from '../../stores/settings-store'
import { IconClose, IconSearch } from '../common/Icons'

export function splitHitLine(text: string, line: number) {
  let start = 0
  for (let i = 1; i < line; i++) {
    const next = text.indexOf('\n', start)
    if (next < 0) return null
    start = next + 1
  }
  const end = text.indexOf('\n', start)
  return [
    text.slice(0, start),
    text.slice(start, end < 0 ? undefined : end),
    end < 0 ? '' : text.slice(end),
  ] as const
}

export function findSourceTextMatches(
  content: string,
  query: string,
): Array<{ from: number; to: number }> {
  if (!query) return []
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return [...content.matchAll(new RegExp(escaped, 'giu'))].map((match) => ({
    from: match.index,
    to: match.index + match[0].length,
  }))
}

export function SourceTextArea({
  highlight,
  readonlyRef,
  navigation,
  ...props
}: React.ComponentPropsWithRef<'textarea'> & {
  readonlyRef?: React.Ref<HTMLPreElement>
  highlight?: { from: number; to: number }
  navigation?: object
}) {
  const { editorWordWrap, editorFontFamily, editorFontSize } = useSettingsStore((s) => s.settings)
  const mark = useRef<HTMLElement>(null)
  useEffect(() => {
    mark.current?.scrollIntoView?.({ block: 'center' })
  }, [highlight, navigation])
  const className =
    'source-text-area ' + (editorWordWrap ? '' : 'no-wrap ') + (props.className ?? '')
  const style = { fontFamily: editorFontFamily, fontSize: editorFontSize }
  if (props.readOnly && typeof props.value === 'string') {
    const text = props.value
    return (
      <pre
        ref={readonlyRef}
        tabIndex={0}
        role="textbox"
        aria-readonly="true"
        aria-multiline="true"
        aria-label={props['aria-label']}
        className={className}
        style={{ ...style, margin: 0, overflow: 'auto' }}
        onKeyDown={(event) => {
          // A <pre> has no native text scope, so select-all would cover the whole window.
          if (event.key.toLowerCase() !== 'a' || !(event.metaKey || event.ctrlKey)) return
          if (event.shiftKey || event.altKey) return
          event.preventDefault()
          window.getSelection()?.selectAllChildren(event.currentTarget)
        }}
      >
        {highlight ? (
          <>
            {text.slice(0, highlight.from)}
            <mark ref={mark}>{text.slice(highlight.from, highlight.to)}</mark>
            {text.slice(highlight.to)}
          </>
        ) : (
          text
        )}
      </pre>
    )
  }
  return (
    <textarea
      {...props}
      className={className}
      spellCheck={false}
      wrap={editorWordWrap ? 'soft' : 'off'}
      style={style}
    />
  )
}

// A new navigation may target a different line in the same loaded buffer.
// Text edits alone must never replay the last navigation and replace the user's selection.
export function useSourceText(
  text: string,
  navigation: string | object,
  options: {
    line?: number
    readOnly?: boolean
    findInitiallyOpen?: boolean
  } = {},
) {
  const { line, readOnly, findInitiallyOpen = false } = options
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const [findOpen, setFindOpen] = useState(findInitiallyOpen)
  const [find, setFind] = useState({ navigation, query: '', index: 0 })
  const { query, index } = find.navigation === navigation ? find : { query: '', index: 0 }
  const value = useMemo(() => (readOnly ? text : text.replace(/\r\n?/g, '\n')), [readOnly, text])
  const eol = useMemo(() => text.match(/\r\n?|\n/)?.[0], [text])
  const restoreEol = useCallback(
    (next: string) => (eol && eol !== '\n' ? next.replace(/\r\n?|\n/g, eol) : next),
    [eol],
  )
  const findMatches = useMemo(
    () => findSourceTextMatches(value, findOpen ? query : ''),
    [value, query, findOpen],
  )
  const activeFindIndex = Math.min(index, Math.max(0, findMatches.length - 1))
  const hit = findMatches[activeFindIndex]
  const highlight = useMemo(() => {
    if (hit) return hit
    const row = line && !query ? splitHitLine(value, line) : null
    return row ? { from: row[0].length, to: row[0].length + row[1].length } : undefined
  }, [hit, line, query, value])
  const openFind = useCallback(
    (term?: unknown) => {
      if (typeof term === 'string') setFind({ navigation, query: term, index: 0 })
      setFindOpen(true)
      requestAnimationFrame(() => {
        findInputRef.current?.focus()
        findInputRef.current?.select()
      })
    },
    [navigation],
  )
  const closeFind = useCallback(() => {
    setFindOpen(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])
  const moveFindSelection = useCallback(
    (direction: 1 | -1) => {
      const count = findMatches.length
      if (!count) return
      setFind({ navigation, query, index: (activeFindIndex + direction + count) % count })
      findInputRef.current?.focus()
    },
    [activeFindIndex, findMatches.length, navigation, query],
  )
  const last = useRef<{
    navigation: typeof navigation
    find: typeof find
    findOpen: boolean
    line?: number
  } | null>(null)
  useEffect(() => {
    const area = textareaRef.current
    if (!area) return
    const previous = last.current
    if (
      previous?.navigation === navigation &&
      previous.find === find &&
      previous.findOpen === findOpen &&
      previous.line === line
    )
      return
    last.current = { navigation, find, findOpen, line }
    if (!highlight) return
    if (line && !query) area.focus({ preventScroll: true })
    area.setSelectionRange(highlight.from, highlight.to)
    const rows = value.slice(0, highlight.from).split('\n').length - 1
    const style = getComputedStyle(area)
    area.scrollTop = Math.max(
      0,
      rows * (parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5) -
        area.clientHeight / 2,
    )
  }, [navigation, find, findOpen, line, highlight, query, value])
  return {
    textareaRef,
    value,
    restoreEol,
    highlight,
    openFind,
    closeFind,
    findOpen,
    moveFindSelection,
    findMatches,
    findInputRef,
    findQuery: query,
    activeFindIndex,
    setFindQuery: (query: string) => setFind({ navigation, query, index: 0 }),
  }
}

export function SourceFindBar({
  source,
  inputType = 'text',
}: {
  source: ReturnType<typeof useSourceText>
  inputType?: 'text' | 'search'
}) {
  const {
    findInputRef,
    findQuery,
    setFindQuery,
    findMatches,
    activeFindIndex,
    moveFindSelection,
    closeFind,
  } = source
  return (
    <div className="page-bar-find" role="search" aria-label="在源码中查找">
      <IconSearch size={13} />
      <input
        ref={findInputRef}
        type={inputType}
        value={findQuery}
        aria-label="查找源码文本"
        placeholder="查找"
        spellCheck={false}
        onChange={(event) => setFindQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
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
        className={`page-bar-find-count${findQuery && findMatches.length === 0 ? ' empty' : ''}`}
        role="status"
        aria-live="polite"
      >
        {findQuery && findMatches.length === 0
          ? '无结果'
          : `${findMatches.length === 0 ? 0 : activeFindIndex + 1}/${findMatches.length}`}
      </span>
      <button
        type="button"
        className="page-bar-button"
        disabled={findMatches.length === 0}
        onClick={() => moveFindSelection(-1)}
        title="上一个匹配项（Shift+Enter）"
        aria-label="上一个匹配项"
      >
        ↑
      </button>
      <button
        type="button"
        className="page-bar-button"
        disabled={findMatches.length === 0}
        onClick={() => moveFindSelection(1)}
        title="下一个匹配项（Enter）"
        aria-label="下一个匹配项"
      >
        ↓
      </button>
      <button
        type="button"
        className="page-bar-button"
        onClick={closeFind}
        title="关闭（Esc）"
        aria-label="关闭查找"
      >
        <IconClose size={12} />
      </button>
    </div>
  )
}

export function sourceSelectionRange(
  content: string,
  start: number,
  end: number,
): MarkdownSourceRange | null {
  if (start === end) return null
  const beforeStart = content.slice(0, start)
  const beforeEnd = content.slice(0, end)
  const startLines = beforeStart.split('\n')
  const endLines = beforeEnd.split('\n')
  return {
    startLine: startLines.length,
    endLine: endLines.length,
    startColumn: (startLines.at(-1)?.length ?? 0) + 1,
    endColumn: (endLines.at(-1)?.length ?? 0) + 1,
    selectedText: content.slice(start, end),
    sourceSnapshot: content.slice(start, end),
  }
}
