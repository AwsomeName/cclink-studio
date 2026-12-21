import { beginLocalFileDrag } from './local-file-drag'
import { isMacPackagePath, packageOpenError } from '@shared/local-open'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { FsBrowseDirectoryResult, FsDirEntry } from '@shared/ipc/fs'
import { workspaceRefKey } from '@shared/workspace-ref'
import type { Tab } from '../../types'
import { PageBar } from '../../components/workbench/PageBar'
import { getFileIcon } from '../../components/sidebar/file-tree-icons'
import {
  IconArrowLeft,
  IconArrowRight,
  IconChevronRight,
  IconFolder,
  IconList,
  IconRefresh,
} from '../../components/common/Icons'
import { useToastStore } from '../../components/common/Toast'
import { useCommandStore } from '../../stores/command-store'
import { useTabStore } from '../../stores/tab-store'
import { useFsStore } from '../../stores/fs-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useContextMenuStore } from '../context-actions/context-menu-store'
import { buildKeyboardContextMenuInput } from '../context-actions/context-menu-trigger'
import { openLocalEntry } from '../context-actions/domains/local-entry-context-actions'
import './folder-browser.css'

/** ADR 0082: 文件夹标签。整盘只读浏览本机目录，文件按文件树同一套规则打开。 */

type FailureKind = 'privacy' | 'protected' | 'missing' | 'other'

function classifyFailure(message: string): FailureKind {
  if (message.includes('PROTECTED_PATH')) return 'protected'
  if (/EPERM|EACCES|operation not permitted|permission denied/i.test(message)) return 'privacy'
  if (/ENOENT|ENOTDIR|no such file/i.test(message)) return 'missing'
  return 'other'
}

function readableError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

function parentOf(path: string): string | null {
  if (path === '/') return null
  const trimmed = path.replace(/\/+$/, '')
  const index = trimmed.lastIndexOf('/')
  return index <= 0 ? '/' : trimmed.slice(0, index)
}

function crumbsOf(path: string, home: string | null): Array<{ label: string; path: string }> {
  const crumbs = [{ label: '磁盘', path: '/' }]
  let current = ''
  for (const part of path.split('/').filter(Boolean)) {
    current += `/${part}`
    crumbs.push({ label: current === home ? '~' : part, path: current })
  }
  return crumbs
}

const sizeUnits = ['B', 'KB', 'MB', 'GB', 'TB']
function formatSize(entry: FsDirEntry): string {
  if (entry.type === 'directory') return '—'
  let size = entry.size
  let unit = 0
  while (size >= 1024 && unit < sizeUnits.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${sizeUnits[unit]}`
}

function formatDate(ms: number): string {
  if (!ms) return '—'
  const date = new Date(ms)
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  return date.toLocaleString('zh-CN', {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function kindOf(entry: FsDirEntry): string {
  if (entry.type === 'directory') return '文件夹'
  const extension = entry.extension?.replace(/^\./, '').toUpperCase()
  return extension ? `${extension} 文件` : '文件'
}

export function FolderBrowserTab({ tab }: { tab: Tab }): React.ReactElement {
  const path = tab.folderBrowser?.path ?? '/'
  const showHidden = tab.folderBrowser?.showHidden ?? false
  const setFolderBrowser = useTabStore((state) => state.setFolderBrowser)
  const workspaceKey = useWorkspaceStore((state) => workspaceRefKey(state.activeWorkspaceRef))
  const showContextMenu = useContextMenuStore((state) => state.show)
  const showToast = useToastStore((state) => state.show)

  const [result, setResult] = useState<FsBrowseDirectoryResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const { back = [], forward = [], icons = false, filter = '' } = tab.folderView ?? {}
  const setView = useTabStore((state) => state.setFolderView)
  const [selected, setSelected] = useState<string | null>(null)
  const [home, setHome] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let current = true
    setLoading(true)
    setResult(null)
    window.cclinkStudio.fs
      .browseDirectory({ path, showHidden })
      .then((listed) => {
        if (!current) return
        setResult(listed)
        setHome(listed.home)
        setError(null)
      })
      .catch((failure: unknown) => {
        if (!current) return
        setResult(null)
        setError(readableError(failure))
      })
      .finally(() => {
        if (current) setLoading(false)
      })
    return () => {
      current = false
    }
  }, [path, showHidden, reload])

  useEffect(() => setSelected(null), [path])
  const go = (next: string, direction?: 'back' | 'forward') =>
    setFolderBrowser(tab.id, { path: next, showHidden }, direction)
  const goBack = () => {
    const next = back.at(-1)
    if (next) go(next, 'back')
  }
  const goForward = () => {
    const next = forward.at(-1)
    if (next) go(next, 'forward')
  }
  const parent = parentOf(path)

  const entries = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase()
    const all = result?.entries ?? []
    return query ? all.filter((entry) => entry.name.toLocaleLowerCase().includes(query)) : all
  }, [result, filter])

  const open = (entry: FsDirEntry) => {
    if (entry.symbolicLink?.error) {
      showToast(entry.symbolicLink.error, 'error')
      return
    }
    if (isMacPackagePath(entry.path) || isMacPackagePath(entry.symbolicLink?.target ?? '')) {
      showToast(packageOpenError, 'error')
      return
    }
    if (entry.type === 'directory') go(entry.path)
    else void openLocalEntry({ tabId: tab.id, path: entry.path, fileType: 'file' })
  }

  const entryTarget = (entry: FsDirEntry) => ({
    kind: 'local-entry' as const,
    workspaceKey,
    tabId: tab.id,
    path: entry.path,
    name: entry.name,
    fileType: entry.type,
    linkTarget: entry.symbolicLink?.target,
    inCurrentProject: entry.inCurrentProject,
  })

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey && event.key === 'ArrowUp') {
      event.preventDefault()
      if (parent) go(parent)
      return
    }
    const index = entries.findIndex((entry) => entry.path === selected)
    if (
      (!event.metaKey && event.key === 'ArrowDown') ||
      event.key === 'ArrowUp' ||
      (icons && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
    ) {
      event.preventDefault()
      const columns = icons
        ? getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length
        : 1
      const step =
        event.key === 'ArrowRight'
          ? 1
          : event.key === 'ArrowLeft'
            ? -1
            : event.key === 'ArrowDown'
              ? columns
              : -columns
      const next =
        index === -1
          ? step > 0
            ? 0
            : entries.length - 1
          : Math.min(Math.max(index + step, 0), entries.length - 1)
      const entry = entries[next]
      if (entry) {
        setSelected(entry.path)
        listRef.current
          ?.querySelector(`[data-index="${next}"]`)
          ?.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    const entry = entries[index]
    if (!entry) return
    if (
      event.metaKey &&
      event.altKey &&
      !event.shiftKey &&
      !event.ctrlKey &&
      event.code === 'KeyC'
    ) {
      event.preventDefault()
      event.stopPropagation()
      void useCommandStore
        .getState()
        .executeCommand('localEntry.copyPath', { source: 'shortcut', target: entryTarget(entry) })
      return
    }
    if (event.key === 'Enter' || (event.metaKey && event.key === 'ArrowDown')) {
      event.preventDefault()
      open(entry)
    } else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${index}"]`)
      if (row) showContextMenu(buildKeyboardContextMenuInput(entryTarget(entry), row))
    }
  }

  const failure = error ? classifyFailure(error) : null
  const crumbs = crumbsOf(path, home)

  return (
    <div className="folder-browser">
      <PageBar
        className="folder-browser-bar"
        title={path}
        left={
          <>
            <button
              type="button"
              className="page-bar-button"
              title="后退"
              aria-label="后退"
              disabled={back.length === 0}
              onClick={goBack}
            >
              <IconArrowLeft size={14} />
            </button>
            <button
              type="button"
              className="page-bar-button"
              title="前进"
              aria-label="前进"
              disabled={forward.length === 0}
              onClick={goForward}
            >
              <IconArrowRight size={14} />
            </button>
          </>
        }
        right={
          <>
            <input
              className="folder-browser-filter"
              placeholder="过滤此文件夹"
              aria-label="过滤此文件夹"
              value={filter}
              onChange={(event) => setView(tab.id, { filter: event.target.value })}
            />
            <button
              type="button"
              className="page-bar-button"
              title={icons ? '切换到列表视图' : '切换到图标视图'}
              aria-label={icons ? '切换到列表视图' : '切换到图标视图'}
              onClick={() => setView(tab.id, { icons: !icons })}
            >
              {icons ? (
                <IconList size={14} />
              ) : (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  aria-hidden="true"
                >
                  {[1, 9].flatMap((x) =>
                    [1, 9].map((y) => (
                      <rect key={x + '-' + y} x={x} y={y} width="6" height="6" rx="1" />
                    )),
                  )}
                </svg>
              )}
            </button>
            <button
              type="button"
              className="page-bar-button"
              title="刷新"
              aria-label="刷新"
              onClick={() => setReload((value) => value + 1)}
            >
              <IconRefresh size={14} />
            </button>
            <button
              type="button"
              className="page-bar-button"
              title="在 Finder 中显示"
              onClick={() =>
                void window.cclinkStudio.fs
                  .revealLocalPath(path)
                  .catch((failure: unknown) => showToast(readableError(failure), 'error'))
              }
            >
              Finder
            </button>
            <button
              type="button"
              className="page-bar-button"
              disabled={loading || !!failure}
              title="在系统选择器中确认后，作为项目打开"
              onClick={() =>
                void useFsStore
                  .getState()
                  .openWorkspacePicker({ defaultPath: path, title: '作为项目打开' })
              }
            >
              作为项目打开
            </button>
          </>
        }
      >
        {tab.workspaceRef?.kind === 'remote' && (
          <span className="folder-browser-local">本机文件夹 · 仅此电脑可见，未上传到远程主机</span>
        )}
        <nav className="folder-browser-crumbs" aria-label="路径">
          {crumbs.map((crumb, index) => (
            <span key={crumb.path} className="folder-browser-crumb-wrap">
              {index > 0 && <IconChevronRight size={10} />}
              <button
                type="button"
                className={`folder-browser-crumb${crumb.path === path ? ' current' : ''}`}
                title={crumb.path}
                aria-current={crumb.path === path ? 'page' : undefined}
                onClick={() => go(crumb.path)}
              >
                {crumb.label}
              </button>
            </span>
          ))}
        </nav>
      </PageBar>

      {failure ? (
        <div className="folder-browser-empty" role="alert">
          {failure === 'privacy' && (
            <>
              <strong>macOS 未允许 Studio 读取「{path.split('/').at(-1) || path}」</strong>
              <p>
                这是系统隐私设置的选择，不是空文件夹。要浏览，请在「系统设置 › 隐私与安全性 ›
                文件与文件夹」里允许 CCLink Studio，然后重试。
              </p>
              <div className="folder-browser-actions">
                <button
                  type="button"
                  className="folder-browser-primary"
                  onClick={() => void window.cclinkStudio.fs.openFilePrivacySettings()}
                >
                  打开系统设置
                </button>
                <button type="button" onClick={() => setReload((value) => value + 1)}>
                  重试
                </button>
                {parent && (
                  <button type="button" onClick={() => go(parent)}>
                    返回上级
                  </button>
                )}
              </div>
            </>
          )}
          {failure === 'protected' && (
            <>
              <strong>这是 Studio 自己的数据目录，不在这里浏览</strong>
              <p>里面有登录会话和授权记录，Studio 不在标签里列出或打开这里的内容。</p>
              <div className="folder-browser-actions">
                <button
                  type="button"
                  onClick={() => void window.cclinkStudio.fs.revealLocalPath(path)}
                >
                  在 Finder 中显示
                </button>
                {parent && (
                  <button type="button" onClick={() => go(parent)}>
                    返回上级
                  </button>
                )}
              </div>
            </>
          )}
          {(failure === 'missing' || failure === 'other') && (
            <>
              <strong>{failure === 'missing' ? '这个文件夹已不存在' : '无法读取这个文件夹'}</strong>
              <p className="folder-browser-detail">{error}</p>
              <div className="folder-browser-actions">
                <button type="button" onClick={() => setReload((value) => value + 1)}>
                  重试
                </button>
                {parent && (
                  <button type="button" onClick={() => go(parent)}>
                    返回上级
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      ) : (
        <div
          ref={listRef}
          className={icons ? 'folder-browser-list folder-browser-icons' : 'folder-browser-list'}
          role="grid"
          aria-label={`${path} 的内容`}
          aria-busy={loading}
          tabIndex={0}
          onKeyDown={onListKeyDown}
        >
          <div className="folder-browser-row folder-browser-head" role="row">
            <span role="columnheader">名称</span>
            <span role="columnheader">修改时间</span>
            <span role="columnheader">大小</span>
            <span role="columnheader">类型</span>
          </div>
          {entries.map((entry, index) => (
            <div
              key={entry.path}
              data-index={index}
              role="row"
              aria-selected={entry.path === selected}
              className={`folder-browser-row${entry.path === selected ? ' selected' : ''}${
                entry.symbolicLink?.error ? ' broken' : ''
              }`}
              title={entry.symbolicLink?.error ?? entry.path}
              draggable={
                entry.type === 'file' &&
                !entry.symbolicLink?.error &&
                !isMacPackagePath(entry.symbolicLink?.target ?? entry.path)
              }
              onDragStart={(event) =>
                beginLocalFileDrag(event.dataTransfer, entry.symbolicLink?.target ?? entry.path)
              }
              onClick={() => setSelected(entry.path)}
              onDoubleClick={() => open(entry)}
              onContextMenu={(event) => {
                event.preventDefault()
                setSelected(entry.path)
                showContextMenu({
                  target: entryTarget(entry),
                  x: event.clientX,
                  y: event.clientY,
                  focusReturn: listRef.current,
                })
              }}
            >
              <span role="gridcell" className="folder-browser-name">
                <span className="folder-browser-icon" aria-hidden="true">
                  {entry.type === 'directory' ? (
                    <IconFolder size={icons ? 30 : 14} />
                  ) : (
                    getFileIcon(entry)
                  )}
                </span>
                <span className="folder-browser-label">{entry.name}</span>
              </span>
              <span role="gridcell">{formatDate(entry.modifiedAt)}</span>
              <span role="gridcell">{formatSize(entry)}</span>
              <span role="gridcell">{kindOf(entry)}</span>
            </div>
          ))}
          {!loading && entries.length === 0 && (
            <div className="folder-browser-empty">
              <strong>{filter ? `没有匹配“${filter}”的项目` : '此文件夹是空的'}</strong>
              {!filter && !showHidden && <p>隐藏文件未显示</p>}
            </div>
          )}
        </div>
      )}

      <div className="folder-browser-status">
        <span>
          {loading
            ? '读取中…'
            : result
              ? `${result.entries.length} 项${filter ? `，显示 ${entries.length}` : ''}${
                  result.truncated ? '（只列出前 5000 项）' : ''
                }`
              : ''}
        </span>
        <span>本机</span>
        <span className="folder-browser-spacer" />
        <label>
          <input
            type="checkbox"
            checked={showHidden}
            onChange={(event) =>
              setFolderBrowser(tab.id, { path, showHidden: event.target.checked })
            }
          />
          显示隐藏文件
        </label>
      </div>
    </div>
  )
}
