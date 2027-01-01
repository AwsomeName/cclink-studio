import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  accelerators,
  COLAB_HOST,
  COLAB_TITLE,
  highMemory,
  idleMinutes,
  isGpu,
  type ColabSnapshot,
} from '@shared/colab-compute'
import { LOCAL_HOST_ID } from '@shared/hosts'
import { useFloatingSurfaceRegistration } from '../../components/common/floating-surface-registry'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { useToastStore } from '../../components/common/Toast'
import { copyTextToClipboard } from '../../utils/clipboard'
import { openHostTerminal } from './host-terminals'
import { HostDialog } from './HostDialog'
import { openHostOverview } from './navigation'
import { colab, useColabView, watchColab } from './colab-view'
import {
  ComputeMetrics,
  ComputeJobs,
  elapsed,
  useTime,
  type ComputeActions as Actions,
} from './ComputeJobs'

function rate(state: ColabSnapshot) {
  return (state.usage?.rate.toFixed(2) ?? '—') + ' CU/h'
}
const connect = (s: { endpoint: string; name: string }) =>
  openHostTerminal(COLAB_HOST, COLAB_TITLE, s)

function Cards({
  state,
  now,
  compact,
  busy,
  run,
}: Actions & { state: ColabSnapshot; now: number; compact?: boolean }) {
  const ready = state.probe === 'ready'
  async function releaseAll() {
    const answer = await window.cclinkStudio.dialog.showMessageBox({
      type: 'warning',
      title: '全部释放',
      message: '停止当前 Colab 账号的所有实例？',
      detail: '包括其他终端创建的实例、CPU 和孤儿卡。未保存的数据将丢失。',
      buttons: ['全部释放', '取消'],
      defaultId: 1,
      cancelId: 1,
    })
    if (answer.response !== 0) return
    if (state.accountRevision !== useColabView.getState().snapshot?.accountRevision)
      throw Error('Colab 账号已变化，请重新确认')
    await colab({ action: 'stop_all' })
  }
  return (
    <>
      <div className="colab-row">
        <h2>活跃 GPU 实例</h2>
        <button
          className="hosts-btn danger"
          disabled={!ready || busy || !state.instances.length}
          onClick={() => run(releaseAll)}
        >
          全部释放
        </button>
      </div>
      {state.instances.some((i) => i.orphan) && (
        <p role="alert" className="hosts-warn">
          孤儿卡 [?] 仍可能计费。无法通过本机名称连接，请按 endpoint 释放。
        </p>
      )}
      {!ready && state.instances.length > 0 && (
        <p role="alert">上次检测结果，当前计费状态待核实。</p>
      )}
      {!state.instances.length && (
        <p className="hosts-muted">
          {ready && !state.jobs.some((j) => j.status === 'running')
            ? '当前没有活跃实例'
            : '等待 CLI 对账'}
        </p>
      )}
      {state.instances.map((i) => (
        <div className="colab-row colab-instance" key={i.endpoint}>
          <div>
            <b>
              {i.hardware} · {i.orphan ? '[?]' : i.name}
            </b>
            <br />
            <small className="hosts-muted">
              {i.endpoint} · {i.shape} {i.status} {!i.managed && !i.orphan && ' · 外部实例'}
            </small>
          </div>
          <time title="从本次 Studio 首次观测开始计时">{elapsed(now, i.observedAt)}</time>
          {!compact && !i.orphan && (
            <button
              className="hosts-btn"
              disabled={!ready || busy}
              onClick={() => run(() => connect(i))}
            >
              打开 SSH 终端
            </button>
          )}
          <button
            className="hosts-btn danger"
            disabled={!ready || busy}
            onClick={() => run(() => colab({ action: 'stop', endpoint: i.endpoint }))}
          >
            释放
          </button>
        </div>
      ))}
    </>
  )
}
function CreateCard({ busy, run, close }: Actions & { close: () => void }) {
  const [name, setName] = useState(() => 'debug-' + Date.now().toString(36))
  const [gpu, setGpu] = useState<(typeof accelerators)[number]>('T4')
  const [mem, setMem] = useState(false)
  async function create() {
    const result = await colab({ action: 'create', name, gpu, highMem: highMemory(gpu) && mem })
    close()
    const card = result.instances.find((i) => i.name === name)
    if (card) await connect(card)
  }
  return (
    <HostDialog
      title="开一张长驻 Colab GPU 卡"
      busy={busy}
      close={close}
      footer={
        <>
          <button disabled={busy} onClick={close}>
            取消
          </button>
          <button form="colab-new" type="submit" disabled={busy} className="primary">
            {busy ? '正在开卡…' : '开卡并连接 SSH'}
          </button>
        </>
      }
    >
      <form
        className="hosts-form"
        id="colab-new"
        onSubmit={(e) => {
          e.preventDefault()
          run(create)
        }}
      >
        <label>
          实例名
          <input
            data-autofocus
            required
            maxLength={64}
            pattern={'[A-Za-z0-9_][A-Za-z0-9_.\\-]*'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          GPU 型号
          <select value={gpu} onChange={(e) => setGpu(e.target.value as typeof gpu)}>
            {accelerators.slice(1).map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        </label>
        <label>
          主机内存
          <select
            disabled={!highMemory(gpu)}
            value={highMemory(gpu) && mem ? 'high' : 'normal'}
            onChange={(e) => setMem(e.target.value === 'high')}
          >
            <option value="normal">标准</option>
            <option value="high">高内存</option>
          </select>
        </label>
        <p className="hosts-warn">开卡后将持续消耗 CU。即使 SSH 连接失败，仍需释放实例。</p>
      </form>
    </HostDialog>
  )
}
const probeText = {
  checking: '正在检测',
  CLI_UNAVAILABLE: '未检测到 colab CLI',
  AUTH_REQUIRED: '未登录或登录已过期',
  PROBE_FAILED: '检测失败',
  ready: '已就绪',
}
export function ColabHostOverview({ busy, run }: Actions) {
  const state = useColabView((s) => s.snapshot)
  const [creating, setCreating] = useState(false)
  const now = useTime(
    !!state?.instances.length || !!state?.jobs.some((j) => j.status === 'running'),
  )
  useEffect(() => {
    void colab({ action: 'refresh' }).catch((e) =>
      useToastStore.getState().show(String(e), 'error'),
    )
  }, [])
  if (!state) return <p role="status">正在检测 Colab…</p>
  const { policy, instances, usage, probe } = state
  const ready = probe === 'ready'
  const command =
    probe === 'CLI_UNAVAILABLE'
      ? 'uv tool install google-colab-cli && colab whoami'
      : 'colab whoami'
  return (
    <>
      <header className="hosts-hero">
        <div>
          <h1>{COLAB_TITLE}</h1>
          <p className={ready ? 'hosts-ok' : 'hosts-warn'}>
            ● {probeText[probe]} {state.cliVersion && '· v' + state.cliVersion} {state.account}
          </p>
        </div>
        <div className="hosts-buttons">
          <button
            className="hosts-btn primary"
            disabled={!ready || busy}
            onClick={() => setCreating(true)}
          >
            ＋ 开长驻 GPU &amp; SSH
          </button>
          <button
            className="hosts-btn"
            disabled={busy}
            onClick={() => run(() => colab({ action: 'refresh' }))}
          >
            重新检测
          </button>
        </div>
      </header>
      {!ready && probe !== 'checking' && (
        <section className="hosts-card">
          <p role="alert">{state.diagnostic}</p>
          <div className="colab-row">
            <code>{command}</code>
            <button
              className="hosts-btn"
              onClick={() =>
                void copyTextToClipboard(command).then(
                  () => useToastStore.getState().show('命令已复制', 'success'),
                  () => useToastStore.getState().show('复制失败，请手动复制命令', 'error'),
                )
              }
            >
              复制命令
            </button>
            <button
              className="hosts-btn"
              disabled={busy}
              onClick={() => run(() => openHostTerminal(LOCAL_HOST_ID, '本机'))}
            >
              打开本机终端处理
            </button>
          </div>
        </section>
      )}
      {state.warning && (
        <p role="alert" className="hosts-warn">
          {state.warning}
        </p>
      )}
      <ComputeMetrics
        values={{
          '剩余 CU': usage?.balance.toFixed(2) ?? '—',
          消耗速率: rate(state),
          活跃卡数: ready ? instances.filter(isGpu).length : '—',
          '防烧 CU': policy.enabled ? policy.minutes + ' 分钟' : '已关闭',
        }}
      />
      <section className="hosts-card">
        <Cards {...{ state, now, busy, run }} />
      </section>
      <section className="hosts-card">
        <h2>防烧 CU 设置</h2>
        <div className="colab-row">
          <label>
            <input
              type="checkbox"
              checked={policy.enabled}
              disabled={busy}
              onChange={(e) => {
                const enabled = e.target.checked
                run(() => colab({ action: 'policy', policy: { ...policy, enabled } }))
              }}
            />{' '}
            空闲自动释放
          </label>
          <select
            aria-label="空闲时间"
            disabled={!policy.enabled || busy}
            value={policy.minutes}
            onChange={(e) => {
              const minutes = Number(e.target.value) as typeof policy.minutes
              run(() => colab({ action: 'policy', policy: { ...policy, minutes } }))
            }}
          >
            {idleMinutes.map((m) => (
              <option key={m} value={m}>
                {m} 分钟
              </option>
            ))}
          </select>
        </div>
        <small className="hosts-muted">
          仅为本次 Studio 创建或操作过的长驻卡计时。SSH 终端输入或有效输出都会重置空闲计时。
          长时间静默训练前，请延长空闲时间或关闭自动释放。外部实例和孤儿卡请手动释放。短任务结束自动释放，关闭
          SSH 和退出前提醒。
        </small>
      </section>
      <section className="hosts-card colab-audit">
        <h2>最近 Agent GPU 短任务</h2>
        <ComputeJobs
          jobs={state.jobs}
          now={now}
          column="Agent"
          value={(j) => j.agent}
          status={(j) =>
            j.status === 'cleanup_failed' ? (
              <>
                <span className="hosts-warn" role="alert">
                  释放未确认
                </span>{' '}
                <button
                  className="hosts-btn danger"
                  disabled={!ready || busy}
                  onClick={() => run(() => colab({ action: 'retry', id: j.id }))}
                >
                  重试释放
                </button>
              </>
            ) : (
              {
                running: '执行中',
                succeeded: '成功 · 已释放',
                failed: '失败 · 已释放',
                cancelled: '已取消 · 已释放',
              }[j.status]
            )
          }
        />
      </section>
      {creating && <CreateCard busy={busy} run={run} close={() => setCreating(false)} />}
    </>
  )
}

export function ColabBadge() {
  const state = useColabView((s) => s.snapshot)
  const cards = state?.instances.filter(isGpu) ?? []
  const pending = state?.jobs.some((j) => j.status === 'cleanup_failed')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const running = state?.jobs.find((j) => j.status === 'running' && j.gpu !== 'CPU')
  const visible = !!(cards.length || pending || running || state?.unverified)
  const now = useTime(visible)
  useEffect(watchColab, [])
  useFloatingSurfaceRegistration(open && visible)
  useEscapeDismiss(open, () => setOpen(false))
  useEffect(() => {
    if (!visible) setOpen(false)
    if (!open) return
    const outside = (e: PointerEvent) => {
      if (!panel.current?.contains(e.target as Node) && !ref.current?.contains(e.target as Node))
        setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, visible])
  if (!state || !visible) return null
  const run: Actions['run'] = (fn) => {
    if (busy) return
    setBusy(true)
    void fn()
      .catch((e) => useToastStore.getState().show(String(e), 'error'))
      .finally(() => setBusy(false))
  }
  async function jump() {
    setOpen(false)
    await openHostOverview(COLAB_HOST, COLAB_TITLE)
  }
  return (
    <>
      <button ref={ref} className="colab-badge" aria-expanded={open} onClick={() => setOpen(!open)}>
        ⚠ Colab{' '}
        {!cards.length && running
          ? running.gpu + ' 任务 ' + elapsed(now, running.startedAt)
          : [...new Set(cards.map((i) => i.hardware))].join('/')}
        {cards.length > 1 ? ' · ' + cards.length + ' 卡' : ''}{' '}
        {cards.some((c) => c.orphan) && '[?]'}{' '}
        {cards.length > 0 && elapsed(now, Math.min(...cards.map((c) => c.observedAt)))} ·{' '}
        {!cards.length && running ? '对账中' : rate(state)} {pending && '释放未确认'}{' '}
        {state.unverified && '计费待核实'}
      </button>
      {open &&
        createPortal(
          <div
            className="hosts-card colab-pop"
            ref={panel}
            role="dialog"
            aria-label="Colab 计费提醒"
            style={{
              left: Math.max(
                8,
                Math.min(window.innerWidth - 420, ref.current?.getBoundingClientRect().left ?? 8),
              ),
            }}
          >
            <Cards compact {...{ state, now, run, busy }} />
            <div className="colab-row">
              <span>{rate(state)}</span>
              <button className="hosts-btn" onClick={() => run(jump)}>
                主机 → Google Colab GPU
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
