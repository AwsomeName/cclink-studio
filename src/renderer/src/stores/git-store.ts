import type { RemoteWorkspaceRef } from '@shared/workspace-ref'
import { create } from 'zustand'
import type {
  GitHistoryEntry,
  RemoteGitResult,
  GitChangeArea,
  GitDiffRequest,
  GitDiffResult,
  GitOperationResult,
  GitSyncInput,
  GitRepositorySnapshot,
} from '@shared/git'

type GitTab = 'changes' | 'commit' | 'history'
export const remoteGitMessages = {
  unsupported: '当前连接未提供 Git 接口',
  offline: '远程 Git 连接失败，请重新检查',
  denied: '没有权限访问远程 Git，请检查连接',
  changed: '仓库或连接已变化，请刷新后重试',
  failed: '远程 Git 读取失败，请重试',
  outside: '请打开仓库根目录，当前目录与仓库根不一致',
  'not-repository': '当前目录未建仓',
  'too-large': '差异过大，无法显示',
}
type GitFailure = keyof typeof remoteGitMessages
interface GitState {
  remoteRef: RemoteWorkspaceRef | null
  remoteFailure: GitFailure | null
  history: GitHistoryEntry[] | null
  historyError: string | null
  loadHistory: () => Promise<void>
  workspacePath: string | null
  snapshot: GitRepositorySnapshot | null
  loading: boolean
  error: string | null
  selectedDiff: GitDiffRequest | null
  diff: GitDiffResult | null
  diffLoading: boolean
  operation: 'commit' | 'push' | 'sync' | null
  syncIntent: boolean
  syncResult: GitOperationResult | null
  sync: (commit?: GitSyncInput['commit']) => Promise<void>
  operationError: string | null
  operationDialogOpen: boolean
  operationDialogTab: GitTab
  operationDialogWorkspacePath: string | null
  operationDialogBaselineRevision: string | null
  commitMessage: string
  selectedCommitPaths: string[]
  operationNotice: GitOperationNotice | null
  loadWorkspace: (
    workspacePath: string | null,
    remoteRef?: RemoteWorkspaceRef | null,
  ) => Promise<void>
  refresh: () => Promise<void>
  loadDiff: (path: string, area: GitChangeArea) => Promise<void>
  clearDiff: () => void
  openOperationDialog: (tab: GitTab, syncIntent?: boolean) => void
  closeOperationDialog: () => void
  setOperationDialogTab: (tab: GitTab) => void
  setCommitMessage: (message: string) => void
  setCommitPaths: (paths: string[]) => void
  clearCommitDraft: () => void
  acceptLatestDialogSnapshot: () => void
  setOperationNotice: (notice: GitOperationNotice | null) => void
  commit: (message: string, pathsToStage: string[]) => Promise<GitOperationResult | null>
  push: () => Promise<GitOperationResult | null>
}

export interface GitOperationNotice {
  tone: 'success' | 'error' | 'info'
  title: string
  detail?: string
}

let historyGeneration = 0
let loadGeneration = 0
let diffGeneration = 0
let workspaceGeneration = 0

export const useGitStore = create<GitState>((set, get) => ({
  remoteRef: null,
  remoteFailure: null,
  history: null,
  historyError: null,
  workspacePath: null,
  snapshot: null,
  loading: false,
  error: null,
  selectedDiff: null,
  diff: null,
  diffLoading: false,
  operation: null,
  syncIntent: false,
  syncResult: null,
  operationError: null,
  operationDialogOpen: false,
  operationDialogTab: 'changes',
  operationDialogWorkspacePath: null,
  operationDialogBaselineRevision: null,
  commitMessage: '',
  selectedCommitPaths: [],
  operationNotice: null,

  loadWorkspace: async (workspacePath, remoteRef = null) => {
    // workspacePath is exclusively the local write target, even for identical paths.
    if (remoteRef) workspacePath = null
    const generation = ++loadGeneration
    if (get().workspacePath !== workspacePath || get().remoteRef || remoteRef) workspaceGeneration++
    if (!workspacePath) {
      diffGeneration += 1
      set({
        remoteRef,
        remoteFailure: null,
        history: null,
        historyError: null,
        workspacePath: null,
        snapshot: null,
        loading: !!remoteRef,
        error: null,
        selectedDiff: null,
        diff: null,
        diffLoading: false,
        operation: null,
        operationError: null,
        syncResult: null,
        ...emptyOperationDialogState(),
      })
      if (remoteRef) await loadSnapshot(null, generation, set, get)
      return
    }
    const changed = get().workspacePath !== workspacePath
    if (changed) diffGeneration++
    set({
      workspacePath,
      remoteRef: null,
      remoteFailure: null,
      history: null,
      historyError: null,
      loading: true,
      error: null,
      ...(changed ? { snapshot: null } : {}),
      ...(changed ? { selectedDiff: null, diff: null, diffLoading: false } : {}),
      ...(changed ? { operation: null, operationError: null, syncResult: null } : {}),
      ...(changed ? emptyOperationDialogState() : {}),
    })
    await loadSnapshot(workspacePath, generation, set, get)
  },

  refresh: async () => {
    const workspacePath = get().workspacePath
    if (!workspacePath && !get().remoteRef) return
    const generation = ++loadGeneration
    const selected = get().selectedDiff
    set({ loading: true, error: null })
    await loadSnapshot(workspacePath, generation, set, get)
    if (
      generation === loadGeneration &&
      get().operationDialogOpen &&
      get().operationDialogTab === 'history'
    )
      void get().loadHistory()
    if (
      !selected ||
      generation !== loadGeneration ||
      selected !== get().selectedDiff ||
      get().error
    )
      return
    const entry = get().snapshot?.changes.find((change) => change.path === selected.path)
    const exists =
      entry &&
      {
        staged: entry.stagedStatus,
        unstaged: entry.unstagedStatus,
        conflicted: entry.conflicted,
        untracked: entry.untracked,
      }[selected.area]
    if (exists) await get().loadDiff(selected.path, selected.area)
    else get().clearDiff()
  },

  loadHistory: async () => {
    const { remoteRef: ref, snapshot } = get()
    if (!ref || !snapshot) return
    const request = ++historyGeneration
    set({ history: null, historyError: null })
    const result = await readRemote({ action: 'log', ref, revision: snapshot.revision })
    if (request !== historyGeneration || get().snapshot !== snapshot || get().remoteRef !== ref)
      return
    if (result.kind === 'log') set({ history: result.commits })
    else set({ historyError: failureMessage(result) })
  },
  loadDiff: async (path, area) => {
    const { remoteRef: ref, snapshot } = get()
    const workspacePath = ref?.path ?? get().workspacePath
    if (!workspacePath || (ref && !snapshot)) return
    const generation = ++diffGeneration
    const input: GitDiffRequest = { workspacePath, path, area }
    const previous = get().diff
    const keep =
      previous?.workspacePath === workspacePath && previous.path === path && previous.area === area
    set({ selectedDiff: input, diff: keep ? previous : null, diffLoading: !keep })
    try {
      const remote = ref
        ? await readRemote({ action: 'diff', path, area, ref, revision: snapshot!.revision })
        : null
      if (remote && remote.kind !== 'diff') throw Error(failureMessage(remote))
      const diff = remote ? remote.diff : await window.cclinkStudio.git.getDiff(input)
      if (
        generation !== diffGeneration ||
        (get().remoteRef?.path ?? get().workspacePath) !== workspacePath ||
        get().selectedDiff?.path !== path ||
        get().selectedDiff?.area !== area
      ) {
        return
      }
      set({ diff, diffLoading: false })
    } catch (error: unknown) {
      if (
        generation !== diffGeneration ||
        (get().remoteRef?.path ?? get().workspacePath) !== workspacePath
      )
        return
      set({
        diffLoading: false,
        diff: {
          ...input,
          content: '',
          truncated: false,
          binary: false,
          error: error instanceof Error ? error.message : 'Git Diff 读取失败',
        },
      })
    }
  },

  clearDiff: () => {
    diffGeneration += 1
    set({ selectedDiff: null, diff: null, diffLoading: false })
  },

  openOperationDialog: (tab, syncIntent = false) => {
    const { remoteRef, snapshot } = get()
    const workspacePath = remoteRef?.path ?? get().workspacePath
    if (
      !workspacePath ||
      !snapshot ||
      snapshot.availability !== 'available' ||
      (remoteRef ? tab === 'commit' || syncIntent : tab === 'history')
    )
      return
    const stageablePaths = snapshot.changes
      .filter((change) => !change.conflicted && (change.unstagedStatus || change.untracked))
      .map((change) => change.path)
    set({
      operationDialogOpen: true,
      syncIntent,
      operationDialogTab: tab,
      operationDialogWorkspacePath: workspacePath,
      operationDialogBaselineRevision: snapshot.revision,
      selectedCommitPaths: tab === 'commit' ? stageablePaths : get().selectedCommitPaths,
      operationNotice: null,
    })
    if (tab === 'history') void get().loadHistory()
  },

  closeOperationDialog: () => {
    historyGeneration++
    diffGeneration += 1
    set({
      ...emptyOperationDialogState(),
      history: null,
      historyError: null,
      selectedDiff: null,
      diff: null,
      diffLoading: false,
    })
  },

  setOperationDialogTab: (tab) => {
    if (get().remoteRef ? tab === 'commit' : tab === 'history') return
    set({ operationDialogTab: tab })
    if (tab === 'history') void get().loadHistory()
  },
  setCommitMessage: (commitMessage) => set({ commitMessage }),
  setCommitPaths: (paths) => set({ selectedCommitPaths: [...new Set(paths)] }),
  clearCommitDraft: () => set({ commitMessage: '', selectedCommitPaths: [] }),
  acceptLatestDialogSnapshot: () => {
    const { snapshot, selectedCommitPaths } = get()
    if (!snapshot || snapshot.availability !== 'available') return
    const stageablePaths = new Set(
      snapshot.changes
        .filter((change) => !change.conflicted && (change.unstagedStatus || change.untracked))
        .map((change) => change.path),
    )
    set({
      operationDialogBaselineRevision: snapshot.revision,
      selectedCommitPaths: selectedCommitPaths.filter((path) => stageablePaths.has(path)),
      operationNotice: null,
    })
  },
  setOperationNotice: (operationNotice) => set({ operationNotice }),

  commit: async (message, pathsToStage) => {
    const generation = workspaceGeneration
    const { workspacePath, snapshot, operation } = get()
    if (!workspacePath || !snapshot || snapshot.availability !== 'available' || operation) {
      return null
    }
    set({ operation: 'commit', operationError: null })
    try {
      const result = await window.cclinkStudio.git.commit({
        workspacePath,
        expectedRevision: snapshot.revision,
        message,
        pathsToStage,
      })
      if (generation !== workspaceGeneration || get().workspacePath !== workspacePath) return null
      loadGeneration += 1
      diffGeneration += 1
      set({
        snapshot: result.snapshot,
        operation: null,
        operationError: result.success ? null : result.message,
        selectedDiff: null,
        diff: null,
        diffLoading: false,
      })
      return result
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Git 提交失败'
      if (generation === workspaceGeneration && get().workspacePath === workspacePath)
        set({ operation: null, operationError: message })
      return null
    }
  },

  sync: async (commit) => {
    const generation = workspaceGeneration
    const { workspacePath, snapshot, operation } = get()
    if (!workspacePath || !snapshot || operation) return
    set({ operation: 'sync', operationError: null, syncResult: null })
    try {
      const result = await window.cclinkStudio.git.sync({
        workspacePath,
        expectedRevision: snapshot.revision,
        commit,
      })
      if (generation !== workspaceGeneration || get().workspacePath !== workspacePath) return
      loadGeneration += 1
      set({ snapshot: result.snapshot, loading: false, syncResult: result, operation: null })
    } catch (error) {
      if (generation === workspaceGeneration && get().workspacePath === workspacePath)
        set({
          operation: null,
          operationError: error instanceof Error ? error.message : '同步失败',
        })
    }
  },

  push: async () => {
    const generation = workspaceGeneration
    const { workspacePath, snapshot, operation } = get()
    if (
      !workspacePath ||
      !snapshot ||
      snapshot.availability !== 'available' ||
      !snapshot.headOid ||
      operation
    ) {
      return null
    }
    set({ operation: 'push', operationError: null })
    try {
      const result = await window.cclinkStudio.git.push({
        workspacePath,
        expectedHeadOid: snapshot.headOid,
      })
      if (generation !== workspaceGeneration || get().workspacePath !== workspacePath) return null
      loadGeneration += 1
      set({
        snapshot: result.snapshot,
        operation: null,
        operationError: result.success ? null : result.message,
      })
      return result
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Git Push 失败'
      if (generation === workspaceGeneration && get().workspacePath === workspacePath)
        set({ operation: null, operationError: message })
      return null
    }
  },
}))

function emptyOperationDialogState(): Pick<
  GitState,
  | 'syncIntent'
  | 'operationDialogOpen'
  | 'operationDialogTab'
  | 'operationDialogWorkspacePath'
  | 'operationDialogBaselineRevision'
  | 'commitMessage'
  | 'selectedCommitPaths'
  | 'operationNotice'
> {
  return {
    syncIntent: false,
    operationDialogOpen: false,
    operationDialogTab: 'changes',
    operationDialogWorkspacePath: null,
    operationDialogBaselineRevision: null,
    commitMessage: '',
    selectedCommitPaths: [],
    operationNotice: null,
  }
}

async function readRemote(input: import('@shared/git').RemoteGitRequest): Promise<RemoteGitResult> {
  try {
    return await window.cclinkStudio.git.readRemote(input)
  } catch {
    return { kind: 'error', code: 'failed' }
  }
}
function failureMessage(result: RemoteGitResult) {
  return remoteGitMessages[result.kind === 'error' ? result.code : 'failed']
}
async function loadSnapshot(
  workspacePath: string | null,
  generation: number,
  set: (partial: Partial<GitState>) => void,
  get: () => GitState,
): Promise<void> {
  try {
    const ref = get().remoteRef
    if (ref) {
      const result = await readRemote({ ref, action: 'status' })
      if (generation !== loadGeneration || get().remoteRef !== ref) return
      diffGeneration++
      if (result.kind === 'status') {
        set({
          snapshot: result.snapshot,
          loading: false,
          error: null,
          remoteFailure: null,
          history: null,
          diff: null,
          diffLoading: false,
        })
      } else {
        set({
          snapshot: null,
          loading: false,
          error: failureMessage(result),
          remoteFailure: result.kind === 'error' ? result.code : 'failed',
          history: null,
          diff: null,
          selectedDiff: null,
          diffLoading: false,
          ...emptyOperationDialogState(),
        })
      }
      return
    }
    if (!workspacePath) return
    const snapshot = await window.cclinkStudio.git.getSnapshot(workspacePath)
    if (generation !== loadGeneration || get().workspacePath !== workspacePath) return
    set({ snapshot, loading: false, error: null })
  } catch (error: unknown) {
    if (generation !== loadGeneration || get().workspacePath !== workspacePath) return
    set({
      loading: false,
      error: error instanceof Error ? error.message : 'Git 状态读取失败',
    })
  }
}
