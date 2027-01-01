import { reconcileManuscriptDestination } from '../writing/documents'
import type { FsTextDocumentSnapshot } from '@shared/ipc/fs'
import { isMarkdownDocumentPath } from '@shared/markdown-document'
import { fileTreeRelocationProjection, useFsStore } from '../../stores/fs-store'
import { useAgentStore } from '../../stores/agent-store'
import { useBrowserStore } from '../../stores/browser-store'
import {
  assertMarkdownMoveDrafts,
  beginEditorFileRelocation,
  endEditorFileRelocation,
  useEditorStore,
} from '../../stores/editor-store'
import {
  captureActiveWorkspaceTarget,
  isWorkspaceTargetCurrent,
} from '../../stores/workspace-store'
import { useTabStore } from '../../stores/tab-store'
import { recordRendererDiagnosticLog } from '../diagnostics/renderer-diagnostic-log'
import { toLocalFileUrl } from '../../utils/html-files'
import { beginWorkspaceStateRestore, endWorkspaceStateRestore } from '../../utils/workspace-state'
import { persistRuntimeSections } from '../../utils/workspace-runtime'

export interface FileRelocationMove {
  sourcePath: string
  targetPath: string
}

export interface FileRelocationDiskResult {
  snapshot?: FsTextDocumentSnapshot
  companionMoves?: FileRelocationMove[]
}

export interface FileRelocationTransitionInput {
  workspacePath: string
  sourcePath: string
  targetPath: string
  commitDisk: () => Promise<FileRelocationDiskResult>
  applyFileSystemProjection: (moves: FileRelocationMove[]) => void
  verifyFileSystemProjection: () => Promise<boolean>
  persistFileSystemProjection: () => Promise<void>
}

export interface FileRelocationTransitionResult {
  operationId: string
  committed: true
  warnings: string[]
}

interface BrowserFileBinding {
  tabId: string
  oldUrl: string
  newUrl: string
}

interface ProjectionStage {
  name: string
  apply: () => void
}

let relocationSequence = 0
let relocationQueue: Promise<void> = Promise.resolve()

function nextOperationId(): string {
  relocationSequence += 1
  return `file-relocation-${Date.now()}-${relocationSequence}`
}

function rebasePath(
  path: string | undefined,
  sourcePath: string,
  targetPath: string,
): string | undefined {
  if (!path) return path
  if (path === sourcePath) return targetPath
  if (path.startsWith(sourcePath + '/')) return targetPath + path.slice(sourcePath.length)
  return path
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

function captureBrowserFileBindings(
  sourcePath: string,
  targetPath: string,
  replay: boolean,
): BrowserFileBinding[] {
  const browserState = useBrowserStore.getState()
  return useTabStore.getState().tabs.flatMap((tab) => {
    if (tab.type !== 'browser' || !tab.filePath) return []
    const oldPath = replay ? rebasePath(tab.filePath, targetPath, sourcePath)! : tab.filePath
    const nextPath = rebasePath(oldPath, sourcePath, targetPath)
    if (!nextPath || nextPath === oldPath) return []
    const oldUrl = toLocalFileUrl(oldPath)
    const newUrl = toLocalFileUrl(nextPath)
    const browserTab = browserState.tabs[tab.id]
    if (!browserTab || (browserTab.url !== oldUrl && !(replay && browserTab.url === newUrl)))
      return []
    return [{ tabId: tab.id, oldUrl, newUrl }]
  })
}

function createProjectionStages(
  input: ProjectionInput,
  operationId: string,
  snapshots: Map<string, FsTextDocumentSnapshot>,
  moves: FileRelocationMove[],
  browserBindings: BrowserFileBinding[],
): ProjectionStage[] {
  return [
    {
      name: 'editor',
      apply: () => {
        const editor = useEditorStore.getState()
        for (const move of moves) {
          const snapshot = snapshots.get(move.targetPath)
          if (snapshot) editor.relocateMarkdownFile(move.sourcePath, move.targetPath, snapshot)
          else editor.rebaseFilePaths(move.sourcePath, move.targetPath)
        }
      },
    },
    {
      name: 'tabs',
      apply: () => {
        const tabs = useTabStore.getState()
        for (const move of moves) tabs.rebaseFilePaths(move.sourcePath, move.targetPath)
        const targets = new Set(moves.map((move) => move.targetPath))
        for (const tab of useTabStore.getState().tabs) {
          if (tab.filePath && targets.has(tab.filePath))
            tabs.updateTabTitle(tab.id, baseName(tab.filePath))
        }
      },
    },
    {
      name: 'writing',
      apply: () => {
        for (const move of moves)
          reconcileManuscriptDestination(input.workspacePath, move.targetPath, {
            from: move.sourcePath,
            operationId,
          })
      },
    },
    {
      name: 'agent-resources',
      apply: () => {
        const agent = useAgentStore.getState()
        for (const move of moves) {
          agent.rebaseMountedResourcePaths(move.sourcePath, move.targetPath)
        }
      },
    },
    {
      name: 'browser-state',
      apply: () => {
        const browser = useBrowserStore.getState()
        for (const binding of browserBindings) {
          const current = browser.tabs[binding.tabId]
          if (!current || current.url === binding.newUrl) continue
          browser.setUrl(binding.tabId, binding.newUrl, {
            history: current.history.map((url) => (url === binding.oldUrl ? binding.newUrl : url)),
            historyIndex: current.historyIndex,
          })
        }
      },
    },
    {
      name: 'file-tree',
      apply: () => input.applyFileSystemProjection(moves),
    },
  ]
}

function applyProjectionStages(stages: ProjectionStage[]): string[] {
  let remaining = stages
  for (let attempt = 0; attempt < 2 && remaining.length > 0; attempt += 1) {
    const failed: ProjectionStage[] = []
    for (const stage of remaining) {
      try {
        stage.apply()
      } catch (error) {
        console.error(`[FileRelocation] ${stage.name} 投影失败:`, error)
        failed.push(stage)
      }
    }
    remaining = failed
  }
  return remaining.map((stage) => stage.name)
}

async function navigateBrowserBindings(bindings: BrowserFileBinding[]): Promise<string[]> {
  const navigate = window.cclinkStudio?.browser?.navigate
  if (!navigate || bindings.length === 0) return []
  const results = await Promise.allSettled(
    bindings.map((binding) => navigate(binding.tabId, binding.newUrl)),
  )
  return results.flatMap((result, index) => {
    if (result.status === 'fulfilled') return []
    console.warn('[FileRelocation] 本地 HTML 重新导航失败:', {
      tabId: bindings[index]?.tabId,
      error: result.reason,
    })
    return [`browser-navigation:${bindings[index]?.tabId ?? 'unknown'}`]
  })
}

type ProjectionInput = Pick<
  FileRelocationTransitionInput,
  | 'workspacePath'
  | 'applyFileSystemProjection'
  | 'verifyFileSystemProjection'
  | 'persistFileSystemProjection'
>

async function persistRelocationProjection(
  input: ProjectionInput,
  current: () => boolean,
): Promise<string[]> {
  let warnings: string[] = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!current()) return ['workspace-changed']
    warnings = []
    const [runtimePersistence, fsPersistence] = await Promise.allSettled([
      persistRuntimeSections(input.workspacePath),
      input.persistFileSystemProjection(),
    ])
    if (runtimePersistence.status === 'rejected') {
      warnings.push('persistence:runtime')
    } else if (!runtimePersistence.value.success) {
      warnings.push(
        ...runtimePersistence.value.failures.map((failure) => `persistence:${failure.section}`),
      )
    }
    if (fsPersistence.status === 'rejected') warnings.push('persistence:file-tree')
    if (warnings.length === 0) return []
  }
  return warnings
}

async function runTransition(
  input: FileRelocationTransitionInput,
  current: () => boolean,
): Promise<FileRelocationTransitionResult> {
  const check = () => {
    if (!current()) throw Error('工作空间已切换，取消文件移动')
  }
  check()
  const operationId = nextOperationId()
  const editorLock = await beginEditorFileRelocation(input.sourcePath)

  try {
    check()
    assertMarkdownMoveDrafts(input.sourcePath, useEditorStore.getState().files)
    await window.cclinkStudio.fs.beginFileRelocation({
      operationId,
      workspacePath: input.workspacePath,
      moves: [{ sourcePath: input.sourcePath, targetPath: input.targetPath }],
    })
    let diskResult: FileRelocationDiskResult
    try {
      check()
      diskResult = await input.commitDisk()
    } catch (error) {
      // A clean failure must not reserve the path forever. Let the journal distinguish
      // an untouched source from a partial disk commit before the next UI or Agent retry.
      await window.cclinkStudio.fs
        .listPendingFileRelocations(input.workspacePath)
        .catch(() => undefined)
      throw error
    }
    // Once disk has committed, leave the original journal for replay. Never
    // acknowledge or project through a newer activation of the same path.
    if (!current()) return { operationId, committed: true, warnings: ['workspace-changed'] }
    const moves = [
      { sourcePath: input.sourcePath, targetPath: input.targetPath },
      ...(diskResult.companionMoves ?? []),
    ]
    await window.cclinkStudio.fs.markFileRelocationCommitted({ operationId, moves })
    if (!current()) return { operationId, committed: true, warnings: ['workspace-changed'] }
    const warnings = await applyCommittedRelocation(
      input,
      operationId,
      moves,
      'ui',
      [],
      diskResult.snapshot,
    )
    return { operationId, committed: true, warnings }
  } finally {
    endEditorFileRelocation(editorLock)
  }
}

function active(workspacePath: string) {
  return useFsStore.getState().workspacePath === workspacePath
}

/** Apply disk facts to the current workspace. A failed stage leaves the journal replayable. */
async function applyCommittedRelocation(
  input: ProjectionInput,
  operationId: string,
  moves: FileRelocationMove[],
  origin: 'agent' | 'ui' | 'recovery',
  markdownTargets: string[],
  primarySnapshot?: FsTextDocumentSnapshot,
) {
  const target = captureActiveWorkspaceTarget()
  const current = () =>
    isWorkspaceTargetCurrent(target) &&
    active(input.workspacePath) &&
    (origin === 'ui' ||
      (target.ref.kind === 'local' &&
        target.ref.path === input.workspacePath &&
        !useFsStore.getState().switchingPath))
  if (!current()) return ['workspace-changed']
  const warnings: string[] = []
  const snapshots = new Map<string, FsTextDocumentSnapshot>()
  if (primarySnapshot) snapshots.set(primarySnapshot.path, primarySnapshot)
  const markdown = new Set(markdownTargets)
  for (const move of moves) {
    if (markdown.has(move.targetPath) && useEditorStore.getState().files[move.sourcePath]) {
      try {
        snapshots.set(
          move.targetPath,
          await window.cclinkStudio.fs.readTextDocument(move.targetPath),
        )
      } catch {
        return ['snapshot:markdown']
      }
    }
  }
  if (!current()) return ['workspace-changed']
  const bindings = moves.flatMap((move) =>
    captureBrowserFileBindings(move.sourcePath, move.targetPath, origin === 'recovery'),
  )
  beginWorkspaceStateRestore()
  try {
    warnings.push(
      ...applyProjectionStages(
        createProjectionStages(input, operationId, snapshots, moves, bindings),
      ).map((stage) => 'projection:' + stage),
    )
  } finally {
    endWorkspaceStateRestore()
  }
  if (!warnings.length) warnings.push(...(await persistRelocationProjection(input, current)))
  if (!current()) return ['workspace-changed']
  const [verified, browserWarnings] = await Promise.all([
    input.verifyFileSystemProjection(),
    navigateBrowserBindings(bindings),
  ])
  if (!verified) warnings.push('verification:file-tree')
  warnings.push(...browserWarnings)
  if (!current()) return ['workspace-changed']
  if (!warnings.length) await window.cclinkStudio.fs.completeFileRelocation(operationId)
  recordRendererDiagnosticLog(warnings.length ? 'warn' : 'info', [
    '[FileRelocation] completed',
    { operationId, origin, warnings },
  ])
  return warnings
}

export function projectCommittedRelocation(...args: Parameters<typeof applyCommittedRelocation>) {
  const target = captureActiveWorkspaceTarget()
  return serializeRelocation(async () =>
    isWorkspaceTargetCurrent(target) ? applyCommittedRelocation(...args) : ['workspace-changed'],
  )
}

export function recoverPendingFileRelocations(
  workspacePath: string,
  refreshFileTree?: () => Promise<void>,
) {
  return serializeRelocation(() => replayJournal(workspacePath, refreshFileTree))
}

async function replayJournal(workspacePath: string, refreshFileTree?: () => Promise<void>) {
  const entries = await window.cclinkStudio.fs.listPendingFileRelocations(workspacePath)
  let recovered = 0,
    conflicts = 0,
    pending = 0
  for (const entry of entries) {
    if (entry.state === 'conflict') {
      conflicts++
      recordRendererDiagnosticLog('warn', [
        '[FileRelocation] recovery conflict',
        { operationId: entry.operationId, origin: 'recovery' },
      ])
      continue
    }
    const fsProjection = fileTreeRelocationProjection(workspacePath)
    const warnings = await applyCommittedRelocation(
      { workspacePath, ...fsProjection },
      entry.operationId,
      entry.moves,
      'recovery',
      entry.moves
        .filter(
          (move) =>
            isMarkdownDocumentPath(move.sourcePath) && isMarkdownDocumentPath(move.targetPath),
        )
        .map((move) => move.targetPath),
    )
    if (warnings.length) pending++
    else recovered++
  }
  if (recovered && refreshFileTree && active(workspacePath)) await refreshFileTree()
  return { recovered, conflicts, pending }
}

/** Serialize local file relocations so overlapping directory moves cannot interleave projections. */
export async function executeFileRelocationTransition(
  input: FileRelocationTransitionInput,
): Promise<FileRelocationTransitionResult> {
  const target = captureActiveWorkspaceTarget()
  const current = () => isWorkspaceTargetCurrent(target) && active(input.workspacePath)
  return serializeRelocation(() => runTransition(input, current))
}

function serializeRelocation<T>(apply: () => Promise<T>): Promise<T> {
  const result = relocationQueue.then(apply)
  relocationQueue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}
