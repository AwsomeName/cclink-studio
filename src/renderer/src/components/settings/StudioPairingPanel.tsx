import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PairAction, PairState, PairedDevice } from '@shared/ipc/studio-pairing'
import { useAppPageStore } from '../../stores/app-page-store'
import { useWorkspaceOpenStore } from '../../features/workspace-open/workspace-open-store'
import { IconClose, IconMonitor } from '../common/Icons'
import { useEscapeDismiss } from '../common/dismissable-layer'
import './studio-pairing.css'

export function StudioPairingPanel({
  onRequestChange,
  onManageHost,
}: {
  onManageHost?: () => void
  onRequestChange?: (pending: boolean) => void
}) {
  const api = window.cclinkStudio.studioPairing
  const [state, setState] = useState<PairState>()
  const [mode, setMode] = useState<'invite' | 'connect'>()
  const [code, setCode] = useState('')
  const [remember, setRemember] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [needsHost, setNeedsHost] = useState(false)
  const [copied, setCopied] = useState(false)
  const generation = useRef(0)
  const open = useRef(false)
  useEffect(() => {
    if (!api) return
    let alive = true
    async function poll() {
      const seq = generation.current
      try {
        const result = await api({ action: 'status' })
        if (alive && seq === generation.current) setState(result.state)
      } catch {
        if (alive) setError('配对服务暂不可用。')
      }
    }
    void poll()
    const timer = setInterval(() => void poll(), 700)
    return () => {
      alive = false
      clearInterval(timer)
      if (open.current) void api({ action: 'cancel' }).catch(() => {})
    }
  }, [api])
  async function act(action: PairAction) {
    const seq = ++generation.current
    setBusy(true)
    setNeedsHost(false)
    setError('')
    try {
      const result = await api(action)
      if (generation.current !== seq) return
      setState(result.state)
      setError(result.error ?? '')
      setNeedsHost(action.action === 'allowAI' && !!result.error)
      if (action.action === 'copy') setCopied(true)
    } catch {
      if (generation.current === seq) setError('操作失败，请重试。')
    } finally {
      if (generation.current === seq) setBusy(false)
    }
  }
  function close() {
    open.current = false
    setMode(undefined)
    setCode('')
    setRemember(false)
    setCopied(false)
    void act({ action: 'cancel' })
  }
  function launch(next: 'invite' | 'connect') {
    open.current = true
    setMode(next)
    setRemember(false)
    setCopied(false)
    setError('')
    setCode('')
    void act({ action: next === 'invite' ? 'invite' : 'cancel' })
  }
  useEscapeDismiss(!!mode, close)
  const requested = !!state?.devices.some((d) => d.online && d.incoming && d.ai === 'requested')
  useEffect(() => {
    onRequestChange?.(requested)
  }, [requested, onRequestChange])
  if (!api) return null
  const i = state?.invite,
    p = state?.pending
  const seconds = i ? Math.max(0, Math.ceil((i.expires - Date.now()) / 1000)) : 0
  const devices = state?.devices ?? []
  const current = devices.find((d) => d.id === state?.connected)
  function browse(d: PairedDevice) {
    close()
    useAppPageStore.getState().showWorkbench()
    useWorkspaceOpenStore.getState().show('codexhost', { initialMachineId: d.id })
  }
  function device(d: PairedDevice) {
    const id = d.id
    return (
      <div className="sp-device" key={id}>
        <div className="sp-row">
          <IconMonitor size={18} />
          <div className="sp-flex">
            <strong>{d.name}</strong>　
            <small>
              {d.online ? '在线' : '未连接'} · {d.remember ? '已记住' : '仅本次'}
            </small>
            <p>
              {d.incoming ? '对方可只读访问' : '可浏览'}　{d.root}
            </p>
          </div>
          {!d.incoming && (
            <button className="sp-primary" disabled={busy} onClick={() => browse(d)}>
              浏览项目
            </button>
          )}
        </div>
        {d.incoming && d.ai === 'requested' && (
          <p className="sp-warning">
            {d.name} 申请使用这台电脑的 CodexHost。允许后，对方可在本次连接中运行
            AI、执行命令、修改文件，影响可能超出共享目录，涉及整台电脑。仅允许你信任的设备。
          </p>
        )}
        <div className="sp-actions">
          {!d.online && (
            <button disabled={busy} onClick={() => void act({ action: 'reconnect', id })}>
              {d.incoming ? '重新检测' : '重新连接'}
            </button>
          )}
          {d.online && d.incoming && d.ai === 'requested' && (
            <>
              <button disabled={busy} onClick={() => void act({ action: 'denyAI', id })}>
                拒绝 AI
              </button>
              <button disabled={busy} onClick={() => void act({ action: 'allowAI', id })}>
                允许本次 AI 访问
              </button>
            </>
          )}
          {d.online && !d.incoming && d.ai !== 'enabled' && (
            <button
              disabled={busy || d.ai === 'requested'}
              onClick={() => void act({ action: 'askAI', id })}
            >
              {d.ai === 'requested' ? '等待对方在设置中确认' : '申请 AI 访问'}
            </button>
          )}
          {d.ai === 'enabled' &&
            (d.incoming ? (
              <button onClick={() => void act({ action: 'denyAI', id })}>关闭 AI 访问</button>
            ) : (
              <small>本次 AI 已授权</small>
            ))}
          <button
            className="sp-risk"
            disabled={busy}
            title={
              d.incoming
                ? '立即阻止新的访问，已下载副本和已开始的任务不会自动删除或停止'
                : '仅删除本地记录，对方仍须单独撤销授权'
            }
            onClick={() => void act({ action: 'remove', id })}
          >
            {d.incoming ? '撤销授权' : '移除本地记录'}
          </button>
        </div>
      </div>
    )
  }
  const notice = error || state?.message
  const title = current
    ? '已连接 ' + current.name
    : p
      ? i
        ? '允许这台电脑连接吗？'
        : '等待 ' + p.name + ' 确认'
      : mode === 'invite'
        ? '让其他电脑连接这台电脑'
        : '连接另一台电脑'
  return (
    <div className="studio-pair">
      <p>
        {state?.name} · 同一可信局域网内直接连接，无需登录。跨网络请使用上方 CodexHost 登录链接。
      </p>
      <div className="sp-device">
        <div className="sp-row">
          <span className="sp-icon host">
            <IconMonitor size={19} />
          </span>
          <div className="sp-flex">
            <strong>让其他电脑连接这台电脑</strong>
            <p>由你选择共享目录，确认后才允许访问。</p>
          </div>
          <button className="sp-primary" disabled={busy} onClick={() => launch('invite')}>
            显示配对码
          </button>
        </div>
        <div className="sp-row">
          <span className="sp-icon">
            <IconMonitor size={19} />
          </span>
          <div className="sp-flex">
            <strong>连接另一台电脑</strong>
            <p>输入对方 Studio 上的 6 位配对码。</p>
          </div>
          <button disabled={busy} onClick={() => launch('connect')}>
            连接电脑
          </button>
        </div>
      </div>
      {!mode && notice && (
        <p role="status" className="sp-warning">
          {notice}
          {needsHost && onManageHost && <button onClick={onManageHost}>去组件管理 →</button>}
        </p>
      )}
      {devices.length > 0 && <h4>已配对的电脑</h4>}
      {devices.map(device)}
      {mode &&
        createPortal(
          <div className="studio-pair sp-overlay">
            <div className="sp-dialog" role="dialog" aria-modal="true" aria-label={title}>
              <button aria-label="关闭配对" className="sp-close" onClick={close}>
                <IconClose size={14} />
              </button>
              <div className="sp-row">
                <span className={'sp-icon ' + (i ? 'host' : '')}>
                  <IconMonitor size={21} />
                </span>
                <div className="sp-flex">
                  <h3>{title}</h3>
                  <p>
                    {current
                      ? '文件只读，使用 AI 需单独授权。'
                      : p
                        ? '请核对两边的电脑名称和核对词。'
                        : mode === 'invite'
                          ? '在另一台电脑的 Studio 里点「连接电脑」。'
                          : '请在对方的「局域网目录共享」点「显示配对码」。'}
                  </p>
                </div>
              </div>
              {current ? (
                <div className="sp-well">
                  {current.root} · {current.remember ? '已记住' : '仅本次连接'}
                </div>
              ) : p ? (
                <>
                  <div className="sp-well">
                    <strong>{p.name}</strong>
                    <strong className="sp-match">{p.match}</strong>
                  </div>
                  {i ? (
                    <>
                      <div className="sp-row">
                        <span className="sp-flex">允许只读访问</span>
                        <button disabled={busy} onClick={() => void act({ action: 'choose' })}>
                          {i.folder ? '更换文件夹' : '选择文件夹'}
                        </button>
                      </div>
                      {i.folder && <p>{i.folder}</p>}
                      <label>
                        <input
                          type="checkbox"
                          checked={remember}
                          onChange={(e) => setRemember(e.target.checked)}
                        />{' '}
                        记住这台电脑，下次直接连接
                      </label>
                      <p>仅可浏览、预览和下载所选目录中的文件。核对词不一致请拒绝。</p>
                    </>
                  ) : (
                    <p>两边核对词应完全相同。如果不一致，请取消本次申请。</p>
                  )}
                </>
              ) : mode === 'invite' ? (
                i ? (
                  <>
                    <div className="sp-well">
                      <strong className="sp-code">
                        {i.code.slice(0, 3)} {i.code.slice(3)}
                      </strong>
                      <button onClick={() => void act({ action: 'copy' })}>
                        {copied ? '已复制' : '复制'}
                      </button>
                    </div>
                    <p>
                      剩余 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} ·
                      一次有效，请勿向陌生人分享。
                    </p>
                  </>
                ) : busy ? (
                  <p>正在准备配对…</p>
                ) : null
              ) : (
                <div className="sp-well">
                  <input
                    autoFocus
                    data-studio-credential=""
                    aria-label="6 位配对码"
                    placeholder="000 000"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={9}
                    disabled={busy}
                    className="sp-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/gu, '').slice(0, 6))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && code.length === 6 && !busy)
                        void act({ action: 'connect', code })
                    }}
                  />
                  <button
                    disabled={busy}
                    onClick={() =>
                      void navigator.clipboard
                        .readText()
                        .then((text) => {
                          if (/^\d{3}\s?\d{3}$/u.test(text.trim()))
                            setCode(text.replace(/\s/gu, ''))
                          else setError('请粘贴 6 位数字。')
                        })
                        .catch(() => setError('请使用快捷键粘贴。'))
                    }
                  >
                    粘贴
                  </button>
                </div>
              )}
              {notice && (
                <p className="sp-warning" role="status">
                  {notice}
                </p>
              )}
              <footer className="sp-actions">
                <button onClick={close} className={i && p ? 'sp-risk' : ''}>
                  {current ? '完成' : i && p ? '拒绝' : '取消'}
                </button>
                {current ? (
                  !current.incoming && (
                    <button className="sp-primary" onClick={() => browse(current)}>
                      浏览项目
                    </button>
                  )
                ) : p ? (
                  i && (
                    <button
                      className="sp-primary"
                      disabled={busy || !i.folder || !seconds}
                      onClick={() => void act({ action: 'approve', id: p.id, remember })}
                    >
                      允许连接
                    </button>
                  )
                ) : mode === 'invite' ? (
                  <button disabled={busy} onClick={() => launch('invite')}>
                    重新生成
                  </button>
                ) : (
                  <button
                    className="sp-primary"
                    disabled={busy || code.length !== 6}
                    onClick={() => void act({ action: 'connect', code })}
                  >
                    {busy ? '正在查找…' : notice ? '重新检测' : '连接'}
                  </button>
                )}
              </footer>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
