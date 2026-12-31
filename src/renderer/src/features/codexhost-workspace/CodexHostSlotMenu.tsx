import { hostOrder, hostSlots as CORE } from '@shared/runtime-order'
import { RuntimeOrderList } from '../agent-composer/RuntimeOrderList'
import { useSettingsStore } from '../../stores/settings-store'
import { hostRuntimeDefault, type HostProbe } from './host-runtime-default'
import { useLayoutEffect, useRef, useState, type ReactElement } from 'react'
import {
  CODEXHOST_HARNESS_LABEL,
  CODEXHOST_IMAGE_HARNESSES,
  type CodexHostHarnessOption,
} from '@shared/codexhost-session'
import type { CodexHostHandoffInput } from '@shared/ipc/codexhost-workspace'
import {
  IconArrowLeft,
  IconCheck,
  IconChevronRight,
  IconRefresh,
} from '../../components/common/Icons'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import '../agent-composer/handoff.css'

/** This many AIs failing for the same reason share one heading instead of repeating it. */
const GROUP_SIZE = 3

export type HostHandoffProposal =
  | {
      kind?: 'handoff'
      input: CodexHostHandoffInput
      schedule: boolean
      /** Set when re-handoffing from an unfinished handed-off segment via its predecessor. */
      reusedSource?: { harness: CodexHostHandoffInput['target'] }
    }
  | {
      kind: 'return'
      sessionId: string
      sourceId: string
      target: CodexHostHandoffInput['target']
    }

/** Both start from the same turn, in the same way: what the user read is what would run. */
export function sameProposal(a: HostHandoffProposal, b: HostHandoffProposal): boolean {
  if (a.kind === 'return' || b.kind === 'return') {
    return (
      a.kind === 'return' &&
      b.kind === 'return' &&
      a.sessionId === b.sessionId &&
      a.sourceId === b.sourceId &&
      a.target === b.target
    )
  }
  return (
    a.schedule === b.schedule &&
    a.input.sessionId === b.input.sessionId &&
    a.input.epoch === b.input.epoch &&
    a.input.turnId === b.input.turnId &&
    a.input.completedTurnId === b.input.completedTurnId &&
    a.input.target === b.input.target &&
    a.reusedSource?.harness === b.reusedSource?.harness
  )
}

export interface CodexHostSlotMenuProps {
  machineId: string
  mode: 'new' | 'session'
  machineName: string
  connected: boolean
  linkText: string
  /** Codex is always listed; the others are absent until `probe` is done. */
  options: CodexHostHarnessOption[]
  probe: HostProbe
  probeError?: string
  selected: { id: string; name: string }
  /** The Host version can hand a conversation over. */
  hostSupportsHandoff: boolean
  /** The Host and the current AI both can. */
  canSwitch: boolean
  /** No completed turn yet: picking another AI switches runtime in place until next send. */
  canStartNew?: boolean
  /** Original harness of the current session, shown as restore target while switched in place. */
  originalHarness?: string
  /** The current session was handed off from an earlier segment. */
  hasPreviousSegment?: boolean
  /** Picking this AI returns directly to the verified predecessor segment instead of creating a new one. */
  returnTarget?: CodexHostHandoffInput['target']
  blockReason?: string
  running: boolean
  /** The newest turn failed or was interrupted: a handoff starts from an earlier one. */
  fallback: boolean
  handoff?: { target: CodexHostHandoffInput['target']; phase: 'reserved' | 'sending' | 'unknown' }
  needsAcknowledgement(option: CodexHostHarnessOption): boolean
  /** Reads the current state on every call; `undefined` means no handoff is possible now. */
  propose(target: CodexHostHandoffInput['target']): HostHandoffProposal | undefined
  onSelect(option: CodexHostHarnessOption, acknowledged: boolean): void
  onStartNewSession?(option: CodexHostHarnessOption, acknowledged: boolean): void
  onHandoff(proposal: HostHandoffProposal): void
  onCancelReservation(): void
  onRefresh(): void
  onOpenSettings(): void
  close(): void
}

type Page =
  | { kind: 'main' }
  | { kind: 'unavailable' }
  | { kind: 'host' }
  | { kind: 'handoff'; proposal: HostHandoffProposal }
  | { kind: 'unverified'; option: CodexHostHarnessOption }

type Banner = { tone: 'info' | 'warning' | 'error'; text: string }

function capability(id: string): string {
  return CODEXHOST_IMAGE_HARNESSES.includes(id) ? '支持图片' : '仅文字'
}

/** Slot menu of a CodexHost project (ADR 0086). It shows facts; the panel owns every action. */
export function CodexHostSlotMenu(props: CodexHostSlotMenuProps): ReactElement {
  const { mode, machineName, connected, options, probe, selected, handoff, close } = props
  const [page, setPage] = useState<Page>({ kind: 'main' })
  const root = useRef<HTMLDivElement>(null)
  const back = () => setPage({ kind: 'main' })
  useEscapeDismiss(page.kind !== 'main', back)
  useLayoutEffect(() => {
    // The header comes first; while its refresh button is disabled the first usable row does.
    root.current
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus({ preventScroll: true })
  }, [page])

  const orders = useSettingsStore((s) => s.settings.runtimeOrders)
  const defaults = hostRuntimeDefault(orders, props.machineId, options, connected, probe)
  const inSession = mode === 'session'
  const startNewMode = inSession && Boolean(props.canStartNew) && !props.hasPreviousSegment
  const isCore = (id: string) => CORE.some((core) => core === id)
  const extra =
    inSession && !startNewMode
      ? []
      : options.filter((option) => option.ready && !option.verified && !isCore(option.id))
  // A session made by another AI, or a choice that stopped being ready, must stay visible.
  const orphan = !isCore(selected.id) && !extra.some((option) => option.id === selected.id)
  const unavailable = options
    .filter(
      (option) =>
        !isCore(option.id) &&
        option.id !== selected.id &&
        !extra.some((item) => item.id === option.id),
    )
    .map((option) => ({
      id: option.id,
      name: option.name,
      reason: option.ready
        ? '未经 Studio 验证，仅可用于新会话'
        : (option.reason ?? '远端未说明原因'),
    }))

  function pick(option: CodexHostHarnessOption) {
    // A kept choice loses its acknowledgement when the workspace or permission mode changes.
    if (
      option.id === selected.id &&
      ((inSession && !startNewMode) || !props.needsAcknowledgement(option))
    ) {
      if (!inSession && option.verified) props.onSelect(option, false)
      close()
    } else if (startNewMode) {
      if (option.id !== props.originalHarness && props.needsAcknowledgement(option)) {
        setPage({ kind: 'unverified', option })
      } else {
        props.onStartNewSession?.(option, false)
        close()
      }
    } else if (inSession) {
      const target = CORE.find((id) => id === option.id)
      const proposal = target && props.propose(target)
      if (proposal) setPage({ kind: 'handoff', proposal })
    } else if (props.needsAcknowledgement(option)) {
      setPage({ kind: 'unverified', option })
    } else {
      props.onSelect(option, false)
      close()
    }
  }

  function row(id: string, fallbackName: string, tag?: React.ReactNode) {
    const option = options.find((item) => item.id === id)
    const current = id === selected.id
    const reserved = handoff?.phase === 'reserved' && handoff.target === id
    const ready = option?.ready === true
    const unverified = option ? !option.verified : !isCore(id)
    // Without a finished probe nothing is known about an absent AI, so it is not "未就绪".
    const known = Boolean(option) || probe === 'done'
    const pickable =
      ready &&
      (id === 'codex' || probe !== 'loading') &&
      (!inSession ||
        (connected &&
          probe !== 'loading' &&
          (startNewMode ? !current : !unverified && props.canSwitch && !props.blockReason)))
    const unconfirmed =
      (!inSession || startNewMode) && ready && !!option && props.needsAcknowledgement(option)
    const meta = ready
      ? (id === 'codex' ? '原生' : unverified ? '未经验证' : '已验证') + ' · ' + capability(id)
      : known
        ? (option?.reason ?? '远端未提供这个 AI')
        : !connected
          ? '主机未连接'
          : probe === 'failed'
            ? '状态未知'
            : '检查中…'
    const badge = current
      ? known && !ready
        ? '当前 · 未就绪'
        : unconfirmed
          ? '当前 · 需确认'
          : '当前'
      : reserved
        ? '已预约'
        : known && !ready
          ? '未就绪'
          : startNewMode && pickable
            ? props.originalHarness === id
              ? '恢复原 AI'
              : unverified
                ? '未验证'
                : '切换'
            : pickable && inSession && props.returnTarget === id
              ? '返回原段'
              : pickable && inSession && props.running
                ? '本轮后切'
                : !inSession && ready && unverified
                  ? '未验证'
                  : ''
    const warning = reserved || (known && !ready) || (current && unconfirmed) || badge === '未验证'
    const name = option?.name ?? fallbackName
    return (
      <button
        type="button"
        className={'row-main' + (current ? ' selected' : reserved ? ' reserved' : '')}
        data-runtime-option={id}
        data-runtime-needs-confirmation={unconfirmed || undefined}
        aria-current={current || undefined}
        aria-label={[name, meta, badge].filter(Boolean).join(' · ')}
        title={name + ' · ' + meta}
        disabled={current ? !ready : !pickable}
        onClick={() => option && pick(option)}
      >
        <i>
          {current ? (
            <IconCheck size={14} />
          ) : (
            <span
              className={
                'handoff-dot' + (!ready || !connected ? '' : unverified ? ' warning' : ' ready')
              }
            />
          )}
        </i>
        <strong>{name}</strong>
        {tag}
        <em>{meta}</em>
        {badge && <small className={warning ? 'warning' : ''}>{badge}</small>}
        {pickable && (unconfirmed || (inSession && !startNewMode && !current && !reserved)) && (
          <IconChevronRight size={13} />
        )}
      </button>
    )
  }

  const refresh = (
    <button
      type="button"
      className="handoff-icon handoff-refresh"
      aria-label="刷新远端 AI 状态"
      title={probe === 'loading' ? '正在读取远端 AI 状态' : '刷新远端 AI 状态'}
      aria-busy={probe === 'loading'}
      disabled={!connected || probe === 'loading'}
      onClick={props.onRefresh}
    >
      <IconRefresh size={13} className={probe === 'loading' ? 'animate-spin' : undefined} />
    </button>
  )
  const banner = mainBanner(props)
  const proposalTarget = (proposal: HostHandoffProposal) =>
    proposal.kind === 'return' ? proposal.target : proposal.input.target
  const latest = page.kind === 'handoff' ? props.propose(proposalTarget(page.proposal)) : undefined
  const unverifiedProblem =
    page.kind === 'unverified'
      ? (optionProblem(props, page.option.id) ??
        (inSession && !startNewMode
          ? {
              tone: 'warning' as const,
              text: props.blockReason ?? '会话状态已变化，请返回重新选择',
            }
          : undefined))
      : undefined
  const title =
    page.kind === 'main'
      ? '远端算力位'
      : page.kind === 'unavailable'
        ? '暂不可用'
        : page.kind === 'host'
          ? '主机与交接说明'
          : page.kind === 'unverified'
            ? '使用未验证算力位'
            : page.proposal.kind === 'return'
              ? '返回原段 ' + CODEXHOST_HARNESS_LABEL[page.proposal.target]
              : (page.proposal.schedule ? '预约本轮后交接至 ' : '交接至 ') +
                CODEXHOST_HARNESS_LABEL[page.proposal.input.target]

  return (
    <div className="handoff" ref={root} role="group" aria-label={title}>
      <header>
        {page.kind !== 'main' && (
          <button type="button" aria-label="返回远端算力位" className="handoff-icon" onClick={back}>
            <IconArrowLeft size={15} />
          </button>
        )}
        <strong>{title}</strong>
        {page.kind === 'main' && (
          <small className="handoff-scope" title={machineName}>
            {machineName}
          </small>
        )}
        {page.kind === 'unavailable' && <small>{unavailable.length} 项</small>}
        {(page.kind === 'main' || page.kind === 'unavailable') && refresh}
      </header>
      {page.kind === 'main' && (
        <>
          <div className="handoff-body">
            {banner && <Notice {...banner} />}
            <section>
              <RuntimeOrderList
                caption={
                  startNewMode ? '原位切换其他 AI' : inSession ? '会话内可交接' : '已验证算力位'
                }
                order={defaults.order}
                read={(saved) => hostOrder(saved, props.machineId)}
                name={(id) => CODEXHOST_HARNESS_LABEL[id]}
                sortable={() => true}
                warning={defaults.pending ? undefined : defaults.reason}
                save={(changed, current) => ({
                  ...current,
                  hosts: { ...current.hosts, [props.machineId]: changed },
                })}
                render={(id, tag) => row(id, CODEXHOST_HARNESS_LABEL[id], tag)}
              />
              {orphan && <div className="handoff-row">{row(selected.id, selected.name)}</div>}
            </section>
            {extra.length > 0 && (
              <section>
                <div className="handoff-caption">其他已就绪（仅新会话 · 未经验证）</div>
                {extra.map((option) => (
                  <div className="handoff-row" key={option.id}>
                    {row(option.id, option.name)}
                  </div>
                ))}
              </section>
            )}
            {handoff?.phase === 'reserved' && (
              <section>
                <button type="button" onClick={props.onCancelReservation}>
                  取消已预约交接
                </button>
              </section>
            )}
          </div>
          <footer>
            <button
              type="button"
              disabled={!unavailable.length}
              onClick={() => setPage({ kind: 'unavailable' })}
            >
              暂不可用<small>{unavailable.length}</small>
              <IconChevronRight size={13} />
            </button>
            <button type="button" onClick={() => setPage({ kind: 'host' })}>
              主机与说明
              <IconChevronRight size={13} />
            </button>
          </footer>
        </>
      )}
      {page.kind === 'unavailable' && (
        <UnavailableList items={unavailable} probe={probe} probeError={props.probeError} />
      )}
      {page.kind === 'host' && (
        <div className="handoff-body">
          <div className="handoff-review">
            <Fact label="远端主机" value={machineName} />
            <Fact label="连接状态" value={props.linkText} />
            <Fact
              label="会话内交接"
              value={
                props.hostSupportsHandoff
                  ? '支持'
                  : !connected || probe === 'failed'
                    ? '未知'
                    : probe === 'loading'
                      ? '正在核对'
                      : '该主机版本不支持'
              }
            />
            <ul className="handoff-points">
              <li>同一主机、同一项目内，Codex、Claude Code 和 agy 之间可以在会话内分段交接。</li>
              <li>其他远端 AI 需在主机的 CodexHost 中就绪，且只能用于新建会话。</li>
              <li>未发送的草稿不会随交接发出，附件和审批留在原段。</li>
            </ul>
            <button
              type="button"
              onClick={() => {
                close()
                props.onOpenSettings()
              }}
            >
              前往主机连接设置 ↗
            </button>
          </div>
        </div>
      )}
      {page.kind === 'handoff' && (
        <HandoffConfirm
          // Another turn needs its own yes.
          key={JSON.stringify(page.proposal)}
          proposal={page.proposal}
          problem={handoffProblem(props, page.proposal, latest)}
          onRenew={
            latest && !sameProposal(page.proposal, latest)
              ? () => setPage({ kind: 'handoff', proposal: latest })
              : undefined
          }
          machineName={machineName}
          source={selected.name}
          onCancel={back}
          onConfirm={() => {
            close()
            props.onHandoff(page.proposal)
          }}
        />
      )}
      {page.kind === 'unverified' && (
        <div className="handoff-body">
          <div className="handoff-review">
            <Route label={'新会话 · ' + machineName} value={page.option.name} />
            <Notice
              tone="warning"
              text="审批与提问行为未经 Studio 验证，可能卡在等待审批。这个 AI 也不支持会话内交接。"
            />
            {unverifiedProblem && <Notice {...unverifiedProblem} />}
            <div className="handoff-actions handoff-actions-even">
              <button type="button" onClick={back}>
                取消
              </button>
              <button
                type="button"
                className="selected"
                disabled={Boolean(unverifiedProblem)}
                onClick={() => {
                  if (startNewMode) props.onStartNewSession?.(page.option, true)
                  else props.onSelect(page.option, true)
                  close()
                }}
              >
                继续使用
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/** Why an AI cannot be used right now. Not knowing yet is not the same as "未就绪". */
function optionProblem(props: CodexHostSlotMenuProps, id: string): Banner | undefined {
  if (!props.connected)
    return { tone: 'error', text: props.machineName + ' ' + props.linkText + '，请等待连接恢复' }
  if (props.probe === 'loading') return { tone: 'info', text: '正在核对远端 AI 状态…' }
  if (props.probe === 'failed')
    return { tone: 'error', text: props.probeError || '无法读取远端 AI 状态' }
  const option = props.options.find((item) => item.id === id)
  if (option?.ready) return
  return {
    tone: 'error',
    text: '远端状态已变化，这个 AI 当前未就绪' + (option?.reason ? '：' + option.reason : ''),
  }
}

/** The confirmation page keeps what the user read, so it must say when that stopped being true. */
function handoffProblem(
  props: CodexHostSlotMenuProps,
  shown: HostHandoffProposal,
  latest: HostHandoffProposal | undefined,
): Banner | undefined {
  if (latest) {
    if (sameProposal(shown, latest)) return
    if (shown.kind === 'return' || latest.kind === 'return')
      return { tone: 'warning', text: '会话状态已变化，请重新核对切换方式' }
    return {
      tone: 'warning',
      text:
        shown.schedule && !latest.schedule
          ? '本轮已结束，无需再预约，请按最新状态重新核对'
          : !shown.schedule && latest.schedule
            ? '会话已开始新一轮，现在只能预约本轮结束后交接'
            : '会话轮次已变化，请重新核对交接点',
    }
  }
  const targetId = shown.kind === 'return' ? shown.target : shown.input.target
  const problem = optionProblem(props, targetId)
  if (problem) return problem
  if (!props.canSwitch) return { tone: 'error', text: '该主机版本或当前 AI 不支持交接' }
  return { tone: 'warning', text: props.blockReason ?? '当前不能交接，请返回重新选择' }
}

function mainBanner(props: CodexHostSlotMenuProps): Banner | undefined {
  const { mode, handoff, probe } = props
  if (!props.connected)
    return {
      tone: 'error',
      text: props.machineName + ' ' + props.linkText + '，暂不能交接或刷新远端 AI',
    }
  if (handoff) {
    const name = CODEXHOST_HARNESS_LABEL[handoff.target]
    if (handoff.phase === 'reserved')
      return { tone: 'info', text: '已预约本轮成功结束后切换至 ' + name + '，队列暂停在原段' }
    if (handoff.phase === 'sending')
      return { tone: 'info', text: '正在交接至 ' + name + '，草稿不会发出' }
    return { tone: 'warning', text: '交接回执未知，请先在会话中核对交接结果' }
  }
  if (probe === 'loading')
    return {
      tone: 'info',
      text: mode === 'session' ? '正在核对主机交接能力' : '正在读取其他 AI…',
    }
  if (probe === 'failed') return { tone: 'error', text: props.probeError || '无法读取远端 AI 状态' }
  if (mode === 'new' || (props.canStartNew && props.originalHarness)) {
    const option = props.options.find((item) => item.id === props.selected.id)
    if (option?.ready && props.needsAcknowledgement(option))
      return { tone: 'warning', text: '请重新确认使用 ' + option.name + '，确认前不能发送' }
    if (mode === 'new') return
  }
  if (props.canStartNew && !props.hasPreviousSegment)
    return {
      tone: 'info',
      text: '尚无已完成轮次；切换 AI 将保留当前页面，下次发送由新 AI 执行并收起原中断记录',
    }
  if (!props.canSwitch)
    return {
      tone: 'warning',
      text: '该主机版本或当前 AI 不支持交接，可继续原会话或新建会话',
    }
  if (props.blockReason) return { tone: 'warning', text: props.blockReason }
  if (props.returnTarget)
    return {
      tone: 'info',
      text:
        '当前段尚无已完成轮次；可直接切回原段 ' +
        CODEXHOST_HARNESS_LABEL[props.returnTarget] +
        '，或沿用前段历史改交接至其他 AI',
    }
  if (props.running) return { tone: 'info', text: '本轮执行中，选择算力位可预约结束后交接' }
  if (props.fallback)
    return { tone: 'warning', text: '上一轮未完成，切换时将从更早的已完成轮次交接' }
  return
}

function Notice({ tone, text }: Banner) {
  return (
    <div className={'handoff-banner ' + tone} role="status">
      {text}
    </div>
  )
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="handoff-key">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function Route({ label, value }: { label: string; value: string }) {
  return (
    <div className="handoff-route">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function HandoffConfirm({
  proposal,
  machineName,
  source,
  problem,
  onRenew,
  onCancel,
  onConfirm,
}: {
  proposal: HostHandoffProposal
  machineName: string
  source: string
  problem?: Banner
  /** Present when a handoff is still possible, only from another state than the one shown. */
  onRenew?(): void
  onCancel(): void
  onConfirm(): void
}) {
  const [checked, setChecked] = useState(false)
  if (proposal.kind === 'return') {
    const target = CODEXHOST_HARNESS_LABEL[proposal.target]
    return (
      <div className="handoff-body">
        <div className="handoff-review">
          <Route label={'同主机返回原段 · ' + machineName} value={source + ' → ' + target} />
          <ul className="handoff-points">
            <li>当前段尚无已完成轮次，将直接返回交接前的 {target} 会话继续，保留原有上下文。</li>
            <li>保留文字草稿，等你手动发送，不会创建新会话。</li>
          </ul>
          {problem && <Notice {...problem} />}
          <div className="handoff-actions handoff-actions-even">
            <button type="button" onClick={onCancel}>
              取消
            </button>
            <button
              type="button"
              className="selected"
              disabled={!onRenew && Boolean(problem)}
              onClick={onRenew ?? onConfirm}
            >
              {onRenew ? '重新核对' : '确认切换'}
            </button>
          </div>
        </div>
      </div>
    )
  }
  const { input, schedule, reusedSource } = proposal
  const fallback = input.completedTurnId !== input.turnId
  const target = CODEXHOST_HARNESS_LABEL[input.target]
  const sourceLabel = reusedSource ? CODEXHOST_HARNESS_LABEL[reusedSource.harness] : source
  return (
    <div className="handoff-body">
      <div className="handoff-review">
        <Route label={'同主机分段交接 · ' + machineName} value={sourceLabel + ' → ' + target} />
        <ul className="handoff-points">
          <li>
            {reusedSource
              ? '当前 ' +
                source +
                ' 段尚无已完成轮次，将沿用前段 ' +
                sourceLabel +
                ' 已完成的对话交接至 ' +
                target +
                '，内容可能发送给其模型服务商。'
              : 'CodexHost 会把部分已完成的对话交给 ' + target + '，内容可能发送给其模型服务商。'}
          </li>
          <li>较早的内容可能被省略，附件和审批留在原段。</li>
          <li>保留文字草稿，等你手动发送。原段待发队列将暂停。</li>
        </ul>
        {problem && <Notice {...problem} />}
        {fallback && !problem && (
          <label className="handoff-banner warning">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            从上一次已完成的轮次交接。跳过未完成的请求，已执行的操作可能改变了文件，请先核对。
          </label>
        )}
        <div className="handoff-actions handoff-actions-even">
          <button type="button" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="selected"
            disabled={!onRenew && (Boolean(problem) || (fallback && !checked))}
            onClick={onRenew ?? onConfirm}
          >
            {onRenew ? '重新核对' : schedule ? '确认预约' : '确认切换'}
          </button>
        </div>
      </div>
    </div>
  )
}

type Unavailable = { id: string; name: string; reason: string }

function UnavailableList({
  items,
  probe,
  probeError,
}: {
  items: Unavailable[]
  probe: CodexHostSlotMenuProps['probe']
  probeError?: string
}) {
  const [query, setQuery] = useState('')
  const reasons = new Map<string, Unavailable[]>()
  for (const item of items) reasons.set(item.reason, [...(reasons.get(item.reason) ?? []), item])
  // Decide the grouping before filtering, so typing never moves an AI to another group.
  const shared = [...reasons].filter(
    ([reason, group]) => group.length >= GROUP_SIZE || reason.includes('未启用'),
  )
  const single = items.filter((item) => !shared.some(([reason]) => reason === item.reason))
  const needle = query.trim().toLowerCase()
  const match = (item: Unavailable) =>
    [item.name, item.id, item.reason].some((text) => text.toLowerCase().includes(needle))
  const details = single.filter(match)
  const groups = shared
    .map(([reason, group]) => [reason, group.filter(match)] as const)
    .filter(([, group]) => group.length > 0)
  return (
    <>
      <div className="handoff-search">
        <input
          type="search"
          aria-label="筛选暂不可用的远端 AI"
          placeholder="筛选名称或原因…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="handoff-body">
        {details.length > 0 && (
          <section className="handoff-reason" aria-label="环境或权限未通过核验">
            <div className="handoff-key">
              <strong>环境或权限未通过核验</strong>
              <small>{details.length} 项</small>
            </div>
            {details.map((item) => (
              <div className="handoff-key handoff-detail" key={item.id}>
                <strong>{item.name}</strong>
                <span>{item.reason}</span>
              </div>
            ))}
          </section>
        )}
        {groups.map(([reason, group]) => (
          <section className="handoff-reason" key={reason} aria-label={reason}>
            <div className="handoff-key">
              <strong>{reason}</strong>
              <small>{group.length} 项</small>
            </div>
            <div className="handoff-chips">
              {group.map((item) => (
                <span key={item.id}>{item.name}</span>
              ))}
            </div>
          </section>
        ))}
        {!details.length && !groups.length && (
          <div className="handoff-note" role="status">
            {items.length
              ? '没有匹配「' + query.trim() + '」的远端 AI'
              : probe === 'loading'
                ? '正在读取其他 AI…'
                : probe === 'failed'
                  ? probeError || '无法读取远端 AI 状态'
                  : '没有暂不可用的远端 AI'}
          </div>
        )}
      </div>
    </>
  )
}
