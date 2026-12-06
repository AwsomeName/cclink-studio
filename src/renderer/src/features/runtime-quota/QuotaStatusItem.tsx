import { useEffect, useRef, useState } from 'react'
import type { ComputeSlotNode, ComputeSlotRuntime } from '@shared/compute-slots'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  formatRelative,
  PERIOD_LABEL,
  RUNTIME_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { LocalCodexHostImportDialog } from './LocalCodexHostImportDialog'
import {
  claudeSubscriptionHint,
  formatResetParts,
  isWindowStale,
  popoverSections,
  quotaLevel,
  quotaStatusSummary,
  type QuotaSegment,
  type QuotaStatusSummary,
} from './quota-view'
import { shouldOfferLocalImport, useRuntimeQuotaStore } from './runtime-quota-store'
import './runtime-quota.css'

/** Status bar entry: this computer's runtimes side by side; click for the popover. */
export function QuotaStatusItem(): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const load = useRuntimeQuotaStore((s) => s.load)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const error = useRuntimeQuotaStore((s) => s.error)
  const [open, setOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const anchorRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    // Reads the in-memory snapshot only; startup never probes.
    void load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [load])

  const summary = quotaStatusSummary(board, now)
  const refreshing =
    busy.has('this-machine') ||
    busy.has('*') ||
    (board?.nodes.some((node) => node.thisMachine && node.status === 'probing') ?? false)
  const failed = !!error && summary.mode !== 'segments'
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`status-bar-item rq-status rq-mode-${failed ? 'failed' : summary.mode}`}
        title={error ? `${summary.title}\n刷新失败：${error}` : summary.title}
        aria-label={failed ? '额度 · 刷新失败' : summary.label}
        aria-expanded={open}
        data-status-item="runtime-quota"
        onClick={() => setOpen((value) => !value)}
      >
        <QuotaGauge
          used={summary.gauge}
          spinning={refreshing}
          empty={summary.mode !== 'segments'}
        />
        {failed ? (
          <span className="status-bar-text">额度 · 刷新失败</span>
        ) : summary.mode === 'segments' ? (
          <StatusSegments summary={summary} />
        ) : (
          <span className="status-bar-text">
            {refreshing && summary.mode === 'unchecked' ? '额度 · 检查中…' : summary.label}
          </span>
        )}
        {error && !failed && (
          <span className="rq-warn-mark" aria-hidden="true">
            !
          </span>
        )}
      </button>
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-end"
        className="rq-popover"
        role="dialog"
        onRequestClose={() => setOpen(false)}
      >
        {open && (
          <QuotaPopover
            onClose={() => setOpen(false)}
            onImport={() => {
              setOpen(false)
              setImporting(true)
            }}
          />
        )}
      </FloatingSurface>
      {importing && candidate && (
        <LocalCodexHostImportDialog
          candidate={candidate}
          busy={busy.has('import')}
          error={error}
          onClose={() => setImporting(false)}
          onConfirm={() => {
            void useRuntimeQuotaStore
              .getState()
              .importLocal(candidate.origin)
              .then((ok) => {
                if (!ok) return
                setImporting(false)
                setOpen(true)
              })
          }}
        />
      )}
    </>
  )
}

/** 12px ring filled to the fullest shown value; spins while refreshing. */
function QuotaGauge(props: {
  used: number | null
  spinning: boolean
  empty: boolean
}): React.ReactElement {
  const circumference = 2 * Math.PI * 4.5
  const filled = props.used === null ? 0 : Math.max(0.06, Math.min(1, props.used / 100))
  return (
    <svg
      className={`rq-gauge${props.spinning ? ' rq-spin' : ''}${props.empty ? ' rq-gauge-empty' : ''}`}
      width="12"
      height="12"
      viewBox="0 0 12 12"
      aria-hidden="true"
    >
      <circle className="rq-gauge-track" cx="6" cy="6" r="4.5" />
      {props.spinning ? (
        <circle
          className="rq-gauge-arc"
          cx="6"
          cy="6"
          r="4.5"
          strokeDasharray={`${circumference * 0.3} ${circumference}`}
        />
      ) : (
        props.used !== null && (
          <circle
            className={`rq-gauge-arc rq-level-${quotaLevel(props.used)}`}
            cx="6"
            cy="6"
            r="4.5"
            strokeDasharray={`${circumference * filled} ${circumference}`}
            transform="rotate(-90 6 6)"
          />
        )
      )}
    </svg>
  )
}

function StatusSegments({ summary }: { summary: QuotaStatusSummary }): React.ReactElement {
  const { segments, overflow, primary, remote } = summary
  const nonNumericShown = segments.filter((segment) => segment.used === null).length
  return (
    <span className="rq-segments">
      {segments.map((segment, index) => (
        <StatusSegment
          key={segment.runtimeId}
          segment={segment}
          primary={index === primary}
          first={index === 0}
        />
      ))}
      {/* Each width shows its own count of what it folded away. */}
      {overflow > 0 && <span className="rq-more rq-more-wide">+{overflow}</span>}
      {overflow + nonNumericShown > 0 && (
        <span className="rq-more rq-more-mid">+{overflow + nonNumericShown}</span>
      )}
      {segments.length + overflow > 1 && (
        <span className="rq-more rq-more-narrow">+{segments.length + overflow - 1}</span>
      )}
      {remote.total > 0 && (
        <span className={`rq-remote-badge${remote.issue ? ' rq-remote-issue' : ''}`}>
          {remote.total}机
        </span>
      )}
    </span>
  )
}

function StatusSegment(props: {
  segment: QuotaSegment
  primary: boolean
  first: boolean
}): React.ReactElement {
  const { segment } = props
  const classes = [
    'rq-seg',
    `rq-seg-level-${segment.level}`,
    segment.used === null ? 'rq-seg-nonnumeric' : '',
    props.primary ? 'rq-seg-primary' : '',
    props.first ? 'rq-seg-first' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <span className={classes}>
      <span className="rq-seg-name">{segment.shortName}</span>
      <span className="rq-seg-value">{segment.text}</span>
      {segment.viaLocalHost && <span className="rq-seg-via">宿主</span>}
      {segment.resetShort && <span className="rq-seg-reset">· {segment.resetShort}</span>}
    </span>
  )
}

function QuotaPopover({
  onClose,
  onImport,
}: {
  onClose: () => void
  onImport: () => void
}): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const error = useRuntimeQuotaStore((s) => s.error)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const dismissed = useRuntimeQuotaStore((s) => s.dismissedOrigins)
  const lastRefresh = useRuntimeQuotaStore((s) => s.lastThisMachineRefreshAt)
  const store = useRuntimeQuotaStore.getState
  const [showDuplicates, setShowDuplicates] = useState(false)
  const [showRemote, setShowRemote] = useState(false)
  const now = Date.now()

  useEffect(() => {
    store().refreshIfStale('this-machine')
    void store().discoverLocal()
  }, [store])

  const sections = popoverSections(board)
  const refreshing =
    busy.has('this-machine') ||
    busy.has('*') ||
    (board?.nodes.some((node) => node.thisMachine && node.status === 'probing') ?? false)
  const remoteBusy = sections.remote.nodes.some(
    (node) => busy.has(node.nodeId) || node.status === 'probing',
  )
  const offer = shouldOfferLocalImport(candidate, dismissed) ? candidate : null
  const hint = claudeSubscriptionHint(board, candidate)
  const openBoard = (section: 'compute-slots' | 'model-usage') => {
    onClose()
    useAppPageStore.getState().openSettings(section)
  }

  return (
    <div className="rq-popover-body">
      <header className="rq-head">
        <strong>运行时额度</strong>
        <span className="rq-muted">
          {refreshing
            ? '正在检查…'
            : lastRefresh
              ? `更新于 ${formatRelative(lastRefresh, now)}`
              : '未检查'}
        </span>
        <span className="rq-spacer" />
        {refreshing ? (
          <button type="button" onClick={() => store().cancel()}>
            取消
          </button>
        ) : (
          <button type="button" onClick={() => void store().refreshThisMachine()}>
            ↻ 刷新
          </button>
        )}
        <button type="button" onClick={() => openBoard('compute-slots')}>
          完整看板 ↗
        </button>
      </header>

      {error && (
        <div className="rq-error" role="alert">
          <span>刷新失败：{error}</span>
          <button type="button" onClick={() => void store().refreshThisMachine()}>
            重试
          </button>
        </div>
      )}

      {offer && (
        <div className="rq-discovery">
          <span>
            检测到本机 CodexHost（{new URL(offer.origin).host}
            {offer.version ? ` · v${offer.version}` : ''}）
          </span>
          <button type="button" className="rq-primary" onClick={onImport}>
            一键接入
          </button>
          <button
            type="button"
            className="rq-icon"
            title="暂不提示"
            aria-label="暂不提示"
            onClick={() => store().dismissLocal(offer.origin)}
          >
            ×
          </button>
        </div>
      )}

      <section className="rq-section">
        <div className="rq-section-title">本机 · Studio 直用</div>
        {!sections.local || sections.local.probedAt === null ? (
          <p className="rq-muted">{refreshing ? '正在检查本机 Codex、agy…' : '还没有检查。'}</p>
        ) : (
          sections.local.runtimes
            .filter((runtime) => runtime.status !== 'not-installed')
            .map((runtime) => (
              <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now}>
                {runtime.runtimeId === 'claude-code' && (
                  <p className="rq-hint" title={hint.text}>
                    {hint.short}
                    {hint.action === 'import' && candidate && (
                      <button type="button" className="rq-link" onClick={onImport}>
                        一键接入
                      </button>
                    )}
                  </p>
                )}
              </RuntimeCard>
            ))
        )}
      </section>

      {sections.hosts.map(({ node, unique, duplicates }) => (
        <section key={node.nodeId} className="rq-section">
          <div className="rq-section-title">
            {node.name} · 仅经宿主
            {!node.online && node.probedAt !== null && (
              <span className="rq-bad-text"> · {node.detail ?? '不可达'}</span>
            )}
          </div>
          {node.probedAt === null && <p className="rq-muted">还没有检查。</p>}
          {unique.map((runtime) => (
            <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} />
          ))}
          {duplicates.length > 0 && (
            <button
              type="button"
              className="rq-toggle"
              aria-expanded={showDuplicates}
              onClick={() => setShowDuplicates((value) => !value)}
            >
              {showDuplicates
                ? '收起同机运行时 ▾'
                : `另有 ${duplicates.length} 个同机运行时（${duplicates.map((item) => item.name).join('、')}，已在上文显示）▸`}
            </button>
          )}
          {showDuplicates &&
            duplicates.map((runtime) => (
              <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} />
            ))}
        </section>
      ))}

      {sections.remote.total > 0 && (
        <section className="rq-section">
          <button
            type="button"
            className="rq-accordion"
            aria-expanded={showRemote}
            onClick={() => setShowRemote((value) => !value)}
          >
            <span>
              远端主机 · {sections.remote.online}/{sections.remote.total} 在线
              {sections.remote.total - sections.remote.online > 0 &&
                ` · ${sections.remote.total - sections.remote.online} 离线`}
            </span>
            <span className="rq-accordion-caret">{showRemote ? '▾' : '▸'}</span>
          </button>
          {showRemote && (
            <div className="rq-remote-list">
              <div className="rq-remote-actions">
                <span className="rq-muted">远端不随弹层自动刷新</span>
                <button
                  type="button"
                  disabled={remoteBusy}
                  onClick={() =>
                    void store().refreshNodes(sections.remote.nodes.map((node) => node.nodeId))
                  }
                >
                  {remoteBusy ? '正在刷新远端…' : '↻ 刷新远端'}
                </button>
              </div>
              {sections.remote.nodes.map((node) => (
                <RemoteHost key={node.nodeId} node={node} now={now} />
              ))}
            </div>
          )}
        </section>
      )}

      <footer className="rq-foot">
        <button type="button" className="rq-link" onClick={() => openBoard('model-usage')}>
          历史 Token 用量 ↗
        </button>
        <span className="rq-muted">仅观测快照 · 非计费依据</span>
      </footer>
    </div>
  )
}

function RemoteHost({ node, now }: { node: ComputeSlotNode; now: number }): React.ReactElement {
  const runtimes = node.runtimes.filter((runtime) => runtime.status !== 'not-installed')
  return (
    <div className={`rq-remote-host${node.online ? '' : ' rq-remote-offline'}`}>
      <div className="rq-remote-head">
        <span className={`rq-node-dot${node.online ? ' rq-node-online' : ''}`} aria-hidden="true" />
        <strong className="rq-ellipsis">{node.name}</strong>
        <span className="rq-muted rq-ellipsis">{node.endpointSummary}</span>
        <span className="rq-spacer" />
        <span className="rq-muted">
          {node.online ? '' : `${node.detail ?? '离线'} · `}
          {node.observedAt ? `观测于 ${formatRelative(node.observedAt, now)}` : '未检查'}
        </span>
      </div>
      {runtimes.length === 0 ? (
        <p className="rq-muted">没有可显示的运行时。</p>
      ) : (
        runtimes.map((runtime) => (
          <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} />
        ))
      )}
    </div>
  )
}

function RuntimeCard(props: {
  runtime: ComputeSlotRuntime
  now: number
  children?: React.ReactNode
}): React.ReactElement {
  const { runtime, now } = props
  const payAsYouGo = runtime.accounts.some((account) => account.authState === 'api-key')
  const status =
    payAsYouGo && runtime.status === 'quota-unknown'
      ? { label: '按量计费', tone: 'muted' }
      : RUNTIME_STATUS[runtime.status]
  const account = runtime.accounts[0]
  const windows = runtime.accounts
    .flatMap((item) => item.windows)
    .slice()
    .sort((a, b) => (b.usedPercent ?? -1) - (a.usedPercent ?? -1))
    .slice(0, 3)
  const worst = windows.reduce<number | null>((top, window) => {
    if (window.usedPercent === null || isWindowStale(window, now)) return top
    return top === null || window.usedPercent > top ? window.usedPercent : top
  }, null)
  const cardLevel = worst === null ? 'unknown' : quotaLevel(worst)
  return (
    <div className={`rq-card rq-card-level-${cardLevel}`}>
      <div className="rq-runtime-head">
        <strong>{runtime.name}</strong>
        <span className={`rq-pill rq-tone-${status.tone}`}>{status.label}</span>
        <span className="rq-spacer" />
        {account && (
          <span className="rq-muted rq-ellipsis" title={account.displayLabel}>
            {account.displayLabel}
            {account.plan ? ` · ${account.plan}` : ''}
          </span>
        )}
      </div>
      {windows.map((window) => {
        const reset = formatResetParts(window.resetsAt, now)
        const stale = isWindowStale(window, now)
        const level = stale ? 'unknown' : quotaLevel(window.usedPercent)
        const used = window.usedPercent
        const label = window.scope ?? window.label
        const period = window.scope ? PERIOD_LABEL[window.periodType] : ''
        return (
          <div key={window.windowId} className="rq-window">
            <div className="rq-window-top">
              <span className="rq-window-label">{label}</span>
              {period && <span className="rq-period">{period}</span>}
              <span className="rq-spacer" />
              <span className={`rq-window-used rq-level-${level}${used === 0 ? ' rq-zero' : ''}`}>
                {used === null ? '未知' : stale ? `上次 ${used}%` : `已用 ${used}%`}
              </span>
            </div>
            <span className={`rq-bar${stale ? ' rq-bar-stale' : ''}`} aria-hidden="true">
              {used !== null && used > 0 && (
                <span
                  className={`rq-bar-fill rq-level-${level}`}
                  style={{ width: `${Math.min(100, used)}%` }}
                />
              )}
            </span>
            <div className="rq-window-bottom rq-muted">
              <span>{reset.countdown}</span>
              {reset.clock && <span>{reset.clock}</span>}
            </div>
          </div>
        )
      })}
      {windows.length === 0 && runtime.detail && <p className="rq-muted">{runtime.detail}</p>}
      {props.children}
    </div>
  )
}
