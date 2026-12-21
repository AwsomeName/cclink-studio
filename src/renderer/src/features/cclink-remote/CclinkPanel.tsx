import { CclinkPairingDialog } from './CclinkPairingDialog'
import { CclinkPhoneForm } from './CclinkPhoneForm'
import { useLocalAgentId } from './cclink-agent-host-status'
import { CclinkHostList } from './CclinkHostList'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { CclinkServer, CclinkTreeNode } from '@shared/cclink'
import { useCclinkStore } from '../../stores'
import { IconChevronRight, IconCloud, IconFolder, IconRefresh } from '../../components/common/Icons'
import {
  beginWorkspaceRuntimeTransition,
  cancelWorkspaceRuntimeTransition,
} from '../../utils/workspace-transition'
import { remoteWorkspaceRefFromAgent } from './remote-workspace-confirmation'
import { openWorkspaceRef } from '../workspace-open/workspace-open-controller'

export function CclinkPanel({
  configuration = false,
}: {
  configuration?: boolean
}): React.ReactElement {
  return <CclinkWorkspacePicker configuration={configuration} />
}

export function CclinkWorkspacePicker({
  onWorkspaceOpened,
  initialServerId = null,
  configuration = false,
}: {
  configuration?: boolean
  initialServerId?: string | null
  onWorkspaceOpened?: () => void
}): React.ReactElement {
  const state = useCclinkStore()
  const [selection, setSelection] = useState<string | null>(initialServerId)
  const localId = useLocalAgentId()
  const selectedServer =
    selection !== localId &&
    !state.serversStale &&
    state.servers.find((s) => s.id === selection && s.status === 'online')
  const [confirmConnection, setConfirmConnection] = useState(false)
  const [adding, setAdding] = useState(false)
  const addHost = !configuration && (
    <>
      <button type="button" className="cclink-primary cc-add-host" onClick={() => setAdding(true)}>
        ＋ 添加 CCLink 主机
      </button>
      {adding && (
        <CclinkPairingDialog
          onClose={() => setAdding(false)}
          onBrowse={(id) => {
            setAdding(false)
            setSelection(id)
          }}
        />
      )}
    </>
  )

  useEffect(() => {
    void state.initialize()
  }, [])

  useEffect(() => {
    if (!selectedServer || state.realtime.state !== 'online') setSelection(null)
  }, [selectedServer, state.realtime.state])

  if (!state.initialized || (state.loading && !state.service)) {
    return <div className="cclink-panel-state">正在检查 CCLink 远程服务…</div>
  }
  if (!state.service?.configured) {
    return (
      <div className="cclink-panel-state">
        <IconCloud size={26} />
        <strong>远程服务未配置</strong>
        <span>{state.service?.message || '本地功能仍可正常使用。'}</span>
      </div>
    )
  }
  if (configuration && !state.session.loggedIn && !confirmConnection) {
    return (
      <div className="rd-row rd-account">
        <strong>CCLink 账号</strong>
        <span className="rd-grow">未登录。仅使用 CCLink 远程服务时需要登录。</span>
        <button
          type="button"
          className="settings-secondary-btn"
          onClick={() => setConfirmConnection(true)}
        >
          登录并连接…
        </button>
      </div>
    )
  }
  if (!state.session.loggedIn) {
    return (
      <div className="cclink-login-card">
        <div className="cclink-login-heading">
          <IconCloud size={22} />
          <div>
            <strong>登录 CCLink</strong>
            <span>
              首次验证会注册账号。连接将登记本机，可能获得同账号已有主机的访问权限。名额已满时可能断开其他设备的远程连接。
            </span>
          </div>
        </div>
        <CclinkPhoneForm remote />
        {configuration && (
          <button className="settings-secondary-btn" onClick={() => setConfirmConnection(false)}>
            取消
          </button>
        )}
        {addHost}
        <p>登录不会解锁或限制本地工作区、Agent、浏览器、编辑器、Terminal、数据源或 Android。</p>
      </div>
    )
  }

  if (selectedServer && !configuration && state.realtime.state === 'online') {
    return (
      <RemoteDirectoryPicker
        server={selectedServer}
        onBack={() => setSelection(null)}
        onWorkspaceOpened={onWorkspaceOpened}
      />
    )
  }

  if (configuration && state.realtime.state !== 'online' && !confirmConnection) {
    return (
      <div className="rd-row rd-account">
        <strong>CCLink 账号</strong>
        <span className="rd-grow">
          {state.session.accountOnly ? '已登录，远程服务未连接' : '控制端未连接，请先恢复远程服务'}
          {!state.session.accountOnly && state.serversCheckedAt && (
            <p>
              上次核对 {new Date(state.serversCheckedAt).toLocaleString()} · {state.servers.length}{' '}
              台主机，当前状态待核实。
            </p>
          )}
        </span>
        <button
          type="button"
          className="settings-secondary-btn"
          onClick={() => setConfirmConnection(true)}
        >
          连接 CCLink 远程服务
        </button>
      </div>
    )
  }
  if (state.realtime.state !== 'online') {
    return (
      <div className="cclink-panel-state">
        <IconCloud size={26} />
        <strong>CCLink 远程连接未启动</strong>
        <span>
          {state.session.accountOnly
            ? '连接将登记本机并占用远程设备名额，可能获得同账号已有主机的访问权限。名额已满时，其他设备的远程连接可能会断开。'
            : '明确连接，或存在已打开的远程工作区时，才会启动远程实时通道。'}
        </span>
        {state.error && <span>{state.error}</span>}
        <button
          className="cclink-primary"
          type="button"
          disabled={state.loading}
          onClick={() => void state.connectRealtime('register-device')}
        >
          {state.loading ? '连接中…' : configuration ? '确认连接' : '连接 CCLink 远程服务'}
        </button>
        {configuration && (
          <button
            className="settings-secondary-btn"
            disabled={state.loading}
            onClick={() => setConfirmConnection(false)}
          >
            取消
          </button>
        )}
        {addHost}
      </div>
    )
  }

  return (
    <div className="cclink-server-panel">
      <CclinkAccountRow />
      {configuration ? (
        <>
          {state.error && <div className="cclink-inline-notice error">{state.error}</div>}
          <CclinkHostList />
        </>
      ) : (
        <>
          <div className="cclink-section-heading">
            <span>已配对设备</span>
            <button type="button" title="刷新设备" onClick={() => void state.refreshServers()}>
              <IconRefresh size={14} />
            </button>
          </div>
          {addHost}
          {state.error && <div className="cclink-inline-notice error">{state.error}</div>}
          <div className="cclink-server-list">
            {state.serversStale && <p role="status">未能刷新主机，请重新检查。</p>}
            {!state.serversStale &&
              state.servers.map((server) => (
                <button
                  key={server.id}
                  type="button"
                  disabled={server.id === localId || server.status !== 'online'}
                  onClick={() => setSelection(server.id)}
                >
                  <span className={`cclink-status-dot ${server.status}`} />
                  <span>
                    <strong>
                      {server.name}
                      {server.id === localId && ' · 这台电脑'}
                    </strong>
                    <small>
                      {server.hostname} · {server.status === 'online' ? '在线' : '离线'}
                    </small>
                  </span>
                  <IconChevronRight size={13} />
                </button>
              ))}
            {!state.error && !state.serversStale && state.servers.length === 0 && (
              <div className="cclink-panel-state">暂无已配对设备</div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

/** Account label without the cloud's placeholder nickname: the phone suffix, as the top bar shows. */
export function cclinkAccountLabel(
  user: { nickname?: string | null; phone?: string | null } | null | undefined,
): string {
  const suffix = user?.phone?.match(/\d{4}$/u)?.[0]
  if (suffix) return `CCLink · 尾号 ${suffix}`
  const nickname = user?.nickname?.trim()
  return nickname && nickname !== 'User' ? nickname : 'CCLink 用户'
}

function CclinkAccountRow(): React.ReactElement {
  const user = useCclinkStore((state) => state.session.user)
  const realtime = useCclinkStore((state) => state.realtime)
  const [confirm, setConfirm] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const logout = async (): Promise<void> => {
    setLeaving(true)
    setError(null)
    try {
      await useCclinkStore.getState().logout()
    } catch {
      setError('退出失败，请重试')
      setLeaving(false)
    }
  }
  return (
    <div className="cclink-account-row">
      <div>
        <strong>{cclinkAccountLabel(user)}</strong>
        <span>
          {confirm
            ? '将退出这台电脑上的 CCLink 账号，并断开当前远程连接和远程终端。'
            : realtime.state === 'online'
              ? '实时连接在线'
              : realtime.error || realtime.state}
        </span>
        {error && <span role="alert">{error}</span>}
      </div>
      {confirm ? (
        <span>
          <button type="button" disabled={leaving} onClick={() => setConfirm(false)}>
            取消
          </button>
          <button type="button" disabled={leaving} onClick={() => void logout()}>
            {leaving ? '正在退出…' : '确认退出'}
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirm(true)}>
          退出本机账号…
        </button>
      )}
    </div>
  )
}

function RemoteDirectoryPicker({
  server,
  onBack,
  onWorkspaceOpened,
}: {
  server: CclinkServer
  onBack(): void
  onWorkspaceOpened?: () => void
}): React.ReactElement {
  const pendingPermissions = useCclinkStore((state) => state.pendingPermissions)
  const respondPermission = useCclinkStore((state) => state.respondPermission)
  const initialPath = useMemo(() => resolveRemoteDirectoryInitialPath(server), [server])
  const [path, setPath] = useState(initialPath)
  const [tree, setTree] = useState<CclinkTreeNode | null>(null)
  const [loading, setLoading] = useState(false)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const openingOperationRef = useRef<{ generation: number; requestId: string } | null>(null)
  const directories = tree?.children?.filter((item) => item.type === 'directory') ?? []

  const load = async (target: string): Promise<void> => {
    setLoading(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.cclink.browseDirectory({
        serverId: server.id,
        path: target,
      })
      if (!result.success || !result.tree) throw new Error(result.error || '目录读取失败')
      setTree(result.tree)
      setPath(result.tree.path)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : String(loadError))
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load(initialPath)
  }, [initialPath])

  useEffect(
    () => () => {
      const operation = openingOperationRef.current
      if (!operation) return
      cancelWorkspaceRuntimeTransition(operation.generation)
      void window.cclinkStudio.cclink
        .cancelOpenWorkspace({ requestId: operation.requestId })
        .catch(() => {})
    },
    [],
  )

  const openCurrent = async (): Promise<void> => {
    setOpening(true)
    setError(null)
    const generation = beginWorkspaceRuntimeTransition()
    const requestId = crypto.randomUUID()
    openingOperationRef.current = { generation, requestId }
    try {
      const workspace = await window.cclinkStudio.cclink.openWorkspace({
        serverId: server.id,
        path,
        requestId,
      })
      const ref = remoteWorkspaceRefFromAgent(workspace, server.name)
      await openWorkspaceRef(ref, { confirmedRemote: true, generation })
      openingOperationRef.current = null
      onWorkspaceOpened?.()
    } catch (openError) {
      setError(openError instanceof Error ? openError.message : String(openError))
    } finally {
      if (openingOperationRef.current?.generation === generation) {
        openingOperationRef.current = null
      }
      setOpening(false)
    }
  }
  const parent = parentPath(path)
  return (
    <div className="cclink-directory-picker">
      <div className="cclink-directory-header">
        <button type="button" onClick={onBack}>
          返回设备
        </button>
        <strong>{server.name}</strong>
      </div>
      <div className="cclink-directory-toolbar">
        <button
          type="button"
          disabled={!parent || loading}
          onClick={() => parent && void load(parent)}
        >
          上级
        </button>
        <button type="button" disabled={loading} onClick={() => void load(path)}>
          <IconRefresh size={13} />
        </button>
        <span title={path}>{path}</span>
      </div>
      <div className="cclink-directory-list">
        {directories.map((directory) => (
          <button type="button" key={directory.path} onClick={() => void load(directory.path)}>
            <IconFolder size={14} />
            <span>{directory.name}</span>
            <IconChevronRight size={12} />
          </button>
        ))}
        {loading && <div className="cclink-panel-state">正在读取远程目录…</div>}
        {!loading && directories.length === 0 && !error && (
          <div className="cclink-panel-state">当前目录没有子目录</div>
        )}
      </div>
      {error && <div className="cclink-inline-notice error">{error}</div>}
      {pendingPermissions
        .filter((permission) => permission.serverId === server.id)
        .map((permission) => (
          <div key={permission.requestId} className="cclink-inline-notice warning">
            <strong>远程设备请求目录权限</strong>
            <span>
              {permission.operation} · {permission.path}
            </span>
            {permission.error && <span role="alert">{permission.error}</span>}
            <button
              type="button"
              disabled={permission.submitting}
              onClick={() =>
                void respondPermission(permission.serverId, permission.requestId, false)
              }
            >
              拒绝
            </button>
            <button
              type="button"
              disabled={permission.submitting}
              onClick={() =>
                void respondPermission(permission.serverId, permission.requestId, true)
              }
            >
              允许本次访问
            </button>
          </div>
        ))}
      <button
        type="button"
        className="cclink-primary"
        disabled={loading || opening || Boolean(error)}
        onClick={() => void openCurrent()}
      >
        {opening ? '正在打开…' : '作为远程项目打开'}
      </button>
    </div>
  )
}

export function resolveRemoteDirectoryInitialPath(
  server: Pick<CclinkServer, 'workspaces'>,
): string {
  return server.workspaces.find((item) => item.exists !== false)?.path || '~'
}

function parentPath(path: string): string | null {
  const normalized = path.replace(/[\\/]+$/u, '')
  if (!normalized || normalized === '/' || /^[A-Za-z]:$/u.test(normalized)) return null
  const index = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'))
  if (index < 0) return null
  if (index === 0) return '/'
  return normalized.slice(0, index)
}
