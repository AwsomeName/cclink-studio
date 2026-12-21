import { useEffect, useState, useRef } from 'react'
import type { StartupRequest, StartupStatus, StartupTarget } from '@shared/ipc/compute-slots'

const states = { on: '已开启', off: '已关闭', unknown: '待核实', unsupported: '不可用' }
const routes = {
  none: '没有已保存的远程入口',
  lan: '可信局域网（HTTP 明文）',
  relay: '官方加密中转',
  both: '可信局域网（HTTP 明文）和官方加密中转',
  blocked: '网络配置待核对',
}
export function LoginStartupRow({
  target,
  refresh = 0,
}: {
  target: StartupTarget
  refresh?: number
}) {
  const [status, setStatus] = useState<StartupStatus>()
  const [busy, setBusy] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const generation = useRef(0)
  const studio = target === 'studio'
  const name = studio ? 'Studio' : 'CodexHost'
  async function run(input: StartupRequest) {
    const id = ++generation.current
    setBusy(true)
    setConfirm(false)
    let next: StartupStatus = {
      state: 'unknown',
      routes: 'none',
      message: '读取失败，请重新检测。',
    }
    try {
      const result = await window.cclinkStudio.computeSlots.loginStartup(input)
      if (result.success) next = result.value
    } catch {
      /* Preserve a retry path. */
    }
    if (id !== generation.current) return
    setStatus(next)
    setBusy(false)
  }
  useEffect(() => {
    void run({ target, action: 'inspect' })
    return () => {
      generation.current++
    }
  }, [target, refresh])
  const enabled = status?.state === 'on'
  return (
    <div className="rd-card rd-access rd-startup">
      <div className="rd-row">
        <strong className="rd-grow">登录系统后自动启动 {name}</strong>
        <span role="status">{busy ? '正在核实…' : status && states[status.state]}</span>
        {status && (enabled || status.state === 'off') && !confirm && (
          <button
            className="settings-secondary-btn"
            disabled={busy || (!enabled && status.routes === 'blocked')}
            onClick={() => setConfirm(true)}
          >
            {enabled ? '关闭自启' : '开启自启'}
          </button>
        )}
        <button
          className="settings-secondary-btn"
          disabled={busy}
          onClick={() => void run({ target, action: 'inspect' })}
        >
          重新检测登录项
        </button>
      </div>
      <p>
        {studio
          ? '将打开完整工作台，恢复项目、标签和浏览器。仅在已开启托管时启动 Agent。此登录项与目录共享共用。'
          : '由 CodexHost 自行启动后台服务和已保存的入口，无需打开 Studio。'}
      </p>
      {!studio && status && ['on', 'off'].includes(status.state) && (
        <p>登录时恢复的入口　{routes[status.routes]}</p>
      )}
      <p>停在系统登录界面或休眠时仍可能无法连接。重启不会自动重跑中断的任务。</p>
      {status?.message && <p role="alert">{status.message}</p>}
      {confirm && status && (
        <div className="rd-row" role="group" aria-label="确认登录项变更">
          <strong className="rd-grow">
            {enabled
              ? '仅关闭下次自启，不中断当前连接。'
              : studio
                ? '允许系统登录后打开 Studio 并恢复已启用的服务？'
                : '允许登录时启动 CodexHost 并恢复上述入口？'}
          </strong>
          <button className="settings-secondary-btn" onClick={() => setConfirm(false)}>
            取消
          </button>
          <button
            className="settings-secondary-btn rd-primary"
            onClick={() =>
              void run({
                target,
                action: enabled ? 'disable' : 'enable',
                confirmed: true,
                routes: status.routes,
              })
            }
          >
            {enabled ? '确认关闭' : '确认开启'}
          </button>
        </div>
      )}
    </div>
  )
}
