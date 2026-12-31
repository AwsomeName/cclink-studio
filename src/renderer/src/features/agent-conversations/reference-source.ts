import { workspaceRefKey } from '@shared/workspace-ref'
import { resolveRemoteWorkspaceFilePath } from '@shared/remote-file-path'
import type { InlineReference } from '@shared/message-parts'
import { useTabStore } from '../../stores/tab-store'
import { useDataSourceStore } from '../../stores/data-source-store'
import { useEditorStore } from '../../stores/editor-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { terminalChoiceError } from '../agent-composer/inline-terminal-grants'
import { isHostAttachment, isSelection } from './payload'
import { remoteFileSource } from '../cclink-remote/remote-file-source'

export const changedSource = '原文件已变化，将发送选取时的内容'
export function snapshotMatches(text: string, item: InlineReference) {
  const {
    startLine: start,
    endLine: end,
    startColumn: left,
    endColumn: right,
    sourceSnapshot,
  } = item.ref
  if (!start || !end || !sourceSnapshot) return false
  const lines = text
    .replaceAll('\r\n', '\n')
    .split('\n')
    .slice(start - 1, end)
  if (lines.length !== end - start + 1) return false
  const original = sourceSnapshot.replaceAll('\r\n', '\n')
  if (lines.join('\n') === original) return true
  if (!left || !right) return false
  lines[lines.length - 1] = lines[lines.length - 1].slice(0, right - 1)
  lines[0] = lines[0].slice(left - 1)
  return lines.join('\n') === original
}
export function referenceStatus(item: InlineReference) {
  const r = item.ref
  const active = useWorkspaceStore.getState().activeWorkspaceRef
  if (r.workspaceKey !== undefined && r.workspaceKey !== workspaceRefKey(active))
    return '此选区属于其他工作空间'
  if (item.kind === 'terminal') {
    if (!isSelection(item)) return terminalChoiceError(item)
    const session = useTabStore.getState().tabs.find((t) => t.id === r.tabId)?.terminal?.sessionId
    if (!session || (r.sourceId && r.sourceId !== session)) return '来源终端已关闭或发生变化'
  }
  if (item.kind === 'file-range') {
    const file = r.path && active.kind !== 'remote' && useEditorStore.getState().files[r.path]
    if (file && r.startLine && !snapshotMatches(file.currentContent, item)) return changedSource
    return
  }
  if (
    ['data-source', 'data-query', 'saved-query', 'data-record'].includes(item.kind) &&
    r.sourceId &&
    !useDataSourceStore.getState().sources.some((s) => s.id === r.sourceId)
  )
    return '数据源不可用，请重新选择'
  if (
    r.tabId &&
    !['file', 'folder'].includes(item.kind) &&
    !useTabStore.getState().tabs.some((t) => t.id === r.tabId)
  )
    return '来源标签页已关闭'
}
export async function checkReference(item: InlineReference) {
  const issue = referenceStatus(item)
  if (issue) return issue
  const { path, startLine } = item.ref
  const workspace = useWorkspaceStore.getState().activeWorkspaceRef
  if (workspace.kind === 'remote' && isHostAttachment(item, workspace.transport)) return
  try {
    if (item.kind === 'file-range') {
      if (!path && !startLine && !item.ref.tabId) return
      if (!startLine || !path) return '无法定位原选区'
      if (workspace.kind === 'remote') {
        const full = resolveRemoteWorkspaceFilePath(workspace, path)
        if (!full || workspaceRefKey(workspace) !== item.ref.workspaceKey)
          return '此选区属于其他工作空间'
        const source = remoteFileSource(
          workspace,
          await window.cclinkStudio.remote.getStatus(workspace),
        )
        const doc = await source.read(full)
        if (doc.kind !== 'text') {
          doc.release?.()
          return '来源已失效'
        }
        if (!snapshotMatches(doc.text, item)) return changedSource
      } else if (!useEditorStore.getState().files[path]) {
        const doc = await window.cclinkStudio.fs.readTextDocument(path)
        if (!snapshotMatches(doc.content, item)) return changedSource
      }
    } else if (item.kind === 'file' || item.kind === 'folder') {
      if (!path || workspace.kind === 'remote') return '文件不可用，请重新选择'
      if (!useEditorStore.getState().files[path]) await window.cclinkStudio.fs.stat(path)
    }
  } catch {
    return '来源已失效，无法定位'
  }
}
