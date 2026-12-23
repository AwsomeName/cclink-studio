import type { Editor } from '@tiptap/core'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  findMarkdownTextMatches,
  setMarkdownSearchHighlights,
  type MarkdownSearchMatch,
} from './markdown-search'

export function useMarkdownFind(editor: Editor | null, fileKey: string) {
  const findInputRef = useRef<HTMLInputElement | null>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [activeFindIndex, setActiveFindIndex] = useState(0)
  // Disk hydration uses emitUpdate:false and may happen after React renders the new source.
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!editor || !findOpen) return () => {}
      editor.on('transaction', notify)
      return () => {
        editor.off('transaction', notify)
      }
    },
    [editor, findOpen],
  )
  const doc = useSyncExternalStore(subscribe, () => (findOpen ? editor?.state.doc : undefined))
  const findMatches = useMemo(
    () => (doc ? findMarkdownTextMatches(doc, findQuery) : []),
    [doc, findQuery],
  )

  const revealFindMatch = useCallback(
    (match: MarkdownSearchMatch): void => {
      if (!editor || editor.state.doc !== doc) return
      editor.commands.setTextSelection(match)
      editor.commands.scrollIntoView()
    },
    [editor, doc],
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
    window.requestAnimationFrame(() => {
      if (editor?.isEditable && !editor.isDestroyed) editor.commands.focus()
    })
  }, [editor])

  const openFind = useCallback((query?: unknown): void => {
    if (typeof query === 'string') setFindQuery(query)
    setFindOpen(true)
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])

  // Recomputing highlights after an edit must never move the user's live selection.
  const lastQuery = useRef('')
  useEffect(() => {
    const query = findOpen ? findQuery : ''
    if (lastQuery.current === query) {
      setActiveFindIndex((index) => Math.min(index, Math.max(0, findMatches.length - 1)))
      return
    }
    lastQuery.current = query
    setActiveFindIndex(0)
    if (query && findMatches.length) revealFindMatch(findMatches[0])
  }, [findMatches, findOpen, findQuery, revealFindMatch])

  useEffect(() => {
    if (!editor || (findOpen && editor.state.doc !== doc)) return
    setMarkdownSearchHighlights(editor, findOpen ? findMatches : [], activeFindIndex)
  }, [activeFindIndex, editor, doc, findMatches, findOpen])

  useEffect(() => {
    setFindOpen(false)
    setFindQuery('')
    setActiveFindIndex(0)
  }, [fileKey])

  return {
    findOpen,
    findQuery,
    setFindQuery,
    activeFindIndex,
    findInputRef,
    findMatches,
    openFind,
    closeFind,
    moveFindSelection,
  }
}

export function MarkdownFindBar({ find }: { find: ReturnType<typeof useMarkdownFind> }) {
  const {
    findQuery,
    setFindQuery,
    activeFindIndex,
    findInputRef,
    findMatches,
    closeFind,
    moveFindSelection,
  } = find
  return (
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
  )
}
