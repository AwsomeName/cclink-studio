import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { create } from 'zustand'
import type { AccessAction, AccessRoute, AccessStatus, RouteState } from '@shared/codexhost-access'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'
import { IconMonitor, IconClipboard, IconCheck } from '../../common/Icons'
import { copyTextToClipboard } from '../../../utils/clipboard'

const routes = { relay: '官方加密中转', lan: '可信局域网' }
const labels: Record<AccessStatus['state'], string> = {
  missing: '等待本机 CodexHost 组件就绪。',
  conflict: '安装版本或已有网络设置冲突。请先在本机 CodexHost 的「连接设备」核对配置。',
  idle: '两个入口可以同时开启。复制所需的登录链接，在另一台 Mac 添加本机。',
  unchecked: '可直接核实并复制所需地址。只想查看时，点击「检查访问状态」。',
  busy: '正在处理另一项请求，请稍后刷新状态。',
  ready:
    '点击地址只复制地址。添加主机请用「复制登录链接」。两个入口共用整机授权，登录链接仅分享给可信设备。',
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
  const ref = useRef<HTMLDialogElement>(null)
  const manage = mode === 'manage'
  const [restoreConfirmed, setRestoreConfirmed] = useState(false)
  const [agree, setAgree] = useState(false)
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
      aria-labelledby="access-title"
      className="cs-dialog rd-dialog"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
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
    </dialog>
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

export function LocalCodexHostAccess({ onReady }: { onReady: () => void }) {
  const api = window.cclinkStudio.computeSlots.localAccess
  const [status, setStatus] = useState<AccessStatus>()
  const [busy, setBusy] = useState<AccessAction>()
  const [copied, setCopied] = useState<string>()
  const [copying, setCopying] = useState(false)
  const [copyFailure, setCopyFailure] = useState(false)
  const [address, setAddress] = useState<{ origin: string; ok: boolean }>()
  const writing = useAddressWritePending()
  const [note, setNote] = useState<string>()
  const [dialog, setDialog] = useState<AccessRoute | 'manage'>()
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
        if (epoch.current === id) setStatus(r.success ? r.value : unknown)
      })
      .catch(() => {
        if (epoch.current === id) setStatus(unknown)
      })
    return () => {
      epoch.current++
      addressEpoch.current++
    }
  }, [api])
  if (!api || status?.state === 'unsupported') return null
  function clearFeedback() {
    addressEpoch.current++
    setAddress(undefined)
    setNote(undefined)
    setCopied(undefined)
    setCopyFailure(false)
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
    const parallelCopy = input.action === 'copy' && busy?.action === 'enable'
    const id = parallelCopy ? epoch.current : ++epoch.current
    if (parallelCopy) setCopying(true)
    else setBusy(input)
    clearFeedback()
    const verifyFailed = '核实失败，未复制地址。请点「刷新状态」重试。'
    try {
      const result = await api(input)
      if (epoch.current !== id) return
      const next = result.success ? result.value : unknown
      // A simultaneous copy must not replace the newer status from enabling relay.
      if (!parallelCopy) setStatus(next)
      if (input.action === 'copy' && next.copied) setCopied(input.origin)
      else if (parallelCopy) setCopyFailure(true)
      if (copyRoute) {
        const origins = originsFor(next, copyRoute)
        if (next.state === 'unknown') setNote(verifyFailed)
        else if (origins.length === 1) void copyAddress(origins[0])
        else if (origins.length > 1) setNote('有多个可用地址，尚未复制。请点选要复制的地址。')
        else setNote(`${routes[copyRoute]}暂无可用地址，未复制。`)
      }
      if (next.state === 'ready' && input.action !== 'copy') onReady()
    } catch {
      if (id === epoch.current) {
        if (parallelCopy) setCopyFailure(true)
        else setStatus(unknown)
        if (copyRoute) setNote(verifyFailed)
      }
    } finally {
      if (id === epoch.current) {
        if (parallelCopy) setCopying(false)
        else setBusy(undefined)
      }
    }
  }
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
            <button className="cs-link" onClick={() => setDialog('manage')}>
              管理远程访问
            </button>
          )}
          <button
            disabled={!!busy || copying || !status}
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
        const locked =
          copying ||
          writing ||
          (!!busy && !(busy.action === 'enable' && busy.route === 'relay' && route === 'lan'))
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
                  disabled={!!busy || copying}
                  onClick={() => void run({ action: 'refresh' })}
                >
                  重试核实
                </button>
              )}
              {(state === 'off' || state === 'saved') && (
                <button
                  className="cs-primary"
                  disabled={!!busy || copying}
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
