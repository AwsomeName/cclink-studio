import { openLocalFile } from '../../features/local-browse/open-local-path'
import { useWorkspaceStore } from '../../stores/workspace-store'
import {
  DriveFootprint,
  DriveMark,
  invalidateFootprint,
} from '../../features/cloud-storage/DriveFootprint'
import { FileTreeHeading } from './file-tree-heading'
import { useRef, useState, useEffect, useCallback, type DragEvent } from 'react'
import { isMacPlatform } from '@shared/keybindings'
import { FileTreeDisplayName } from '../../features/cad/CadScriptVersionName'
import { useFsStore, useTabStore } from '../../stores'
import { useContextMenuStore } from '../../features/context-actions/context-menu-store'
import type { ContextTarget } from '../../features/context-actions/context-target'
import {
  buildKeyboardContextMenuInput,
  isContextMenuKeyboardEvent,
  isNativeEditableInputTarget,
} from '../../features/context-actions/context-menu-trigger'
import type { FileTreeNode } from '../../stores/fs-store'
import { IconFolder, IconFile, IconPlus } from '../common/Icons'
import { FileTreeRow } from './file-tree-row'
import { getFileTreeRefreshDirectory, isLoadedFileTreeDirectory } from './file-tree-watch'
import { shouldClearFileTreeSelectionOnBlur } from './file-tree-selection'
import { resolveFileTreeClipboardShortcut } from './file-tree-shortcuts'
import { findFileTreeNode, resolveFileTreeCreationParent } from '../../utils/workspace-tree'
import {
  confirmDiaryPathChange,
  expandFileTreeAncestors,
  useDiaryFileBadges,
} from '../../features/workspace-open/diary-files'
import { useCommandStore } from '../../stores/command-store'
import { FILE_TREE_DRAG_TYPE, openToSide } from '../../features/editor-groups/editor-groups-store'

const FILE_TREE_SCROLL_KEY = 'cclink-studio-file-tree-scroll'

function loadFileTreeScrollTop(): number {
  try {
    if (typeof localStorage === 'undefined') return 0
    return Number(localStorage.getItem(FILE_TREE_SCROLL_KEY) ?? 0)
  } catch {
    return 0
  }
}

function saveFileTreeScrollTop(scrollTop: number): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(FILE_TREE_SCROLL_KEY, String(scrollTop))
  } catch {
    // localStorage 可能不可用，忽略持久化失败。
  }
}

/** Open a file from the tree the way a click does (also used for drops onto the workbench). */
export async function openFileTreeNode(
  node: FileTreeNode,
  workspacePath: string | null,
  workspaceOnly = false,
) {
  if (node.type !== 'file' || node.symbolicLink?.error || !workspacePath) return
  const ref = useWorkspaceStore.getState().activeWorkspaceRef
  if (ref.kind !== 'local' || ref.path !== workspacePath) return
  const state = useTabStore.getState()
  if (state.tabs.some((t) => t.filePath === node.path && t.manuscriptId))
    useTabStore.setState({
      tabs: state.tabs.map((t) =>
        t.filePath === node.path ? { ...t, manuscriptId: undefined, manuscriptGoal: undefined } : t,
      ),
    })
  return openLocalFile(node.path, { workspaceOnly: workspaceOnly || !!node.symbolicLink })
}

function buildFileTarget(node: FileTreeNode, workspacePath: string | null): ContextTarget {
  return {
    kind: 'file',
    workspaceKey: workspacePath,
    path: node.path,
    name: node.name,
    fileType: node.type,
    extension: node.extension,
    expanded: node.expanded,
  }
}

export function fileTreeMenuEvents(
  node: FileTreeNode,
  workspacePath: string | null,
  select?: () => void,
) {
  return {
    onContextMenu(event: React.MouseEvent<HTMLElement>) {
      if (isNativeEditableInputTarget(event.target)) return
      event.preventDefault()
      event.stopPropagation()
      select?.()
      useContextMenuStore.getState().show({
        target: buildFileTarget(node, workspacePath),
        x: event.clientX,
        y: event.clientY,
        focusReturn: event.currentTarget,
      })
    },
    onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
      if (
        isNativeEditableInputTarget(event.target) ||
        !isContextMenuKeyboardEvent(event.nativeEvent)
      )
        return
      event.preventDefault()
      event.stopPropagation()
      useContextMenuStore
        .getState()
        .show(
          buildKeyboardContextMenuInput(buildFileTarget(node, workspacePath), event.currentTarget),
        )
    },
  }
}

function isTextEditingElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'),
  )
}

type FileFilter = (path: string) => boolean

function visibleNodes(nodes: FileTreeNode[], filterFile?: FileFilter) {
  return filterFile
    ? nodes.filter((node) => node.type === 'directory' || filterFile(node.path))
    : nodes
}

export function FileTree({
  children,
  filterFile,
  toolbar,
}: {
  children?: React.ReactNode
  filterFile?: FileFilter
  toolbar?: React.ReactNode
}): React.ReactElement {
  const tree = useFsStore((s) => s.tree)
  const workspacePath = useFsStore((s) => s.workspacePath)
  const loading = useFsStore((s) => s.loading)
  const error = useFsStore((s) => s.error)
  const operationError = useFsStore((s) => s.operationError)
  const picking = useFsStore((s) => s.picking)
  const executeCommand = useCommandStore((s) => s.executeCommand)
  const toggleDir = useFsStore((s) => s.toggleDir)
  const editingPath = useFsStore((s) => s.editingPath)
  const newFolderParent = useFsStore((s) => s.newFolderParent)
  const selectedPath = useFsStore((s) => s.selectedPath)
  const selectionRevision = useFsStore((s) => s.selectionRevision)
  const startEditing = useFsStore((s) => s.startEditing)
  const setSelectedPath = useFsStore((s) => s.setSelectedPath)
  const refreshWorkspace = useFsStore((s) => s.refreshWorkspace)
  const refreshDir = useFsStore((s) => s.refreshDir)
  const confirmNewFolder = useFsStore((s) => s.confirmNewFolder)
  const confirmNewFile = useFsStore((s) => s.confirmNewFile)
  const cancelEditing = useFsStore((s) => s.cancelEditing)
  const clearOperationError = useFsStore((s) => s.clearOperationError)
  const moveEntry = useFsStore((s) => s.moveEntry)
  const treeRef = useRef<HTMLDivElement>(null)
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRefreshDirsRef = useRef<Set<string>>(new Set())
  const [draggingPath, setDraggingPath] = useState<string | null>(null)
  const [dropTargetPath, setDropTargetPath] = useState<string | null>(null)
  const showWorkspaceOpen = (): void => {
    void executeCommand('workspace.open', { source: 'toolbar' })
  }

  useEffect(() => {
    const el = treeRef.current
    if (!el) return
    el.scrollTop = loadFileTreeScrollTop()
    const onScroll = (): void => saveFileTreeScrollTop(el.scrollTop)
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [workspacePath])
  const activeFile = useTabStore((s) => s.tabs.find((tab) => tab.id === s.activeTabId)?.filePath)
  const highlightedPath = selectedPath ?? activeFile
  useEffect(() => {
    treeRef.current?.querySelector('.file-tree-item.selected')?.scrollIntoView({ block: 'nearest' })
  }, [highlightedPath, tree, selectionRevision])
  // An editor can open before the directory watcher has delivered its new file.
  // Keep the reveal pending until the row exists, unless the user makes another selection.
  const previousFile = useRef(activeFile)
  const pendingReveal = useRef<{ revision: number; select: boolean } | null>(null)
  useEffect(() => {
    // Mounting a sidebar alone must preserve an explicitly selected file or folder.
    pendingReveal.current = {
      revision: useFsStore.getState().selectionRevision,
      select: previousFile.current !== activeFile,
    }
    previousFile.current = activeFile
  }, [activeFile, workspacePath, filterFile])
  useEffect(() => {
    const reveal = pendingReveal.current
    if (!reveal || !activeFile || !workspacePath || !tree.length) return
    if (filterFile && !filterFile(activeFile)) return
    let cancelled = false
    const current = () => {
      const state = useFsStore.getState()
      return (
        !cancelled &&
        state.workspacePath === workspacePath &&
        state.selectionRevision === reveal.revision &&
        useTabStore.getState().getActiveTab()?.filePath === activeFile
      )
    }
    void expandFileTreeAncestors(activeFile, current).then((expanded) => {
      if (!expanded || !current()) return
      const state = useFsStore.getState()
      if (findFileTreeNode(state.tree, activeFile)?.type !== 'file') return
      pendingReveal.current = null
      if (reveal.select && state.selectedPath !== activeFile) setSelectedPath(activeFile)
    })
    return () => {
      cancelled = true
    }
  }, [activeFile, workspacePath, tree, filterFile, setSelectedPath])

  useEffect(() => {
    if (!workspacePath) return

    let dispose: (() => void) | null = null
    let cancelled = false
    const scheduleRefresh = (event: Parameters<typeof getFileTreeRefreshDirectory>[1]): void => {
      const refreshDirectory = getFileTreeRefreshDirectory(workspacePath, event)
      if (!refreshDirectory) return
      pendingRefreshDirsRef.current.add(refreshDirectory)
      if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      refreshTimerRef.current = setTimeout(() => {
        refreshTimerRef.current = null
        const { tree: currentTree } = useFsStore.getState()
        const directories = Array.from(pendingRefreshDirsRef.current).filter((directory) =>
          isLoadedFileTreeDirectory(workspacePath, currentTree, directory),
        )
        invalidateFootprint()
        pendingRefreshDirsRef.current.clear()
        void Promise.all(directories.map((directory) => refreshDir(directory)))
      }, 300)
    }

    void window.cclinkStudio.fs
      .watchDir(workspacePath, scheduleRefresh)
      .then((stop) => {
        if (cancelled) {
          stop()
          return
        }
        dispose = stop
      })
      .catch((error) => {
        console.warn('[FileTree] 监听工作区目录失败:', error)
      })

    return () => {
      cancelled = true
      dispose?.()
      if (refreshTimerRef.current) {
        clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
      pendingRefreshDirsRef.current.clear()
    }
  }, [workspacePath, refreshDir])

  /** 点击文件 → HTML 默认预览，其他文件按类型打开；⌘+点击在右侧组打开（同 VS Code）。 */
  const handleFileClick = (node: FileTreeNode, toSide = false): void => {
    if (node.symbolicLink?.error) return
    if (node.type === 'file') {
      setSelectedPath(node.path)
      const open = () => openFileTreeNode(node, workspacePath)
      if (toSide) void openToSide(open)
      else void open()
    }
  }

  /** 点击目录 → 展开/折叠 */
  const handleDirClick = (node: FileTreeNode): void => {
    if (node.type === 'directory') {
      setSelectedPath(node.path)
      toggleDir(node.path)
    }
  }

  const startCreatingEntry = (kind: 'new-file' | 'new-folder'): void => {
    if (!workspacePath) return
    const parentPath = resolveFileTreeCreationParent(workspacePath, tree, selectedPath)
    const selectedNode = selectedPath ? findFileTreeNode(tree, selectedPath) : undefined
    if (
      selectedNode?.type === 'directory' &&
      selectedNode.path === parentPath &&
      !selectedNode.expanded
    ) {
      void toggleDir(parentPath)
    }
    startEditing(kind, parentPath)
  }

  const canDropTo = useCallback(
    (targetDir: string): boolean => {
      if (!draggingPath) return false
      if (targetDir === draggingPath || targetDir.startsWith(draggingPath + '/')) return false
      return (
        `${targetDir}/${draggingPath.slice(draggingPath.lastIndexOf('/') + 1)}` !== draggingPath
      )
    },
    [draggingPath],
  )

  const resetDragState = useCallback(() => {
    setDraggingPath(null)
    setDropTargetPath(null)
  }, [])

  const handleDragStart = useCallback((node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
    setDraggingPath(node.path)
    setDropTargetPath(null)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', node.path)
    // Dropped on the workbench: open there (right half = side by side).
    if (node.type === 'file') event.dataTransfer.setData(FILE_TREE_DRAG_TYPE, node.path)
  }, [])

  const handleDirectoryDragOver = useCallback(
    (node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation()
      if (!canDropTo(node.path)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'move'
      setDropTargetPath(node.path)
    },
    [canDropTo],
  )

  const handleDirectoryDrop = useCallback(
    (node: FileTreeNode, event: DragEvent<HTMLDivElement>) => {
      event.stopPropagation()
      if (!draggingPath || !canDropTo(node.path)) return
      event.preventDefault()
      const sourcePath = draggingPath
      resetDragState()
      const name = sourcePath.split('/').pop()!
      if (!confirmDiaryPathChange(sourcePath, `${node.path}/${name}`)) return
      void moveEntry(sourcePath, node.path)
    },
    [canDropTo, draggingPath, moveEntry, resetDragState],
  )

  if (loading) {
    return (
      <>
        {children}
        <div className="file-tree-loading">加载中...</div>
      </>
    )
  }

  if (error) {
    return (
      <>
        {children}
        <div className="file-tree-empty">
          <div className="file-tree-empty-title">无法打开项目</div>
          <div className="file-tree-empty-hint">{error}</div>
          <button
            className="file-tree-empty-btn"
            onClick={showWorkspaceOpen}
            disabled={loading || picking}
          >
            重新选择项目
          </button>
        </div>
      </>
    )
  }

  if (!workspacePath) {
    return (
      <>
        {children}
        <div className="file-tree-empty">
          <IconFolder size={28} />
          <div className="file-tree-empty-title">尚未打开项目</div>
          <div className="file-tree-empty-hint">打开本地文件夹或 CCLink 远程目录</div>
          <button
            className="file-tree-empty-btn"
            onClick={showWorkspaceOpen}
            disabled={loading || picking}
          >
            打开项目
          </button>
        </div>
      </>
    )
  }

  return (
    <div
      className="file-tree-shell"
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Element &&
          event.relatedTarget.closest('#project-sessions')
        )
          return
        if (
          shouldClearFileTreeSelectionOnBlur(
            event.relatedTarget,
            (target) => target instanceof Node && event.currentTarget.contains(target),
          )
        ) {
          setSelectedPath(null)
        }
      }}
    >
      {toolbar ?? (
        <div className="file-tree-toolbar">
          <FileTreeHeading onRefresh={() => void refreshWorkspace()} />
          <button
            className="file-tree-toolbar-btn"
            onClick={() => startCreatingEntry('new-file')}
            title="新建文件"
          >
            <IconFile size={13} />
            <IconPlus size={9} className="file-tree-toolbar-plus" />
          </button>
          <button
            className="file-tree-toolbar-btn"
            onClick={() => startCreatingEntry('new-folder')}
            title="新建文件夹"
          >
            <IconFolder size={13} />
            <IconPlus size={9} className="file-tree-toolbar-plus" />
          </button>
        </div>
      )}
      {children}
      {operationError && (
        <button
          type="button"
          className="file-tree-operation-error"
          onClick={clearOperationError}
          title="点击关闭"
        >
          {operationError}
        </button>
      )}
      <div
        className={`file-tree ${dropTargetPath === workspacePath ? 'drop-target-root' : ''}`}
        ref={treeRef}
        tabIndex={0}
        onClick={(event) => {
          if (event.target !== event.currentTarget) return
          event.currentTarget.focus()
          setSelectedPath(null)
          useFsStore.setState({ lastSelectedPath: null })
        }}
        onKeyDown={(event) => {
          const shortcut = resolveFileTreeClipboardShortcut({
            key: event.key,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            isComposing: event.nativeEvent.isComposing,
            isTextEditing: isTextEditingElement(event.target),
          })
          if (!shortcut) return
          const fsState = useFsStore.getState()
          if (!fsState.workspacePath) return
          const node = fsState.selectedPath
            ? findFileTreeNode(fsState.tree, fsState.selectedPath)
            : shortcut === 'paste'
              ? {
                  type: 'directory' as const,
                  path: fsState.workspacePath,
                  name: fsState.workspacePath.split('/').at(-1)!,
                  extension: '',
                }
              : null
          if (!node) return
          event.preventDefault()
          event.stopPropagation()
          void useCommandStore
            .getState()
            .executeCommand(shortcut === 'copy' ? 'fileTree.copyEntry' : 'fileTree.pasteEntry', {
              source: 'shortcut',
              target: buildFileTarget(node, fsState.workspacePath),
            })
        }}
        onDragOver={(event) => {
          if (!canDropTo(workspacePath)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          setDropTargetPath(workspacePath)
        }}
        onDrop={(event) => {
          if (!draggingPath || !canDropTo(workspacePath)) return
          event.preventDefault()
          const sourcePath = draggingPath
          resetDragState()
          const name = sourcePath.split('/').pop()!
          if (!confirmDiaryPathChange(sourcePath, `${workspacePath}/${name}`)) return
          void moveEntry(sourcePath, workspacePath)
        }}
      >
        {visibleNodes(tree, filterFile).map((node) => (
          <FileTreeNodeView
            filterFile={filterFile}
            key={node.path}
            node={node}
            highlightedPath={highlightedPath}
            depth={0}
            draggingPath={draggingPath}
            dropTargetPath={dropTargetPath}
            onDirClick={handleDirClick}
            onFileClick={handleFileClick}
            onDragStart={handleDragStart}
            onDragEnd={resetDragState}
            onDirectoryDragOver={handleDirectoryDragOver}
            onDirectoryDrop={handleDirectoryDrop}
          />
        ))}
        {/* 根目录新建输入框 */}
        {editingPath === 'new-folder' && newFolderParent === workspacePath && (
          <InlineInput
            depth={0}
            icon={<IconFolder size={14} />}
            onConfirm={confirmNewFolder}
            onCancel={cancelEditing}
          />
        )}
        {editingPath === 'new-file' && newFolderParent === workspacePath && (
          <InlineInput
            depth={0}
            icon={<IconFile size={14} />}
            initialValue="未命名.md"
            onConfirm={confirmNewFile}
            onCancel={cancelEditing}
          />
        )}
      </div>
      <DriveFootprint root={workspacePath} />
    </div>
  )
}

/** 单个树节点 */
function FileTreeNodeView({
  node,
  filterFile,
  highlightedPath,
  depth,
  draggingPath,
  dropTargetPath,
  onDirClick,
  onFileClick,
  onDragStart,
  onDragEnd,
  onDirectoryDragOver,
  onDirectoryDrop,
}: {
  highlightedPath?: string | null
  node: FileTreeNode
  filterFile?: FileFilter
  depth: number
  draggingPath: string | null
  dropTargetPath: string | null
  onDirClick: (node: FileTreeNode) => void
  onFileClick: (node: FileTreeNode, toSide?: boolean) => void
  onDragStart: (node: FileTreeNode, event: DragEvent<HTMLDivElement>) => void
  onDragEnd: () => void
  onDirectoryDragOver: (node: FileTreeNode, event: DragEvent<HTMLDivElement>) => void
  onDirectoryDrop: (node: FileTreeNode, event: DragEvent<HTMLDivElement>) => void
}): React.ReactElement {
  const isDir = node.type === 'directory'
  const workspacePath = useFsStore((s) => s.workspacePath)
  const editingPath = useFsStore((s) => s.editingPath)
  const newFolderParent = useFsStore((s) => s.newFolderParent)
  const confirmRename = useFsStore((s) => s.confirmRename)
  const badge = useDiaryFileBadges((state) => state.badges[node.path])
  const confirmNewFolder = useFsStore((s) => s.confirmNewFolder)
  const confirmNewFile = useFsStore((s) => s.confirmNewFile)
  const cancelEditing = useFsStore((s) => s.cancelEditing)
  const setSelectedPath = useFsStore((s) => s.setSelectedPath)

  /** 重命名输入框（在此节点上） */
  const isRenaming = editingPath === node.path

  /** 新建文件夹输入框（在此目录的子节点列表中） */
  const isNewFolderHere = editingPath === 'new-folder' && newFolderParent === node.path
  const isNewFileHere = editingPath === 'new-file' && newFolderParent === node.path
  const errorText =
    node.loadError ??
    (node.symbolicLink?.error
      ? `${node.symbolicLink.error}${node.symbolicLink.rawTarget ? ` (${node.symbolicLink.rawTarget})` : ''}`
      : undefined)

  return (
    <div className="file-tree-node">
      {/* 节点行 */}
      <FileTreeRow
        node={node}
        depth={depth}
        selected={highlightedPath === node.path}
        className={`${isRenaming ? 'renaming' : ''} ${draggingPath === node.path ? 'dragging' : ''} ${dropTargetPath === node.path ? 'drop-target' : ''}`}
        draggable={!isRenaming}
        title={errorText ?? node.symbolicLink?.target ?? node.path}
        onDragStart={(event) => onDragStart(node, event)}
        onDragEnd={onDragEnd}
        onDragOver={(event) => {
          if (isDir) onDirectoryDragOver(node, event)
          else event.stopPropagation()
        }}
        onDrop={(event) => {
          if (isDir) onDirectoryDrop(node, event)
          else event.stopPropagation()
        }}
        onClick={(event) => {
          if (!isRenaming) {
            if (isDir) onDirClick(node)
            else
              onFileClick(node, isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey)
          }
        }}
        onFocus={() => setSelectedPath(node.path)}
        {...fileTreeMenuEvents(node, workspacePath, () => setSelectedPath(node.path))}
      >
        {node.symbolicLink && (
          <span aria-label="符号链接" title="符号链接">
            ↗
          </span>
        )}

        {/* 名称 */}
        {isRenaming ? (
          <InlineInputBox
            initialValue={node.name}
            onConfirm={async (name) => {
              const target = node.path.slice(0, node.path.lastIndexOf('/') + 1) + name
              if (!confirmDiaryPathChange(node.path, target)) {
                cancelEditing()
                return
              }
              await confirmRename(node.path, name)
            }}
            onCancel={cancelEditing}
          />
        ) : (
          <>
            {!isDir && <DriveMark node={node} />}
            <FileTreeDisplayName path={node.path} name={node.name} isDirectory={isDir} />
            <button
              type="button"
              className="drive-tree-more"
              aria-label={node.name + ' 更多操作'}
              onClick={(event) => {
                event.stopPropagation()
                setSelectedPath(node.path)
                useContextMenuStore
                  .getState()
                  .show(
                    buildKeyboardContextMenuInput(
                      buildFileTarget(node, workspacePath),
                      event.currentTarget,
                    ),
                  )
              }}
            >
              ⋯
            </button>
            {badge && (
              <span className={`diary-file-badge ${badge === 'AI 改' ? 'ai' : 'git'}`}>
                {badge}
              </span>
            )}
          </>
        )}
      </FileTreeRow>

      {errorText && (
        <div
          role="status"
          style={{
            paddingLeft: `${depth * 16 + 24}px`,
            fontSize: 12,
            color: 'var(--vscode-errorForeground, #f48771)',
            whiteSpace: 'normal',
          }}
        >
          {errorText}
        </div>
      )}

      {/* 子节点（展开时显示） */}
      {isDir && node.expanded && node.children && (
        <div className="file-tree-children">
          {visibleNodes(node.children, filterFile).map((child) => (
            <FileTreeNodeView
              filterFile={filterFile}
              key={child.path}
              highlightedPath={highlightedPath}
              node={child}
              depth={depth + 1}
              draggingPath={draggingPath}
              dropTargetPath={dropTargetPath}
              onDirClick={onDirClick}
              onFileClick={onFileClick}
              onDragStart={onDragStart}
              onDragEnd={onDragEnd}
              onDirectoryDragOver={onDirectoryDragOver}
              onDirectoryDrop={onDirectoryDrop}
            />
          ))}
          {/* 在此目录下新建文件夹 */}
          {isNewFolderHere && (
            <InlineInput
              depth={depth + 1}
              icon={<IconFolder size={14} />}
              onConfirm={confirmNewFolder}
              onCancel={cancelEditing}
            />
          )}
          {isNewFileHere && (
            <InlineInput
              depth={depth + 1}
              icon={<IconFile size={14} />}
              initialValue="未命名.md"
              onConfirm={confirmNewFile}
              onCancel={cancelEditing}
            />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 内联编辑输入框（独立行版本，用于新建文件夹）
 * 自动聚焦、Enter 确认、Escape 取消
 */
function InlineInput({
  depth,
  icon,
  initialValue = '',
  onConfirm,
  onCancel,
}: {
  depth: number
  icon: React.ReactNode
  initialValue?: string
  onConfirm: (name: string) => void | Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const [value, setValue] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const submittedRef = useRef(false)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = useCallback(() => {
    if (submittedRef.current) return
    const trimmed = value.trim()
    if (!trimmed) return
    submittedRef.current = true
    void onConfirm(value)
  }, [onConfirm, value])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        submittedRef.current = true
        onCancel()
      }
    },
    [submit, onCancel],
  )

  return (
    <div className="file-tree-item inline-editing" style={{ paddingLeft: `${depth * 16 + 8}px` }}>
      <span className="file-tree-icon">{icon}</span>
      <input
        ref={inputRef}
        className="file-tree-rename-input"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={submit}
      />
    </div>
  )
}

/**
 * 内联编辑输入框（内嵌在节点行中使用，用于重命名）
 * 自动聚焦、Enter 确认、Escape 取消
 */
function InlineInputBox({
  initialValue,
  onConfirm,
  onCancel,
}: {
  initialValue: string
  onConfirm: (name: string) => void | Promise<void>
  onCancel: () => void
}): React.ReactElement {
  const [value, setValue] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)
  const submittedRef = useRef(false)

  useEffect(() => {
    inputRef.current?.focus()
    // 选中文件名（不含扩展名）
    const dotIndex = initialValue.lastIndexOf('.')
    const selEnd = dotIndex > 0 ? dotIndex : initialValue.length
    inputRef.current?.setSelectionRange(0, selEnd)
  }, [initialValue])

  const submit = useCallback(() => {
    if (submittedRef.current) return
    const trimmed = value.trim()
    if (!trimmed) return
    submittedRef.current = true
    void onConfirm(value)
  }, [onConfirm, value])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        submit()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        submittedRef.current = true
        onCancel()
      }
    },
    [submit, onCancel],
  )

  return (
    <input
      ref={inputRef}
      className="file-tree-rename-input inline"
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={handleKeyDown}
      onBlur={submit}
    />
  )
}
