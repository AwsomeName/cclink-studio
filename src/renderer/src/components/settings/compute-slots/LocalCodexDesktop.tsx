import React, { useEffect, useRef, useState } from 'react'
import type { DesktopAction, LocalDesktopStatus } from '@shared/codexhost-desktop'

const labels: Record<LocalDesktopStatus['state'], string> = {
  unsupported: '仅支持 macOS',
  'no-desktop': '未找到官方 Codex。请检查「应用程序」中的 Codex 或 ChatGPT。',
  'no-launcher': '未找到可核验的 CodexHost 启动器。请在组件管理中检查安装。',
  conflict: '启动器与运行中的服务版本或安装位置不匹配。为避免中断任务，已停止启动。',
  unknown: '无法核实本机应用、服务或进程状态。未操作 Codex，请重新检测。',
  closed: 'Codex 未打开。将使用本机 CodexHost 启动，不会更改默认打开方式或开启远程访问。',
  running: 'Codex 已打开，共享状态待确认。需要切换时请先保存所有窗口的内容，处理完任务和审批。',
  managed: '已由本机 CodexHost 启动。请在两端打开同一会话，确认可以交替发送。',
  starting: '启动器正在处理请求，请稍后重新检测。',
  failed: '启动器返回错误，未检测到 Codex 窗口。请检查安装后重新检测。',
  unconfirmed: '未能确认共享启动结果。请先查看 Codex 窗口，再重新检测，避免重复启动。',
}

async function request(action: DesktopAction): Promise<LocalDesktopStatus> {
  try {
    const response = await window.cclinkStudio.computeSlots.localDesktop(action)
    if (response.success) return response.value
  } catch {
    /* No raw IPC errors or launcher output in the UI. */
  }
  return { state: action === 'open' ? 'unconfirmed' : 'unknown' }
}

export function LocalCodexDesktop({
  computer,
  refresh = 0,
  onRecheck,
}: {
  computer?: string
  refresh?: number
  onRecheck?: () => void
}): React.ReactElement | null {
  const [status, setStatus] = useState<LocalDesktopStatus>()
  const [phase, setPhase] = useState<'checking' | 'idle' | 'confirm' | 'waiting' | 'opening'>(
    'checking',
  )
  const [notice, setNotice] = useState('')
  const generation = useRef(0)
  const exists = !!window.cclinkStudio.computeSlots.localDesktop
  async function run(action: DesktopAction) {
    const id = ++generation.current
    setNotice('')
    setPhase(action === 'inspect' ? 'checking' : 'opening')
    const next = await request(action)
    if (id !== generation.current) return
    setStatus(next)
    setPhase('idle')
  }
  useEffect(() => {
    if (exists) void run('inspect')
    return () => {
      generation.current++
    }
  }, [exists])
  const lastCheck = useRef(refresh)
  useEffect(() => {
    if (!exists || lastCheck.current === refresh || phase !== 'idle') return
    lastCheck.current = refresh
    void run('inspect')
  }, [refresh, exists, phase])
  useEffect(() => {
    if (phase !== 'waiting') return
    const id = ++generation.current
    const expires = Date.now() + 120000
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      const next = await request('inspect')
      if (id !== generation.current) return
      if (Date.now() >= expires) {
        setNotice('等待已超时，不会自动打开。请重新检测。')
      } else if (next.version !== status?.version) {
        setNotice('组件状态已变化，已取消本次打开。' + labels[next.state])
      } else if (next.state === 'running') {
        timer = setTimeout(check, 1500)
        return
      } else if (next.state === 'closed') {
        void run('open')
        return
      }
      setStatus(next)
      setPhase('idle')
    }
    timer = setTimeout(check, 1000)
    return () => {
      if (generation.current === id) generation.current++
      clearTimeout(timer)
    }
  }, [phase, status?.version])
  if (!exists || status?.state === 'unsupported') return null
  const confirming = phase === 'confirm'
  const waiting = phase === 'waiting'
  const busy = phase === 'checking' || phase === 'opening'
  return (
    <section className="rd-local" aria-label="本机 Codex">
      <div className="cs-node-head">
        <div className="cs-node-title">
          <strong>{computer || '本机 Codex'}</strong>
          {status?.version && <span className="cs-muted">CodexHost {status.version}</span>}
          {status?.host && (
            <span className="cs-badge">
              {status.host === 'running' ? '共享服务运行中' : '共享服务未运行'}
            </span>
          )}
        </div>
        <div className="cs-actions">
          {waiting || confirming ? (
            <>
              <button
                onClick={() => {
                  generation.current++
                  setPhase('idle')
                  setNotice('已取消，不会自动打开。')
                }}
              >
                取消
              </button>
              {confirming && (
                <button className="cs-link" onClick={() => setPhase('waiting')}>
                  退出后用 CodexHost 打开
                </button>
              )}
            </>
          ) : (
            <>
              <button
                disabled={busy}
                onClick={() => {
                  onRecheck?.()
                  void run('inspect')
                }}
              >
                重新检测
              </button>
              {status?.state === 'closed' && (
                <button className="cs-link" disabled={busy} onClick={() => void run('open')}>
                  用 CodexHost 打开
                </button>
              )}
              {status?.state === 'running' && (
                <button
                  className="cs-link"
                  disabled={busy}
                  onClick={() => {
                    setNotice('')
                    setPhase('confirm')
                  }}
                >
                  用 CodexHost 重启…
                </button>
              )}
            </>
          )}
        </div>
      </div>
      <p className="cs-muted cs-small" role="status">
        {phase === 'checking'
          ? '正在检查 Codex 和本机启动器…'
          : phase === 'opening'
            ? '正在通过 CodexHost 打开 Codex…'
            : confirming
              ? 'Studio 无法检查所有窗口的草稿和任务，不会替你关闭 Codex。确认后，请在两分钟内从 Codex 菜单正常退出，Studio 会复检并打开一次。'
              : waiting
                ? '等待你在 Codex 菜单中选择「退出」。请保留此设置页，退出后将自动打开一次。取消或离开本页即停止等待。'
                : notice || (status && labels[status.state])}
      </p>
    </section>
  )
}
