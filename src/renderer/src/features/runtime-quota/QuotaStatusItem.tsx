import { useEffect, useRef, useState } from 'react'
import type { ComputeSlotNode, ComputeSlotRuntime } from '@shared/compute-slots'
import { useEscapeDismiss } from '../../components/common/dismissable-layer'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  formatRelative,
  NODE_STATUS,
  PERIOD_LABEL,
  RUNTIME_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { LocalCodexHostImportDialog } from './LocalCodexHostImportDialog'
import { RuntimeIcon } from './RuntimeIcon'
import {
  claudeSubscriptionHint,
  formatResetParts,
  localHostRow,
  isWindowStale,
  isThisMachineRefreshing,
  popoverSections,
  needsRemoteRepair,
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
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const remoteRef = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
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

  const summary = quotaStatusSummary(board, now, busy)
  const remote = summary.remote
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
  const selected = remote.hosts.find((host) => host.node.nodeId === selectedId)
  useEffect(() => {
    if (selectedId !== null && !selected) setSelectedId(null)
  }, [selectedId, selected])
  const choose = (id: string | null) => {
    setSelectedId(id)
    setMenuOpen(false)
    const host = remote.hosts.find((item) => item.node.nodeId === id)
    if (host && host.node.probedAt === null && !host.checking && !busy.has('*'))
      void store().refreshNodes([host.node.nodeId])
  }
  const refreshAll = () => (remote.total ? store().refreshAll() : store().refreshThisMachine())
  const refreshLabel = refreshing
    ? '取消刷新本机运行时额度'
    : remote.total
      ? '刷新本机与远端运行时额度'
      : '刷新本机运行时额度'
  return (
    <>
      <div ref={anchorRef} className="rq-status">
        <div
          className={`rq-local rq-mode-${failed ? 'failed' : summary.mode}${refreshing ? ' rq-refreshing' : ''}`}
        >
          <button
            type="button"
            className="status-bar-item rq-refresh-btn"
            title={refreshLabel}
            aria-label={refreshLabel}
            onClick={() => {
              if (!refreshing && remote.total) void store().refreshAll()
              else onRefresh()
            }}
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
            aria-expanded={open && !selected}
            aria-haspopup="dialog"
            aria-busy={refreshing}
            onClick={() => {
              opener.current = triggerRef.current
              choose(null)
              setOpen(!open || !!selected)
            }}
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
        {remote.total > 0 && (
          <button
            type="button"
            ref={remoteRef}
            className={`rq-remote-btn rq-remote-${remote.tone}${remote.alert ? ' rq-remote-alert' : ''}`}
            title={remote.title}
            aria-label={`远端主机 · ${remote.total}机 ${remote.text}\n${remote.title}`}
            aria-haspopup="dialog"
            aria-expanded={open && !!selected}
            onClick={() => {
              opener.current = remoteRef.current
              if (open && selected) setOpen(false)
              else {
                choose(remote.hosts[0].node.nodeId)
                setOpen(true)
              }
            }}
          >
            {remote.total}机
            {remote.segment && (
              <>
                <RuntimeIcon
                  runtimeId={remote.segment.runtimeId}
                  name={remote.segment.shortName}
                  size={12}
                />
                <span className="rq-remote-period">{remote.segment.period}</span>
              </>
            )}
            {remote.segment ? `${remote.segment.used}%` : remote.text}
            {remote.segment && remote.issue && <b>!</b>}
          </button>
        )}
      </div>
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement="top-end"
        className="rq-popover"
        initialFocusRef={bodyRef}
        onRequestClose={() => {
          if (bodyRef.current?.contains(document.activeElement)) opener.current?.focus()
          setOpen(false)
        }}
      >
        {open && (
          <QuotaPopover
            summary={summary}
            selected={selected}
            choose={choose}
            menuOpen={menuOpen}
            setMenuOpen={setMenuOpen}
            refreshAll={refreshAll}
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
  const { segments, overflow, primary } = summary
  const midOverflow = overflow + segments.filter(foldsAtMediumWidth).length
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
  summary,
  selected,
  choose,
  menuOpen,
  setMenuOpen,
  refreshAll,
  bodyRef,
  refreshing,
  refreshError,
  onRefresh,
  onClose,
  onImport,
}: {
  summary: QuotaStatusSummary
  selected: QuotaStatusSummary['remote']['hosts'][number] | undefined
  choose: (id: string | null) => void
  menuOpen: boolean
  setMenuOpen: (open: boolean) => void
  refreshAll: () => Promise<boolean>
  bodyRef: React.RefObject<HTMLDivElement | null>
  refreshing: boolean
  refreshError: string | null
  onRefresh: () => void
  onClose: () => void
  onImport: () => void
}): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const dismissed = useRuntimeQuotaStore((s) => s.dismissedOrigins)
  const store = useRuntimeQuotaStore.getState
  const [showDuplicates, setShowDuplicates] = useState(false)
  const now = Date.now()

  useEffect(() => {
    store().refreshIfStale('this-machine')
    void store().discoverLocal()
  }, [store])

  const sections = popoverSections(board)
  const { remote } = summary
  const switcher = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const collapse = () => {
    setMenuOpen(false)
    switcher.current?.focus()
  }
  useEscapeDismiss(menuOpen && remote.total > 0, collapse)
  useEffect(() => {
    if (menuOpen) menu.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus()
  }, [menuOpen])
  const select = (id: string | null) => {
    choose(id)
    switcher.current?.focus()
  }
  const local = localHostRow(board, now, !!refreshError)
  const localRow = {
    id: null,
    name: '本机',
    title: '本机',
    ...local,
    state: refreshing
      ? '检查…'
      : summary.mode === 'unchecked'
        ? '未查'
        : (local.warning?.text ??
          (summary.segments.some((item) => item.text === '按量') ? '按量' : '—')),
    checking: refreshing,
    online: true,
  }
  const rows = [
    localRow,
    ...remote.hosts.map((host) => ({
      id: host.node.nodeId,
      name: host.node.name,
      title: host.node.name + '（' + host.node.endpointSummary + '）',
      warning: host.warning,
      segment: host.best?.segment,
      state: host.state,
      checking: host.checking,
      online: host.node.online,
    })),
  ]
  const current = rows.find((row) => row.id === selected?.node.nodeId) ?? localRow
  const alerts = rows.filter((row) => row !== current && row.warning)
  const spinning = selected ? selected.checking : refreshing
  const dot = (row: (typeof rows)[number]) => (
    <span
      aria-hidden="true"
      className={
        'rq-host-dot ' +
        (row.warning?.danger
          ? 'rq-danger'
          : row.warning
            ? 'rq-urgent'
            : row.online
              ? 'rq-online'
              : '')
      }
    >
      {row.checking ? '◌' : row.warning?.danger ? '▲' : row.online ? '●' : '○'}
    </span>
  )
  const offer = shouldOfferLocalImport(candidate, dismissed) ? candidate : null
  const hint = claudeSubscriptionHint(board, candidate)
  const openBoard = (section: 'compute-slots' | 'model-usage' | 'remote-devices') => {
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
        {remote.total ? (
          <button
            className="rq-switcher"
            type="button"
            ref={switcher}
            title={current.title}
            aria-label={'选择主机：' + current.name}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                setMenuOpen(true)
              }
            }}
          >
            {dot(current)} {current.name}
            {!selected && !alerts.length ? ' · ' + remote.total + '远端' : ''} ▾
          </button>
        ) : (
          <strong>{dot(current)} 本机</strong>
        )}
        {alerts.length > 0 && (
          <button
            type="button"
            className={
              'rq-warning ' +
              (alerts.some((row) => row.warning?.danger) ? 'rq-danger' : 'rq-urgent')
            }
            onClick={() => (alerts.length === 1 ? select(alerts[0].id) : setMenuOpen(true))}
          >
            !{' '}
            {alerts.length === 1
              ? (alerts[0].id === null ? '本机 ' : '远端 ') + alerts[0].warning?.text
              : alerts.length + '机告警'}
          </button>
        )}
        <span className="rq-spacer" />
        <button
          type="button"
          onClick={() => {
            if (!spinning) void refreshAll()
            else if (selected) store().cancel(selected.node.nodeId)
            else onRefresh()
          }}
        >
          <RefreshGlyph spinning={spinning} /> {spinning ? '取消' : '刷新'}
        </button>
        <button type="button" onClick={() => openBoard('compute-slots')}>
          完整看板 ↗
        </button>
      </header>

      {menuOpen && remote.total > 0 && (
        <div
          ref={menu}
          className="rq-host-menu"
          onKeyDown={(event) => {
            const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
            const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? buttons.length - 1
                  : event.key === 'ArrowDown'
                    ? (i + 1) % buttons.length
                    : event.key === 'ArrowUp'
                      ? (i - 1 + buttons.length) % buttons.length
                      : null
            if (next !== null) {
              event.preventDefault()
              buttons[next].focus()
            }
          }}
        >
          <div role="listbox" aria-label="选择主机" className="rq-host-options">
            {rows.map((row) => (
              <button
                type="button"
                key={row.id ?? 'this-machine'}
                role="option"
                aria-selected={row === current}
                title={row.title}
                onClick={() => select(row.id)}
              >
                <span>{row === current ? '✓' : ''}</span>
                {dot(row)}
                <span className="rq-ellipsis">
                  {row.name}
                  {row.id === null && sections.hosts.length ? ' · 含宿主' : ''}
                </span>
                <span className="rq-spacer" />
                {!row.checking && row.segment?.used != null ? (
                  <>
                    <RuntimeIcon runtimeId={row.segment.runtimeId} name={row.segment.shortName} />
                    {row.segment.text}
                    {row.warning?.text === '失败' ? ' · !' : ''}
                  </>
                ) : (
                  row.state
                )}
              </button>
            ))}
          </div>
          <button type="button" className="rq-link" onClick={() => openBoard('remote-devices')}>
            管理远程主机 ↗
          </button>
        </div>
      )}
      <div
        className="rq-body-scroll"
        onClick={() => {
          if (menuOpen) setMenuOpen(false)
        }}
      >
        {!selected && (
          <>
            <div className="rq-muted">
              {refreshing
                ? '正在检查本机额度…'
                : sections.local?.observedAt
                  ? (sections.hosts.length ? '本机直用与宿主' : 'Studio 直用') +
                    ' · 更新于 ' +
                    formatRelative(sections.local.observedAt, now)
                  : sections.local?.probedAt != null
                    ? '已检查 · 暂无快照'
                    : '未检查'}
            </div>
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
              {!sections.local || sections.local.probedAt === null ? (
                <p className="rq-muted">
                  {refreshing ? '正在检查本机 Codex、agy…' : '还没有检查。'}
                </p>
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
                  经本机 CodexHost（{node.name}）
                  {!node.online && node.probedAt !== null && (
                    <span className="rq-bad-text"> · {node.detail ?? '不可达'}</span>
                  )}
                </div>
                {node.probedAt === null && <p className="rq-muted">还没有检查。</p>}
                {unique.map((runtime) => (
                  <RuntimeCard
                    key={runtime.runtimeId}
                    runtime={runtime}
                    now={now}
                    offline={!node.online}
                  />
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
                    <RuntimeCard
                      key={runtime.runtimeId}
                      runtime={runtime}
                      now={now}
                      offline={!node.online}
                    />
                  ))}
              </section>
            ))}
          </>
        )}
        {selected && (
          <>
            <RemoteHost
              node={selected.node}
              runtimes={selected.runtimes}
              now={now}
              onRepair={() => openBoard('remote-devices')}
            />
            {selected.node.probedAt === null && <p>尚未检查该主机额度</p>}
            {(!selected.node.online || selected.node.probedAt === null) && (
              <button
                type="button"
                disabled={spinning}
                onClick={() => void store().refreshNodes([selected.node.nodeId])}
              >
                {selected.node.probedAt === null ? '↻ 立即检查' : '重试'}
              </button>
            )}
          </>
        )}
      </div>
      {!remote.total && (
        <button type="button" className="rq-link" onClick={() => openBoard('remote-devices')}>
          + 添加远程主机 ↗
        </button>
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

function RemoteHost({
  node,
  now,
  runtimes,
  onRepair,
}: {
  node: ComputeSlotNode
  now: number
  runtimes: ComputeSlotRuntime[]
  onRepair: () => void
}): React.ReactElement {
  return (
    <div className={`rq-remote-host${node.online ? '' : ' rq-remote-offline'}`}>
      <div className="rq-remote-head">
        <span className={`rq-node-dot${node.online ? ' rq-node-online' : ''}`} aria-hidden="true" />
        <strong className="rq-ellipsis">{node.name}</strong>
        <span className="rq-muted rq-ellipsis">{node.endpointSummary}</span>
        <span className="rq-spacer" />
        <span className="rq-muted">
          {node.online ? '' : `${node.detail ?? NODE_STATUS[node.status].label} · `}
          {node.observedAt === null
            ? '暂无快照'
            : node.online
              ? `观测于 ${formatRelative(node.observedAt, now)}`
              : `上次 ${new Date(node.observedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}，已离线`}
        </span>
      </div>
      {needsRemoteRepair(node) && (
        <button type="button" className="rq-link" onClick={onRepair}>
          去更新连接 ↗
        </button>
      )}
      {runtimes.length === 0 ? (
        <p className="rq-muted">没有可显示的运行时。</p>
      ) : (
        runtimes.map((runtime) => (
          <RuntimeCard key={runtime.runtimeId} runtime={runtime} now={now} offline={!node.online} />
        ))
      )}
    </div>
  )
}

function RuntimeCard(props: {
  runtime: ComputeSlotRuntime
  now: number
  offline?: boolean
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
  const cardLevel = props.offline || worst === null ? 'unknown' : quotaLevel(worst)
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
        const stale = props.offline || isWindowStale(window, now)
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
