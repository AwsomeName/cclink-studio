import {
  locateRemoteEntry,
  remoteDirectoryReader,
  useRemoteTreeLocation,
} from './remote-tree-location'
import { useCallback, useEffect, useState } from 'react'
import { FileTreeHeading } from '../../components/sidebar/file-tree-heading'
import { CodexHostFileSearch } from '../codexhost-workspace/CodexHostFileSearch'
import type { CclinkTreeNode } from '@shared/cclink'
import { workspaceRefKey, type RemoteWorkspaceRef } from '@shared/workspace-ref'
import type { RemoteCapabilitySet } from '@shared/remote-protocol'
import type { RemoteDiagnosticReport } from '@shared/remote-protocol'
import { createRemoteMutationIdentity } from '@shared/remote-mutation-identity'
import { useCclinkStore, useTabStore } from '../../stores'
import { IconRefresh } from '../../components/common/Icons'
import { FileTreeIcons, getFileIcon } from '../../components/sidebar/file-tree-icons'
import {
  clearRemoteFileDraftPaths,
  rebaseRemoteFileDraftPaths,
} from '../../utils/remote-file-draft-registry'

export function RemoteFileTree({
  workspaceRef,
}: {
  workspaceRef: RemoteWorkspaceRef
}): React.ReactElement {
  const [root, setRoot] = useState<CclinkTreeNode | null>(null)
  const [children, setChildren] = useState<Record<string, CclinkTreeNode[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([workspaceRef.path]))
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<CclinkTreeNode | null>(null)
  const [capabilities, setCapabilities] = useState<RemoteCapabilitySet | null>(null)
  // ADR 0045: a provider that cannot write at all hides the write actions instead of greying them.
  const readOnly =
    workspaceRef.transport === 'codexhost' ||
    (capabilities !== null &&
      !capabilities.file.write &&
      !capabilities.file.create &&
      !capabilities.file.rename &&
      !capabilities.file.delete)
  const [diagnostic, setDiagnostic] = useState<RemoteDiagnosticReport | null>(null)
  const sessions = useCclinkStore((state) => state.sessions)
  const selectedSessionId = useCclinkStore((state) => state.selectedSessionId)
  const createSession = useCclinkStore((state) => state.createSession)

  const loadRoot = useCallback(async (): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.remote.listFileTree({
        ref: workspaceRef,
        path: workspaceRef.path,
        depth: 1,
      })
      if (!result.success || !result.tree) throw new Error(result.error || '远程文件树不可用')
      setExpanded(new Set([workspaceRef.path]))
      setRoot(result.tree)
      setChildren({ [result.tree.path]: result.tree.children ?? [] })
      const status = await window.cclinkStudio.remote.getStatus(workspaceRef)
      setCapabilities(status.capabilities)
    } catch (loadError) {
      setRoot(null)
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      setLoading(false)
    }
  }, [workspaceRef])
  useEffect(() => {
    void loadRoot()
    if (workspaceRef.transport !== 'codexhost') return
    const refresh = (event: Event) => {
      if ((event as CustomEvent<string>).detail === workspaceRefKey(workspaceRef)) void loadRoot()
    }
    window.addEventListener('codexhost-refresh-tree', refresh)
    return () => window.removeEventListener('codexhost-refresh-tree', refresh)
  }, [loadRoot, workspaceRef])

  const reveal = useRemoteTreeLocation((s) => s.request)
  useEffect(() => {
    if (!root || !reveal || reveal.key !== workspaceRefKey(workspaceRef)) return
    let active = true
    const read = remoteDirectoryReader(workspaceRef)
    const directories: Record<string, CclinkTreeNode[]> = {}
    const collect = (node: CclinkTreeNode) => {
      directories[node.path] = node.children ?? []
    }
    void (async () => {
      const target = await locateRemoteEntry(workspaceRef, reveal.relative, read, collect)
      const directory = target?.type === 'directory' ? await read(target.path) : null
      if (!active) return
      if (target && directory) {
        collect(directory)
        setChildren((current) => ({ ...current, ...directories }))
        setExpanded((current) => new Set([...current, ...Object.keys(directories)]))
        setSelected(target)
      } else setError('远程目录已移动或暂时不可用')
      if (useRemoteTreeLocation.getState().request === reveal)
        useRemoteTreeLocation.setState({ request: null })
    })()
    return () => {
      active = false
    }
  }, [root, reveal, workspaceRef])

  const toggle = async (node: CclinkTreeNode): Promise<void> => {
    setSelected(node)
    if (expanded.has(node.path)) {
      setExpanded((current) => {
        const next = new Set(current)
        next.delete(node.path)
        return next
      })
      return
    }
    if (!children[node.path]) {
      const result = await window.cclinkStudio.remote.listFileTree({
        ref: workspaceRef,
        path: node.path,
        depth: 1,
      })
      if (!result.success || !result.tree) {
        setError(result.error || '目录读取失败')
        return
      }
      setChildren((current) => ({ ...current, [node.path]: result.tree?.children ?? [] }))
    }
    setExpanded((current) => new Set(current).add(node.path))
  }

  const openFile = (node: CclinkTreeNode, line?: number): void => {
    setSelected(node)
    useTabStore.getState().openTab({
      type: 'remote-file',
      title: node.name,
      icon: getFileIcon(node),
      filePath: node.path,
      workspaceRef,
      remoteFile: {
        line,
        serverId: workspaceRef.endpointId,
        workspaceId: workspaceRef.workspaceId,
        workspacePath: workspaceRef.path,
        path: node.path,
      },
    })
  }
  const ensureMutationSession = async () => {
    const existing = sessions.find(
      (session) =>
        session.id === selectedSessionId &&
        session.serverId === workspaceRef.endpointId &&
        session.workspaceId === workspaceRef.workspaceId,
    )
    return existing ?? createSession(workspaceRef, '远程文件操作')
  }
  const mutationBase = async () => {
    const session = await ensureMutationSession()
    return {
      ref: workspaceRef,
      sessionId: session.id,
      ...createRemoteMutationIdentity(),
    }
  }
  const joinRemotePath = (parent: string, name: string): string =>
    `${parent.replace(/[\\/]$/u, '')}${parent.includes('\\') && !parent.includes('/') ? '\\' : '/'}${name}`
  const createEntry = async (type: 'file' | 'directory'): Promise<void> => {
    const parent =
      selected?.type === 'directory' ? selected.path : (root?.path ?? workspaceRef.path)
    const name = window.prompt(type === 'file' ? '新文件名' : '新文件夹名')?.trim()
    if (!name || name === '.' || name === '..' || /[\\/\0]/u.test(name)) return
    try {
      const result = await window.cclinkStudio.remote.createFile({
        ...(await mutationBase()),
        path: joinRemotePath(parent, name),
        type,
        ...(type === 'file' ? { content: '' } : {}),
      })
      if (!result.success) throw new Error(result.error || '创建失败')
      await loadRoot()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    }
  }
  const renameSelected = async (): Promise<void> => {
    if (!selected || selected.path === workspaceRef.path) return
    const name = window.prompt('新名称', selected.name)?.trim()
    if (!name || name === selected.name || /[\\/\0]/u.test(name)) return
    const separator = selected.path.includes('\\') && !selected.path.includes('/') ? '\\' : '/'
    const parent = selected.path.slice(0, selected.path.lastIndexOf(separator))
    try {
      const result = await window.cclinkStudio.remote.renameFile({
        ...(await mutationBase()),
        oldPath: selected.path,
        newPath: joinRemotePath(parent, name),
      })
      if (!result.success) throw new Error(result.error || '重命名失败')
      const newPath = result.path ?? joinRemotePath(parent, name)
      rebaseRemoteFileDraftPaths(workspaceRef, selected.path, newPath)
      useTabStore
        .getState()
        .rebaseRemoteFilePaths(
          workspaceRef.endpointId,
          workspaceRef.workspaceId,
          selected.path,
          newPath,
        )
      setSelected(null)
      await loadRoot()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    }
  }
  const deleteSelected = async (): Promise<void> => {
    if (!selected || selected.path === workspaceRef.path) return
    const affectedTabs = useTabStore.getState().tabs.filter((tab) => {
      const file = tab.remoteFile
      return Boolean(
        file &&
        file.serverId === workspaceRef.endpointId &&
        file.workspaceId === workspaceRef.workspaceId &&
        (file.path === selected.path ||
          file.path.startsWith(`${selected.path}/`) ||
          file.path.startsWith(`${selected.path}\\`)),
      )
    })
    const dirtyCount = affectedTabs.filter((tab) => tab.dirty).length
    const { response } = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '删除远程文件',
      message: `确定删除远程${selected.type === 'directory' ? '目录' : '文件'}“${selected.name}”？`,
      detail:
        dirtyCount > 0
          ? `其中 ${dirtyCount} 个已打开文件有未保存修改；继续会同时永久丢弃这些草稿。`
          : '该操作会立即修改远程设备上的文件，无法从 Studio 撤销。',
      buttons: ['取消', '确认删除'],
      defaultId: 0,
      cancelId: 0,
    })
    if (response !== 1) return
    try {
      let expectedSha256: string | undefined
      if (selected.type === 'file') {
        const current = await window.cclinkStudio.remote.readFile({
          ref: workspaceRef,
          path: selected.path,
        })
        if (!current.success || !current.file?.complete || !current.file.sha256) {
          throw new Error(current.error || '删除前无法确认远程文件版本，已停止删除')
        }
        expectedSha256 = current.file.sha256
      }
      const result = await window.cclinkStudio.remote.deleteFile({
        ...(await mutationBase()),
        path: selected.path,
        recursive: selected.type === 'directory',
        ...(expectedSha256 ? { expectedSha256 } : {}),
      })
      if (!result.success) throw new Error(result.error || '删除失败')
      clearRemoteFileDraftPaths(workspaceRef, selected.path)
      useTabStore
        .getState()
        .closeRemoteFilePaths(workspaceRef.endpointId, workspaceRef.workspaceId, selected.path)
      setSelected(null)
      await loadRoot()
    } catch (mutationError) {
      setError(mutationError instanceof Error ? mutationError.message : String(mutationError))
    }
  }
  const renderNode = (node: CclinkTreeNode, depth: number): React.ReactNode => {
    const open = expanded.has(node.path)
    const directory = node.type === 'directory'
    const active = selected?.path === node.path
    return (
      <div key={node.path} className="file-tree-node">
        <button
          className={`remote-tree-row file-tree-item ${node.type} ${active ? 'selected' : ''}`}
          type="button"
          title={node.path}
          aria-expanded={directory ? open : undefined}
          style={{ paddingLeft: 8 + depth * 16 }}
          onClick={() => (directory ? void toggle(node) : openFile(node))}
        >
          <FileTreeIcons node={node} expanded={open} />
          <span className="file-tree-name">{node.name}</span>
        </button>
        {directory &&
          open &&
          (children[node.path] ?? node.children ?? []).map((child) => renderNode(child, depth + 1))}
      </div>
    )
  }
  return (
    <div className="file-tree-shell remote-file-tree">
      <div
        className="file-tree-toolbar"
        title={`${workspaceRef.endpointName || (workspaceRef.transport === 'codexhost' ? 'CodexHost' : 'CCLink')} · ${workspaceRef.path}`}
      >
        <FileTreeHeading />
        {readOnly && (
          <span className="remote-tree-readonly" title="修改文件请在会话里让 AI 执行">
            只读
          </span>
        )}
        <button
          className="file-tree-toolbar-btn"
          type="button"
          title="刷新文件树"
          aria-label="刷新文件树"
          disabled={loading}
          onClick={() => void loadRoot()}
        >
          <IconRefresh size={13} />
        </button>
        <button
          className="file-tree-toolbar-btn remote-tree-diagnose"
          type="button"
          title="诊断远程连接"
          onClick={() =>
            void window.cclinkStudio.remote
              .diagnose(workspaceRef)
              .then(setDiagnostic)
              .catch((diagnosticError: unknown) =>
                setError(
                  diagnosticError instanceof Error
                    ? diagnosticError.message
                    : String(diagnosticError),
                ),
              )
          }
        >
          诊断
        </button>
      </div>
      {workspaceRef.transport === 'codexhost' && (
        <CodexHostFileSearch
          key={JSON.stringify(workspaceRef)}
          workspaceRef={workspaceRef}
          onOpen={(path, line) =>
            openFile(
              {
                id: path,
                path,
                name: path.split('/').pop() || path,
                type: 'file',
                modifiedByAgent: false,
              },
              line,
            )
          }
        />
      )}
      {!readOnly && (
        <div className="remote-tree-actions">
          <button disabled={!capabilities?.file.create} onClick={() => void createEntry('file')}>
            新建文件
          </button>
          <button
            disabled={!capabilities?.file.create}
            onClick={() => void createEntry('directory')}
          >
            新建目录
          </button>
          <button
            disabled={!selected || !capabilities?.file.rename}
            onClick={() => void renameSelected()}
          >
            重命名
          </button>
          <button
            disabled={!selected || !capabilities?.file.delete}
            onClick={() => void deleteSelected()}
          >
            删除
          </button>
        </div>
      )}
      {loading && <div className="cclink-panel-state">正在读取远程文件树…</div>}
      {error && <div className="cclink-inline-notice error">{error}</div>}
      {diagnostic && (
        <div className="cclink-inline-notice">
          {diagnostic.checks
            .filter((check) => check.status !== 'pass')
            .map((check) => `${check.label}：${check.message}`)
            .join('；') || '远程连接、协议和所需能力检查正常'}
        </div>
      )}
      {root && (children[root.path] ?? root.children ?? []).map((node) => renderNode(node, 0))}
    </div>
  )
}
