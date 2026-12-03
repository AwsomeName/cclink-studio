import { useEffect, useRef, useState } from 'react'
import type { Affair } from './affair'
import { STATE_LABEL, type AffairStep } from './affair-plan'
import {
  ACT_TIER,
  LOG_KIND_LABEL,
  STAGES,
  logKind,
  type ActTier,
  type Lane,
  type LogKind,
} from './affair-flow'
import { statusChips } from './owner-status'
import { useOwnerView, type OwnerPanel } from './owner-view-store'

export type FlowStep = AffairStep & { planned: boolean }

/** The tier label every action carries: takes effect now, Owner's adjustment, or needs you. */
export function TierTag({ t }: { t: ActTier }) {
  const x = ACT_TIER[t]
  return (
    <span className={'own-act-tier ' + t} title={x.hint}>
      {x.icon} {x.label}
    </span>
  )
}

const ORIGIN: Record<FlowStep['origin'], string | null> = {
  agreed: null,
  added: 'Owner 追加',
  approval: '约定外 · 需你批准',
}
export const originLabel = (s: FlowStep) => (s.planned ? '计划' : ORIGIN[s.origin])

function LifeBar({ stage }: { stage: number }) {
  return (
    <ol className="own-life" aria-label="事务阶段" data-owner-stage={STAGES[stage]}>
      {STAGES.map((name, i) => (
        <li key={name} className={i < stage ? 'done' : i === stage ? 'now' : ''}>
          {name}
        </li>
      ))}
    </ol>
  )
}

/** Swimlanes: one row per executor, one column per step in order. Click a step to open it. */
function Swimlanes({
  steps,
  lanes,
  selected,
  open,
}: {
  steps: FlowStep[]
  lanes: Lane[]
  selected?: string
  open: (s: FlowStep) => void
}) {
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!selected) return
    box.current
      ?.querySelector('[data-owner-node="' + selected + '"]')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  return (
    <div className="own-lanes-scroll" ref={box}>
      <div
        className="own-lanes"
        style={{ gridTemplateColumns: '132px repeat(' + Math.max(steps.length, 1) + ', 176px)' }}
        data-owner-steps
      >
        {lanes.map((l, row) => (
          <div
            key={l.key}
            className="own-lane-head"
            style={{ gridRow: row + 1, gridColumn: 1 }}
            title={l.sub}
          >
            <b>{l.label}</b>
            <small>{l.sub}</small>
          </div>
        ))}
        {lanes.map((l, row) => (
          <div
            key={'bg' + l.key}
            className="own-lane-bg"
            style={{ gridRow: row + 1, gridColumn: '2 / -1' }}
          />
        ))}
        {steps.map((s, i) => {
          const row = lanes.findIndex((l) => l.key === s.lane)
          const origin = originLabel(s)
          return (
            <button
              key={s.key}
              className={
                'own-node ' +
                s.state +
                (s.planned ? ' planned' : '') +
                (s.holdUntil ? ' held' : '') +
                (selected === s.key ? ' selected' : '')
              }
              style={{ gridRow: Math.max(row, 0) + 1, gridColumn: i + 2 }}
              data-owner-node={s.key}
              data-owner-step-state={s.state}
              title={s.title}
              onClick={() => open(s)}
            >
              <span className="own-node-top">
                <span className="own-node-n">{s.state === 'done' ? '✓' : i + 1}</span>
                <span className={'own-st ' + s.state}>
                  {s.planned ? '计划' : (s.stateLabel ?? STATE_LABEL[s.state])}
                </span>
                {origin && !s.planned && <span className="own-node-origin">{origin}</span>}
                {s.required && <span className="own-tool required">必需</span>}
              </span>
              <span className="own-node-t">{s.title}</span>
              <small>{s.note ?? (s.runtime === '—' ? s.who : s.runtime)}</small>
              {s.run && <span data-owner-worker-run={s.run} />}
            </button>
          )
        })}
      </div>
    </div>
  )
}

const FILTERS: (LogKind | 'all')[] = ['all', 'wait', 'agree', 'fail', 'flow']
/** The work log, newest last, filterable by what kind of event a line records. */
function Records({ a }: { a: Affair }) {
  const [filter, setFilter] = useState<LogKind | 'all'>('all')
  const log = a.research?.log ?? []
  const rows = log.map((text, i) => ({ text, i, kind: logKind(text) }))
  const shown = filter === 'all' ? rows : rows.filter((r) => r.kind === filter)
  const end = useRef<HTMLLIElement>(null)
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' })
  }, [log.length, filter])
  return (
    <div className="own-records">
      <div className="own-record-filters" role="group" aria-label="筛选记录">
        {FILTERS.map((f) => (
          <button
            key={f}
            aria-pressed={filter === f}
            className={filter === f ? 'active' : ''}
            onClick={() => setFilter(f)}
          >
            {f === 'all' ? '全部' : LOG_KIND_LABEL[f]}{' '}
            {f === 'all' ? rows.length : rows.filter((r) => r.kind === f).length}
          </button>
        ))}
      </div>
      {shown.length ? (
        <ol className="own-record-list">
          {shown.map((r) => (
            <li key={r.i} className={r.kind}>
              <span className="own-record-kind">{LOG_KIND_LABEL[r.kind]}</span>
              {r.text}
            </li>
          ))}
          <li ref={end} className="own-record-end" aria-hidden />
        </ol>
      ) : (
        <small className="own-record-empty">没有这类记录。</small>
      )}
    </div>
  )
}

/** Bottom panel under the center tabs: the flow as swimlanes, or the work record. */
export function FlowPanel({
  a,
  steps,
  lanes,
  stage,
  selected,
  open,
}: {
  a: Affair
  steps: FlowStep[]
  lanes: Lane[]
  stage: number
  selected?: string
  open: (s: FlowStep) => void
}) {
  const panel = useOwnerView((s) => s.panel)
  const setPanel = useOwnerView((s) => s.setPanel)
  if (!panel) return null
  const tab = (p: OwnerPanel, label: string) => (
    <button
      role="tab"
      aria-selected={panel === p}
      className={panel === p ? 'active' : ''}
      onClick={() => setPanel(p)}
    >
      {label}
    </button>
  )
  return (
    <section className="own-panel" aria-label="流程与记录">
      <div className="own-panel-head" role="tablist">
        {tab('flow', '流程')}
        {tab('log', '记录 · ' + (a.research?.log.length ?? 0))}
        <LifeBar stage={stage} />
        <span className="own-flex" />
        <button className="own-panel-x" aria-label="收起底栏" onClick={() => setPanel(null)}>
          ⌄
        </button>
      </div>
      {panel === 'flow' ? (
        <Swimlanes steps={steps} lanes={lanes} selected={selected} open={open} />
      ) : (
        <Records a={a} />
      )}
    </section>
  )
}

/** Seconds left until a held step dispatches, ticking while it is shown. */
export function useSecondsLeft(until?: number) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!until) return
    const timer = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(timer)
  }, [until])
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0
}

/**
 * Undo window for a step Owner added while running: it dispatches by itself when the countdown
 * ends, and until then the user can withdraw it or send it at once. Neither changes the agreement.
 */
export function HoldBanner({
  step,
  withdraw,
  dispatch,
  open,
}: {
  step: FlowStep
  withdraw: () => void
  dispatch: () => void
  open: () => void
}) {
  const left = useSecondsLeft(step.holdUntil)
  return (
    <div className="own-banner own-hold" role="status" data-owner-hold={step.key}>
      <span className="own-hold-n" aria-label={left + ' 秒后派出'}>
        {left}
      </span>
      <div className="own-hold-t">
        <b>Owner 追加了一步 · {left} 秒后自动派出</b>
        <small>
          {step.title}
          {step.reason ? ' — 原因：' + step.reason : ''}
        </small>
      </div>
      <button className="own-link" onClick={open}>
        查看
      </button>
      <button onClick={dispatch} data-owner-dispatch-now>
        现在派出
      </button>
      <button className="own-primary" onClick={withdraw} data-owner-withdraw>
        撤回这一步
      </button>
      <TierTag t="now" />
    </div>
  )
}

/** One-line status under the whole Owner page; each item opens what it counts. */
export function OwnerStatusBar({
  a,
  active,
  workerLoading,
  version,
  steps,
  waiting,
  openAgreement,
  openWaiting,
}: {
  a: Affair
  active: boolean
  workerLoading: boolean
  version: { current: number; draft?: number }
  steps: FlowStep[]
  waiting: number
  openAgreement: () => void
  openWaiting: () => void
}) {
  const panel = useOwnerView((s) => s.panel)
  const setPanel = useOwnerView((s) => s.setPanel)
  const c = statusChips(a, active, workerLoading)
  const real = steps.filter((s) => !s.planned)
  return (
    <footer className="own-statusbar" aria-label="事务状态">
      <button onClick={openAgreement}>
        § 约定 {version.current ? 'v' + version.current : '起草中'}
        {version.draft && (version.current ? ' · 修改稿 v' + version.draft : ' · 草稿 v1')}
      </button>
      <button onClick={() => setPanel(panel === 'flow' ? null : 'flow')}>
        ▦ 流程 {real.filter((s) => s.state === 'done').length}/{real.length}
      </button>
      {waiting > 0 && (
        <button className="hot" onClick={openWaiting}>
          ⚠ 等你 {waiting}
        </button>
      )}
      <span className="own-statusbar-chips" data-owner-chips>
        <span className={'own-chip-dot ' + c.tone} />
        {c.state} · Owner：{c.owner} · 执行会话：{c.worker}
      </span>
      <span className="own-flex" />
      <button onClick={() => setPanel(panel === 'log' ? null : 'log')}>
        ☰ 记录 {a.research?.log.length ?? 0}
      </button>
    </footer>
  )
}
