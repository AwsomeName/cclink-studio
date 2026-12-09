import { CodexHostDirectoryDialog } from './CodexHostDirectoryDialog'
import { useEffect, useState } from 'react'
import type { CodexHostMachine, CodexHostProjectList } from '@shared/codexhost-workspace'
import { remoteWorkspaceRef, workspaceRefKey } from '@shared/workspace-ref'
import { IconChevronRight, IconMonitor, IconProjects } from '../../components/common/Icons'
import { useAppPageStore } from '../../stores/app-page-store'
import { useOpenProjectsStore } from '../../stores/open-projects-store'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'

/**
 * Opens a CodexHost remote workspace (ADR 0045): pick a computer from 运行时额度, then one of its
 * projects or a typed path. Files are read-only; chat happens in the workspace's 会话.
 */
export function CodexHostWorkspacePicker({ onOpened }: { onOpened(): void }): React.ReactElement {
  const [machines, setMachines] = useState<CodexHostMachine[] | null>(null)
  const [machine, setMachine] = useState<CodexHostMachine | null>(null)
  const [projects, setProjects] = useState<CodexHostProjectList | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [manualPath, setManualPath] = useState('')
  const [browsing, setBrowsing] = useState(false)
  const openRemoteRefs = useOpenProjectsStore((state) => state.openRemoteWorkspaceRefs)

  useEffect(() => {
    let cancelled = false
    void window.cclinkStudio.codexHostWorkspace.listMachines().then((result) => {
      if (cancelled) return
      if (result.success) {
        setMachines(result.value)
        if (result.value.length === 1) setMachine(result.value[0]!)
      } else {
        setMachines([])
        setError(result.error.message)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    let active = true
    setProjects(null)
    setBrowsing(false)
    setManualPath('')
    if (!machine) return
    setError(null)
    setLoading(true)
    void window.cclinkStudio.codexHostWorkspace
      .listProjects({ machineId: machine.id })
      .then((result) => {
        if (!active) return
        if (result.success) setProjects(result.value)
        else setError(result.error.message)
      })
      .catch(() => {
        if (active) setError('无法获取项目清单')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [machine])

  const open = async (path: string, name?: string): Promise<void> => {
    if (!machine) return
    const trimmed = path.trim().replace(/(.)\/+$/u, '$1')
    if (!trimmed.startsWith('/')) {
      setError('请输入以 / 开头的完整路径（目前只支持 macOS 和 Linux 上的 CodexHost）')
      return
    }
    setBusy(true)
    setError(null)
    try {
      if (
        !name &&
        machine.originKind === 'loopback' &&
        projects?.homeDir &&
        (trimmed === projects.homeDir ||
          trimmed.startsWith(projects.homeDir.replace(/\/$/u, '') + '/'))
      ) {
        const checked = await window.cclinkStudio.codexHostWorkspace.directories({
          machineId: machine.id,
          path: trimmed,
        })
        if (!checked.success) throw new Error('无法打开目录：' + checked.error.message)
      }
      await openWorkspaceRef(
        remoteWorkspaceRef(
          {
            endpointId: machine.id,
            workspaceId: trimmed,
            path: trimmed,
            label: name || trimmed.split('/').filter(Boolean).at(-1) || trimmed,
            endpointName: projects?.machineName ?? machine.name,
          },
          'codexhost',
        ),
      )
      onOpened()
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : String(openError))
    } finally {
      setBusy(false)
    }
  }

  if (machines === null) return <div className="cclink-panel-state">正在读取电脑列表…</div>

  if (machines.length === 0) {
    return (
      <div className="workspace-open-content">
        <div className="cclink-panel-state">
          <strong>还没有添加 CodexHost 主机</strong>
          <span>先在「设置 → 远程设备与主机」一键接入本机 CodexHost，或添加另一台电脑。</span>
          <button
            type="button"
            onClick={() => {
              onOpened()
              useAppPageStore.getState().openSettings('remote-devices')
            }}
          >
            去添加主机
          </button>
        </div>
        {error && <div className="workspace-open-error">{error}</div>}
      </div>
    )
  }

  if (!machine) {
    return (
      <div className="workspace-open-content">
        <div className="workspace-open-recent">
          <div className="workspace-open-section-title">选择电脑</div>
          {machines.map((item) => (
            <button type="button" key={item.id} onClick={() => setMachine(item)}>
              <IconMonitor size={14} />
              <span>
                <strong>{item.name}</strong>
                <small>{item.originKind === 'loopback' ? '本机' : '另一台电脑'}</small>
              </span>
              <IconChevronRight size={14} />
            </button>
          ))}
        </div>
        {error && <div className="workspace-open-error">{error}</div>}
      </div>
    )
  }

  const openKeys = new Set(openRemoteRefs.map((ref) => workspaceRefKey(ref)))
  return (
    <div className="workspace-open-content">
      {machines.length > 1 && (
        <button type="button" className="workspace-open-back" onClick={() => setMachine(null)}>
          换一台电脑
        </button>
      )}
      <div className="workspace-open-section-title">
        {projects
          ? `${projects.machineName} · CodexHost ${projects.version}`
          : `${machine.name} · CodexHost`}
      </div>
      {loading && <div className="cclink-panel-state">正在读取项目清单…</div>}
      {projects && !projects.filesAvailable && (
        <div className="cclink-inline-notice">
          这台电脑的 CodexHost 未启用文件服务：可以打开，但暂时看不到文件。
        </div>
      )}
      {projects && (
        <div className="workspace-open-recent">
          {projects.projects.length === 0 ? (
            <div className="cclink-panel-state">
              这台电脑的 CodexHost 还没有记录项目，可以在下面输入目录路径打开。
            </div>
          ) : (
            projects.projects.map((project) => {
              const key = workspaceRefKey(
                remoteWorkspaceRef(
                  { endpointId: machine.id, workspaceId: project.path, path: project.path },
                  'codexhost',
                ),
              )
              return (
                <button
                  type="button"
                  key={project.path}
                  disabled={busy}
                  title={project.path}
                  onClick={() => void open(project.path, project.name)}
                >
                  <IconProjects size={14} />
                  <span>
                    <strong>{project.name}</strong>
                    <small>{project.path}</small>
                  </span>
                  {openKeys.has(key) && <em>已打开</em>}
                </button>
              )
            })
          )}
        </div>
      )}
      {machine.originKind !== 'loopback' && (
        <p>跨机无法核验主目录下的符号链接。请选择已有项目或输入项目绝对路径。</p>
      )}
      {machine.originKind === 'loopback' && projects?.homeDir && (
        <button type="button" disabled={busy} onClick={() => setBrowsing(true)}>
          浏览目录…
        </button>
      )}
      {browsing && projects?.homeDir && (
        <CodexHostDirectoryDialog
          machineId={machine.id}
          home={projects.homeDir}
          onClose={() => setBrowsing(false)}
          onSelect={(path) => {
            setBrowsing(false)
            void open(path)
          }}
        />
      )}
      <form
        className="workspace-open-manual-path"
        onSubmit={(event) => {
          event.preventDefault()
          void open(manualPath)
        }}
      >
        <input
          value={manualPath}
          onChange={(event) => setManualPath(event.target.value)}
          placeholder={projects?.homeDir ? `${projects.homeDir}/项目目录` : '/Users/me/项目目录'}
          aria-label="远端目录路径"
          disabled={busy}
        />
        <button type="submit" disabled={busy || loading || !projects || !manualPath.trim()}>
          打开
        </button>
      </form>
      {error && <div className="workspace-open-error">{error}</div>}
    </div>
  )
}
