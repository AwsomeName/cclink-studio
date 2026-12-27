import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CclinkServer } from '@shared/cclink'
import type { CclinkSetupCode } from '@shared/ipc/cclink'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import { IconClose, IconMonitor, IconChevronRight } from '../../components/common/Icons'
import { useLocalAgentId } from './cclink-agent-host-status'
import { useCclinkStore } from '../../stores/cclink-store'
import { copyTextToClipboard } from '../../utils/clipboard'
import { CclinkPhoneForm } from './CclinkPhoneForm'
import { CclinkTimComponentNotice } from './CclinkTimComponentNotice'
import { useCclinkTimComponent } from './use-cclink-tim-component'
import './cclink-pairing.css'

interface PairingProps {
  onClose: () => void
  onBrowse: (serverId: string) => void
}

export function CclinkPairingDialog({ onClose, onBrowse }: PairingProps): React.ReactElement {
  const dialog = useRef<HTMLDialogElement>(null)
  const session = useCclinkStore((s) => s.session)
  const realtime = useCclinkStore((s) => s.realtime)
  const online = realtime.state === 'online'
  const loading = useCclinkStore((s) => s.loading)
  const service = useCclinkStore((s) => s.service)
  const error = useCclinkStore((s) => s.error)
  const initialized = useCclinkStore((s) => s.initialized)
  const timComponent = useCclinkTimComponent()
  const ensureTimComponentReady = async (): Promise<boolean> => {
    const latest = (await timComponent.refresh()) ?? timComponent.status
    if (!latest || latest.health === 'healthy') return true
    return timComponent.install(latest.health === 'damaged')
  }
  const connectWithComponent = async (): Promise<void> => {
    if (!(await ensureTimComponentReady())) return
    await useCclinkStore.getState().connectRealtime('register-device')
  }
  useEffect(() => {
    void timComponent.refresh()
  }, [realtime.state, realtime.code, timComponent.refresh])
  useFloatingSurfaceRegistration(true)
  useEscapeDismiss(true, onClose)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  useEffect(() => {
    void useCclinkStore.getState().initialize()
  }, [])
  return (
    <dialog
      className="cc-pair"
      ref={dialog}
      aria-label="添加 CCLink 主机"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="cc-pair-line">
        <h3>添加 CCLink 主机</h3>
        <button type="button" aria-label="关闭" onClick={onClose}>
          <IconClose size={15} />
        </button>
      </div>
      {!initialized ? (
        <p>正在检查 CCLink 远程服务…</p>
      ) : !service?.configured ? (
        <p>{service?.message || '远程服务未配置，请检查配置后重试。'}</p>
      ) : session.offline ? (
        <div role="status">
          当前离线，连接后再试。
          <button
            type="button"
            disabled={loading}
            onClick={() => void useCclinkStore.getState().initialize(true)}
          >
            重试
          </button>
        </div>
      ) : session.loggedIn && !session.accountOnly && online ? (
        <ConnectedPairing key={session.user?.id} onBrowse={onBrowse} onClose={onClose} />
      ) : (
        <>
          <div className="cc-pair-route">
            <span>
              <IconMonitor size={22} />
              本机生成配对码
            </span>
            <IconChevronRight size={16} />
            <span>
              <IconMonitor size={22} />
              另一台电脑输入并授权
            </span>
          </div>
          <strong>{session.loggedIn ? '连接 CCLink 远程服务' : '登录并连接 CCLink'}</strong>
          <p>
            {session.loggedIn
              ? '连接后可查看已有主机，已配对的电脑无需重新添加。'
              : '首次验证会注册账号。'}
          </p>
          <p className="cc-pair-note">
            连接将登记本机并占用远程设备名额，可能同时获得账号下已有主机的访问权限。名额已满时，其他设备的远程连接可能断开。
          </p>
          <CclinkTimComponentNotice
            component={timComponent}
            compact
            onRetry={() => void connectWithComponent()}
          />
          {session.loggedIn ? (
            <>
              {error && <p role="alert">{error}</p>}
              <footer>
                <button type="button" disabled={loading || timComponent.busy} onClick={onClose}>
                  取消
                </button>
                <button
                  type="button"
                  className="cclink-primary"
                  disabled={loading || timComponent.busy}
                  onClick={() => void connectWithComponent()}
                >
                  {timComponent.downloading
                    ? '下载组件中…'
                    : loading
                      ? '连接中…'
                      : timComponent.needsInstall
                        ? '同意并下载连接（1 MB）'
                        : '确认连接'}
                </button>
              </footer>
            </>
          ) : (
            <CclinkPhoneForm
              remote
              needsComponent={timComponent.needsInstall}
              ensureRealtimeComponent={ensureTimComponentReady}
            />
          )}
        </>
      )}
    </dialog>
  )
}

function ConnectedPairing({ onBrowse, onClose }: PairingProps): React.ReactElement {
  const localId = useLocalAgentId()
  const savedServers = useCclinkStore((s) => s.servers)
  const stale = useCclinkStore((s) => s.serversStale)
  const servers = stale ? [] : savedServers
  const loading = useCclinkStore((s) => s.loading)
  const [ticket, setTicket] = useState<CclinkSetupCode | null>(null)
  const [baseline, setBaseline] = useState<Set<string> | null>(null)
  const [verification, setVerification] = useState<'pending' | 'waiting' | 'found'>('pending')
  const checked = verification !== 'pending'
  const [busy, setBusy] = useState<'issuing' | 'checking' | null>(null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    if (!ticket) return
    const tick = () => {
      const time = Date.now()
      setNow(time)
      if (time >= ticket.expiresAt) setTicket(null)
    }
    const timer = window.setInterval(tick, 500)
    window.addEventListener('focus', tick)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [ticket])
  const remaining = ticket ? Math.max(0, Math.ceil((ticket.expiresAt - now) / 1000)) : 0
  const candidates = checked && baseline ? servers.filter((s) => !baseline.has(s.id)) : []
  const awaiting = baseline !== null
  const disabled = !!busy || loading
  async function issue() {
    if (disabled || ticket) return
    setBusy('issuing')
    setError('')
    setCopied(false)
    try {
      const state = useCclinkStore.getState()
      const before = await state.refreshServers()
      if (!active.current || state.session !== useCclinkStore.getState().session) return
      if (!before) {
        setError('无法核对已有主机，请刷新后重试。')
        return
      }
      if (baseline && before.some((s) => !baseline.has(s.id))) {
        setVerification('found')
        return
      }
      const result = await window.cclinkStudio.cclink.generateSetupCode()
      if (!active.current || state.session !== useCclinkStore.getState().session) return
      setNow(Date.now())
      setTicket(result)
      setBaseline(new Set(before.map((s) => s.id)))
      setVerification('pending')
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
          : '生成失败，请稍后重试。',
      )
    } finally {
      setBusy(null)
    }
  }
  async function check() {
    setBusy('checking')
    setError('')
    const fresh = await useCclinkStore.getState().refreshServers()
    if (fresh) {
      if (baseline && fresh.some((s) => !baseline.has(s.id))) {
        setTicket(null)
        setVerification('found')
      } else if (verification !== 'found') setVerification('waiting')
    } else setError('未能核对配对结果，请检查连接后刷新。')
    setBusy(null)
  }
  async function copy() {
    if (!ticket || Date.now() >= ticket.expiresAt) return
    try {
      await copyTextToClipboard(ticket.code)
      setCopied(true)
      setError('')
    } catch {
      setError('复制失败，请手动选中并复制完整配对码。')
    }
  }
  function row(server: CclinkServer) {
    return (
      <div key={server.id} className="cc-pair-line cc-pair-host">
        <RemoteHostIcon host={{ transport: 'cclink', endpointId: server.id }} size={18} />
        <div>
          <strong>{server.name}</strong>
          <p>
            {[
              server.hostname !== server.name ? server.hostname : null,
              server.os,
              server.status === 'online'
                ? '在线'
                : server.status === 'connecting'
                  ? '连接中'
                  : '离线',
              server.id.slice(-8),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <button
          type="button"
          disabled={disabled || server.id === localId || server.status !== 'online'}
          onClick={() => onBrowse(server.id)}
        >
          {server.id === localId ? '这台电脑' : '打开远程项目'}
        </button>
      </div>
    )
  }
  return (
    <>
      {candidates.length > 0 ? (
        <>
          <strong>发现新配对的主机，请核对</strong>
          <p>请与另一台电脑上的配对结果核对。主机上线后可打开远程目录。</p>
          {candidates.map(row)}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              setBaseline(null)
              setVerification('pending')
              setError('')
            }}
          >
            继续添加其他主机
          </button>
        </>
      ) : ticket ? (
        <>
          <div className="cc-pair-line">
            <strong>在另一台电脑上输入此码</strong>
            <time>
              {String(Math.floor(remaining / 60)).padStart(2, '0')}:
              {String(remaining % 60).padStart(2, '0')}
            </time>
          </div>
          <div className="cc-pair-line cc-pair-code">
            <code>{ticket.code}</code>
            <button
              type="button"
              className="cclink-primary"
              onClick={() => void copy()}
              disabled={!remaining}
            >
              {copied ? '已复制' : '复制配对码'}
            </button>
          </div>
          <ol>
            <li>在另一台 Mac 打开 Studio 的「设置 → CCLink → 允许访问本机」。</li>
            <li>开启「允许电脑或手机远程使用这台电脑」，输入完整配对码。</li>
            <li>确认授权后，回到本机检查配对结果。</li>
          </ol>
          <p className="cc-pair-note">
            仅在可信主机上使用。配对码只能使用一次，关闭窗口不会撤销已生成的码。
          </p>
        </>
      ) : verification === 'found' ? (
        <strong>请重新核对主机授权和在线状态</strong>
      ) : awaiting ? (
        <>
          <strong>配对码已过期</strong>
          <p>请先确认另一台电脑是否已配对，再决定是否重新生成。</p>
        </>
      ) : (
        <>
          <strong>使用一次性配对码</strong>
          <p>
            请在另一台电脑上准备好 Studio 或 CCLink
            Agent，再生成配对码。配对后可按授权读写文件、运行 AI 任务和使用终端。
          </p>
        </>
      )}
      {checked && awaiting && !candidates.length && !error && (
        <p role="status">暂未发现新增主机。请核对另一台电脑的配对结果，也可检查下方已有设备。</p>
      )}
      {(!awaiting || checked) && servers.some((s) => !candidates.includes(s)) && (
        <>
          <strong>已配对设备</strong>
          {servers.filter((s) => !candidates.includes(s)).map(row)}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={onClose}>
          {ticket ? '稍后查看' : '关闭'}
        </button>
        {awaiting && (
          <button
            type="button"
            className={ticket ? 'cclink-primary' : ''}
            disabled={disabled}
            onClick={() => void check()}
          >
            {busy === 'checking' ? '核对中…' : candidates.length ? '刷新状态' : '检查配对结果'}
          </button>
        )}
        {!ticket && !candidates.length && (
          <button
            type="button"
            className="cclink-primary"
            disabled={disabled}
            onClick={() => void issue()}
          >
            {busy === 'issuing' ? '正在核对并发码…' : awaiting ? '重新生成' : '生成配对码'}
          </button>
        )}
      </footer>
    </>
  )
}
