import { useEffect, useMemo, useState } from 'react'
import type {
  ComputeSlotAccount,
  ComputeSlotNode,
  ComputeSlotRuntime,
  ComputeSlotSource,
} from '@shared/compute-slots'
import {
  PERIOD_LABEL,
  RUNTIME_STATUS,
  SOURCE_LABEL,
  boardSummary,
  effectiveRuntimeStatus,
  formatRelative,
  formatReset,
  isHiddenByDefault,
  isWindowStale,
  usedTone,
} from './compute-slots-view'
import { useRuntimeQuotaStore } from '../../../features/runtime-quota/runtime-quota-store'
import {
  formatQuotaWindowLabel,
  sortedAgyWindows,
  isPayAsYouGoRuntime,
  isStudioDirectPaygClaude,
} from '../../../features/runtime-quota/quota-view'
import './compute-slots.css'

type Filter = 'all' | ComputeSlotSource

/**
 * 设置 → 模型与服务 → 运行时额度 (one row per 算力位): read-only, on-demand view of every machine's
 * agents and quotas. Reads the shared quota mirror, so the status bar and this page show one
 * snapshot; leaving the page does not cancel a refresh started elsewhere.
 */
export function ComputeSlotsSettings({
  onOpenModelUsage,
}: { onOpenModelUsage?: () => void } = {}): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const error = useRuntimeQuotaStore((s) => s.error)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const store = useRuntimeQuotaStore.getState
  const [filter, setFilter] = useState<Filter>('all')
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    void store()
      .load()
      .then(() => store().refreshIfStale('all'))
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [store])

  const refreshAll = () => store().refreshAll()
  const summary = useMemo(() => boardSummary(board?.nodes ?? [], now), [board, now])
  const nodes = (board?.nodes ?? []).filter((node) => filter === 'all' || node.source === filter)
  const refreshingAll = busy.has('*')

  return (
    <div className="compute-slots">
      <div className="cs-header">
        <div>
          <h2>运行时额度</h2>
          <p className="cs-muted">
            查看各运行时的账号、已用额度和重置时间。按量计费的用量在「模型用量」中查看。
          </p>
        </div>
        <div className="cs-actions">
          {onOpenModelUsage && (
            <button onClick={onOpenModelUsage} title="Studio 自己发起的调用的 Token 明细">
              查看历史 Token 用量 ↗
            </button>
          )}
          {refreshingAll ? (
            <button onClick={() => store().cancel()}>取消刷新</button>
          ) : (
            <button className="cs-primary" onClick={() => void refreshAll()}>
              全部刷新
            </button>
          )}
        </div>
      </div>

      <div className="cs-toolbar">
        <span className="cs-muted">
          {summary.tight > 0 && `${summary.tight} 个运行时额度紧张 · `}上次全部刷新{' '}
          {formatRelative(board?.refreshedAt ?? null, now)}
        </span>
        <div className="cs-filters" role="group" aria-label="按来源筛选">
          {(['all', 'local', 'codexhost'] as Filter[]).map((item) => (
            <button key={item} aria-pressed={filter === item} onClick={() => setFilter(item)}>
              {item === 'all' ? '全部' : SOURCE_LABEL[item]}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <p className="cs-banner cs-banner-bad" role="alert">
          {error}
        </p>
      )}
      {!board && !error && <p className="cs-muted">正在读取…</p>}

      {nodes.map((node) => (
        <NodeCard
          key={node.nodeId}
          node={node}
          now={now}
          onOpenModelUsage={onOpenModelUsage}
          busy={busy.has(node.nodeId) || node.status === 'probing'}
          onRefresh={() => void store().refreshNodes([node.nodeId])}
          onCancel={() => store().cancel(node.nodeId)}
        />
      ))}
      {board && nodes.length === 0 && <p className="cs-muted">暂无可显示的额度。</p>}
    </div>
  )
}

function NodeCard(props: {
  node: ComputeSlotNode
  now: number
  onOpenModelUsage?: () => void
  busy: boolean
  onRefresh: () => void
  onCancel: () => void
}): React.ReactElement {
  const { node, now, busy } = props
  const [showHidden, setShowHidden] = useState(false)
  const hidden = node.runtimes.filter(isHiddenByDefault)
  const visible = node.runtimes.filter((runtime) => !isHiddenByDefault(runtime))
  const stale = !node.online && node.observedAt !== null

  return (
    <section className="cs-node" aria-label={`${node.name}（${SOURCE_LABEL[node.source]}）`}>
      <header className="cs-node-head">
        <div className="cs-node-title">
          {node.name !== SOURCE_LABEL[node.source] && (
            <span className={`cs-badge cs-source-${node.source}`}>{SOURCE_LABEL[node.source]}</span>
          )}
          <strong>{node.name}</strong>
        </div>
        <div className="cs-actions">
          <span className="cs-muted cs-small">
            {busy
              ? '正在刷新额度…'
              : stale
                ? '上次记录 · ' + formatRelative(node.observedAt, now)
                : node.observedAt === null
                  ? '暂无额度记录'
                  : '更新于 ' + formatRelative(node.observedAt, now)}
          </span>
          {busy ? (
            <button onClick={props.onCancel}>取消</button>
          ) : (
            <button onClick={props.onRefresh}>刷新</button>
          )}
        </div>
      </header>

      {!busy && !node.online && node.probedAt !== null && (
        <p className="cs-muted cs-small">
          {stale ? '额度刷新失败，下方为上次记录。' : '额度暂时不可用，请稍后刷新。'}
        </p>
      )}
      {visible.map((runtime) => (
        <RuntimeRow
          key={runtime.runtimeId}
          source={node.source}
          runtime={runtime}
          now={now}
          onOpenModelUsage={props.onOpenModelUsage}
        />
      ))}
      {hidden.length > 0 && (
        <button className="cs-link" onClick={() => setShowHidden((value) => !value)}>
          {showHidden ? '收起' : `另有 ${hidden.length} 个未检测到的 Agent`}
        </button>
      )}
      {showHidden &&
        hidden.map((runtime) => (
          <RuntimeRow
            key={runtime.runtimeId}
            source={node.source}
            runtime={runtime}
            now={now}
            onOpenModelUsage={props.onOpenModelUsage}
          />
        ))}
    </section>
  )
}

function RuntimeRow({
  source,
  runtime,
  now,
  onOpenModelUsage,
}: {
  source: ComputeSlotSource
  runtime: ComputeSlotRuntime
  now: number
  onOpenModelUsage?: () => void
}) {
  const directPaygClaude = isStudioDirectPaygClaude(runtime, source)
  const payg = directPaygClaude || isPayAsYouGoRuntime(runtime)
  const status = directPaygClaude
    ? isPayAsYouGoRuntime(runtime)
      ? { label: '按量计费', tone: 'muted' as const }
      : { label: '未配置 Key', tone: 'muted' as const }
    : payg && runtime.status === 'quota-unknown'
      ? { label: '按量计费', tone: 'muted' as const }
      : RUNTIME_STATUS[effectiveRuntimeStatus(runtime, now)]
  return (
    <div className="cs-runtime">
      <div className="cs-runtime-head">
        <strong>{runtime.name}</strong>
        <span className={`cs-pill cs-${status.tone}`}>{status.label}</span>
        <span className="cs-tag">
          {directPaygClaude
            ? 'Studio 直用 · 按量，见模型用量'
            : runtime.executionScope === 'studio-direct'
              ? 'Studio 直用'
              : '仅经宿主/远端'}
        </span>
        {directPaygClaude && onOpenModelUsage && (
          <button type="button" className="cs-link" onClick={onOpenModelUsage}>
            打开模型用量 ↗
          </button>
        )}
      </div>
      {runtime.isolationNote && <p className="cs-muted cs-small">{runtime.isolationNote}</p>}
      {runtime.status === 'probe-failed' && runtime.detail && (
        <p className="cs-muted cs-small">{runtime.detail}</p>
      )}
      {runtime.accounts.map((account) => (
        <AccountRow
          key={account.accountId}
          account={account}
          now={now}
          agy={runtime.runtimeId === 'antigravity'}
        />
      ))}
    </div>
  )
}

function AccountRow({
  account,
  now,
  agy,
}: {
  account: ComputeSlotAccount
  now: number
  agy: boolean
}) {
  return (
    <div className="cs-account">
      <div className="cs-account-head">
        <span>{account.displayLabel}</span>
        {account.plan && <span className="cs-tag">{account.plan}</span>}
        {account.balance && (
          <span className="cs-tag">
            余额 {account.balance.amount} {account.balance.currency}
          </span>
        )}
      </div>
      {account.windows.length === 0 ? (
        account.authState === 'api-key' ? null : (
          <p className="cs-muted cs-small">没有额度窗口数据</p>
        )
      ) : (
        <div className="cs-windows">
          {(agy ? sortedAgyWindows(account.windows) : account.windows).map((window) => {
            const stale = isWindowStale(window, now)
            const tone = usedTone(stale ? null : window.usedPercent)
            const period = PERIOD_LABEL[window.periodType]
            const heading = formatQuotaWindowLabel(window)
            const reset = formatReset(
              window.resetsAt,
              now,
              window.usedPercent,
              agy ? window : undefined,
            )
            return (
              <div key={window.windowId} className="cs-window">
                <div className="cs-window-label" title={heading.title ?? undefined}>
                  {heading.label}
                  {period && !heading.label.includes(period) ? ` · ${period}` : ''}
                </div>
                <div className="cs-bar" aria-hidden="true">
                  <span
                    className={`cs-bar-fill cs-${tone}`}
                    style={{ width: `${Math.min(100, window.usedPercent ?? 0)}%` }}
                  />
                </div>
                <div className="cs-window-meta">
                  <strong className={`cs-${tone}-text`}>
                    {window.usedPercent === null
                      ? '已用 未知'
                      : `${stale ? '上次' : '已用'} ${window.usedPercent}%`}
                  </strong>
                  {reset && <span className="cs-muted">{reset}</span>}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
