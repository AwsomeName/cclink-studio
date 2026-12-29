import { ownsEditorDraft } from '../utils/owns-editor-draft'
import { captureActiveWorkspaceTarget, isWorkspaceTargetCurrent } from './workspace-store'
/**
 * 编辑器 Store
 *
 * 管理打开的编辑器文件状态：内容、脏标记、Agent 推送队列。
 * Tiptap Editor 实例由 React 组件持有，Store 只管理 Markdown 文本和状态。
 */

import { create } from 'zustand'
import { useTabStore } from './tab-store'
import type { EditorContentUpdate } from '@shared/ipc/editor'
import type { FsTextDocumentSnapshot } from '@shared/ipc/fs'
import {
  cclinkMarkdownMetadataLineOffset,
  collectMarkdownDestinations,
  decodeMarkdownPath,
  encodeMarkdownPath,
  isExternalMarkdownDestination,
  isMarkdownDocumentPath,
  markdownDocumentBaseName,
  markdownAssetDirectoryName,
  rewriteMarkdownDestinations,
  splitMarkdownDestinationSuffix,
  stripCclinkMarkdownMetadata,
} from '@shared/markdown-document'
import {
  normalizeDirectoryPath,
  resolvePosixPath,
  relativePosixPath,
  usesMarkdownResources,
} from '@shared/markdown-paths'
import type { MarkdownDiagnostic } from '../features/markdown/markdown-codec'
import type { MarkdownTableColumnWidths } from '../features/markdown/markdown-table-widths'
import { runEditorSaveGuard } from '../features/editor-save-guard'
import {
  getWorkspaceOwnerRevision,
  getWorkspaceStateKey,
  getWorkspaceStateOwnerKey,
  isWorkspaceStateRestoring,
  useWorkspacePersistenceStore,
  workspaceSectionPersistenceKey,
  persistWorkspaceSectionNow,
} from '../utils/workspace-state'

// A later watcher read supersedes an earlier request, even when it reports no change.
const pendingExternalReads = new Map<number, symbol>()

/** 单个文件的编辑器状态 */
export interface EditorFileState {
  /** 仅用于当前 renderer 生命周期；关闭后重开会获得新身份，不持久化。 */
  sessionId?: number
  /** 上次保存/加载时的 Markdown 内容 */
  savedContent: string
  /** 当前 Markdown 内容（与 savedContent 不同 = dirty） */
  currentContent: string
  /** 是否有未保存的修改 */
  dirty: boolean
  /** 是否正在加载 */
  loading: boolean
  /** Transient file-write state; never restored from a draft snapshot. */
  saving?: boolean
  /** Markdown 保真和兼容性诊断 */
  diagnostics?: MarkdownDiagnostic[]
  /** 最近一次读取/保存的磁盘内容指纹 */
  versionHash?: string
  modifiedAt?: number
  /** 磁盘文件头受控元数据占用的行数；编辑器正文不显示，但行号引用必须计入。 */
  sourceLineOffset?: number
  /** 外部修改产生的冲突快照 */
  externalContent?: string
  externalHash?: string
  /** 最近一次可见错误 */
  error?: string
}

export interface MarkdownViewState {
  /** Markdown 滚动容器相对文档顶部的位置。 */
  scrollTop: number
  /** 用户拖出的表格列宽；Markdown 存不下，只记在本机，不写入文件。 */
  tableColumnWidths?: MarkdownTableColumnWidths[]
  /** 用于限制持久化条目数量，避免长期使用后无界增长。 */
  updatedAt: number
}

export type { EditorContentUpdate } from '@shared/ipc/editor'

interface EditorState {
  /** 打开的文件状态：filePath → EditorFileState */
  files: Record<string, EditorFileState>
  /** Markdown 阅读现场：filePath / virtual tab key → scroll state */
  markdownViewStates: Record<string, MarkdownViewState>
  /** Agent 推送的内容更新队列 */
  pendingUpdates: EditorContentUpdate[]

  // --- Actions ---

  /** 打开文件：从磁盘读取，初始化状态 */
  openFile: (filePath: string) => Promise<void>

  /** 关闭文件：从状态中移除 */
  closeFile: (filePath: string) => void

  /** 更新内容（用户编辑时调用，标 dirty） */
  updateContent: (filePath: string, markdown: string) => void

  /** 保存文件：写入磁盘，清 dirty */
  saveFile: (
    filePath: string,
    options?: { force?: boolean; confirmedHash?: string | null },
  ) => Promise<'saved' | 'conflict' | 'moved'>

  /** 重新从磁盘载入文件 */
  reloadFile: (filePath: string) => Promise<void>

  /** 检查文件是否被外部程序修改 */
  checkExternalChange: (
    filePath: string,
    preflight?: boolean,
  ) => Promise<'same' | 'reloaded' | 'conflict'>

  /** 更新 Markdown 诊断 */
  setDiagnostics: (filePath: string, diagnostics: MarkdownDiagnostic[]) => void

  /** 清除外部冲突 */
  clearConflict: (filePath: string) => void

  /** 判断文件是否有未保存修改 */
  isDirty: (filePath: string) => boolean

  /** 获取文件的已保存内容 */
  getSavedContent: (filePath: string) => string | undefined

  /** 应用 Agent 推送的内容更新 */
  applyAgentUpdate: (update: EditorContentUpdate) => void

  /** 确认一个更新已应用 */
  ackUpdate: (id: string) => void

  /** 获取并消费指定文件的待处理更新 */
  consumePendingUpdates: (filePath: string | undefined) => EditorContentUpdate[]

  /** 文件或目录移动后同步编辑缓冲和待处理更新的路径。 */
  rebaseFilePaths: (oldPrefix: string, newPrefix: string) => void

  /** Markdown 资源组成组移动后，用新的磁盘基线重定位打开中的草稿。 */
  relocateMarkdownFile: (oldPath: string, newPath: string, snapshot: FsTextDocumentSnapshot) => void

  /** 初始化虚拟文件（Agent 创建的无路径文档 / 复制 Tab 的种子内容） */
  initVirtualFile: (key: string, seed?: string) => void

  /** 从主进程 WorkspaceState 恢复编辑器草稿 */
  hydrateFromWorkspaceState: (value: unknown) => void

  /** 记录 Markdown 阅读位置；正文生命周期不拥有该视图状态。 */
  updateMarkdownViewState: (fileKey: string, scrollTop: number) => void
  updateMarkdownTableColumnWidths: (fileKey: string, tables: MarkdownTableColumnWidths[]) => void
}

function normalizeMarkdownDiagnostics(diagnostics: MarkdownDiagnostic[]): MarkdownDiagnostic[] {
  const seen = new Set<string>()
  return diagnostics.filter((diagnostic) => {
    // Selection/source mapping is transient operational state, not a document compatibility issue.
    if (diagnostic.code === 'source-map-mismatch') return false
    const key = JSON.stringify([
      diagnostic.code,
      diagnostic.severity,
      diagnostic.message,
      diagnostic.startLine ?? null,
      diagnostic.endLine ?? null,
    ])
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function sameMarkdownDiagnostics(left: MarkdownDiagnostic[], right: MarkdownDiagnostic[]): boolean {
  return (
    left.length === right.length &&
    left.every((diagnostic, index) => {
      const candidate = right[index]
      return (
        diagnostic.code === candidate.code &&
        diagnostic.severity === candidate.severity &&
        diagnostic.message === candidate.message &&
        diagnostic.startLine === candidate.startLine &&
        diagnostic.endLine === candidate.endLine
      )
    })
  )
}

interface EditorWorkspaceSnapshot {
  files: Record<string, EditorFileState>
  markdownViewStates: Record<string, MarkdownViewState>
}

export function normalizeEditorWorkspaceSnapshot(value: unknown): EditorWorkspaceSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const parsed = value as {
    files?: Record<string, EditorFileState>
    markdownViewStates?: Record<string, MarkdownViewState>
  }
  const hasFiles = Boolean(parsed.files && typeof parsed.files === 'object')
  const hasViewStates = Boolean(
    parsed.markdownViewStates && typeof parsed.markdownViewStates === 'object',
  )
  if (!hasFiles && !hasViewStates) return null
  const files: Record<string, EditorFileState> = {}
  for (const [key, file] of Object.entries(parsed.files ?? {})) {
    if (!file || typeof file.currentContent !== 'string') continue
    files[key] = {
      sessionId: createEditorFileSessionId(),
      savedContent: typeof file.savedContent === 'string' ? file.savedContent : '',
      currentContent: file.currentContent,
      dirty: Boolean(file.dirty),
      loading: false,
      diagnostics: Array.isArray(file.diagnostics)
        ? normalizeMarkdownDiagnostics(file.diagnostics)
        : [],
      ...(typeof file.versionHash === 'string' ? { versionHash: file.versionHash } : {}),
      ...(typeof file.modifiedAt === 'number' ? { modifiedAt: file.modifiedAt } : {}),
      ...(typeof file.sourceLineOffset === 'number'
        ? { sourceLineOffset: file.sourceLineOffset }
        : {}),
      ...(typeof file.externalContent === 'string'
        ? { externalContent: file.externalContent }
        : {}),
      ...(typeof file.externalHash === 'string' ? { externalHash: file.externalHash } : {}),
      ...(typeof file.error === 'string' ? { error: file.error } : {}),
    }
  }
  const markdownViewStates: Record<string, MarkdownViewState> = {}
  for (const [key, viewState] of Object.entries(parsed.markdownViewStates ?? {})) {
    if (!viewState || typeof viewState !== 'object') continue
    if (!Number.isFinite(viewState.scrollTop) || viewState.scrollTop < 0) continue
    const tableColumnWidths = parseTableColumnWidths(viewState.tableColumnWidths)
    markdownViewStates[key] = {
      scrollTop: viewState.scrollTop,
      updatedAt: Number.isFinite(viewState.updatedAt) ? viewState.updatedAt : 0,
      ...(tableColumnWidths.length ? { tableColumnWidths } : {}),
    }
  }
  return { files, markdownViewStates }
}

function getPersistableEditorFiles(
  files: Record<string, EditorFileState>,
): Record<string, EditorFileState> {
  const result: Record<string, EditorFileState> = {}
  for (const [key, file] of Object.entries(files)) {
    if (key.startsWith('virtual:') || file.dirty) {
      const { sessionId: _sessionId, saving: _saving, ...persistable } = file
      result[key] = { ...persistable, loading: false }
    }
  }
  return result
}

// Editor snapshots contain only plain records, arrays and primitive fields.
// Compare the complete projection so new persisted fields participate automatically.
function sameDraftValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a) && Array.isArray(b) && a.length !== b.length) return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) =>
        Object.hasOwn(b, key) &&
        sameDraftValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
    )
  )
}

// The subscription, both switch checks and shutdown share one acknowledgement for
// the exact immutable editor revision. A failed or superseded revision is never reused.
let latestDraft:
  | {
      key: string
      ownerRevision: number
      files: EditorState['files']
      views: EditorState['markdownViewStates']
      completion: Promise<void>
      protectsContent: boolean
    }
  | undefined

function matchingDraft(state: EditorState, key: string) {
  const draft = latestDraft
  if (
    !draft ||
    draft.key !== key ||
    draft.ownerRevision !== getWorkspaceOwnerRevision() ||
    useWorkspacePersistenceStore.getState().sections[key]?.error
  )
    return
  if (
    draft.files !== state.files &&
    !sameDraftValue(getPersistableEditorFiles(draft.files), getPersistableEditorFiles(state.files))
  )
    return
  if (!sameDraftValue(draft.views, state.markdownViewStates)) return
  draft.files = state.files
  draft.views = state.markdownViewStates
  return draft
}

function submitDraft(state: EditorState, protectsContent: boolean): Promise<void> {
  const key = workspaceSectionPersistenceKey('editorDrafts')
  const completion = persistWorkspaceSectionNow('editorDrafts', {
    files: getPersistableEditorFiles(state.files),
    markdownViewStates: state.markdownViewStates,
  })
  const revision = {
    key,
    ownerRevision: getWorkspaceOwnerRevision(),
    files: state.files,
    views: state.markdownViewStates,
    completion,
    protectsContent,
  }
  latestDraft = revision
  void completion.then(
    () => {
      revision.protectsContent = false
    },
    () => {
      if (latestDraft === revision) latestDraft = undefined
    },
  )
  return completion
}

function hasDraftContent(files: EditorState['files']): boolean {
  return Object.entries(files).some(([key, file]) => key.startsWith('virtual:') || file.dirty)
}

function saveStoredEditorFiles(state: EditorState, previous: EditorState): void {
  if (
    isWorkspaceStateRestoring() ||
    typeof window === 'undefined' ||
    !window.cclinkStudio?.workspaceState
  )
    return
  const key = workspaceSectionPersistenceKey('editorDrafts')
  if (matchingDraft(state, key)) return
  // Clearing the last draft is also a content write. Do not resurrect it on a quick return.
  const protectsContent =
    hasDraftContent(state.files) ||
    hasDraftContent(previous.files) ||
    (latestDraft?.key === key && latestDraft.protectsContent) ||
    Boolean(useWorkspacePersistenceStore.getState().sections[key]?.error)
  void submitDraft(state, protectsContent)
}

/** Retry the current draft snapshot and include edits made while the write was in flight. */
export async function persistEditorDrafts(options: { switching?: boolean } = {}): Promise<void> {
  const workspaceKey = getWorkspaceStateKey()
  const ownerKey = getWorkspaceStateOwnerKey()
  const key = workspaceSectionPersistenceKey('editorDrafts')
  for (;;) {
    const state = useEditorStore.getState()
    const currentWrite = matchingDraft(state, key)
    if (
      options.switching &&
      !currentWrite?.protectsContent &&
      !hasDraftContent(state.files) &&
      !useWorkspacePersistenceStore.getState().sections[key]?.error
    )
      return
    if (isWorkspaceStateRestoring()) throw new Error('工作空间仍在恢复，请稍后重试')
    await (currentWrite?.completion ?? submitDraft(state, true))
    const current = useEditorStore.getState()
    if (current.files === state.files && current.markdownViewStates === state.markdownViewStates)
      return
    if (workspaceKey !== getWorkspaceStateKey() || ownerKey !== getWorkspaceStateOwnerKey()) {
      throw new Error('保存草稿期间工作空间已变化，请重试')
    }
  }
}

const pendingFileSaves = new Map<string, Promise<void>>()
let editorFileSessionSequence = 0
let editorRelocationSequence = 0

interface EditorFileRelocationLock {
  id: number
  committing: boolean
  sourcePrefix: string
  completion: Promise<void>
  release: () => void
}

const editorFileRelocationLocks = new Map<number, EditorFileRelocationLock>()

function createEditorFileSessionId(): number {
  editorFileSessionSequence += 1
  return editorFileSessionSequence
}

function ensureEditorFileSessionId(
  filePath: string,
  set: (updater: (state: EditorState) => Partial<EditorState> | EditorState) => void,
  get: () => EditorState,
): number | undefined {
  const existing = get().files[filePath]
  if (!existing) return undefined
  if (existing.sessionId !== undefined) return existing.sessionId
  const sessionId = createEditorFileSessionId()
  set((state) => {
    const file = state.files[filePath]
    if (!file || file.sessionId !== undefined) return state
    return {
      files: {
        ...state.files,
        [filePath]: { ...file, sessionId },
      },
    }
  })
  return get().files[filePath]?.sessionId
}

function findEditorFileSession(
  files: Record<string, EditorFileState>,
  sessionId: number,
): [filePath: string, file: EditorFileState] | undefined {
  return Object.entries(files).find(([, file]) => file.sessionId === sessionId)
}

function isPathWithinPrefix(path: string, prefix: string): boolean {
  const file = path.normalize('NFC')
  const root = prefix.normalize('NFC')
  return file === root || file.startsWith(root + '/')
}

export function editorKeyForPath(path: string): string {
  const key = path.normalize('NFC')
  return (
    Object.keys(useEditorStore.getState().files).find(
      (candidate) => candidate.normalize('NFC') === key,
    ) ?? path
  )
}

function findEditorFileRelocationLock(filePath: string): EditorFileRelocationLock | undefined {
  return Array.from(editorFileRelocationLocks.values()).find((lock) =>
    isPathWithinPrefix(filePath, lock.sourcePrefix),
  )
}

// The main process scans saved files. Also protect references that only exist in drafts.
export function assertMarkdownMoveDrafts(
  sourcePath: string,
  files: Record<string, EditorFileState>,
) {
  if (!isMarkdownDocumentPath(sourcePath)) return
  const dir = normalizeDirectoryPath(sourcePath)
  if (!dir) return
  const resource = resolvePosixPath(dir, markdownAssetDirectoryName(sourcePath))
  if (!resource) return
  for (const [path, file] of Object.entries(files)) {
    if (
      path !== sourcePath &&
      file.dirty &&
      isMarkdownDocumentPath(path) &&
      usesMarkdownResources(path, file.currentContent, [resource])
    )
      throw new Error('另一个未保存的文档使用了这些图片，请先处理共享引用')
  }
}

/**
 * Freeze saves below a path before a file/directory relocation reaches the main process.
 * Existing saves are allowed to finish; later saves wait until the editor session has either
 * moved to the committed path or the relocation has failed before touching disk.
 */
export async function beginEditorFileRelocation(sourcePrefix: string): Promise<number> {
  editorRelocationSequence += 1
  const id = editorRelocationSequence
  let release!: () => void
  const completion = new Promise<void>((resolve) => {
    release = resolve
  })
  const lock = { id, sourcePrefix, completion, release, committing: false }
  editorFileRelocationLocks.set(id, lock)

  try {
    const pending = Array.from(pendingFileSaves.entries())
      .filter(([filePath]) => isPathWithinPrefix(filePath, sourcePrefix))
      .map(([, save]) => save)
    await Promise.all(pending)
    // Check the original path before a move can replace its version hash. A file watcher
    // may not have reported an external edit yet, especially on an inactive tab.
    const editor = useEditorStore.getState()
    for (const [path, file] of Object.entries(editor.files)) {
      if (!isPathWithinPrefix(path, sourcePrefix) || !isMarkdownDocumentPath(path)) continue
      if (
        file.externalContent !== undefined ||
        (file.dirty &&
          file.versionHash &&
          (await editor.checkExternalChange(path, true)) === 'conflict')
      ) {
        throw new Error('文件有外部修改冲突，请先重新载入、另存为或确认覆盖，再移动或重命名')
      }
    }
    lock.committing = true
    return id
  } catch (error) {
    endEditorFileRelocation(id)
    throw error
  }
}

export function endEditorFileRelocation(id: number): void {
  const lock = editorFileRelocationLocks.get(id)
  if (!lock) return
  editorFileRelocationLocks.delete(id)
  lock.release()
}

function rebasePendingFileSavePaths(oldPrefix: string, newPrefix: string): void {
  for (const [path, pending] of [...pendingFileSaves]) {
    const nextPath = rebasePath(path, oldPrefix, newPrefix)
    if (!nextPath || nextPath === path) continue
    pendingFileSaves.delete(path)
    const existing = pendingFileSaves.get(nextPath)
    if (!existing || existing === pending) {
      pendingFileSaves.set(nextPath, pending)
      continue
    }
    const combined = Promise.all([existing, pending]).then(() => undefined)
    pendingFileSaves.set(nextPath, combined)
    void combined.finally(() => {
      if (pendingFileSaves.get(nextPath) === combined) pendingFileSaves.delete(nextPath)
    })
  }
}

/**
 * Serialize saves for one file so an older request can never finish after a
 * newer request and overwrite its disk snapshot. The operation reads EditorStore
 * only after it owns the turn, so a queued save captures the latest draft/hash.
 */
async function serializeFileSave<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
  const previous = pendingFileSaves.get(filePath)
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  pendingFileSaves.set(filePath, current)

  if (previous) await previous
  try {
    return await operation()
  } finally {
    release()
    for (const [path, pending] of pendingFileSaves) {
      if (pending === current) pendingFileSaves.delete(path)
    }
  }
}

function rebasePath(
  path: string | undefined,
  oldPrefix: string,
  newPrefix: string,
): string | undefined {
  if (!path) return path
  if (path === oldPrefix) return newPrefix
  if (path.startsWith(oldPrefix + '/')) return newPrefix + path.slice(oldPrefix.length)
  return path
}

/** Keep the 200 most recently used documents' view states. */
function withViewState(
  states: Record<string, MarkdownViewState>,
  fileKey: string,
  next: MarkdownViewState,
): Record<string, MarkdownViewState> {
  return Object.fromEntries(
    Object.entries({ ...states, [fileKey]: next })
      .sort(([, left], [, right]) => right.updatedAt - left.updatedAt)
      .slice(0, 200),
  )
}

function parseTableColumnWidths(value: unknown): MarkdownTableColumnWidths[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (entry): entry is MarkdownTableColumnWidths =>
        Boolean(entry) &&
        typeof entry === 'object' &&
        Number.isInteger(entry.index) &&
        typeof entry.header === 'string' &&
        Array.isArray(entry.widths) &&
        entry.widths.length <= 64 &&
        entry.widths.every(
          (width: unknown) =>
            width === null || (typeof width === 'number' && width > 0 && width < 10_000),
        ),
    )
    .slice(0, 50)
}

export const useEditorStore = create<EditorState>((set, get) => ({
  // 编辑器草稿按工作空间恢复，避免全局 localStorage 把其他项目草稿带入当前项目。
  files: {},
  markdownViewStates: {},
  pendingUpdates: [],

  openFile: async (filePath) => {
    const existing = get().files[filePath]
    if (existing?.dirty) {
      // Watchers miss changes made while the editor was unmounted. Keep the
      // draft and its original hash even if the comparison cannot complete.
      if (existing.versionHash && existing.externalContent === undefined) {
        try {
          await get().checkExternalChange(filePath)
        } catch {
          console.warn('[EditorStore] 暂时无法核对草稿的磁盘版本，保存时将再次检查')
        }
      }
      return
    }
    const sessionId = createEditorFileSessionId()

    // 先标记 loading
    set((state) => ({
      files: {
        ...state.files,
        [filePath]: {
          sessionId,
          savedContent: '',
          currentContent: '',
          dirty: false,
          loading: true,
          diagnostics: existing?.diagnostics ?? [],
        },
      },
    }))

    try {
      const snapshot = await readTextSnapshot(filePath)
      set((state) => {
        const current = state.files[filePath]
        if (current?.sessionId !== sessionId) return state
        return {
          files: {
            ...state.files,
            [filePath]: fileStateFromSnapshot(snapshot, current.diagnostics ?? [], sessionId),
          },
        }
      })
    } catch (err) {
      console.error('[EditorStore] 打开文件失败:', filePath, err)
      // 加载失败时创建空文件状态
      set((state) => {
        if (state.files[filePath]?.sessionId !== sessionId) return state
        return {
          files: {
            ...state.files,
            [filePath]: {
              sessionId,
              savedContent: '',
              currentContent: '',
              dirty: false,
              loading: false,
              diagnostics: [],
              error: err instanceof Error ? err.message : '打开文件失败',
            },
          },
        }
      })
    }
  },

  closeFile: (filePath) => {
    set((state) => {
      const { [filePath]: _, ...rest } = state.files
      return { files: rest }
    })
  },

  updateContent: (filePath, markdown) => {
    set((state) => {
      const file = state.files[filePath]
      if (!file) return state
      return {
        files: {
          ...state.files,
          [filePath]: {
            ...file,
            currentContent: markdown,
            dirty: markdown !== file.savedContent,
          },
        },
      }
    })
  },

  saveFile: (requestedPath, options) => {
    const target = captureActiveWorkspaceTarget()
    const current = () => isWorkspaceTargetCurrent(target)
    const sessionId = ensureEditorFileSessionId(requestedPath, set, get)
    if (sessionId === undefined) return Promise.resolve('saved')
    const relocationLock = findEditorFileRelocationLock(requestedPath)
    if (relocationLock) {
      return relocationLock.completion.then(() => {
        const located = findEditorFileSession(get().files, sessionId)
        if (!current() || !located) return 'moved'
        return get().saveFile(located[0], options)
      })
    }
    return serializeFileSave(requestedPath, async () => {
      const located = findEditorFileSession(get().files, sessionId)
      if (!current() || !located) return 'moved'
      const [filePath] = located
      set((state) => ({
        files: {
          ...state.files,
          [filePath]: { ...state.files[filePath], saving: true, error: undefined },
        },
      }))
      try {
        const guardResult = runEditorSaveGuard(filePath)
        if (guardResult) await guardResult
        const guarded = findEditorFileSession(get().files, sessionId)
        if (!current() || !guarded) return 'moved'
        const [guardedPath, file] = guarded
        if (guardedPath !== filePath) return 'moved'
        if (
          file.externalContent !== undefined &&
          !options?.force &&
          options?.confirmedHash === undefined
        )
          return 'conflict'

        const blockingDiagnostic = file.diagnostics?.find(
          (diagnostic) => diagnostic.severity === 'error',
        )
        if (blockingDiagnostic) {
          throw new Error(blockingDiagnostic.message)
        }

        const fsApi = window.cclinkStudio.fs
        if (fsApi.saveTextDocument) {
          const external = useTabStore
            .getState()
            .tabs.find(
              (tab) =>
                tab.localExternal &&
                tab.filePath === filePath &&
                !tab.remoteFile &&
                ownsEditorDraft(tab),
            )
          const result = await fsApi.saveTextDocument({
            ...(external && { externalTabId: external.id }),
            filePath,
            content: file.currentContent,
            expectedHash:
              options?.confirmedHash !== undefined ? options.confirmedHash : file.versionHash,
            force: options?.force,
          })
          const completed = findEditorFileSession(get().files, sessionId)
          if (!current() || !completed || completed[0] !== filePath) return 'moved'
          if (result.status === 'conflict') {
            set((state) => {
              const latest = state.files[filePath]
              if (latest?.sessionId !== sessionId) return state
              return {
                files: {
                  ...state.files,
                  [filePath]: {
                    ...latest,
                    externalContent: result.current
                      ? editorContent(result.current.path, result.current.content)
                      : '',
                    externalHash: result.current?.hash,
                    modifiedAt: result.current?.modifiedAt,
                    error: '文件已被外部修改',
                  },
                },
              }
            })
            return 'conflict'
          }
          set((state) => {
            const latest = state.files[filePath]
            if (latest?.sessionId !== sessionId) return state
            const snapshotState = fileStateFromSnapshot(
              result.snapshot,
              latest.diagnostics ?? [],
              sessionId,
            )
            // Preserve the editor's whitespace and any typing during the write, but
            // adopt the actual migrated names (including collision suffixes) on disk.
            const { savedContent, currentContent } = reconcileMarkdownSave(
              filePath,
              file.currentContent,
              latest.currentContent,
              snapshotState.savedContent,
            )
            return {
              files: {
                ...state.files,
                [filePath]: {
                  ...snapshotState,
                  savedContent,
                  currentContent,
                  dirty: currentContent !== savedContent,
                },
              },
            }
          })
          return 'saved'
        }

        await fsApi.writeFile(filePath, file.currentContent)
        const completed = findEditorFileSession(get().files, sessionId)
        if (!current() || !completed || completed[0] !== filePath) return 'moved'
        set((state) => {
          const latest = state.files[filePath]
          if (latest?.sessionId !== sessionId) return state
          const currentContent = latest?.currentContent ?? file.currentContent
          return {
            files: {
              ...state.files,
              [filePath]: {
                ...latest,
                savedContent: file.currentContent,
                currentContent,
                dirty: currentContent !== file.currentContent,
                loading: false,
                externalContent: undefined,
                externalHash: undefined,
                error: undefined,
              },
            },
          }
        })
        return 'saved'
      } catch (err) {
        console.error('[EditorStore] 保存文件失败:', filePath, err)
        set((state) => {
          if (state.files[filePath]?.sessionId !== sessionId) return state
          return {
            files: {
              ...state.files,
              [filePath]: {
                ...state.files[filePath],
                error: err instanceof Error ? err.message : '保存文件失败',
              },
            },
          }
        })
        throw err
      } finally {
        const current = findEditorFileSession(get().files, sessionId)
        if (current?.[1].saving) {
          const [path, file] = current
          set((state) => ({ files: { ...state.files, [path]: { ...file, saving: false } } }))
        }
      }
    })
  },

  reloadFile: async (filePath) => {
    const sessionId = ensureEditorFileSessionId(filePath, set, get)
    if (sessionId === undefined) return
    const before = get().files[filePath]
    const snapshot = await readTextSnapshot(filePath)
    set((state) => {
      const current = state.files[filePath]
      if (current?.sessionId !== sessionId) return state
      if (
        current.currentContent !== before.currentContent ||
        current.versionHash !== before.versionHash
      ) {
        throw new Error('读取期间有新修改，已保留当前内容，请重新确认是否载入磁盘版本')
      }
      return {
        files: {
          ...state.files,
          [filePath]: fileStateFromSnapshot(snapshot, current.diagnostics ?? [], sessionId),
        },
      }
    })
  },

  checkExternalChange: async (filePath, preflight = false) => {
    const sessionId = ensureEditorFileSessionId(filePath, set, get)
    if (sessionId === undefined) return 'same'
    const baseline = get().files[filePath]
    const request = Symbol()
    pendingExternalReads.set(sessionId, request)
    const stale = () => {
      const current = get().files[filePath]
      return (
        current?.sessionId !== sessionId ||
        pendingExternalReads.get(sessionId) !== request ||
        current.versionHash !== baseline.versionHash ||
        current.externalHash !== baseline.externalHash
      )
    }
    let snapshot: FsTextDocumentSnapshot
    try {
      snapshot = await readTextSnapshot(filePath)
      if (stale()) {
        // A move must not treat an obsolete preflight as permission to replace a version.
        if (preflight) return 'conflict'
        return 'same'
      }
    } catch (error) {
      // The watcher can see the old path disappear before the move has
      // projected the new path. A failed preflight must still abort the move.
      const lock = findEditorFileRelocationLock(filePath)
      if (lock?.committing) await lock.completion
      else if (preflight) throw error
      if (stale()) return 'same'
      if (!baseline.versionHash || !/\bENOENT\b/.test(String(error))) throw error
      set((state) => ({
        files: {
          ...state.files,
          [filePath]: {
            ...state.files[filePath],
            externalContent: '',
            externalHash: undefined,
            error: '文件已被外部移走或删除',
          },
        },
      }))
      return 'conflict'
    } finally {
      if (pendingExternalReads.get(sessionId) === request) pendingExternalReads.delete(sessionId)
    }
    const latest = get().files[filePath]
    if (latest?.sessionId !== sessionId) return 'same'
    if (!latest.versionHash || snapshot.hash === latest.versionHash) {
      // An atomic replace can briefly remove the watched name.
      if (latest.externalContent === '' && latest.externalHash === undefined)
        get().clearConflict(filePath)
      return 'same'
    }
    if (!latest.dirty) {
      set((state) => {
        const current = state.files[filePath]
        if (current?.sessionId !== sessionId || current.dirty) return state
        return {
          files: {
            ...state.files,
            [filePath]: fileStateFromSnapshot(snapshot, current.diagnostics ?? [], sessionId),
          },
        }
      })
      return 'reloaded'
    }
    set((state) => {
      const current = state.files[filePath]
      if (current?.sessionId !== sessionId) return state
      return {
        files: {
          ...state.files,
          [filePath]: {
            ...current,
            externalContent: snapshot.content,
            externalHash: snapshot.hash,
            modifiedAt: snapshot.modifiedAt,
            error: '文件已被外部修改',
          },
        },
      }
    })
    return 'conflict'
  },

  setDiagnostics: (filePath, diagnostics) =>
    set((state) => {
      const file = state.files[filePath]
      if (!file) return state
      const normalized = normalizeMarkdownDiagnostics(diagnostics)
      if (sameMarkdownDiagnostics(file.diagnostics ?? [], normalized)) return state
      return {
        files: {
          ...state.files,
          [filePath]: { ...file, diagnostics: normalized },
        },
      }
    }),

  clearConflict: (filePath) =>
    set((state) => {
      const file = state.files[filePath]
      if (!file) return state
      return {
        files: {
          ...state.files,
          [filePath]: {
            ...file,
            externalContent: undefined,
            externalHash: undefined,
            error: undefined,
          },
        },
      }
    }),

  isDirty: (filePath) => {
    return get().files[filePath]?.dirty ?? false
  },

  getSavedContent: (filePath) => {
    return get().files[filePath]?.savedContent
  },

  applyAgentUpdate: (update) => {
    set((state) => ({
      pendingUpdates: [...state.pendingUpdates, update],
    }))
  },

  ackUpdate: (id) => {
    set((state) => ({
      pendingUpdates: state.pendingUpdates.filter((u) => u.id !== id),
    }))
  },

  consumePendingUpdates: (filePath) => {
    const updates = get().pendingUpdates.filter(
      (u) => u.filePath === filePath || (!u.filePath && !filePath),
    )
    if (updates.length > 0) {
      // 移除已消费的更新：取 match filter 的反集
      const consumedIds = new Set(updates.map((u) => u.id))
      set((state) => ({
        pendingUpdates: state.pendingUpdates.filter((u) => !consumedIds.has(u.id)),
      }))
    }
    return updates
  },

  rebaseFilePaths: (oldPrefix, newPrefix) => {
    if (oldPrefix === newPrefix) return
    rebasePendingFileSavePaths(oldPrefix, newPrefix)
    set((state) => {
      let changed = false
      const files: Record<string, EditorFileState> = {}
      for (const [path, file] of Object.entries(state.files)) {
        const nextPath = rebasePath(path, oldPrefix, newPrefix) ?? path
        if (nextPath !== path) changed = true
        files[nextPath] = file
      }
      const pendingUpdates = state.pendingUpdates.map((update) => {
        const filePath = rebasePath(update.filePath, oldPrefix, newPrefix)
        if (filePath === update.filePath) return update
        changed = true
        return { ...update, filePath }
      })
      const markdownViewStates: Record<string, MarkdownViewState> = {}
      for (const [path, viewState] of Object.entries(state.markdownViewStates)) {
        const nextPath = rebasePath(path, oldPrefix, newPrefix) ?? path
        if (nextPath !== path) changed = true
        markdownViewStates[nextPath] = viewState
      }
      return changed ? { files, markdownViewStates, pendingUpdates } : state
    })
  },

  relocateMarkdownFile: (oldPath, newPath, snapshot) => {
    rebasePendingFileSavePaths(oldPath, newPath)
    set((state) => {
      const existing = state.files[oldPath]
      const nextSavedContent = editorContent(newPath, snapshot.content)
      const { [oldPath]: _removed, ...remainingFiles } = state.files
      const files = { ...remainingFiles }
      if (existing) {
        // A watcher can report a conflict after relocation started, or during journal replay.
        const conflict = existing.externalContent !== undefined
        const currentContent = existing.dirty
          ? rewriteRelocatedMarkdownDraft(
              existing.currentContent,
              // An external conflict can have the same link count in a different order.
              conflict ? '' : existing.savedContent,
              nextSavedContent,
              oldPath,
              newPath,
            )
          : nextSavedContent
        files[newPath] = {
          ...existing,
          savedContent: nextSavedContent,
          currentContent,
          dirty: currentContent !== nextSavedContent,
          loading: false,
          versionHash: snapshot.hash || undefined,
          modifiedAt: snapshot.modifiedAt,
          sourceLineOffset: cclinkMarkdownMetadataLineOffset(snapshot.content) || undefined,
          externalContent: conflict ? nextSavedContent : undefined,
          externalHash: conflict ? snapshot.hash : undefined,
          error: conflict ? '文件已被外部修改' : undefined,
        }
      }
      const pendingUpdates = state.pendingUpdates.map((update) =>
        update.filePath === oldPath ? { ...update, filePath: newPath } : update,
      )
      const { [oldPath]: movedViewState, ...remainingViewStates } = state.markdownViewStates
      const markdownViewStates = movedViewState
        ? { ...remainingViewStates, [newPath]: movedViewState }
        : state.markdownViewStates
      return { files, markdownViewStates, pendingUpdates }
    })
  },

  initVirtualFile: (key, seed = '') => {
    set((state) => {
      if (state.files[key]) return state
      // 虚拟文档从未落盘：savedContent 固定为 ''，dirty 反映「有未保存内容」
      return {
        files: {
          ...state.files,
          [key]: {
            sessionId: createEditorFileSessionId(),
            savedContent: '',
            currentContent: seed,
            dirty: seed !== '',
            loading: false,
            diagnostics: [],
          },
        },
      }
    })
  },

  hydrateFromWorkspaceState: (value) => {
    const snapshot = normalizeEditorWorkspaceSnapshot(value)
    if (!snapshot) return
    latestDraft = isWorkspaceStateRestoring()
      ? {
          key: workspaceSectionPersistenceKey('editorDrafts'),
          ownerRevision: getWorkspaceOwnerRevision(),
          files: snapshot.files,
          views: snapshot.markdownViewStates,
          completion: Promise.resolve(),
          protectsContent: false,
        }
      : undefined
    set(snapshot)
  },

  updateMarkdownViewState: (fileKey, scrollTop) => {
    if (!Number.isFinite(scrollTop) || scrollTop < 0) return
    set((state) => {
      const previous = state.markdownViewStates[fileKey]
      if (previous && Math.abs(previous.scrollTop - scrollTop) < 1) return state
      return {
        markdownViewStates: withViewState(state.markdownViewStates, fileKey, {
          ...previous,
          scrollTop,
          updatedAt: Date.now(),
        }),
      }
    })
  },

  updateMarkdownTableColumnWidths: (fileKey, tables) => {
    set((state) => {
      const previous = state.markdownViewStates[fileKey]
      if (JSON.stringify(previous?.tableColumnWidths ?? []) === JSON.stringify(tables)) return state
      const { tableColumnWidths: _dropped, ...rest } = previous ?? { scrollTop: 0, updatedAt: 0 }
      return {
        markdownViewStates: withViewState(state.markdownViewStates, fileKey, {
          ...rest,
          ...(tables.length ? { tableColumnWidths: tables } : {}),
          updatedAt: Date.now(),
        }),
      }
    })
  },
}))

useEditorStore.subscribe((state, previous) => {
  if (state.files !== previous.files || state.markdownViewStates !== previous.markdownViewStates)
    saveStoredEditorFiles(state, previous)
})

async function readTextSnapshot(filePath: string): Promise<FsTextDocumentSnapshot> {
  const fsApi = window.cclinkStudio.fs
  if (fsApi.readTextDocument) return fsApi.readTextDocument(filePath)
  const result = await fsApi.readFile(filePath)
  const content = typeof result === 'string' ? result : result.content
  return {
    path: filePath,
    content,
    size: new TextEncoder().encode(content).byteLength,
    modifiedAt: Date.now(),
    hash: '',
  }
}

function fileStateFromSnapshot(
  snapshot: FsTextDocumentSnapshot,
  diagnostics: MarkdownDiagnostic[] = [],
  sessionId = createEditorFileSessionId(),
): EditorFileState {
  const content = editorContent(snapshot.path, snapshot.content)
  const sourceLineOffset = isMarkdownDocumentPath(snapshot.path)
    ? cclinkMarkdownMetadataLineOffset(snapshot.content)
    : 0
  return {
    sessionId,
    savedContent: content,
    currentContent: content,
    dirty: false,
    loading: false,
    diagnostics: normalizeMarkdownDiagnostics(diagnostics),
    versionHash: snapshot.hash || undefined,
    modifiedAt: snapshot.modifiedAt,
    ...(sourceLineOffset > 0 ? { sourceLineOffset } : {}),
  }
}

function editorContent(filePath: string, content: string): string {
  return isMarkdownDocumentPath(filePath) ? stripCclinkMarkdownMetadata(content) : content
}

function reconcileMarkdownSave(
  filePath: string,
  written: string,
  currentContent: string,
  disk: string,
) {
  if (written === disk || !isMarkdownDocumentPath(filePath))
    return { savedContent: written, currentContent }
  const legacy = '.assets/' + markdownDocumentBaseName(filePath) + '/'
  const managed = markdownAssetDirectoryName(filePath) + '/'
  const rewrites = new Map<string, string>()
  const previous = collectMarkdownDestinations(written)
  const next = collectMarkdownDestinations(disk)
  if (previous.length === next.length) {
    previous.forEach(({ value }, index) => {
      const from = splitMarkdownDestinationSuffix(value).path
      const to = splitMarkdownDestinationSuffix(next[index].value).path
      if (
        decodeMarkdownPath(from).replace(/^\.\//, '').replace(/\\/g, '/').startsWith(legacy) &&
        decodeMarkdownPath(to).startsWith(managed)
      ) {
        rewrites.set(from, to)
      }
    })
  }
  if (!rewrites.size) return { savedContent: written, currentContent }
  const apply = (source: string) =>
    rewriteMarkdownDestinations(source, (destination) => {
      const { path, suffix } = splitMarkdownDestinationSuffix(destination)
      return (rewrites.get(path) ?? path) + suffix
    })
  const savedContent = apply(written)
  return {
    savedContent,
    currentContent: currentContent === written ? savedContent : apply(currentContent),
  }
}

function rewriteRelocatedMarkdownDraft(
  currentContent: string,
  previousSavedContent: string,
  nextSavedContent: string,
  oldPath: string,
  newPath: string,
): string {
  const from = normalizeDirectoryPath(oldPath)
  const to = normalizeDirectoryPath(newPath)
  if (!from || !to || !isMarkdownDocumentPath(oldPath) || !isMarkdownDocumentPath(newPath))
    return currentContent
  const previous = collectMarkdownDestinations(previousSavedContent)
  const next = collectMarkdownDestinations(nextSavedContent)
  const savedRewrites = new Map<string, string>()
  if (previous.length === next.length) {
    previous.forEach((destination, index) => {
      const nextDestination = next[index]
      if (nextDestination && destination.value !== nextDestination.value) {
        savedRewrites.set(destination.value, nextDestination.value)
      }
    })
  }
  const oldAssets = resolvePosixPath(from, markdownAssetDirectoryName(oldPath))!
  const newAssets = markdownAssetDirectoryName(newPath)
  return rewriteMarkdownDestinations(currentContent, (destination) => {
    if (isExternalMarkdownDestination(destination)) return destination
    const { path, suffix } = splitMarkdownDestinationSuffix(destination)
    let decoded: string
    try {
      // Separate query and fragment first so encoded filename delimiters survive rebasing.
      decoded = decodeURIComponent(path).replace(/\\/g, '/')
    } catch {
      decoded = path.replace(/\\/g, '/')
    }
    if (!decoded || decoded.startsWith('/')) return destination
    const savedRewrite = savedRewrites.get(destination)
    if (savedRewrite) return savedRewrite
    // A new reference may not exist in the on-disk relocation snapshot.
    const absolute = resolvePosixPath(from, decoded)
    if (!absolute) return destination
    const managed = absolute === oldAssets || absolute.startsWith(oldAssets + '/')
    if (!managed && from === to) return destination
    const target = managed
      ? newAssets + absolute.slice(oldAssets.length)
      : relativePosixPath(to, absolute)
    if (target === null) return destination
    return encodeMarkdownPath((target || '.') + (decoded.endsWith('/') ? '/' : '')) + suffix
  })
}
