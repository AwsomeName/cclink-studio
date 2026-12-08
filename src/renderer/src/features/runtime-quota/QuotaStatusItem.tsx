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
import { RuntimeIcon } from './RuntimeIcon'
import {
  claudeSubscriptionHint,
  formatResetParts,
  isWindowStale,
  isThisMachineRefreshing,
  popoverSections,
  quotaLevel,
  quotaStatusSummary,
  shortRuntimeName,
  type QuotaSegment,
  type QuotaStatusSummary,
} from './quota-view'
import { shouldOfferLocalImport, useRuntimeQuotaStore } from './runtime-quota-store'
import './runtime-quota.css'

/** A full-board or remote refresh can run concurrently. Cancel only probes on this machine. */
export function cancelThisMachine(): () => void {
  const store = useRuntimeQuotaStore
  const initial = store.getState()
  const scope = initial.busy.has('this-machine') ? 'this-machine' : '*'
  const sent = new Set<string>()
  const cancelProbes = (state: typeof initial) => {
    for (const node of state.board?.nodes ?? []) {
      if (!node.thisMachine || node.status !== 'probing' || sent.has(node.nodeId)) continue
      sent.add(node.nodeId)
      state.cancel(node.nodeId)
    }
  }
  // Enumeration and queued probes can begin after the click (including before the first board).
  const unsubscribe = store.subscribe((state) => {
    if (!state.busy.has(scope)) unsubscribe()
    else cancelProbes(state)
  })
  cancelProbes(initial)
  if (!initial.busy.has(scope)) unsubscribe()
  return unsubscribe
}

/**
 * Status bar entry: a refresh key, then this computer's runtimes side by side as icon + value.
 * The refresh key probes this computer without opening anything; the runtimes toggle the popover.
 */
export function QuotaStatusItem(): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const load = useRuntimeQuotaStore((s) => s.load)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const error = useRuntimeQuotaStore((s) => s.error)
  const [open, setOpen] = useState(false)
  const [importing, setImporting] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const cancelSubscription = useRef<(() => void) | null>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const anchorRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    // Reads the in-memory snapshot only; startup never probes.
    void load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      window.clearInterval(timer)
      cancelSubscription.current?.()
    }
  }, [load])

  const summary = quotaStatusSummary(board, now)
  const refreshing = isThisMachineRefreshing(board, busy)
  const local = board?.nodes.find((node) => node.source === 'local')
  const refreshError = error ?? (local?.errorCode === 'TIMEOUT' ? local.detail : null)
  const failed = !!refreshError && summary.mode !== 'segments'
  const firstProbe = refreshing && summary.mode === 'unchecked'
  const statusLabel = failed ? '运行时额度' : firstProbe ? '运行时额度 · 检查中' : summary.label
  const statusTitle = firstProbe ? '正在检查本机额度' : summary.title
  const store = useRuntimeQuotaStore.getState
  const onRefresh = () => {
    if (refreshing) {
      cancelSubscription.current?.()
      cancelSubscription.current = cancelThisMachine()
    } else {
      void store().refreshThisMachine()
    }
  }
  const refreshLabel = refreshing ? '取消刷新本机运行时额度' : '刷新本机运行时额度'
  return (
    <>
      <div
        ref={anchorRef}
        className={`rq-status rq-mode-${failed ? 'failed' : summary.mode}${refreshing ? ' rq-refreshing' : ''}`}
      >
        <button
          type="button"
          className="status-bar-item rq-refresh-btn"
          title={refreshLabel}
          aria-label={refreshLabel}
          onClick={onRefresh}
        >
          <RefreshGlyph spinning={refreshing} />
        </button>
        <button
          type="button"
          className="status-bar-item rq-trigger-btn"
          ref={triggerRef}
          data-status-item="runtime-quota"
          title={`运行时额度（已用比例 · 点击${open ? '收起' : '展开'}详情）\n${statusTitle}${refreshError ? `\n刷新失败：${refreshError}` : ''}`}
          aria-label={`${statusLabel}${refreshError ? ` · 刷新失败：${refreshError}` : ''}`}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-busy={refreshing}
          onClick={() => setOpen((value) => !value)}
        >
          {failed ? (
            <span className="status-bar-text rq-failed-text">
              <span aria-hidden="true">!</span>刷新失败
            </span>
          ) : summary.mode === 'segments' ? (
            <StatusSegments summary={summary} />
          ) : (
            <span className="status-bar-text rq-placeholder">
              {summary.mode === 'unknown' && <span aria-hidden="true">—</span>}
              {summary.mode === 'unchecked' && !refreshing && (
                <span className="rq-unchecked-ring" aria-hidden="true" />
              )}
              {summary.mode === 'unknown' ? '额度未知' : refreshing ? '检查中…' : '未检查'}
            </span>
          )}
          {refreshError && !failed && (
            <span className="rq-warn-mark" aria-hidden="true">
              !
            </span>
          )}
        </button>
      </div>
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-end"
        className="rq-popover"
        initialFocusRef={bodyRef}
        onRequestClose={() => {
          if (bodyRef.current?.contains(document.activeElement)) triggerRef.current?.focus()
          setOpen(false)
        }}
      >
        {open && (
          <QuotaPopover
            bodyRef={bodyRef}
            refreshing={refreshing}
            refreshError={refreshError}
            onRefresh={onRefresh}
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

/** 12px circular arrow; spins in place while this computer is being probed. */
function RefreshGlyph({ spinning }: { spinning: boolean }): React.ReactElement {
  return (
    <svg
      className={`rq-refresh-glyph${spinning ? ' rq-spin' : ''}`}
      width="12"
      height="12"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M13 8A5 5 0 1 1 11.5 4.4" />
      <path d="M12.2 1.8V4.9H9.1" />
    </svg>
  )
}

function StatusSegments({ summary }: { summary: QuotaStatusSummary }): React.ReactElement {
  const { segments, overflow, primary, remote } = summary
  const midOverflow =
    overflow + segments.filter(foldsAtMediumWidth).length + Number(remote.total > 0)
  const primaryInOverflow =
    primary && !segments.some((segment) => segment.runtimeId === primary.runtimeId)
  return (
    <span className="rq-segments">
      {segments.map((segment) => (
        <StatusSegment
          key={segment.runtimeId}
          segment={segment}
          primary={segment.runtimeId === primary?.runtimeId}
        />
      ))}
      {primaryInOverflow && <StatusSegment segment={primary} primary narrowOnly />}
      {/* Each width shows its own count of what it folded away. */}
      {overflow > 0 && <span className="rq-more rq-more-wide">+{overflow}</span>}
      {midOverflow > 0 && <span className="rq-more rq-more-mid">+{midOverflow}</span>}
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

function foldsAtMediumWidth(segment: QuotaSegment): boolean {
  const state = STATE_CLASS[segment.text]
  return state === 'payg' || state === 'unknown'
}

function StatusSegment(props: {
  segment: QuotaSegment
  primary: boolean
  narrowOnly?: boolean
}): React.ReactElement {
  const { segment } = props
  const numeric = segment.used !== null
  const classes = [
    'rq-seg',
    `rq-seg-level-${segment.level}`,
    numeric ? '' : 'rq-seg-nonnumeric',
    numeric ? '' : `rq-seg-state-${STATE_CLASS[segment.text] ?? 'other'}`,
    props.primary ? 'rq-seg-primary' : '',
    props.narrowOnly ? 'rq-seg-narrow-only' : '',
    foldsAtMediumWidth(segment) ? 'rq-seg-fold-mid' : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <span className={classes}>
      <RuntimeIcon runtimeId={segment.runtimeId} name={segment.shortName} />
      <span className="rq-seg-value">
        {segment.period && <span className="rq-seg-period">{segment.period}</span>}
        {numeric ? `${segment.used}%` : segment.short}
      </span>
      {segment.viaLocalHost && <span className="rq-seg-via">宿</span>}
      {segment.resetShort && <span className="rq-seg-reset">·{segment.resetShort}</span>}
    </span>
  )
}

const STATE_CLASS: Record<string, string> = {
  按量: 'payg',
  未登录: 'signed-out',
  待刷新: 'stale',
  失败: 'failed',
  未知: 'unknown',
  未检查: 'unknown',
}

function QuotaPopover({
  bodyRef,
  refreshing,
  refreshError,
  onRefresh,
  onClose,
  onImport,
}: {
  bodyRef: React.RefObject<HTMLDivElement | null>
  refreshing: boolean
  refreshError: string | null
  onRefresh: () => void
  onClose: () => void
  onImport: () => void
}): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const dismissed = useRuntimeQuotaStore((s) => s.dismissedOrigins)
  const store = useRuntimeQuotaStore.getState
  const [showDuplicates, setShowDuplicates] = useState(false)
  const [showRemote, setShowRemote] = useState(false)
  const now = Date.now()

  useEffect(() => {
    store().refreshIfStale('this-machine')
    void store().discoverLocal()
  }, [store])

  const sections = popoverSections(board)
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
    <div
      className="rq-popover-body"
      ref={bodyRef}
      tabIndex={-1}
      role="dialog"
      aria-label="运行时额度"
    >
      <header className="rq-head">
        <strong>运行时额度</strong>
        <span className="rq-muted">
          {refreshing
            ? '正在检查…'
            : sections.local?.observedAt
              ? `更新于 ${formatRelative(sections.local.observedAt, now)}`
              : sections.local?.probedAt != null
                ? '已检查 · 暂无快照'
                : '未检查'}
        </span>
        <span className="rq-spacer" />
        <button type="button" onClick={onRefresh}>
          {refreshing ? '取消' : '↻ 刷新'}
        </button>
        <button type="button" onClick={() => openBoard('compute-slots')}>
          完整看板 ↗
        </button>
      </header>

      {refreshError && (
        <div className="rq-error" role="alert">
          <span>刷新失败：{refreshError}</span>
          <button type="button" onClick={onRefresh} disabled={refreshing}>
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
        <RuntimeIcon runtimeId={runtime.runtimeId} name={shortRuntimeName(runtime)} size={14} />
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
