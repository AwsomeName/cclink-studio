import type { WorkspaceActivationRequest } from '@shared/ipc/workspace-state'
export interface CompanyActivation {
  change: NonNullable<WorkspaceActivationRequest['companySwitch']>
  committed: () => void
}
import { create } from 'zustand'
import { reconcileManuscriptDestination } from '../features/writing/documents'
import type { AppSettings } from '../../../shared/ipc/settings'
import type { FsCopyEntryResult, FsDirEntry, FsSearchWorkspaceResult } from '../../../shared/ipc/fs'
import {
  globalWorkspaceRef,
  localWorkspaceRef,
  workspaceRefKey,
} from '../../../shared/workspace-ref'
import {
  getWorkspaceStateOwnerKey,
  persistWorkspaceSectionNow,
  persistWorkspaceSection,
} from '../utils/workspace-state'
import {
  beginWorkspaceSwitchTrace,
  endWorkspaceSwitchTrace,
  traceSwitchStep,
  traceSwitchSyncStep,
  traceSwitchPaint,
  WorkspaceSwitchStepTimeoutError,
} from '../utils/workspace-switch-trace'
import {
  applyWorkspaceRuntimeTransition,
  beginWorkspaceRuntimeTransition,
  isWorkspaceRuntimeTransitionCurrent,
  prepareWorkspaceRuntimeTransition,
} from '../utils/workspace-transition'
import {
  filterExistingWorkspacePaths,
  getRecentWorkspacePaths,
  normalizeWorkspacePath,
  resolveWorkspaceCandidate,
  saveRecentWorkspaceFallback,
  updateRecentWorkspacePaths,
} from '../utils/workspace-paths'
import {
  findFileTreeNode,
  normalizeFileTreeState,
  prepareWorkspaceTree,
  type FileTreeNode,
  type WorkspaceTreeProjection,
} from '../utils/workspace-tree'
import { useOpenProjectsStore } from './open-projects-store'
import { useSettingsStore } from './settings-store'
import { isWorkspaceFile } from '@shared/tab-workspace'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
  useWorkspaceStore,
} from './workspace-store'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { parseLinkAuthRequired } from '@shared/linked-directory-access'
import {
  executeFileRelocationTransition,
  recoverPendingFileRelocations,
  type FileRelocationMove,
} from '../features/file-relocation/file-relocation-transition'

/** 链接目录授权缺失或失效时文件树节点显示的文案；toggleDir 据此改为发起重新授权而不是折叠。 */
export const LINK_AUTH_REQUIRED_TREE_MESSAGE =
  '链接目录的访问授权已失效或尚未授予，点击文件夹重新允许访问'

/** setWorkspace 的最新请求序号（模块级，用于丢弃过期的并发结果，避免竞态） */
let setWorkspaceSeq = 0
let refreshWorkspacePromise: Promise<void> | null = null
let refreshWorkspaceQueued = false

/** 提取父目录路径 */
function parentDir(filePath: string): string {
  const i = filePath.lastIndexOf('/')
  return i > 0 ? filePath.slice(0, i) : '/'
}

function hasPathSeparator(name: string): boolean {
  return name.includes('/') || name.includes('\\')
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function isPathWithin(root: string, path: string): boolean {
  return path === root || isWorkspaceFile(path, root)
}

function replacePathPrefix(
  path: string | null,
  oldPrefix: string,
  newPrefix: string,
): string | null {
  if (!path) return path
  if (path === oldPrefix) return newPrefix
  if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length)
  return path
}

/** 把任意错误归一化为用户可读文案，并友好化沙箱越界等常见错误 */
function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err)
  if (/not in allowed|路径不在允许范围内/i.test(raw)) {
    return '该目录不在允许访问的范围内，请选择用户主目录（~）下的工作空间文件夹'
  }
  if (/EEXIST|already exists|file exists/i.test(raw)) {
    return '目标文件夹中已存在同名文件或文件夹'
  }
  return raw
}

const FS_STORAGE_KEY = 'cclink-studio-fs-state'

function loadFsPanelState(): { expandedPaths: string[]; selectedPath: string | null } {
  try {
    if (typeof localStorage === 'undefined') return { expandedPaths: [], selectedPath: null }
    const raw = localStorage.getItem(FS_STORAGE_KEY)
    if (!raw) return { expandedPaths: [], selectedPath: null }
    const parsed = JSON.parse(raw) as { expandedPaths?: string[]; selectedPath?: string | null }
    return {
      expandedPaths: Array.isArray(parsed.expandedPaths)
        ? parsed.expandedPaths.filter(Boolean)
        : [],
      selectedPath: parsed.selectedPath ?? null,
    }
  } catch {
    return { expandedPaths: [], selectedPath: null }
  }
}

function saveFsPanelState(
  state: Pick<FsState, 'expandedPaths' | 'selectedPath'>,
  workspacePath?: string | null,
): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      FS_STORAGE_KEY,
      JSON.stringify({
        expandedPaths: state.expandedPaths,
        selectedPath: state.selectedPath,
      }),
    )
    persistWorkspaceSection(
      'fileTree',
      {
        expandedPaths: state.expandedPaths,
        selectedPath: state.selectedPath,
      },
      workspacePath,
    )
  } catch {
    // localStorage 可能不可用，忽略持久化失败。
  }
}

function applyExpandedFlags(nodes: FileTreeNode[], expandedPaths: Set<string>): FileTreeNode[] {
  let changed = false
  const nextNodes = nodes.map((node) => {
    const expanded = expandedPaths.has(node.path)
    const children = node.children
      ? applyExpandedFlags(node.children, expandedPaths)
      : node.children
    if (node.expanded === expanded && children === node.children) return node
    changed = true
    return { ...node, expanded, children }
  })
  return changed ? nextNodes : nodes
}

function updateDirectoryError(nodes: FileTreeNode[], path: string, error?: string): FileTreeNode[] {
  const next = nodes.map((node) => {
    if (node.path === path) {
      return node.loadError === error
        ? node
        : { ...node, loadError: error, ...(error ? { children: undefined } : {}) }
    }
    if (!node.children) return node
    const children = updateDirectoryError(node.children, path, error)
    return children === node.children ? node : { ...node, children }
  })
  return next.every((node, index) => node === nodes[index]) ? nodes : next
}

function reconcileDirectoryEntries(
  entries: FsDirEntry[],
  currentNodes: FileTreeNode[],
  expandedPaths: Set<string>,
): FileTreeNode[] {
  const currentByPath = new Map(currentNodes.map((node) => [node.path, node]))
  const nextNodes = entries.map((entry) => {
    const current = currentByPath.get(entry.path)
    const expanded = expandedPaths.has(entry.path)
    if (
      current &&
      current.name === entry.name &&
      current.type === entry.type &&
      current.extension === entry.extension &&
      JSON.stringify(current.symbolicLink) === JSON.stringify(entry.symbolicLink) &&
      current.expanded === expanded
    ) {
      return current
    }
    return {
      name: entry.name,
      path: entry.path,
      type: entry.type,
      extension: entry.extension,
      symbolicLink: entry.symbolicLink,
      children:
        current?.type === 'directory' &&
        JSON.stringify(current.symbolicLink) === JSON.stringify(entry.symbolicLink)
          ? current.children
          : undefined,
      expanded,
    }
  })
  return nextNodes.length === currentNodes.length &&
    nextNodes.every((node, index) => node === currentNodes[index])
    ? currentNodes
    : nextNodes
}

function replaceDirectoryChildren(
  nodes: FileTreeNode[],
  dirPath: string,
  children: FileTreeNode[],
): FileTreeNode[] {
  let changed = false
  const nextNodes = nodes.map((node) => {
    if (node.path === dirPath) {
      if (node.children === children && node.loading !== true) return node
      changed = true
      return { ...node, children, loading: false }
    }
    if (!node.children) return node
    const nextChildren = replaceDirectoryChildren(node.children, dirPath, children)
    if (nextChildren === node.children) return node
    changed = true
    return { ...node, children: nextChildren }
  })
  return changed ? nextNodes : nodes
}

function sortFileTreeNodes(nodes: FileTreeNode[]): FileTreeNode[] {
  return [...nodes].sort((left, right) => {
    if (left.type !== right.type) return left.type === 'directory' ? -1 : 1
    return left.name.localeCompare(right.name)
  })
}

function rebaseFileTreeNode(
  node: FileTreeNode,
  sourcePath: string,
  targetPath: string,
): FileTreeNode {
  const path = replacePathPrefix(node.path, sourcePath, targetPath) ?? node.path
  const children = node.children?.map((child) => rebaseFileTreeNode(child, sourcePath, targetPath))
  if (path === node.path && children === node.children) return node
  return {
    ...node,
    name: node.path === sourcePath ? baseName(targetPath) : node.name,
    path,
    children,
  }
}

function removeFileTreeNode(
  nodes: FileTreeNode[],
  sourcePath: string,
): { nodes: FileTreeNode[]; removed: FileTreeNode | null } {
  let removed: FileTreeNode | null = null
  const next: FileTreeNode[] = []
  for (const node of nodes) {
    if (node.path === sourcePath) {
      removed = node
      continue
    }
    if (!removed && node.children) {
      const childResult = removeFileTreeNode(node.children, sourcePath)
      if (childResult.removed) {
        removed = childResult.removed
        next.push({ ...node, children: childResult.nodes })
        continue
      }
    }
    next.push(node)
  }
  return { nodes: removed ? next : nodes, removed }
}

function insertFileTreeNode(
  nodes: FileTreeNode[],
  parentPath: string,
  workspacePath: string,
  node: FileTreeNode,
): FileTreeNode[] {
  if (parentPath === workspacePath) {
    if (nodes.some((candidate) => candidate.path === node.path)) return nodes
    return sortFileTreeNodes([...nodes, node])
  }
  let changed = false
  const next = nodes.map((candidate) => {
    if (candidate.path === parentPath) {
      if (!candidate.children || candidate.children.some((child) => child.path === node.path)) {
        return candidate
      }
      changed = true
      return { ...candidate, children: sortFileTreeNodes([...candidate.children, node]) }
    }
    if (!candidate.children) return candidate
    const children = insertFileTreeNode(candidate.children, parentPath, workspacePath, node)
    if (children === candidate.children) return candidate
    changed = true
    return { ...candidate, children }
  })
  return changed ? next : nodes
}

function projectFileTreeRelocation(
  tree: FileTreeNode[],
  workspacePath: string,
  move: FileRelocationMove,
): FileTreeNode[] {
  if (findFileTreeNode(tree, move.targetPath)) return tree
  const sourceParent = parentDir(move.sourcePath)
  const targetParent = parentDir(move.targetPath)
  if (sourceParent === targetParent) {
    const rebase = (nodes: FileTreeNode[]): FileTreeNode[] =>
      sortFileTreeNodes(
        nodes.map((node) =>
          node.path === move.sourcePath
            ? rebaseFileTreeNode(node, move.sourcePath, move.targetPath)
            : node.children
              ? { ...node, children: rebase(node.children) }
              : node,
        ),
      )
    return rebase(tree)
  }

  const removed = removeFileTreeNode(tree, move.sourcePath)
  if (!removed.removed) return tree
  const relocated = rebaseFileTreeNode(removed.removed, move.sourcePath, move.targetPath)
  return insertFileTreeNode(removed.nodes, targetParent, workspacePath, relocated)
}

export type { FileTreeNode } from '../utils/workspace-tree'

export interface FileClipboardEntry {
  revision?: Promise<number>
  workspacePath: string
  path: string
  name: string
  fileType: 'file' | 'directory'
}

interface FsState {
  /** 当前工作区根路径 */
  workspacePath: string | null
  /** 目录树根节点 */
  tree: FileTreeNode[]
  /** 正在加载 */
  loading: boolean
  /** 正在弹出文件夹选择对话框（防重入 + 按钮禁用） */
  picking: boolean
  /** 正在切换到的本地项目；与 Agent 运行状态相互独立 */
  switchingPath: string | null
  /** 错误信息 */
  error: string | null
  /** 文件操作错误，不影响工作区加载态 */
  operationError: string | null
  /** 内联编辑状态：null = 未编辑，'new-folder'/'new-file' = 正在新建，path = 正在重命名该节点 */
  editingPath: string | null
  /** 新建文件/文件夹的目标父目录 */
  newFolderParent: string | null
  /** 已展开目录路径（用于重启后恢复文件树展开状态） */
  expandedPaths: string[]
  /** 当前选中的文件/目录路径 */
  selectedPath: string | null
  /** 本次工作空间内的选中请求序号。恢复历史选择时归零，重复定位同一路径也要滚回视野。 */
  selectionRevision: number
  /** 文件树失焦后仍保留的最后选中项，用作草稿首次保存的默认位置；不持久化 */
  lastSelectedPath: string | null
  /** 会话内文件剪贴板；实际写磁盘只发生在 pasteClipboardEntry。 */
  clipboardEntry: FileClipboardEntry | null
  /** 最近打开的工作空间路径（工程侧仍是 workspace） */
  recentWorkspacePaths: string[]
  /** 链接目录授权成功的次数；依赖链接目录的监听与读取据此重试 */
  linkGrantVersion: number

  // --- Actions ---
  /** 设置工作区路径并加载根目录；返回是否成功（失败时回滚到原工作区，silent 不报错） */
  setWorkspace: (
    path: string,
    options?: {
      silent?: boolean
      restoredFileTree?: unknown
      persistPanelState?: boolean
      commitGuard?: () => boolean
    },
  ) => Promise<boolean>
  /** 启动时确认工作空间；运行态统一由 WorkspaceBootstrap 读取快照后恢复。 */
  initWorkspace: (
    workspacePath?: string | null,
    settings?: AppSettings | null,
  ) => Promise<string | null>
  /** 弹出文件夹选择对话框选择工作区，成功后持久化 */
  /** `defaultPath` starts the system picker at a folder, e.g. 文件夹标签「作为项目打开」. */
  openWorkspacePicker: (options?: { defaultPath?: string; title?: string }) => Promise<boolean>
  /** 切换到最近打开过的工作区路径 */
  openRecentWorkspace: (
    path: string,
    generation?: number,
    company?: CompanyActivation,
  ) => Promise<boolean>
  /** 切换到未归档，回到隐藏系统工作空间 */
  closeWorkspace: () => Promise<void>
  /** 刷新指定目录 */
  refreshDir: (dirPath: string) => Promise<boolean>
  /** 刷新整个工作区文件树，并恢复已展开目录 */
  refreshWorkspace: () => Promise<void>
  /** 展开/折叠目录 */
  toggleDir: (dirPath: string) => Promise<void>
  /** 由主进程弹窗确认后授权工作区内的链接目录；成功后重新加载该目录及其已展开子目录 */
  authorizeLinkedDirectory: (linkPath: string) => Promise<boolean>
  /** 设置当前选中路径 */
  setSelectedPath: (path: string | null) => void
  /** 搜索文件 */
  searchFiles: (
    query: string,
    requestId: string,
    scope?: 'current' | 'registered',
  ) => Promise<FsSearchWorkspaceResult>
  /** 进入内联编辑模式（新建文件/文件夹 或 重命名节点） */
  startEditing: (
    editPath: string | 'new-folder' | 'new-file',
    parentForNewFolder?: string | null,
  ) => void
  /** 退出内联编辑模式 */
  cancelEditing: () => void
  /** 清除文件操作错误 */
  clearOperationError: () => void
  /** 确认重命名 */
  confirmRename: (oldPath: string, newName: string) => Promise<boolean>
  /** 将文件或目录记录为待复制资源。 */
  copyEntryToClipboard: (entry: FileClipboardEntry) => Promise<void>
  /** 将待复制资源粘贴到目录目标，或文件目标的父目录。 */
  pasteClipboardEntry: (
    targetPath: string,
    targetType: 'file' | 'directory',
  ) => Promise<(FsCopyEntryResult & { count?: number; errors?: string[] }) | null>
  /** 把文件或目录移动到当前工作空间内的目标目录。 */
  moveEntry: (sourcePath: string, targetDir: string) => Promise<boolean>
  /** 确认新建文件夹（从 state.newFolderParent 读取父目录） */
  confirmNewFolder: (name: string) => Promise<void>
  /** 确认新建文件（从 state.newFolderParent 读取父目录） */
  confirmNewFile: (name: string) => Promise<void>
  /** 从主进程 WorkspaceState 恢复文件树展开/选中状态 */
  hydrateFromWorkspaceState: (value: unknown) => void
}

type FsStateGetter = () => FsState
type FsStateSetter = (partial: Partial<FsState> | ((state: FsState) => Partial<FsState>)) => void

export function emptyWorkspaceTree(
  restored?: { expandedPaths: string[]; selectedPath: string | null } | null,
) {
  return {
    workspacePath: null,
    tree: [],
    expandedPaths: restored?.expandedPaths ?? [],
    selectedPath: restored?.selectedPath ?? null,
    lastSelectedPath: restored?.selectedPath ?? null,
    selectionRevision: 0,
    editingPath: null,
    newFolderParent: null,
    operationError: null,
  }
}

function commitPreparedWorkspaceTree(prepared: WorkspaceTreeProjection, set: FsStateSetter): void {
  set((state) => ({
    workspacePath: prepared.path,
    tree: prepared.tree,
    editingPath: null,
    newFolderParent: null,
    lastSelectedPath: prepared.selectedPath,
    expandedPaths: prepared.expandedPaths,
    selectedPath: prepared.selectedPath,
    selectionRevision: 0,
    recentWorkspacePaths: updateRecentWorkspacePaths(state.recentWorkspacePaths, prepared.path),
  }))
}

async function finishPreparedWorkspaceTree(
  prepared: WorkspaceTreeProjection,
  get: FsStateGetter,
  set: FsStateSetter,
  persistPanelState = true,
): Promise<void> {
  saveRecentWorkspaceFallback(get().recentWorkspacePaths)
  if (persistPanelState) {
    saveFsPanelState(
      { expandedPaths: get().expandedPaths, selectedPath: get().selectedPath },
      prepared.path,
    )
  }
  await restoreExpandedDirs(prepared.path, get, set)
}

async function recoverRestoredWorkspace(path: string) {
  if (typeof window.cclinkStudio.fs.listPendingFileRelocations === 'function') {
    await recoverPendingFileRelocations(path).catch((error) =>
      console.warn('[FileRelocation] 工作空间恢复失败', error),
    )
  }
}

/** 切换收尾：恢复未完成的文件移动、等界面首帧，再结束这次切换轨迹。 */
async function finishWorkspaceSwitchTrace(
  switchId: string,
  restoredPath: string | null,
  outcome: 'succeeded' | 'failed' | 'cancelled',
  detail?: string,
): Promise<void> {
  try {
    if (restoredPath) {
      await traceSwitchStep('恢复未完成的文件移动', () => recoverRestoredWorkspace(restoredPath), {
        timeoutMs: null,
      })
    }
    if (outcome === 'succeeded') traceSwitchPaint()
  } finally {
    endWorkspaceSwitchTrace(switchId, outcome, detail)
  }
}

export function fileTreeRelocationProjection(workspacePath: string, expandTarget?: string) {
  let parents = new Set<string>()
  return {
    applyFileSystemProjection(moves: FileRelocationMove[]) {
      parents = new Set(
        moves
          .flatMap((move) => [parentDir(move.sourcePath), parentDir(move.targetPath)])
          // My Space may move files to or from elsewhere on this Mac (ADR 0060); the tree only
          // shows, refreshes and verifies folders of this workspace.
          .filter((path) => path === workspacePath || path.startsWith(workspacePath + '/')),
      )
      useFsStore.setState((state) => {
        const tree = moves.reduce(
          (current, move) => projectFileTreeRelocation(current, workspacePath, move),
          state.tree,
        )
        const rebase = (path: string | null) =>
          moves.reduce<string | null>(
            (value, move) => replacePathPrefix(value, move.sourcePath, move.targetPath),
            path,
          )
        const expandedPaths = new Set(state.expandedPaths.map((path) => rebase(path)!))
        if (expandTarget) expandedPaths.add(expandTarget)
        return {
          tree,
          expandedPaths: [...expandedPaths],
          selectedPath: rebase(state.selectedPath),
          lastSelectedPath: rebase(state.lastSelectedPath),
        }
      })
    },
    async verifyFileSystemProjection() {
      // Refresh a visible ancestor too when the Agent created nested destination directories.
      for (const parent of [...parents]) {
        let ancestor = parent
        while (
          ancestor !== workspacePath &&
          !findFileTreeNode(useFsStore.getState().tree, ancestor)
        ) {
          const next = parentDir(ancestor)
          if (!next || next === ancestor) break
          ancestor = next
        }
        parents.add(ancestor)
      }
      const result = await Promise.all(
        [...parents].map((path) => useFsStore.getState().refreshDir(path)),
      )
      return result.every(Boolean)
    },
    async persistFileSystemProjection() {
      const { expandedPaths, selectedPath } = useFsStore.getState()
      saveFsPanelState({ expandedPaths, selectedPath }, workspacePath)
      await persistWorkspaceSectionNow('fileTree', { expandedPaths, selectedPath }, workspacePath)
    },
  }
}

// A completed disk operation still belongs to its original workspace. Only
// its current activation can update the visible tree and the next snapshot.
function captureTreeProjection(get: FsStateGetter) {
  const target = captureActiveWorkspaceTarget()
  const root = get().workspacePath
  return () => get().workspacePath === root && isWorkspaceTargetCurrent(target)
}

async function createTreeEntry(
  kind: 'file' | 'directory',
  name: string,
  get: FsStateGetter,
  set: FsStateSetter,
) {
  const current = captureTreeProjection(get)
  const { workspacePath: root, newFolderParent: parent } = get()
  const label = kind === 'directory' ? '新建文件夹' : '新建文件'
  name = name.trim()
  if (!name || !parent || !root || !isPathWithin(root, parent) || !current()) return
  if (hasPathSeparator(name) || name === '.' || name === '..') {
    set({ operationError: label + '失败: 文件名不能包含路径分隔符' })
    return
  }
  const path = parent === '/' ? '/' + name : parent + '/' + name
  set({ editingPath: null, newFolderParent: null })
  try {
    const fs = window.cclinkStudio.fs
    if (kind === 'directory') await fs.mkdir(path)
    else await fs.createFile(path)
    if (!current()) return
    reconcileManuscriptDestination(root, path)
    await get().refreshDir(parent)
    if (!current()) return
    set({ operationError: null })
    if (kind === 'file') get().setSelectedPath(path)
  } catch (err) {
    if (current()) set({ operationError: label + '失败: ' + describeError(err) })
  }
}

const initialFsPanelState = loadFsPanelState()

async function activateResolvedLocalWorkspace({
  path,
  generation,
  get,
  set,
  entryPolicy,
  company,
}: {
  company?: CompanyActivation
  path: string
  generation: number
  get: FsStateGetter
  set: FsStateSetter
  entryPolicy: 'picker' | 'recent'
}): Promise<(WorkspaceTreeProjection & { relocatedFromPaths?: string[] }) | null> {
  const transition = await prepareWorkspaceRuntimeTransition(localWorkspaceRef(path), {
    generation,
    recoveringFrom: company?.change.previous ?? undefined,
  })
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return null
  set({ loading: true })
  const prepared = await traceSwitchStep('读取目标项目文件树', () =>
    prepareWorkspaceTree(path, transition.snapshot?.sections.fileTree, get()),
  )
  if (!isWorkspaceRuntimeTransitionCurrent(generation)) return null
  const applied = await applyWorkspaceRuntimeTransition(transition, {
    companySwitch: company?.change,
    commitProjection: () => {
      company?.committed()
      commitPreparedWorkspaceTree(prepared, set)
    },
  })

  if (!applied) {
    const source = entryPolicy === 'picker' ? '所选项目' : '最近项目'
    console.warn(`[FsStore] 打开${source}失败：工作台运行时切换未能应用`, { path })
    return null
  }
  return { ...prepared, relocatedFromPaths: transition.snapshot?.relocatedFromPaths }
}

export const useFsStore = create<FsState>((set, get) => ({
  workspacePath: null,
  tree: [],
  loading: false,
  picking: false,
  switchingPath: null,
  error: null,
  operationError: null,
  editingPath: null,
  newFolderParent: null,
  expandedPaths: initialFsPanelState.expandedPaths,
  selectedPath: initialFsPanelState.selectedPath,
  selectionRevision: 0,
  lastSelectedPath: initialFsPanelState.selectedPath,
  clipboardEntry: null,
  recentWorkspacePaths: [],
  linkGrantVersion: 0,

  setWorkspace: async (path, options) => {
    const seq = ++setWorkspaceSeq
    set({
      loading: true,
      error: null,
      operationError: null,
    })
    try {
      const prepared = await prepareWorkspaceTree(path, options?.restoredFileTree, get())
      if (seq !== setWorkspaceSeq) return false
      if (options?.commitGuard?.() === false) {
        set({ loading: false })
        return false
      }
      commitPreparedWorkspaceTree(prepared, set)
      await finishPreparedWorkspaceTree(prepared, get, set, options?.persistPanelState !== false)
      if (seq === setWorkspaceSeq) set({ loading: false })
      return true
    } catch (err) {
      if (seq !== setWorkspaceSeq) return false
      set({
        loading: false,
        // silent（如启动恢复）不向用户报错，避免启动时闪现红错
        ...(options?.silent ? {} : { error: describeError(err) }),
      })
      return false
    }
  },

  initWorkspace: async (workspacePath, settingsOverride) => {
    try {
      const settings = settingsOverride ?? (await window.cclinkStudio.settings.getAll())
      const workspaceStatePaths = await window.cclinkStudio.workspaceState
        .listLocalWorkspaces(getWorkspaceStateOwnerKey())
        .then((workspaces) => workspaces.map((workspace) => workspace.workspacePath))
        .catch(() => [])
      const recentWorkspacePaths = await filterExistingWorkspacePaths(
        getRecentWorkspacePaths(settings, workspaceStatePaths),
      )
      const settingsRecentWorkspacePaths = Array.isArray(settings.recentWorkspacePaths)
        ? settings.recentWorkspacePaths
        : []
      set({ recentWorkspacePaths })
      saveRecentWorkspaceFallback(recentWorkspacePaths)
      if (
        recentWorkspacePaths.length > 0 &&
        JSON.stringify(recentWorkspacePaths) !== JSON.stringify(settingsRecentWorkspacePaths)
      ) {
        void window.cclinkStudio.settings.set({ recentWorkspacePaths }).catch(() => {})
      }
      const last =
        workspacePath === undefined
          ? normalizeWorkspacePath(settings.lastWorkspacePath)
          : workspacePath
      // Read the tree as a candidate. A rejected activation must not publish it.
      const prepared = last
        ? await prepareWorkspaceTree(last, { expandedPaths: [], selectedPath: null }, get()).catch(
            () => null,
          )
        : null
      const path = prepared?.path ?? null
      const activeResult = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
        path,
        'restore',
      )
      if (!activeResult.success || !activeResult.activeWorkspace)
        throw new Error(activeResult.error || '主进程无法绑定工作空间')
      if (prepared) commitPreparedWorkspaceTree(prepared, set)
      else set(emptyWorkspaceTree())
      useWorkspaceStore
        .getState()
        .commitActiveWorkspace(
          path ? localWorkspaceRef(path) : globalWorkspaceRef(),
          activeResult.activeWorkspace.generation,
        )
      // The bootstrap reads the persisted snapshot only after activation.
      if (!prepared || !last) return null
      saveRecentWorkspaceFallback(get().recentWorkspacePaths)
      const canonicalRecentPaths = updateRecentWorkspacePaths(get().recentWorkspacePaths, last)
      set({ recentWorkspacePaths: canonicalRecentPaths })
      await window.cclinkStudio.settings
        .set({ recentWorkspacePaths: canonicalRecentPaths })
        .catch(() => {})
      return last
    } catch (error) {
      console.warn('[FsStore] 工作区与最近项目恢复失败:', error)
      set(emptyWorkspaceTree())
      const fallback = await window.cclinkStudio.workspaceState.setActiveLocalWorkspace(
        null,
        'restore',
      )
      if (!fallback.success || !fallback.activeWorkspace)
        throw Error('工作空间恢复失败，请重新打开')
      useWorkspaceStore
        .getState()
        .commitActiveWorkspace(globalWorkspaceRef(), fallback.activeWorkspace.generation)
      return null
    }
  },

  openWorkspacePicker: async (options) => {
    if (get().picking || get().loading || get().switchingPath) return false
    const generation = beginWorkspaceRuntimeTransition()
    let restoredPath: string | null = null
    let pickerSwitchId: string | null = null
    let pickerOutcome: 'succeeded' | 'failed' | 'cancelled' = 'cancelled'
    let pickerDetail: string | undefined
    set({ picking: true, error: null, operationError: null })
    try {
      const result = await window.cclinkStudio.dialog.showOpenDialog({
        selectDirectory: true,
        title: options?.title ?? '选择项目文件夹',
        ...(options?.defaultPath ? { defaultPath: options.defaultPath } : {}),
      })
      if (result.canceled || result.filePaths.length === 0) return false
      const path = await resolveWorkspaceCandidate(result.filePaths[0]!)
      if (!isWorkspaceRuntimeTransitionCurrent(generation)) return false
      if (!path) {
        console.warn('[FsStore] 打开所选项目失败：路径不存在、不可访问或不受支持', {
          selectedPath: result.filePaths[0],
        })
        set({ error: '无法打开所选工作空间' })
        return false
      }
      set({ switchingPath: path })
      pickerSwitchId = beginWorkspaceSwitchTrace('从选择器打开项目', path)
      const prepared = await activateResolvedLocalWorkspace({
        path,
        generation,
        get,
        set,
        entryPolicy: 'picker',
      })
      if (!prepared) return false
      await traceSwitchStep('展开目标项目目录', () =>
        finishPreparedWorkspaceTree(prepared, get, set),
      )
      pickerOutcome = 'succeeded'
      restoredPath = prepared.path
      useOpenProjectsStore.getState().addProject(path)
      for (const previousPath of prepared.relocatedFromPaths ?? []) {
        if (previousPath !== path) {
          useOpenProjectsStore.getState().replaceMovedWorkspace(previousPath, path)
        }
      }
      const recentWorkspacePaths = prepared.relocatedFromPaths?.length
        ? get().recentWorkspacePaths.filter((p) => !prepared.relocatedFromPaths!.includes(p))
        : get().recentWorkspacePaths
      if (recentWorkspacePaths !== get().recentWorkspacePaths) set({ recentWorkspacePaths })
      saveRecentWorkspaceFallback(recentWorkspacePaths)
      const r = await window.cclinkStudio.settings.set({
        recentWorkspacePaths,
      })
      // 持久化失败不阻断当前会话（workspacePath 已生效），仅提示下次不会记住
      if (!r.success) {
        set({ error: '无法记住此工作空间，下次启动需重新选择' })
      }
      return true
    } catch (err) {
      console.error('[FsStore] 打开所选项目失败:', err)
      pickerOutcome = 'failed'
      pickerDetail = describeError(err)
      set({ error: describeError(err) })
      return false
    } finally {
      set({ loading: false, picking: false, switchingPath: null })
      if (pickerSwitchId) {
        await finishWorkspaceSwitchTrace(pickerSwitchId, restoredPath, pickerOutcome, pickerDetail)
      } else if (restoredPath) {
        await recoverRestoredWorkspace(restoredPath)
      }
    }
  },

  openRecentWorkspace: async (path, requestedGeneration, company) => {
    if (
      requestedGeneration !== undefined &&
      !isWorkspaceRuntimeTransitionCurrent(requestedGeneration)
    )
      return false
    if (!path || useWorkspaceStore.getState().committing) return false
    if (
      !company &&
      path === get().workspacePath &&
      useWorkspaceStore.getState().activeWorkspaceRef.kind === 'local'
    ) {
      // Explicitly staying in the current project also supersedes pending discovery.
      if (requestedGeneration === undefined) beginWorkspaceRuntimeTransition()
      return true
    }
    if (get().picking || get().loading || get().switchingPath) {
      set({ error: '另一个项目正在切换，请稍候' })
      return false
    }

    let restoredPath: string | null = null
    let outcome: 'succeeded' | 'failed' | 'cancelled' = 'cancelled'
    let outcomeDetail: string | undefined
    let released = false
    const switchId = beginWorkspaceSwitchTrace('切换本地项目', path)
    set({ switchingPath: path, error: null, operationError: null })
    try {
      const generation = requestedGeneration ?? beginWorkspaceRuntimeTransition()
      const resolution = await traceSwitchStep('确认项目目录', () =>
        window.cclinkStudio.workspaceState.resolveLocalWorkspace(path),
      ).catch((error: unknown) => {
        if (error instanceof WorkspaceSwitchStepTimeoutError) throw error
        return {
          valid: false as const,
          workspacePath: null,
          error: describeError(error),
        }
      })
      const resolvedPath = resolution.valid ? resolution.workspacePath : null
      if (!resolvedPath || !isWorkspaceRuntimeTransitionCurrent(generation)) {
        if (!resolvedPath) {
          const resolutionError = 'error' in resolution ? resolution.error : undefined
          const missing = /ENOENT|ENOTDIR|no such file|not a directory/i.test(resolutionError ?? '')
          outcome = 'failed'
          outcomeDetail = resolutionError
          console.warn('[FsStore] 打开最近项目失败，保留项目条目', {
            path,
            error: resolutionError,
          })
          set({
            error: missing
              ? '该工作空间路径已不存在或已移动，项目仍保留；请从新位置重新打开或手动关闭'
              : resolutionError || '本地工作空间打开失败，项目仍保留',
          })
        }
        return false
      }
      const prepared = await activateResolvedLocalWorkspace({
        path: resolvedPath,
        generation,
        get,
        set,
        entryPolicy: 'recent',
        company,
      })
      if (!prepared) return false
      restoredPath = prepared.path
      traceSwitchSyncStep('加入项目条', () => {
        useOpenProjectsStore.getState().addProject(resolvedPath)
        for (const previousPath of prepared.relocatedFromPaths ?? []) {
          if (previousPath !== resolvedPath) {
            useOpenProjectsStore.getState().replaceMovedWorkspace(previousPath, resolvedPath)
          }
        }
        if (prepared.relocatedFromPaths?.length) {
          const filtered = get().recentWorkspacePaths.filter(
            (p) => !prepared.relocatedFromPaths!.includes(p),
          )
          if (filtered.length !== get().recentWorkspacePaths.length) {
            set({ recentWorkspacePaths: filtered })
            saveRecentWorkspaceFallback(filtered)
          }
        }
      })
      // The project is on screen. Expanding folders and saving the recent list must not keep
      // the window in its switching state; tree reads stop by themselves on another switch.
      released = true
      if (get().switchingPath === path) set({ loading: false, switchingPath: null })
      await Promise.all([
        traceSwitchStep('展开目标项目目录', () => finishPreparedWorkspaceTree(prepared, get, set)),
        traceSwitchStep('保存最近项目', () =>
          window.cclinkStudio.settings.set({ recentWorkspacePaths: get().recentWorkspacePaths }),
        ).catch(() => {}),
      ])
      outcome = 'succeeded'
      return true
    } catch (err) {
      console.error('[FsStore] 打开最近项目失败:', { path, error: err })
      outcome = 'failed'
      outcomeDetail = describeError(err)
      set({ error: describeError(err) })
      return false
    } finally {
      if (!released && get().switchingPath === path) {
        set({ loading: false, switchingPath: null })
      }
      await finishWorkspaceSwitchTrace(switchId, restoredPath, outcome, outcomeDetail)
    }
  },

  closeWorkspace: async () => {
    const currentPath = get().workspacePath
    const activeWorkspaceRef = useWorkspaceStore.getState().activeWorkspaceRef
    if (!currentPath && activeWorkspaceRef.kind !== 'remote') return
    if (get().picking || get().loading || get().switchingPath) {
      set({ error: '另一个项目正在切换，请稍候' })
      return
    }

    const switchingToken = currentPath ?? workspaceRefKey(activeWorkspaceRef) ?? 'remote-workspace'
    const closeSwitchId = beginWorkspaceSwitchTrace('关闭当前项目', switchingToken)
    let closeOutcome: 'succeeded' | 'failed' | 'cancelled' = 'cancelled'
    let closeDetail: string | undefined
    set({ loading: true, switchingPath: switchingToken, error: null, operationError: null })
    if (currentPath) {
      saveFsPanelState(
        { expandedPaths: get().expandedPaths, selectedPath: get().selectedPath },
        currentPath,
      )
    }

    try {
      const generation = beginWorkspaceRuntimeTransition()
      const transition = await prepareWorkspaceRuntimeTransition(globalWorkspaceRef(), {
        generation,
      })
      if (!isWorkspaceRuntimeTransitionCurrent(generation)) {
        set({ loading: false })
        return
      }
      const restoredFileTree = normalizeFileTreeState(transition.snapshot?.sections.fileTree)
      if (
        !(await applyWorkspaceRuntimeTransition(transition, {
          commitProjection: () => set(emptyWorkspaceTree(restoredFileTree)),
        }))
      ) {
        return
      }
      saveFsPanelState(
        { expandedPaths: get().expandedPaths, selectedPath: get().selectedPath },
        null,
      )
      saveRecentWorkspaceFallback(get().recentWorkspacePaths)
      await traceSwitchStep('保存最近项目', () =>
        window.cclinkStudio.settings.set({
          recentWorkspacePaths: get().recentWorkspacePaths,
        }),
      ).catch(() => {})
      closeOutcome = 'succeeded'
    } catch (err) {
      closeOutcome = 'failed'
      closeDetail = describeError(err)
      set({ loading: false, error: describeError(err) })
    } finally {
      if (get().switchingPath === switchingToken) {
        set({ loading: false, switchingPath: null })
      }
      await finishWorkspaceSwitchTrace(closeSwitchId, null, closeOutcome, closeDetail)
    }
  },

  refreshDir: async (dirPath) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    try {
      if (!workspacePath || !isPathWithin(workspacePath, dirPath)) return false
      let showHidden: boolean
      let entries: FsDirEntry[]
      do {
        showHidden = useSettingsStore.getState().settings.showHiddenFiles
        entries = await window.cclinkStudio.fs.readDir(dirPath)
        if (!current()) return false
        // 读取期间切换了隐藏文件，结果按旧设置过滤，不能覆盖新的文件树。
      } while (showHidden !== useSettingsStore.getState().settings.showHiddenFiles)
      set((state) => {
        const currentChildren =
          dirPath === state.workspacePath
            ? state.tree
            : (findFileTreeNode(state.tree, dirPath)?.children ?? [])
        const newChildren = reconcileDirectoryEntries(
          entries,
          currentChildren,
          new Set(state.expandedPaths),
        )
        const tree =
          dirPath === state.workspacePath
            ? newChildren
            : replaceDirectoryChildren(state.tree, dirPath, newChildren)
        return { tree: updateDirectoryError(tree, dirPath) }
      })
      return true
    } catch (err) {
      if (current()) {
        const linkPath = parseLinkAuthRequired(err)
        // 授权失效时把提示挂在链接节点本身：子目录随之收起，点击链接节点即可重新授权
        const errorPath =
          linkPath && findFileTreeNode(get().tree, linkPath)?.symbolicLink ? linkPath : dirPath
        set((state) => ({
          tree: updateDirectoryError(
            state.tree,
            errorPath,
            linkPath ? LINK_AUTH_REQUIRED_TREE_MESSAGE : describeError(err),
          ),
        }))
      }
      console.warn('[fs-store] refreshDir 失败:', dirPath, err)
      return false
    }
  },

  refreshWorkspace: async () => {
    if (refreshWorkspacePromise) {
      refreshWorkspaceQueued = true
      return refreshWorkspacePromise
    }
    refreshWorkspacePromise = (async () => {
      do {
        refreshWorkspaceQueued = false
        const current = captureTreeProjection(get)
        const workspacePath = get().workspacePath
        if (!workspacePath) return
        await get().refreshDir(workspacePath)
        if (!current()) continue
        await restoreExpandedDirs(workspacePath, get, set, true)
      } while (refreshWorkspaceQueued)
    })().finally(() => {
      refreshWorkspacePromise = null
    })
    return refreshWorkspacePromise
  },

  toggleDir: async (dirPath) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    if (!workspacePath || !isPathWithin(workspacePath, dirPath)) return
    let before = findFileTreeNode(get().tree, dirPath)
    if (!before?.expanded && before?.symbolicLink?.error) {
      // 链接目标可能事后已修复（目标目录建好/软链重建）：先重读父目录拿最新链接状态，
      // 避免点击时直接抛出缓存的悬空错误、永远显示旧的「链接目标不存在」
      await get().refreshDir(parentDir(dirPath))
      if (!current()) return
      before = findFileTreeNode(get().tree, dirPath)
    }
    if (
      before?.expanded &&
      before.symbolicLink &&
      before.loadError === LINK_AUTH_REQUIRED_TREE_MESSAGE
    ) {
      // 恢复展开状态时授权已失效：点击应重新授权，而不是把节点折叠掉
      await get().authorizeLinkedDirectory(dirPath)
      return
    }
    if (!before?.expanded && before?.symbolicLink) {
      try {
        if (before.symbolicLink.error) throw new Error(before.symbolicLink.error)
        if (!(await window.cclinkStudio.fs.authorizeLinkedDirectory(dirPath))) return
        if (!current()) return
        set((state) => ({ linkGrantVersion: state.linkGrantVersion + 1 }))
      } catch (error) {
        if (current()) {
          set((state) => ({
            tree: updateDirectoryError(state.tree, dirPath, describeError(error)),
          }))
        }
        return
      }
    }
    let nextExpandedPaths = get().expandedPaths
    let found = false
    const findAndToggle = (nodes: FileTreeNode[]): FileTreeNode[] =>
      nodes.map((node) => {
        if (node.path === dirPath) {
          found = true
          const expanded = !node.expanded
          const current = new Set(get().expandedPaths)
          if (expanded) current.add(dirPath)
          else current.delete(dirPath)
          nextExpandedPaths = Array.from(current)
          return { ...node, expanded }
        }
        if (node.children) {
          return { ...node, children: findAndToggle(node.children) }
        }
        return node
      })

    set((state) => ({ tree: findAndToggle(state.tree), expandedPaths: nextExpandedPaths }))
    if (found) {
      saveFsPanelState(
        { expandedPaths: nextExpandedPaths, selectedPath: get().selectedPath },
        get().workspacePath,
      )
    }

    // 刚展开且从未加载过子节点（children===undefined）才加载
    // 区分"未加载"(undefined) 与 "加载过但为空目录"([])，避免空目录每次展开都重读
    const node = findFileTreeNode(get().tree, dirPath)
    if (node?.expanded && (node.children === undefined || node.loadError || node.symbolicLink)) {
      await get().refreshDir(dirPath)
    }
  },

  authorizeLinkedDirectory: async (linkPath) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    if (!workspacePath) return false
    try {
      if (!(await window.cclinkStudio.fs.authorizeLinkedDirectory(linkPath))) return false
    } catch (error) {
      if (current() && findFileTreeNode(get().tree, linkPath)) {
        set((state) => ({
          tree: updateDirectoryError(state.tree, linkPath, describeError(error)),
        }))
      }
      return false
    }
    if (!current()) return false
    set((state) => ({ linkGrantVersion: state.linkGrantVersion + 1 }))
    const node = findFileTreeNode(get().tree, linkPath)
    if (node?.expanded && (await get().refreshDir(linkPath))) {
      if (current()) {
        await restoreExpandedDirs(workspacePath, get, set)
      }
    }
    return true
  },

  setSelectedPath: (path) => {
    const root = get().workspacePath
    if (path && (!root || !isPathWithin(root, path))) return
    set((state) => ({
      selectedPath: path,
      lastSelectedPath: path ?? state.lastSelectedPath,
      selectionRevision: path ? state.selectionRevision + 1 : state.selectionRevision,
    }))
    saveFsPanelState(
      { expandedPaths: get().expandedPaths, selectedPath: path },
      get().workspacePath,
    )
  },

  searchFiles: async (query, requestId, scope) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    const workspaceState = useWorkspaceStore.getState()
    if (
      !workspacePath ||
      workspaceState.activeWorkspaceRef.kind !== 'local' ||
      workspaceState.activeWorkspaceRef.path !== workspacePath ||
      !current()
    ) {
      throw new Error('当前没有可搜索的本地工作空间')
    }
    const projects =
      scope === 'registered'
        ? await window.cclinkStudio.workspaceState.listLocalWorkspaces(getWorkspaceStateOwnerKey())
        : undefined
    if (!current()) throw Error('工作空间已变化，搜索结果已失效')
    const result = await window.cclinkStudio.fs.searchWorkspace({
      ...(projects
        ? { projectPaths: projects.slice(0, 256).map((project) => project.workspacePath) }
        : {}),
      ...(scope ? { scope, includeText: true, maxResults: 100 } : {}),
      workspaceKey: workspacePath,
      generation: workspaceState.generation,
      requestId,
      query,
    })
    if (!current()) throw new Error('工作空间已变化，搜索结果已失效')
    if (projects && projects.length > 256) result.truncated = true
    return result
  },

  startEditing: (editPath, parentForNewFolder) =>
    set({
      editingPath: editPath,
      newFolderParent: parentForNewFolder ?? null,
      operationError: null,
    }),

  cancelEditing: () => set({ editingPath: null, newFolderParent: null }),

  clearOperationError: () => set({ operationError: null }),

  confirmRename: async (oldPath, newName) => {
    const current = captureTreeProjection(get)
    const trimmedName = newName.trim()
    if (!trimmedName) return false
    if (hasPathSeparator(trimmedName)) {
      console.warn('[FileSystem] 重命名被拒绝：文件名包含路径分隔符', { oldPath })
      set({ operationError: '重命名失败: 文件名不能包含路径分隔符' })
      return false
    }
    const parent = parentDir(oldPath)
    const newPath = parent === '/' ? '/' + trimmedName : parent + '/' + trimmedName
    set({ editingPath: null })
    if (newPath === oldPath) {
      set({ operationError: null })
      return true
    }
    try {
      const workspacePath = get().workspacePath
      if (!workspacePath) throw new Error('当前没有打开的工作空间')
      const sourceEntry = findFileTreeNode(get().tree, oldPath)
      const result = await executeFileRelocationTransition({
        workspacePath,
        sourcePath: oldPath,
        targetPath: newPath,
        commitDisk: async () => {
          if (
            sourceEntry?.type !== 'directory' &&
            !sourceEntry?.symbolicLink &&
            isMarkdownDocumentPath(oldPath) &&
            isMarkdownDocumentPath(newPath) &&
            window.cclinkStudio.fs.relocateMarkdownDocument
          ) {
            const relocated = await window.cclinkStudio.fs.relocateMarkdownDocument({
              sourcePath: oldPath,
              targetPath: newPath,
            })
            return {
              snapshot: relocated.snapshot,
              companionMoves:
                relocated.oldAssetDir && relocated.newAssetDir
                  ? [
                      {
                        sourcePath: relocated.oldAssetDir,
                        targetPath: relocated.newAssetDir,
                      },
                    ]
                  : [],
            }
          }
          await window.cclinkStudio.fs.rename(oldPath, newPath)
          return {}
        },
        ...fileTreeRelocationProjection(workspacePath),
      })
      if (!current()) return true
      set({
        operationError:
          result.warnings.length > 0
            ? '重命名已完成，但界面刷新或状态保存未完全成功；请刷新项目'
            : null,
      })
      return true
    } catch (err) {
      if (!current()) return false
      await get().refreshDir(parent)
      if (!current()) return false
      const error = describeError(err)
      console.error('[FileSystem] 重命名失败', { oldPath, newPath, error })
      set({ operationError: '重命名失败: ' + error })
      return false
    }
  },

  copyEntryToClipboard: async (entry) => {
    const next = {
      ...entry,
      revision: window.cclinkStudio.fs.copyFileToClipboard(entry.workspacePath, entry.path),
    }
    set({ clipboardEntry: next, operationError: null })
    try {
      await next.revision
    } catch (error) {
      if (get().clipboardEntry === next) set({ clipboardEntry: null })
      throw error
    }
  },

  pasteClipboardEntry: async (targetPath, targetType) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    const clipboardEntry = get().clipboardEntry
    if (!workspacePath) {
      set({ operationError: '粘贴失败: 请先打开本地项目' })
      return null
    }
    const targetDirectory = targetType === 'directory' ? targetPath : parentDir(targetPath)
    if (!isPathWithin(workspacePath, targetDirectory)) {
      set({ operationError: '粘贴失败: 目标不属于当前项目' })
      return null
    }
    try {
      const internalRevision = await clipboardEntry?.revision
      if (!current() || clipboardEntry !== get().clipboardEntry) return null
      const batch = await window.cclinkStudio.fs.pasteFiles({
        targetWorkspacePath: workspacePath,
        targetDirectory,
        internalRevision,
      })
      if (!current()) return null
      let result: FsCopyEntryResult
      if (batch) {
        if (!batch.copied.length) throw Error(batch.errors.join('、') || '没有可粘贴的文件')
        result = batch.copied.at(-1)!
      } else {
        if (!clipboardEntry || clipboardEntry !== get().clipboardEntry)
          throw Error('剪贴板已变化，请重新复制')
        if (
          clipboardEntry.fileType === 'directory' &&
          isPathWithin(clipboardEntry.path, targetDirectory)
        )
          throw Error('文件夹不能复制到自身或其子目录')
        result = await window.cclinkStudio.fs.copyEntry({
          sourceWorkspacePath: clipboardEntry.workspacePath,
          sourcePath: clipboardEntry.path,
          targetWorkspacePath: workspacePath,
          targetDirectory,
        })
      }
      if (!current()) return null
      for (const copy of batch?.copied ?? [result])
        reconcileManuscriptDestination(workspacePath, copy.destinationPath)
      set((state) => {
        const expandedPaths =
          targetDirectory === workspacePath || state.expandedPaths.includes(targetDirectory)
            ? state.expandedPaths
            : [...state.expandedPaths, targetDirectory]
        return {
          tree: applyExpandedFlags(state.tree, new Set(expandedPaths)),
          expandedPaths,
          selectedPath: result.destinationPath,
          lastSelectedPath: result.destinationPath,
          operationError: null,
        }
      })
      await get().refreshDir(targetDirectory)
      if (!current()) return null
      saveFsPanelState(
        { expandedPaths: get().expandedPaths, selectedPath: result.destinationPath },
        workspacePath,
      )
      return batch ? { ...result, count: batch.copied.length, errors: batch.errors } : result
    } catch (err) {
      const error = describeError(err)
      if (!current()) return null
      set({ operationError: '粘贴失败: ' + error })
      await get().refreshDir(targetDirectory)
      return null
    }
  },

  moveEntry: async (sourcePath, targetDir) => {
    const current = captureTreeProjection(get)
    const workspacePath = get().workspacePath
    if (
      !workspacePath ||
      !isPathWithin(workspacePath, sourcePath) ||
      !isPathWithin(workspacePath, targetDir)
    ) {
      set({ operationError: '移动失败: 只能在当前项目内移动文件' })
      return false
    }
    if (sourcePath === workspacePath) {
      set({ operationError: '移动失败: 不能移动项目根目录' })
      return false
    }
    if (targetDir === sourcePath || targetDir.startsWith(sourcePath + '/')) {
      set({ operationError: '移动失败: 文件夹不能移动到自身或其子目录' })
      return false
    }

    const destinationPath = `${targetDir}/${baseName(sourcePath)}`
    if (destinationPath === sourcePath) {
      set({ operationError: null })
      return false
    }

    try {
      const sourceEntry = findFileTreeNode(get().tree, sourcePath)
      const result = await executeFileRelocationTransition({
        workspacePath,
        sourcePath,
        targetPath: destinationPath,
        commitDisk: async () => {
          if (
            sourceEntry?.type !== 'directory' &&
            !sourceEntry?.symbolicLink &&
            isMarkdownDocumentPath(sourcePath) &&
            isMarkdownDocumentPath(destinationPath) &&
            window.cclinkStudio.fs.relocateMarkdownDocument
          ) {
            const relocated = await window.cclinkStudio.fs.relocateMarkdownDocument({
              sourcePath,
              targetPath: destinationPath,
            })
            return {
              snapshot: relocated.snapshot,
              companionMoves:
                relocated.oldAssetDir && relocated.newAssetDir
                  ? [
                      {
                        sourcePath: relocated.oldAssetDir,
                        targetPath: relocated.newAssetDir,
                      },
                    ]
                  : [],
            }
          }
          await window.cclinkStudio.fs.move(sourcePath, destinationPath)
          return {}
        },
        ...fileTreeRelocationProjection(workspacePath, targetDir),
      })
      if (!current()) return true
      set({
        operationError:
          result.warnings.length > 0
            ? '移动已完成，但界面刷新或状态保存未完全成功；请刷新项目'
            : null,
      })
      return true
    } catch (err) {
      if (!current()) return false
      await get().refreshWorkspace()
      if (!current()) return false
      set({ operationError: '移动失败: ' + describeError(err) })
      return false
    }
  },

  confirmNewFolder: (name) => createTreeEntry('directory', name, get, set),
  confirmNewFile: (name) => createTreeEntry('file', name, get, set),

  hydrateFromWorkspaceState: (value) => {
    const next = normalizeFileTreeState(value)
    if (!next) return
    set({
      expandedPaths: next.expandedPaths,
      selectedPath: next.selectedPath,
      selectionRevision: 0,
    })
  },
}))

async function restoreExpandedDirs(
  workspacePath: string,
  get: () => FsState,
  set: (partial: Partial<FsState> | ((state: FsState) => Partial<FsState>)) => void,
  refreshLoaded = false,
): Promise<void> {
  if (get().workspacePath !== workspacePath) return
  const current = captureTreeProjection(get)
  const levels = new Map<number, string[]>()
  for (const path of new Set(get().expandedPaths)) {
    if (!path.startsWith(workspacePath + '/')) continue
    const depth = path.split('/').length
    const level = levels.get(depth)
    if (level) level.push(path)
    else levels.set(depth, [path])
  }
  if (!levels.size) return
  set((state) => {
    const tree = applyExpandedFlags(state.tree, new Set(state.expandedPaths))
    return tree === state.tree ? state : { tree }
  })
  // Child nodes only exist after their parent has loaded. Siblings can read
  // together; refreshDir merges each result into the latest tree.
  for (const depth of [...levels.keys()].sort((a, b) => a - b)) {
    const level = levels.get(depth)!
    for (let i = 0; i < level.length; i += 4) {
      if (!current()) return
      await Promise.all(
        level.slice(i, i + 4).map((path) => {
          const node = findFileTreeNode(get().tree, path)
          if (node?.type === 'directory' && (refreshLoaded || node.children === undefined))
            return get().refreshDir(path)
          return false
        }),
      )
    }
  }
}

/** 已加载过子项、但当前收起的目录。重新展开时会直接使用缓存，不会重读。 */
function collapsedLoadedDirs(nodes: FileTreeNode[], hidden = false): string[] {
  return nodes.flatMap((node) => {
    if (!node.children) return []
    const collapsed = hidden || !node.expanded
    return [...(collapsed ? [node.path] : []), ...collapsedLoadedDirs(node.children, collapsed)]
  })
}

/** 等待正在进行的项目切换：目标项目的文件树可能已按旧设置读取，但尚未显示。 */
function workspaceSwitchSettled(): Promise<void> {
  const busy = () => {
    const { loading, switchingPath } = useFsStore.getState()
    return loading || switchingPath !== null
  }
  if (!busy()) return Promise.resolve()
  return new Promise((resolve) => {
    const unsubscribe = useFsStore.subscribe(() => {
      if (busy()) return
      unsubscribe()
      resolve()
    })
  })
}

let hiddenFilesRefresh: Promise<void> = Promise.resolve()

/** 隐藏文件由主进程读目录时过滤，切换后所有已加载的目录都要重读。 */
async function refreshLoadedTree(): Promise<void> {
  const { getState } = useFsStore
  await workspaceSwitchSettled()
  if (
    !getState().workspacePath ||
    useWorkspaceStore.getState().activeWorkspaceRef.kind === 'remote'
  )
    return
  const current = captureTreeProjection(getState)
  await getState().refreshWorkspace()
  const paths = collapsedLoadedDirs(getState().tree)
  for (let i = 0; i < paths.length; i += 4) {
    if (!current()) return
    await Promise.all(
      paths
        .slice(i, i + 4)
        // 上一批刷新可能已移除隐藏目录及其子目录。
        .filter((path) => findFileTreeNode(getState().tree, path)?.children)
        .map((path) => getState().refreshDir(path)),
    )
  }
}

// 设置页切换、单项或全部恢复默认、重新加载设置都经过这里。首次加载不算切换。
useSettingsStore.subscribe((state, previous) => {
  if (previous.loading || state.settings.showHiddenFiles === previous.settings.showHiddenFiles)
    return
  hiddenFilesRefresh = hiddenFilesRefresh
    .then(refreshLoadedTree)
    .catch((error) => console.warn('[fs-store] 切换隐藏文件后刷新失败:', error))
})
