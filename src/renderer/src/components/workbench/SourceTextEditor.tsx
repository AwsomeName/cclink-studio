import { MarkdownOpenAs } from './ContentPresentationBar'
import { formatPageBarFilePath } from './EditorToolbar'
import { PageBar } from './PageBar'
import { isMarkdownPath } from '../../utils/content-presentation'
import { useCommandStore } from '../../stores/command-store'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useEditorStore } from '../../stores/editor-store'
import { useFsStore } from '../../stores/fs-store'
import { EditorLoadErrorBody } from './linked-directory-load-error'
import { useEditorPersistenceStatus } from '../../features/markdown/EditorPersistenceStatus'
import { useSettingsStore } from '../../stores/settings-store'
import { useTabStore } from '../../stores/tab-store'
import { isHtmlFilePath } from '../../utils/html-files'
import { IconCheck, IconClose, IconGlobe, IconSearch } from '../common/Icons'
import { useToastStore } from '../common/Toast'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { MarkdownSourceRange } from '../../features/markdown/markdown-codec'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
} from '../../features/context-actions/context-menu-trigger'
import {
  getEditorContextSurface,
  registerEditorContextSurface,
} from '../../features/context-actions/editor-context-surface'
import { copyTextToClipboard } from '../../utils/clipboard'
import { saveEditorAs } from '../../utils/save-editor-as'

const MarkdownSourcePane = lazy(async () => ({
  default: (await import('../../features/markdown/markdown-source-pane')).MarkdownSourcePane,
}))

interface SourceTextEditorProps {
  filePath: string
  tabId: string
  /** Use the file the embedding editor already loaded instead of reading it again. */
  reuseLoaded?: boolean
  /** Shown inside a page (My Space) rather than its own tab, so page shortcuts reach it. */
  embedded?: boolean
}

function sourceSelectionRange(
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

export function SourceTextEditor({
  filePath,
  tabId,
  reuseLoaded,
  embedded = false,
}: SourceTextEditorProps): React.ReactElement {
  const markdown = isMarkdownPath(filePath)
  const [openedMarkdownPath, setOpenedMarkdownPath] = useState<string>()
  const fileState = useEditorStore((state) => state.files[filePath])
  const editorFontFamily = useSettingsStore((state) => state.settings.editorFontFamily)
  const editorFontSize = useSettingsStore((state) => state.settings.editorFontSize)
  const editorWordWrap = useSettingsStore((state) => state.settings.editorWordWrap)
  const markdownAutoSave = useSettingsStore((state) => state.settings.markdownAutoSave)
  const activeWorkspaceRef = useWorkspaceStore((state) => state.activeWorkspaceRef)
  const workspacePath = activeWorkspaceRef.kind === 'global' ? null : activeWorkspaceRef.path
  const persistenceStatus = useEditorPersistenceStatus(filePath, markdown && markdownAutoSave)
  const showToast = useToastStore((state) => state.show)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const findInputRef = useRef<HTMLInputElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [activeFindIndex, setActiveFindIndex] = useState(0)
  const findMatches = useMemo(
    () => findSourceTextMatches(fileState?.currentContent ?? '', findQuery),
    [fileState?.currentContent, findQuery],
  )

  const openFind = useCallback((): void => {
    setFindOpen(true)
    requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [])

  const closeFind = useCallback((): void => {
    setFindOpen(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [])

  const revealFindMatch = useCallback(
    (index: number): void => {
      const textarea = textareaRef.current
      const match = findMatches[index]
      if (!textarea || !match) return
      textarea.focus()
      textarea.setSelectionRange(match.from, match.to)
      const line = textarea.value.slice(0, match.from).split('\n').length - 1
      textarea.scrollTop = Math.max(0, (line - 2) * editorFontSize * 1.6)
      requestAnimationFrame(() => findInputRef.current?.focus())
    },
    [editorFontSize, findMatches],
  )

  const moveFindSelection = useCallback(
    (direction: 1 | -1): void => {
      if (findMatches.length === 0) return
      const index = (activeFindIndex + direction + findMatches.length) % findMatches.length
      setActiveFindIndex(index)
      revealFindMatch(index)
    },
    [activeFindIndex, findMatches.length, revealFindMatch],
  )

  useEffect(() => {
    setActiveFindIndex(0)
    if (findOpen && findMatches.length > 0) revealFindMatch(0)
  }, [findMatches, findOpen, revealFindMatch])

  useEffect(() => {
    let disposed = false
    // Embedded in a page whose rich editor already loaded this file: reloading would put that
    // editor back into its loading state and unmount this one.
    const loaded = useEditorStore.getState().files[filePath]
    if (reuseLoaded && loaded && !loaded.loading) {
      if (markdown) setOpenedMarkdownPath(filePath)
      return
    }
    void useEditorStore
      .getState()
      .openFile(filePath)
      .then(() => {
        if (disposed) return
        useEditorStore.getState().setDiagnostics(filePath, [])
        if (markdown) setOpenedMarkdownPath(filePath)
      })
    return () => {
      disposed = true
    }
  }, [filePath, markdown, reuseLoaded])

  const linkGrantVersion = useFsStore((state) => state.linkGrantVersion)
  useEffect(() => {
    const directory = filePath.slice(0, filePath.lastIndexOf('/')) || '/'
    let stop: (() => void) | undefined
    let disposed = false
    void window.cclinkStudio.fs
      .watchDir(directory, (event) => {
        if (event.filePath !== filePath) return
        void useEditorStore.getState().checkExternalChange(filePath)
      })
      .then((unsubscribe) => {
        if (disposed) unsubscribe()
        else stop = unsubscribe
      })
      .catch((error: unknown) => {
        // 目录不可访问（如链接目录授权失效）时不监听外部变更；授权后 linkGrantVersion 变化会重建
        console.warn('[SourceTextEditor] 外部变更监听启动失败:', directory, error)
      })
    return () => {
      disposed = true
      stop?.()
    }
  }, [filePath, linkGrantVersion])

  const handleSave = useCallback(async () => {
    try {
      const result = await useEditorStore.getState().saveFile(filePath)
      if (result === 'conflict') {
        showToast('文件已被外部修改，请选择重新载入或覆盖', 'error')
        return false
      }
      if (result === 'moved') {
        showToast('文件在保存期间已移动，请在新位置重新保存', 'error')
        return false
      }
      showToast('已保存', 'success')
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : '保存失败', 'error')
      return false
    }
  }, [filePath, showToast])

  const handleOpenPreview = useCallback(async () => {
    const result = await useCommandStore.getState().executeCommand('workbench.openAs.html', {
      source: 'toolbar',
      target: {
        kind: 'tab',
        tabId,
        tabType: 'editor',
        workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
      },
    })
    if (!result.ok) showToast(result.message ?? '预览失败', 'error')
  }, [tabId, showToast])

  const handleReload = useCallback(async () => {
    try {
      await useEditorStore.getState().reloadFile(filePath)
      useEditorStore.getState().setDiagnostics(filePath, [])
      showToast('已重新载入磁盘版本', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '重新载入失败', 'error')
    }
  }, [filePath, showToast])

  const handleOverwrite = useCallback(async () => {
    try {
      const result = await useEditorStore.getState().saveFile(filePath, { force: true })
      if (result === 'moved') {
        showToast('文件在保存期间已移动，请在新位置重新保存', 'error')
        return
      }
      showToast('已覆盖磁盘版本', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : '覆盖失败', 'error')
    }
  }, [filePath, showToast])

  useEffect(() => {
    useTabStore.getState().updateTabDirty(tabId, fileState?.dirty ?? false)
  }, [fileState?.dirty, tabId])

  useEffect(() => {
    const offRead = window.cclinkStudio.editor.onReadRequest((request) => {
      const content = useEditorStore.getState().files[filePath]?.currentContent ?? ''
      window.cclinkStudio.editor.readResponse(request.id, content)
    })
    return () => {
      offRead()
    }
  }, [filePath])

  useEffect(() => {
    if (markdown) return
    return registerEditorContextSurface(
      tabId,
      {
        isFocused: () =>
          Boolean(textareaRef.current) && document.activeElement === textareaRef.current,
        getSelectionTarget: () => {
          const textarea = textareaRef.current
          if (!textarea) return null
          return {
            kind: 'editor',
            workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
            tabId,
            filePath,
            editorKind: 'source',
            range: sourceSelectionRange(
              textarea.value,
              textarea.selectionStart,
              textarea.selectionEnd,
            ),
            dirty: useEditorStore.getState().files[filePath]?.dirty ?? false,
          }
        },
        getSelectionText: () => {
          const textarea = textareaRef.current
          return textarea?.value.slice(textarea.selectionStart, textarea.selectionEnd) ?? ''
        },
        copy: async () => {
          const textarea = textareaRef.current
          if (!textarea) return
          await copyTextToClipboard(
            textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
          )
        },
        cut: async () => {
          const textarea = textareaRef.current
          if (!textarea) return
          const { selectionStart, selectionEnd, value } = textarea
          await copyTextToClipboard(value.slice(selectionStart, selectionEnd))
          useEditorStore
            .getState()
            .updateContent(filePath, value.slice(0, selectionStart) + value.slice(selectionEnd))
          requestAnimationFrame(() => {
            textarea.focus()
            textarea.setSelectionRange(selectionStart, selectionStart)
          })
        },
        paste: async () => {
          const textarea = textareaRef.current
          if (!textarea) return
          const text = await navigator.clipboard.readText()
          const { selectionStart, selectionEnd, value } = textarea
          useEditorStore
            .getState()
            .updateContent(
              filePath,
              value.slice(0, selectionStart) + text + value.slice(selectionEnd),
            )
          requestAnimationFrame(() => {
            const cursor = selectionStart + text.length
            textarea.focus()
            textarea.setSelectionRange(cursor, cursor)
          })
        },
        selectAll: () => {
          textareaRef.current?.select()
          textareaRef.current?.focus()
        },
        openFind,
        moveFind: findOpen && findMatches.length ? moveFindSelection : undefined,
        closeFind,
        save: handleSave,
      },
      { embedded },
    )
  }, [
    closeFind,
    embedded,
    findOpen,
    findMatches.length,
    moveFindSelection,
    filePath,
    handleSave,
    markdown,
    openFind,
    tabId,
  ])

  const showEditorContextMenu = (
    textarea: HTMLTextAreaElement,
    position: { x: number; y: number },
  ): void => {
    const range = sourceSelectionRange(
      textarea.value,
      textarea.selectionStart,
      textarea.selectionEnd,
    )
    useContextMenuStore.getState().show({
      target: {
        kind: 'editor',
        workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
        tabId,
        filePath,
        editorKind: 'source',
        range,
        dirty: useEditorStore.getState().files[filePath]?.dirty ?? false,
      },
      x: position.x,
      y: position.y,
      focusReturn: textarea,
    })
  }

  if (!fileState || fileState.loading || (markdown && openedMarkdownPath !== filePath)) {
    return (
      <div className="markdown-editor-wrapper">
        <div className="editor-loading">加载中...</div>
      </div>
    )
  }

  const loadError =
    fileState.error && !fileState.savedContent && !fileState.currentContent ? fileState.error : null
  const inPlaceFindOpen = !markdown && findOpen
  const displayPath = formatPageBarFilePath(filePath, workspacePath)

  const saveControlNode =
    persistenceStatus?.kind === 'error' ? (
      <button
        type="button"
        className="page-bar-button page-bar-save-error"
        title={persistenceStatus.title}
        aria-label="重试保存"
        disabled={fileState.saving}
        onClick={() => void handleSave()}
      >
        重试保存
      </button>
    ) : persistenceStatus?.kind === 'conflict' ? (
      <span className="page-bar-save-status error" role="status" title={persistenceStatus.title}>
        存在冲突
      </span>
    ) : fileState.saving ? (
      <span
        className="page-bar-save-status"
        role="status"
        title={persistenceStatus?.title ?? '正在保存文件…'}
      >
        保存中…
      </span>
    ) : fileState.dirty ? (
      <button
        type="button"
        className="page-bar-button page-bar-save-action"
        title="保存"
        aria-label="保存"
        onClick={() => void handleSave()}
      >
        保存
      </button>
    ) : (
      <span className="page-bar-save-status" role="status" title="所有更改均已保存">
        <IconCheck size={13} />
        <span className="page-bar-save-clean-label">已保存</span>
      </span>
    )

  return (
    <div className="markdown-editor-wrapper source-text-editor">
      <PageBar
        title={inPlaceFindOpen ? undefined : filePath}
        right={
          <>
            {isHtmlFilePath(filePath) && (
              <button
                type="button"
                className="page-bar-button collapsible"
                onClick={() => void handleOpenPreview()}
                title="用浏览器预览"
                aria-label="用浏览器预览"
              >
                <IconGlobe size={14} />
                <span className="page-bar-label">预览</span>
              </button>
            )}
            {saveControlNode}
            {markdown && <MarkdownOpenAs tabId={tabId} />}
            <button
              type="button"
              className={`page-bar-button collapsible${inPlaceFindOpen ? ' active' : ''}`}
              title="查找"
              aria-label="查找"
              onClick={() => {
                if (markdown) getEditorContextSurface(tabId)?.openFind()
                else openFind()
              }}
            >
              <IconSearch size={14} />
              <span className="page-bar-label">查找</span>
            </button>
          </>
        }
      >
        {inPlaceFindOpen ? (
          <div className="page-bar-find" role="search" aria-label="在源码中查找">
            <IconSearch size={13} />
            <input
              ref={findInputRef}
              type="text"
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
        ) : (
          <span className="page-bar-text">{displayPath}</span>
        )}
      </PageBar>

      {fileState.externalContent !== undefined && (
        <div className="markdown-conflict-banner">
          <div>
            <strong>磁盘文件已在外部修改</strong>
            <span>当前源码尚未覆盖磁盘版本。</span>
          </div>
          <details>
            <summary>查看源码差异</summary>
            <div className="markdown-conflict-diff">
              <pre>{fileState.currentContent}</pre>
              <pre>{fileState.externalContent}</pre>
            </div>
          </details>
          <button
            type="button"
            title="重新载入"
            aria-label="重新载入"
            onClick={() => void handleReload()}
          >
            重新载入
          </button>
          <button
            type="button"
            title="另存为"
            aria-label="另存为"
            onClick={() => void saveEditorAs({ tabId, filePath })}
          >
            另存为
          </button>
          <button
            type="button"
            title="覆盖"
            aria-label="覆盖"
            onClick={() => void handleOverwrite()}
          >
            覆盖
          </button>
        </div>
      )}

      {loadError ? (
        <EditorLoadErrorBody
          title="无法打开文件"
          error={loadError}
          retryLabel="重试"
          onRetry={() => void handleReload()}
        />
      ) : markdown ? (
        <Suspense fallback={<div className="editor-loading">正在打开源码…</div>}>
          <MarkdownSourcePane
            filePath={filePath}
            tabId={tabId}
            embedded={embedded}
            onSave={handleSave}
          />
        </Suspense>
      ) : (
        <textarea
          ref={textareaRef}
          className={`source-text-area${editorWordWrap ? '' : ' no-wrap'}`}
          value={fileState.currentContent}
          onChange={(event) =>
            useEditorStore.getState().updateContent(filePath, event.target.value)
          }
          aria-label={isHtmlFilePath(filePath) ? 'HTML 源码' : '文件源码'}
          spellCheck={false}
          wrap={editorWordWrap ? 'soft' : 'off'}
          onContextMenu={(event) => {
            event.preventDefault()
            showEditorContextMenu(event.currentTarget, { x: event.clientX, y: event.clientY })
          }}
          onKeyDown={(event) => {
            if (!isContextMenuKeyboardEvent(event.nativeEvent)) return
            event.preventDefault()
            const input = buildKeyboardContextMenuInput(
              {
                kind: 'editor',
                workspaceKey: workspaceRefKey(useWorkspaceStore.getState().activeWorkspaceRef),
                tabId,
                filePath,
                editorKind: 'source',
                range: sourceSelectionRange(
                  event.currentTarget.value,
                  event.currentTarget.selectionStart,
                  event.currentTarget.selectionEnd,
                ),
                dirty: useEditorStore.getState().files[filePath]?.dirty ?? false,
              },
              event.currentTarget,
            )
            useContextMenuStore.getState().show(input)
          }}
          style={{
            fontFamily: editorFontFamily,
            fontSize: `${editorFontSize}px`,
          }}
        />
      )}
    </div>
  )
}
