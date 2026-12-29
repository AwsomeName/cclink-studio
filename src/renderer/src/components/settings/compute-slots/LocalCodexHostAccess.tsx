import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import {
  isAccessQr,
  type AccessAction,
  type AccessQr,
  type AccessRoute,
  type AccessStatus,
  type RouteState,
} from '@shared/codexhost-access'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'
import { IconMonitor, IconClipboard, IconCheck, IconClose, IconQrCode } from '../../common/Icons'
import { copyTextToClipboard } from '../../../utils/clipboard'

const routes = { relay: '官方加密中转', lan: '可信局域网' }
const labels: Record<AccessStatus['state'], string> = {
  missing: '等待本机 CodexHost 组件就绪。',
  conflict: '安装版本或已有网络设置冲突。请先在本机 CodexHost 的「连接设备」核对配置。',
  idle: '两个入口可以同时开启。复制所需的登录链接，在另一台 Mac 添加本机。',
  unchecked: '可直接核实并复制地址。如需二维码或登录链接，请先点击「检查访问状态」。',
  busy: '正在处理另一项请求，请稍后刷新状态。',
  ready:
    '点击地址只复制地址。手机扫码请点「二维码」，另一台电脑添加主机请用「复制登录链接」。两个入口共用整机授权，仅分享给可信设备。',
  unknown: '入口状态待核实。请刷新或在本机 CodexHost 的「连接设备」检查。',
  unsupported: '',
}
const unknown: AccessStatus = { state: 'unknown' }

/** Plain addresses must be bare web origins: no credentials, path, query or fragment. */
function isOrigin(value: string) {
  try {
    const url = new URL(value)
    return /^https?:$/.test(url.protocol) && url.origin === value
  } catch {
    return false
  }
}
function originsFor(status: AccessStatus | undefined, route: AccessRoute) {
  if (status?.state !== 'ready' || status.routes?.[route] !== 'ready') return []
  return (status.endpoints ?? [])
    .filter((e) => e.route === route && isOrigin(e.origin))
    .map((e) => e.origin)
}

function AccessDialogShell({
  titleId,
  className,
  close,
  dismissOnBackdrop,
  children,
}: {
  titleId: string
  className?: string
  close: () => void
  dismissOnBackdrop?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEscapeDismiss(true, close)
  useFloatingSurfaceRegistration(true)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={['cs-dialog', 'rd-dialog', className].filter(Boolean).join(' ')}
      onMouseDown={(event) => {
        if (!dismissOnBackdrop || event.target !== event.currentTarget) return
        const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect()
        if (
          event.clientX < left ||
          event.clientX >= right ||
          event.clientY < top ||
          event.clientY >= bottom
        )
          close()
      }}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      {children}
    </dialog>
  )
}

function AccessQrImage({ qr: { size, modules } }: { qr: AccessQr }) {
  const side = size + 8
  const pixels = side * Math.max(4, Math.floor(232 / side))
  let path = ''
  for (let i = 0; i < modules.length; i++) {
    if (modules[i] === '1') path += `M${(i % size) + 4} ${Math.floor(i / size) + 4}h1v1h-1z`
  }
  return (
    <svg
      role="img"
      aria-label="登录二维码"
      viewBox={`0 0 ${side} ${side}`}
      width={pixels}
      height={pixels}
      shapeRendering="crispEdges"
    >
      <rect width={side} height={side} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  )
}

interface QrView {
  route: AccessRoute
  origin: string
  qr: AccessQr
}

function AccessQrDialog({
  view: { route, origin, qr },
  computer,
  copied,
  copyError,
  locked,
  copy,
  close,
}: {
  view: QrView
  computer?: string
  copied: boolean
  copyError: boolean
  locked: boolean
  copy: () => void
  close: () => void
}) {
  return (
    <AccessDialogShell
      titleId="access-qr-title"
      className="rd-qr-dialog"
      close={close}
      dismissOnBackdrop
    >
      <div className="rd-qr-head">
        <div>
          <h3 id="access-qr-title">扫码登录本机 · {routes[route]}</h3>
          <div className="rd-qr-meta cs-small cs-muted">
            {computer && <span>{computer} · </span>}
            <code>{origin}</code>
          </div>
        </div>
        <button
          type="button"
          className="rd-qr-close"
          aria-label="关闭弹窗"
          title="关闭 (Esc)"
          onClick={close}
        >
          <IconClose />
        </button>
      </div>
      <div className="rd-qr-stage">
        <div className="rd-qr-plate">
          <AccessQrImage qr={qr} />
        </div>
        <p className="cs-small cs-muted">
          {route === 'lan'
            ? '用手机相机扫描，将在浏览器中打开并登录本机 CodexHost。手机需与本机在同一 Wi-Fi（HTTP 明文，仅限可信内网）。'
            : '用手机相机扫描，将在浏览器中跨网络打开并登录本机 CodexHost。'}
        </p>
      </div>
      <div className="cs-callout cs-callout-warn">
        二维码包含整机长期登录令牌，与「复制登录链接」权限相同。请勿在投屏、录屏或他人可见时展示，也不要截屏转发。关闭弹窗后立即清除画面。
      </div>
      <div className="rd-qr-foot">
        {copyError ? (
          <span role="alert" className="cs-small cs-bad">
            未能复制，请重试或关闭后刷新状态。
          </span>
        ) : (
          <span role="status" className="cs-small rd-success">
            {copied && '登录链接已复制到剪贴板'}
          </span>
        )}
        <div className="cs-actions">
          <button type="button" disabled={locked} onClick={copy}>
            <IconClipboard size={14} /> {copied ? '已复制' : '复制登录链接'}
          </button>
          <button type="button" className="cs-primary" onClick={close}>
            关闭
          </button>
        </div>
      </div>
    </AccessDialogShell>
  )
}

function AccessDialog({
  mode,
  restoring,
  close,
  enable,
}: {
  mode: AccessRoute | 'manage'
  restoring: boolean
  close: () => void
  enable: (route: AccessRoute) => void
}) {
  const manage = mode === 'manage'
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const [agree, setAgree] = useState(false)
  return (
    <AccessDialogShell titleId="access-title" close={close}>
      <h3 id="access-title">
        {mode === 'manage' ? '管理远程访问' : '开启' + routes[mode]} · CodexHost
      </h3>
      {!manage && (
        <>
          <p>
            {mode === 'lan'
              ? '允许同一网络下的设备连接本机。已有中转设置会保留。'
              : '允许持有登录链接的设备跨网络连接本机。已有局域网设置会保留。'}
          </p>
          {restoring && (
            <label>
              <input
                type="checkbox"
                checked={restoreConfirmed}
                onChange={(e) => setRestoreConfirmed(e.target.checked)}
              />
              {mode === 'lan'
                ? '我同意 Web 启动或重启时同时恢复已保存的官方加密中转，允许跨网络访问。'
                : '我同意 Web 启动或重启时同时恢复已保存的局域网监听。'}
            </label>
          )}
          {(mode === 'lan' || restoring) && (
            <p className="cs-callout cs-callout-warn">
              局域网会开放所有网络接口监听。HTTP 明文传输可能暴露令牌，仅用于可信内网。
            </p>
          )}
          {mode === 'lan' && (
            <label className="cs-bad">
              <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
              我同意必要时重启 Web 服务，已有连接可能中断。
            </label>
          )}
        </>
      )}
      <div className="cs-callout cs-callout-warn">
        两个入口的登录链接共用同一个长期令牌，持有者拥有整机权限。Studio 只读浏览文件，开启 AI
        对话后可执行命令和修改文件，不提供远程桌面和终端。请仅将链接交给可信设备。
      </div>
      <p>
        退出 Studio 不会自动关闭入口。请在本机 CodexHost → 设置 →
        连接设备中关闭对应入口。重新生成令牌会让所有设备的旧链接失效。
      </p>
      <div className="cs-actions cs-dialog-actions">
        <button onClick={close}>{manage ? '知道了' : '取消'}</button>
        {!manage && (
          <button
            className="cs-primary"
            disabled={(restoring && !restoreConfirmed) || (mode === 'lan' && !agree)}
            onClick={() => enable(mode)}
          >
            开启并生成登录链接
          </button>
        )}
      </div>
    </AccessDialogShell>
  )
}

const routeLabels: Record<RouteState, string> = {
  ready: '已开启',
  off: '未开启',
  saved: '已保存设置 · 入口未运行',
  connecting: '连接中',
  offline: '已开启 · 暂无可用地址',
  v2: 'Relay v2 · 由 CodexHost 管理',
  blocked: '请在 CodexHost 中核对网络配置',
  unknown: '待核实',
}
const order: AccessRoute[] = ['lan', 'relay']

// A clipboard write outlives this tab and cannot be cancelled. Only its pending
// flag survives a remount, never an address or the previous tab's feedback.
const useAddressWritePending = create<boolean>(() => false)

function splitReply({ qr, ...status }: AccessStatus) {
  return { qr, status }
}

export function LocalCodexHostAccess({
  onReady,
  computer,
}: {
  onReady: () => void
  computer?: string
}) {
  const api = window.cclinkStudio.computeSlots.localAccess
  const [status, setStatus] = useState<AccessStatus>()
  const [busy, setBusy] = useState<AccessAction>()
  const [copied, setCopied] = useState<string>()
  const [readingLink, setReadingLink] = useState(false)
  const [copyFailure, setCopyFailure] = useState(false)
  const [address, setAddress] = useState<{ origin: string; ok: boolean }>()
  const writing = useAddressWritePending()
  const [note, setNote] = useState<string>()
  const [dialog, setDialog] = useState<AccessRoute | 'manage'>()
  const [qrView, setQrView] = useState<QrView>()
  const [qrPending, setQrPending] = useState<string>()
  const [copyError, setCopyError] = useState(false)
  const qrEpoch = useRef(0)
  const clearQr = useCallback(() => {
    qrEpoch.current++
    setQrView(undefined)
  }, [])
  useEffect(() => {
    const visibilityChanged = () => {
      if (document.hidden) clearQr()
    }
    window.addEventListener('blur', clearQr)
    window.addEventListener('pagehide', clearQr)
    document.addEventListener('visibilitychange', visibilityChanged)
    return () => {
      qrEpoch.current++
      window.removeEventListener('blur', clearQr)
      window.removeEventListener('pagehide', clearQr)
      document.removeEventListener('visibilitychange', visibilityChanged)
    }
  }, [clearQr])
  const epoch = useRef(0)
  // Separate from epoch: copying a LAN address must not discard a pending relay enable.
  const addressEpoch = useRef(0)
  useEffect(() => {
    if (!address?.ok) return
    const timer = setTimeout(() => setAddress(undefined), 2200)
    return () => clearTimeout(timer)
  }, [address])
  useEffect(() => {
    if (!api) return
    const id = ++epoch.current
    void api({ action: 'inspect' })
      .then((r) => {
        if (epoch.current === id) setStatus(r.success ? splitReply(r.value).status : unknown)
      })
      .catch(() => {
        if (epoch.current === id) setStatus(unknown)
      })
    return () => {
      epoch.current++
      addressEpoch.current++
    }
  }, [api])
  // Relay setup can finish first and revoke the LAN origin while its QR is still in flight.
  if (qrView && !originsFor(status, qrView.route).includes(qrView.origin)) {
    setQrView(undefined)
    setCopyFailure(true)
  }
  if (!api || status?.state === 'unsupported') return null
  function clearFeedback() {
    addressEpoch.current++
    setAddress(undefined)
    setNote(undefined)
    setCopied(undefined)
    setCopyFailure(false)
    setCopyError(false)
  }
  async function copyAddress(origin: string) {
    clearFeedback()
    const id = addressEpoch.current
    let ok = true
    useAddressWritePending.setState(true)
    try {
      await copyTextToClipboard(origin)
    } catch {
      ok = false
    } finally {
      useAddressWritePending.setState(false)
    }
    if (id === addressEpoch.current) setAddress({ origin, ok })
  }
  async function run(input: AccessAction, copyRoute?: AccessRoute) {
    setDialog(undefined)
    const usesLink = input.action === 'copy' || input.action === 'qr'
    const parallelLink = usesLink && busy?.action === 'enable'
    if (input.action !== 'copy') clearQr()
    const qrId = qrEpoch.current
    if (input.action === 'qr') setQrPending(input.origin)
    const id = parallelLink ? epoch.current : ++epoch.current
    if (parallelLink) setReadingLink(true)
    else setBusy(input)
    clearFeedback()
    const verifyFailed = '核实失败，未复制地址。请点「刷新状态」重试。'
    try {
      const result = await api(input)
      if (epoch.current !== id) return
      const { qr, status: next } = splitReply(result.success ? result.value : unknown)
      // A parallel LAN read must not overwrite the result of enabling relay.
      if (!parallelLink) setStatus(next)
      if (input.action === 'qr') {
        const { route, origin } = input
        if (qrId !== qrEpoch.current) {
          setNote('窗口已切到后台，未显示二维码。请重新点击。')
        } else if (isAccessQr(qr) && originsFor(next, route).includes(origin)) {
          setQrView({ route, origin, qr })
        } else if (parallelLink) setCopyFailure(true)
        else if (!next.message && next.state === 'ready')
          setNote('未能生成二维码。请刷新状态后重试。')
      } else {
        setQrView((view) =>
          view && originsFor(next, view.route).includes(view.origin) ? view : undefined,
        )
        if (input.action === 'copy') {
          if (next.copied) setCopied(input.origin)
          else {
            setCopyError(true)
            if (parallelLink) setCopyFailure(true)
          }
        }
      }
      if (copyRoute) {
        const origins = originsFor(next, copyRoute)
        if (next.state === 'unknown') setNote(verifyFailed)
        else if (origins.length === 1) void copyAddress(origins[0])
        else if (origins.length > 1) setNote('有多个可用地址，尚未复制。请点选要复制的地址。')
        else setNote(`${routes[copyRoute]}暂无可用地址，未复制。`)
      }
      if (next.state === 'ready' && !usesLink) onReady()
    } catch {
      if (id === epoch.current) {
        if (input.action === 'copy') setCopyError(true)
        if (parallelLink) setCopyFailure(true)
        else {
          clearQr()
          setStatus(unknown)
        }
        if (copyRoute) setNote(verifyFailed)
      }
    } finally {
      if (id === epoch.current) {
        if (input.action === 'qr') setQrPending(undefined)
        if (parallelLink) setReadingLink(false)
        else setBusy(undefined)
      }
    }
  }
  const linkLocked = (route: AccessRoute) =>
    readingLink ||
    writing ||
    (!!busy && !(busy.action === 'enable' && busy.route === 'relay' && route === 'lan'))
  const restoring =
    dialog === 'lan'
      ? status?.routes?.relay === 'saved'
      : dialog === 'relay' && status?.routes?.lan === 'saved'
  const checking = busy?.action === 'refresh'
  return (
    <div className="rd-access">
      <div className="rd-row">
        <span className="rd-mark rd-green">
          <IconMonitor size={19} />
        </span>
        <div className="rd-grow">
          <strong>允许其他电脑连接本机</strong>
          <div className="cs-muted cs-small" role="status">
            {busy?.action === 'enable'
              ? '正在准备 CodexHost 并核实入口，请稍候…'
              : status
                ? (status.message ?? labels[status.state])
                : '正在检测本机服务…'}
          </div>
        </div>
        <div className="cs-actions">
          {status?.routes && (
            <button className="cs-link" disabled={!!qrPending} onClick={() => setDialog('manage')}>
              管理远程访问
            </button>
          )}
          <button
            disabled={!!busy || readingLink || !status}
            onClick={() => void run({ action: 'refresh' })}
          >
            {checking ? '核实中…' : status?.state === 'unchecked' ? '检查访问状态' : '刷新状态'}
          </button>
        </div>
      </div>
      {order.map((route) => {
        const state = status?.routes?.[route]
        const starting = busy?.action === 'enable' && busy.route === route
        const origins = originsFor(status, route)
        const locked = linkLocked(route)
        return (
          <div className="rd-row rd-endpoint" key={route} role="group" aria-label={routes[route]}>
            <div className="rd-route">
              <strong>{state === 'v2' ? '加密中转' : routes[route]}</strong>
              <div className="cs-muted cs-small">
                {route === 'lan'
                  ? '同一网络 · HTTP 明文'
                  : state === 'v2'
                    ? '跨网络 · 端到端加密'
                    : '跨网络 · HTTPS'}
              </div>
            </div>
            <span role="status" className={state === 'ready' ? 'rd-success' : 'cs-muted'}>
              {starting
                ? '正在开启…'
                : checking
                  ? '核实中…'
                  : state
                    ? routeLabels[state]
                    : status
                      ? '待核实'
                      : '检测中…'}
            </span>
            <div className="rd-grow rd-addresses">
              {origins.map((origin) => {
                const generating = qrPending === origin
                const result = address?.origin === origin ? address : undefined
                return (
                  <div key={origin} className="rd-row">
                    <button
                      type="button"
                      className="rd-address"
                      aria-label={`复制地址 ${origin}`}
                      title="只复制地址，不含登录凭证"
                      disabled={locked}
                      onClick={() => void copyAddress(origin)}
                    >
                      <code>{origin}</code>
                      {result?.ok ? (
                        <span className="rd-success" role="status">
                          <IconCheck size={14} /> 地址已复制
                        </span>
                      ) : (
                        <IconClipboard size={14} />
                      )}
                    </button>
                    <button
                      type="button"
                      className="rd-qr-button"
                      aria-label={`${generating ? '正在生成' : '显示'}登录二维码 ${origin}`}
                      title="弹出扫码登录二维码（含整机令牌）"
                      disabled={locked}
                      onClick={() => void run({ action: 'qr', route, origin })}
                    >
                      <IconQrCode size={14} /> {generating ? '生成中…' : '二维码'}
                    </button>
                    <button
                      className="cs-primary"
                      disabled={locked}
                      onClick={() => void run({ action: 'copy', route, origin })}
                    >
                      <IconClipboard size={14} /> {copied === origin ? '已复制' : '复制登录链接'}
                    </button>
                    {result?.ok === false && (
                      <div className="rd-row rd-manual">
                        <span role="alert">复制失败，请手动复制</span>
                        <input
                          readOnly
                          autoFocus
                          aria-label="手动复制地址"
                          value={origin}
                          onFocus={(e) => e.target.select()}
                          onClick={(e) => e.currentTarget.select()}
                        />
                        <button disabled={locked} onClick={() => void copyAddress(origin)}>
                          重试
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
              {status?.state === 'unchecked' && origins.length === 0 && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => void run({ action: 'refresh' }, route)}
                >
                  <IconClipboard size={14} /> 核实并复制地址
                </button>
              )}
              {status?.state === 'unknown' && !state && (
                <button
                  disabled={!!busy || readingLink}
                  onClick={() => void run({ action: 'refresh' })}
                >
                  重试核实
                </button>
              )}
              {(state === 'off' || state === 'saved') && (
                <button
                  className="cs-primary"
                  disabled={!!busy || readingLink}
                  onClick={() => setDialog(route)}
                >
                  开启{routes[route]}
                </button>
              )}
            </div>
          </div>
        )
      })}
      {note && <p role="status">{note}</p>}
      {copyFailure && <p role="alert">未能核实局域网链接，请刷新状态后重试。</p>}
      {copied && (
        <p className="rd-success" role="status">
          已复制。请在另一台 Mac 打开「设置 → CodexHost → 添加主机」，粘贴并测试连接。
        </p>
      )}
      {qrView && (
        <AccessQrDialog
          view={qrView}
          computer={computer}
          copied={copied === qrView.origin}
          copyError={copyError}
          locked={linkLocked(qrView.route)}
          close={clearQr}
          copy={() => void run({ action: 'copy', route: qrView.route, origin: qrView.origin })}
        />
      )}
      {dialog && (
        <AccessDialog
          mode={dialog}
          restoring={restoring}
          close={() => setDialog(undefined)}
          enable={(route) =>
            void run(
              route === 'lan'
                ? {
                    action: 'enable',
                    route,
                    restartConfirmed: true,
                    ...(restoring ? { restore: 'relay' as const } : {}),
                  }
                : { action: 'enable', route, ...(restoring ? { restore: 'lan' as const } : {}) },
            )
          }
        />
      )}
    </div>
  )
}
