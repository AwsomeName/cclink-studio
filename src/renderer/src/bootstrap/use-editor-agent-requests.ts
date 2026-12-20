import { useEffect } from 'react'
import { editorSessionState, resolveEditorSaveTarget } from '../features/editor-save-target'
import { isMarkdownDocumentPath, markdownAssetDirectoryName } from '@shared/markdown-document'
import type { EditorApiContract } from '@shared/ipc/editor'
import { fileTreeRelocationProjection, useFsStore } from '../stores/fs-store'
import { projectCommittedRelocation } from '../features/file-relocation/file-relocation-transition'
import { getWorkspaceStateOwnerKey } from '../utils/workspace-state'
import {
  normalizeEditorWorkspaceSnapshot,
  assertMarkdownMoveDrafts,
  beginEditorFileRelocation,
  endEditorFileRelocation,
  useEditorStore,
} from '../stores/editor-store'
import { useTabStore } from '../stores/tab-store'

function activeEditorPath(): string | null {
  const tab = useTabStore.getState().getActiveTab()
  return tab?.type === 'editor' ? (tab.filePath ?? null) : null
}

export function listenForRelocations(editor: EditorApiContract) {
  let disposed = false
  const locks = new Map<string, { ids: number[]; timer: ReturnType<typeof setTimeout> }>()
  const release = (id: string) => {
    const lock = locks.get(id)
    if (!lock) return
    locks.delete(id)
    clearTimeout(lock.timer)
    for (const token of lock.ids) endEditorFileRelocation(token)
  }
  const prepare = editor.onRelocationPrepareRequest(async (request) => {
    const prefixes = new Set([...request.sourcePaths, ...request.targetPaths])
    for (const path of [...prefixes])
      if (isMarkdownDocumentPath(path))
        prefixes.add(path.slice(0, path.lastIndexOf('/') + 1) + markdownAssetDirectoryName(path))
    let storedFiles = {}
    if (useFsStore.getState().workspacePath !== request.workspacePath) {
      try {
        const snapshot = await window.cclinkStudio.workspaceState.get(
          request.workspacePath,
          getWorkspaceStateOwnerKey(),
        )
        storedFiles = normalizeEditorWorkspaceSnapshot(snapshot.sections.editorDrafts)?.files ?? {}
      } catch {
        await editor.relocationPrepareResult({ id: request.id, ok: false })
        return
      }
    }
    if (disposed) return
    const files = { ...storedFiles, ...useEditorStore.getState().files }
    const dirtyPaths = Object.keys(files).filter((path) => {
      if (![...prefixes].some((prefix) => path === prefix || path.startsWith(prefix + '/')))
        return false
      const session = editorSessionState(files, path)
      return session.dirty || session.conflict
    })
    if (dirtyPaths.length) {
      await editor.relocationPrepareResult({
        id: request.id,
        ok: false,
        dirtyPaths: dirtyPaths.slice(0, 200),
      })
      return
    }
    const lock = { ids: [] as number[], timer: setTimeout(() => release(request.id), 60_000) }
    locks.set(request.id, lock)
    try {
      for (const source of request.sourcePaths) assertMarkdownMoveDrafts(source, files)
      await Promise.all(
        [...prefixes].map(async (prefix) => {
          const token = await beginEditorFileRelocation(prefix)
          if (locks.get(request.id) === lock) lock.ids.push(token)
          else endEditorFileRelocation(token)
        }),
      )
      await editor.relocationPrepareResult({
        id: request.id,
        ok: locks.has(request.id),
        lockId: request.id,
        activeWorkspaceMismatch: useFsStore.getState().workspacePath !== request.workspacePath,
      })
    } catch {
      release(request.id)
      await editor.relocationPrepareResult({ id: request.id, ok: false })
    }
  })
  const commit = editor.onRelocationCommitRequest(async (request) => {
    try {
      const moves = request.moves.flatMap((move) => [move, ...(move.companionMoves ?? [])])
      const warnings = await projectCommittedRelocation(
        {
          workspacePath: request.workspacePath,
          ...fileTreeRelocationProjection(request.workspacePath),
        },
        request.operationId,
        moves,
        'agent',
        request.relocatedMarkdownTargets,
      )
      await editor.relocationCommitResult({
        id: request.id,
        applied: !warnings.length,
        deferredToRecovery: warnings.includes('workspace-changed'),
        warnings: warnings.slice(0, 32),
      })
    } catch {
      await editor.relocationCommitResult({
        id: request.id,
        applied: false,
        deferredToRecovery: true,
      })
    } finally {
      if (request.lockId) release(request.lockId)
    }
  })
  const abort = editor.onRelocationAbort((request) => release(request.lockId))
  return () => {
    disposed = true
    prepare()
    commit()
    abort()
    for (const id of locks.keys()) release(id)
  }
}

/**
 * Agent save and session-state requests are answered once, by the window, from the editor store
 * that owns every open document's draft — not by whichever editor component happens to be
 * mounted, so a background Tab is reachable and two mounted editors never race to answer.
 */
export function useEditorAgentRequests(): void {
  useEffect(() => {
    const editor = window.cclinkStudio.editor
    const offRelocation = listenForRelocations(editor)
    const offSave = editor.onSaveRequest(async (request) => {
      const target = resolveEditorSaveTarget(
        request.filePath,
        useEditorStore.getState().files,
        activeEditorPath(),
      )
      if (!target.ok) {
        void editor.saveResult(request.id, false, target.error)
        return
      }
      try {
        const result = await useEditorStore.getState().saveFile(target.filePath)
        void editor.saveResult(
          request.id,
          result === 'saved',
          result === 'conflict'
            ? '文件已被外部修改'
            : result === 'moved'
              ? '文件在保存期间已移动，请在新位置重新保存'
              : undefined,
        )
      } catch (error) {
        void editor.saveResult(
          request.id,
          false,
          error instanceof Error ? error.message : '保存失败',
        )
      }
    })
    const offSessionState = editor.onSessionStateRequest((request) => {
      void editor.sessionStateResult(
        request.id,
        editorSessionState(useEditorStore.getState().files, request.filePath),
      )
    })
    return () => {
      offRelocation()
      offSave()
      offSessionState()
    }
  }, [])
}
