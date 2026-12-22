import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AccessAction, AccessRoute, AccessStatus, RouteState } from '@shared/codexhost-access'
import { useEscapeDismiss } from '../../common/dismissable-layer'
import { useFloatingSurfaceRegistration } from '../../common/floating-surface-registry'
import { IconMonitor, IconClipboard } from '../../common/Icons'

const routes = { relay: '官方加密中转', lan: '可信局域网' }
const labels: Record<AccessStatus['state'], string> = {
  missing: '未找到受支持的 CodexHost。请安装 macOS 版 @codexhost/cli 后重新检测。',
  conflict: '安装版本或已有网络设置冲突。请先在本机 CodexHost 的「连接设备」核对配置。',
  idle: '两个入口可以同时开启。复制所需的登录链接，在另一台 Mac 添加本机。',
  unchecked: '检测到 Web 服务。检查访问状态后可复制已有链接或开启远程访问。',
  busy: '正在处理另一项请求，请稍后刷新状态。',
  ready: '两个入口共用整机授权。只把链接交给可信设备，退出 Studio 不会自动关闭访问。',
  unknown: '入口状态待核实。请刷新或在本机 CodexHost 的「连接设备」检查。',
  unsupported: '',
}
const unknown: AccessStatus = { state: 'unknown' }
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

export function LocalCodexHostAccess({ onReady }: { onReady: () => void }) {
  const api = window.cclinkStudio.computeSlots.localAccess
  const [status, setStatus] = useState<AccessStatus>()
  const [busy, setBusy] = useState<AccessAction>()
  const [copied, setCopied] = useState<string>()
  const [copying, setCopying] = useState(false)
  const [copyFailure, setCopyFailure] = useState(false)
  const [dialog, setDialog] = useState<AccessRoute | 'manage'>()
  const epoch = useRef(0)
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
    }
  }, [api])
  if (!api || status?.state === 'unsupported') return null
  async function run(input: AccessAction) {
    setDialog(undefined)
    const parallelCopy = input.action === 'copy' && busy?.action === 'enable'
    const id = parallelCopy ? epoch.current : ++epoch.current
    if (parallelCopy) setCopying(true)
    else setBusy(input)
    setCopied(undefined)
    setCopyFailure(false)
    try {
      const result = await api(input)
      if (epoch.current !== id) return
      const next = result.success ? result.value : unknown
      // A simultaneous copy must not replace the newer status from enabling relay.
      if (!parallelCopy) setStatus(next)
      if (input.action === 'copy' && next.copied) setCopied(input.origin)
      else if (parallelCopy) setCopyFailure(true)
      if (next.state === 'ready' && input.action !== 'copy') onReady()
    } catch {
      if (id === epoch.current) {
        if (parallelCopy) setCopyFailure(true)
        else setStatus(unknown)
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
            {status?.state === 'unchecked' ? '检查访问状态' : '刷新状态'}
          </button>
        </div>
      </div>
      {order.map((route) => {
        const state = status?.routes?.[route]
        const starting = busy?.action === 'enable' && busy.route === route
        const endpoints = status?.endpoints?.filter((e) => e.route === route) ?? []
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
              {starting ? '正在开启…' : state ? routeLabels[state] : status ? '待核实' : '检测中…'}
            </span>
            <div className="rd-grow rd-addresses">
              {endpoints.map(({ origin }) => (
                <div key={origin} className="rd-row">
                  <code>{origin}</code>
                  <button
                    className="cs-primary"
                    disabled={
                      copying ||
                      (!!busy &&
                        !(busy.action === 'enable' && busy.route === 'relay' && route === 'lan'))
                    }
                    onClick={() => void run({ action: 'copy', route, origin })}
                  >
                    <IconClipboard size={14} /> {copied === origin ? '已复制' : '复制登录链接'}
                  </button>
                </div>
              ))}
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
