import { CodexHostRoutesDialog } from '../../components/settings/compute-slots/CodexHostRoutesDialog'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RemoteHostIcon } from '../../components/common/RemoteHostIcon'
import type { RemoteHost } from '../../utils/remote-host-tone'
import { IconMonitor } from '../../components/common/Icons'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import { LocalQuotaPanel } from './LocalQuotaPanel'
import {
  isThisMachineRefreshing,
  quotaStatusSummary,
  remoteQuotaSummary,
  type QuotaSegment,
  type QuotaStatusSummary,
} from './quota-view'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useAgentHostStatusStore } from '../cclink-remote/cclink-agent-host-status'
import { HostGlyph, hostQuotaState } from './remote-host-view'
import { RemoteHostBar } from './RemoteHostBar'
import { CloseButton, RemoteHostList, RemoteHostPanel } from './RemoteHostPanels'
import { shortNames, useRemoteHosts } from './remote-hosts'
import { RefreshGlyph } from './RuntimeCard'
import { RuntimeIcon } from './RuntimeIcon'
import { useRuntimeQuotaStore } from './runtime-quota-store'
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

/** `right`: opened from the right-hand entry and anchored there, whichever machine it shows. */
type Panel = { right?: boolean } & (
  | { kind: 'local' }
  | { kind: 'overview' }
  | { kind: 'missing' }
  | { kind: 'host'; id: string }
)

/**
 * Status bar entries: remote hosts fill the middle of the bar, the subscription runtimes of the
 * active project's machine are portaled to the right. One floating panel follows its opener.
 */
export function QuotaStatusItem(): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const load = useRuntimeQuotaStore((s) => s.load)
  const busy = useRuntimeQuotaStore((s) => s.busy)
  const localError = useRuntimeQuotaStore((s) => s.localError)
  const [routes, setRoutes] = useState<string | null>(null)
  const [panel, setPanel] = useState<Panel | null>(null)
  const [now, setNow] = useState(() => Date.now())
  // Render inline until the status bar slot has committed.
  const [entrySlot, setEntrySlot] = useState<HTMLElement | null>(null)
  const cancelSubscription = useRef<(() => void) | null>(null)
  const hostsRef = useRef<HTMLDivElement>(null)
  const entryRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const hosts = useRemoteHosts(now)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const thisAgentId = useAgentHostStatusStore((s) => s.status?.agentId)

  // The project's machine, or null for this computer (including its own loopback endpoints).
  let remote: { id: string; name: string; host: RemoteHost } | null = null
  if (workspace.kind === 'remote') {
    const id = `${workspace.transport}:${workspace.endpointId}`
    const loopback =
      workspace.transport === 'cclink'
        ? workspace.endpointId === thisAgentId
        : !!board?.nodes.some((node) => node.nodeId === id && node.thisMachine)
    if (!loopback) remote = { id, host: workspace, name: workspace.endpointName || '远程主机' }
  }
  const remoteId = remote?.id ?? null
  const remoteHost = hosts.find((host) => host.id === remoteId)
  const boardPending = !board && workspace.kind === 'remote' && workspace.transport === 'codexhost'
  const missingText = !boardPending ? '未找到主机' : localError ? '读取失败' : '读取中'

  // Reset during render, so the previous machine's panel never paints next to the new entry.
  const [shownRemoteId, setShownRemoteId] = useState(remoteId)
  if (shownRemoteId !== remoteId) {
    setShownRemoteId(remoteId)
    if (panel?.right) setPanel(null)
  }

  useLayoutEffect(() => {
    setEntrySlot(document.getElementById('status-local-quota'))
  }, [])

  useEffect(() => {
    // Reads the in-memory snapshot only; startup never probes.
    void load()
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => {
      window.clearInterval(timer)
      cancelSubscription.current?.()
    }
  }, [load])

  // The project's connected host gets one read if its quota was never observed in this run.
  // The dependencies stay unchanged after a failure, so it is not retried in a loop.
  const unreadHostId =
    remoteHost?.status === 'online' &&
    board?.nodes.some((node) => node.nodeId === remoteId && node.observedAt === null)
      ? remoteId
      : null
  useEffect(() => {
    if (unreadHostId) useRuntimeQuotaStore.getState().refreshIfStale({ nodeId: unreadHostId })
  }, [unreadHostId])

  const localSummary = quotaStatusSummary(board, now)
  const summary = remote ? remoteQuotaSummary(remoteHost?.runtimes ?? [], now) : localSummary
  const localRefreshing = isThisMachineRefreshing(board, busy)
  const refreshing = remote ? !!remoteHost?.busy : localRefreshing
  const local = board?.nodes.find((node) => node.source === 'local')
  const localRefreshError = localError ?? (local?.errorCode === 'TIMEOUT' ? local.detail : null)
  const refreshError = remote ? null : localRefreshError
  const localHigh = localSummary.segments.some(
    (segment) => segment.level === 'tight' || segment.level === 'exhausted',
  )
  const localFailed = !!localRefreshError && localSummary.mode !== 'segments'
  const localIndicator = {
    high: localHigh,
    failed: localFailed,
    label: localFailed ? '刷新失败' : localHigh ? '高用量' : '在线',
    title: [
      '本机 · 当前电脑',
      localSummary.title,
      localRefreshError && '刷新失败：' + localRefreshError,
    ]
      .filter(Boolean)
      .join('\n'),
  }
  const hasReading = summary.primary !== null && summary.primary.used !== null
  const hostState = remote
    ? remoteHost
      ? hostQuotaState(remoteHost, hasReading)
      : missingText
    : ''
  const showSegments = !hostState && summary.mode === 'segments'
  const partialFailure = showSegments && !!remoteHost?.quotaFailed
  const failed = remote ? hostState === '刷新失败' : !!refreshError && !showSegments
  const firstProbe = refreshing && summary.mode === 'unchecked'
  const machine = remoteHost?.name ?? remote?.name ?? '本机'
  const shortName = remoteHost?.short ?? (remote ? shortNames([machine])[0] : machine)
  const statusLabel =
    hostState || (failed ? '运行时额度' : firstProbe ? '运行时额度 · 检查中' : summary.label)
  const statusTitle = [
    remote && machine + ' · 当前项目所在主机',
    hostState || (firstProbe ? '正在检查本机额度' : summary.title),
    remoteHost?.detail,
    remoteHost && '最近检查：' + remoteHost.checked,
    refreshError && '刷新失败：' + refreshError,
  ]
    .filter(Boolean)
    .join('\n')
  const refreshLocal = () => {
    // An earlier cancel may still be watching a full refresh; it must not cancel a new request.
    cancelSubscription.current?.()
    cancelSubscription.current = null
    if (localRefreshing) {
      cancelSubscription.current = cancelThisMachine()
    } else {
      void useRuntimeQuotaStore.getState().refreshThisMachine()
    }
  }
  // Offline hosts expose a reconnect action in their panel, never behind the quota refresh icon.
  const canRefresh =
    !remote ||
    (!!remoteHost &&
      !remoteHost.manage &&
      !remoteHost.disabled &&
      (remoteHost.busy ||
        remoteHost.canRefresh ||
        remoteHost.status === 'checked' ||
        remoteHost.status === 'unchecked'))
  const refreshLabel = canRefresh
    ? `${refreshing ? '取消刷新' : '刷新'}${machine}运行时额度`
    : `${machine} 暂不可刷新额度`

  // Keep the panel open if the board arrives after the user has already opened it.
  const selected =
    panel?.kind === 'host'
      ? hosts.find((host) => host.id === panel.id)
      : panel?.kind === 'missing'
        ? remoteHost
        : undefined
  const right = !!panel?.right
  const projectPanel: Panel = !remote
    ? { kind: 'local', right: true }
    : remoteHost
      ? { kind: 'host', id: remote.id, right: true }
      : { kind: 'missing', right: true }
  const gone =
    (panel?.kind === 'host' && !selected) ||
    (panel?.kind === 'overview' && hosts.length === 0) ||
    (panel?.kind === 'missing' && !remote)
  const open = panel !== null && !gone
  useEffect(() => {
    if (gone) setPanel(null)
  }, [gone])

  const panelKind = panel?.kind
  const panelId = panel?.kind === 'host' ? panel.id : null
  // Resolved on every read: a host button can be re-rendered or folded into dots while open.
  const anchorRef = useMemo(
    () => ({
      get current(): HTMLElement | null {
        if (right) return entryRef.current
        const root = hostsRef.current
        if (panelKind === 'local') {
          return (
            root?.querySelector<HTMLElement>('[data-host-local]') ??
            root?.querySelector<HTMLElement>('[data-other-hosts-toggle]') ??
            root
          )
        }
        if (panelKind === 'missing') {
          return root?.querySelector<HTMLElement>('[data-host-missing]') ?? root
        }
        if (panelKind === 'host') {
          const chip = Array.from(root?.querySelectorAll<HTMLElement>('[data-host-id]') ?? []).find(
            (element) => element.dataset.hostId === panelId,
          )
          return (
            chip ??
            root?.querySelector<HTMLElement>('[data-other-hosts-toggle]') ??
            root?.querySelector<HTMLElement>('[data-host-overview]') ??
            root
          )
        }
        return (
          root?.querySelector<HTMLElement>('[data-host-overview]') ??
          root?.querySelector<HTMLElement>('[data-other-hosts-toggle]') ??
          root
        )
      },
    }),
    // A new identity per view also repositions the surface when its size changes.
    [right, panelKind, panelId],
  )

  const close = () => {
    if (bodyRef.current?.contains(document.activeElement)) {
      const opener = right ? triggerRef.current : anchorRef.current
      opener?.focus()
    }
    setPanel(null)
  }
  const toggle = (next: Panel) =>
    setPanel((current) =>
      current?.kind === next.kind &&
      !current.right &&
      (current.kind !== 'host' || (next.kind === 'host' && current.id === next.id))
        ? null
        : next,
    )
  const toggleRight = () => setPanel((current) => (current?.right ? null : projectPanel))

  const projectEntry = (
    <div ref={entryRef} className="rq-status">
      <div
        className={`rq-local${remote ? ' rq-host-quota' : ''} rq-mode-${failed ? 'failed' : summary.mode}${refreshing ? ' rq-refreshing' : ''}`}
      >
        <button
          type="button"
          className="status-bar-item rq-refresh-btn"
          data-overflow={refreshLabel}
          title={refreshLabel}
          aria-label={refreshLabel}
          disabled={!canRefresh}
          onClick={remote ? remoteHost?.run : refreshLocal}
        >
          <RefreshGlyph spinning={refreshing} />
        </button>
        <button
          type="button"
          className="status-bar-item rq-trigger-btn"
          ref={triggerRef}
          data-status-item="runtime-quota"
          title={`运行时额度（已用比例 · 点击${right ? '收起' : '展开'}详情）\n${statusTitle}`}
          aria-label={`${machine} · ${statusLabel}${refreshError ? ` · 刷新失败：${refreshError}` : partialFailure ? ' · 部分额度刷新失败' : ''}`}
          aria-expanded={right}
          aria-haspopup="dialog"
          aria-busy={refreshing}
          onClick={toggleRight}
        >
          <span className="rq-machine">
            {remoteHost && <HostGlyph host={remoteHost} />}
            {remote ? <RemoteHostIcon host={remote.host} size={12} /> : <IconMonitor size={12} />}
            {shortName}
            <span>额度</span>
          </span>
          {hostState ? (
            <span className="rq-quota-state">{hostState}</span>
          ) : failed ? (
            <span className="status-bar-text rq-failed-text">
              <span aria-hidden="true">!</span>刷新失败
            </span>
          ) : showSegments ? (
            <StatusSegments summary={summary} />
          ) : (
            <span className="status-bar-text rq-placeholder">
              {summary.mode === 'unknown' && <span aria-hidden="true">—</span>}
              {summary.mode === 'unchecked' && !refreshing && (
                <span className="rq-unchecked-ring" aria-hidden="true" />
              )}
              {summary.mode === 'unknown'
                ? '额度未知'
                : summary.mode === 'no-subscription'
                  ? summary.label
                  : refreshing
                    ? '检查中…'
                    : '未检查'}
            </span>
          )}
          {showSegments && hasReading && (
            <span className="rq-used">{refreshError ? '上次' : '已用'}</span>
          )}
          {(refreshError || partialFailure) && !failed && (
            <span className="rq-warn-mark" aria-hidden="true">
              !
            </span>
          )}
        </button>
      </div>
    </div>
  )
  return (
    <>
      <RemoteHostBar
        hosts={hosts}
        activeRemote={remote ? { ...remote, name: shortName, missingText } : null}
        localHost={localIndicator}
        rootRef={hostsRef}
        selectedKind={!right ? (panelKind ?? null) : null}
        selectedHostId={!right ? panelId : null}
        onLocal={() => toggle({ kind: 'local' })}
        onHost={(id) => toggle({ kind: 'host', id })}
        onMissing={() => toggle({ kind: 'missing' })}
        onOverview={() => toggle({ kind: 'overview' })}
      />
      {entrySlot ? createPortal(projectEntry, entrySlot) : projectEntry}
      <FloatingSurface
        anchorRef={anchorRef}
        open={open}
        placement={right ? 'top-end' : 'top-start'}
        className={`rq-popover${panelKind === 'overview' ? ' rq-popover-wide' : ''}`}
        initialFocusRef={bodyRef}
        onRequestClose={close}
      >
        <div
          className="rq-popover-body"
          ref={bodyRef}
          tabIndex={-1}
          role="dialog"
          aria-label={
            selected
              ? `${selected.name} 连接与运行时额度`
              : panelKind === 'overview'
                ? '全部远程主机'
                : panelKind === 'missing'
                  ? `${remote?.name} 运行时额度`
                  : '运行时额度'
          }
        >
          {right && (remote || hosts.length > 0) && (
            <nav className="rq-switch" aria-label="切换查看的机器">
              {remote && (
                <button
                  type="button"
                  data-switch-machine="project"
                  aria-pressed={panelKind === 'missing' || panelId === remote.id}
                  onClick={() => setPanel(projectPanel)}
                >
                  当前项目 · {shortName}
                </button>
              )}
              <button
                type="button"
                data-switch-machine="local"
                aria-pressed={panelKind === 'local'}
                onClick={() => setPanel({ kind: 'local', right: true })}
              >
                本机
              </button>
              {hosts.length > 0 && (
                <button
                  type="button"
                  data-switch-machine="overview"
                  aria-pressed={
                    panelKind === 'overview' || (panelKind === 'host' && panelId !== remote?.id)
                  }
                  onClick={() => setPanel({ kind: 'overview', right: true })}
                >
                  全部远程主机 ({hosts.length})
                </button>
              )}
            </nav>
          )}
          {panelKind === 'missing' && remote && !selected && (
            <>
              <header className="rq-head">
                <strong className="rq-ellipsis">
                  <RemoteHostIcon host={remote.host} size={14} /> {remote.name}
                </strong>
                <span className="rq-pill">{missingText}</span>
                <span className="rq-spacer" />
                <CloseButton onClose={close} />
              </header>
              <div className="rq-notice">
                {boardPending
                  ? (localError ?? '正在读取主机与额度记录。')
                  : '当前项目所在主机不在已连接的主机列表中，没有可显示的额度。'}
              </div>
            </>
          )}
          {panelKind === 'local' && (
            <LocalQuotaPanel
              now={now}
              refreshing={localRefreshing}
              refreshError={localRefreshError}
              onRefresh={refreshLocal}
              onClose={close}
            />
          )}
          {panelKind === 'overview' && (
            <RemoteHostList
              hosts={hosts}
              onClose={close}
              onSelect={(id) => {
                // The clicked row unmounts; keep keyboard focus inside the panel.
                bodyRef.current?.focus()
                setPanel({ kind: 'host', id, right })
              }}
            />
          )}
          {selected && (
            <RemoteHostPanel
              onRoutes={(id) => {
                close()
                setRoutes(id)
              }}
              key={selected.id}
              host={selected}
              allowRefreshOnOpen={panelKind !== 'missing'}
              now={now}
              onClose={close}
            />
          )}
        </div>
      </FloatingSurface>
      {routes && <CodexHostRoutesDialog nodeId={routes} onClose={() => setRoutes(null)} />}
    </>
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
  return state === 'unknown'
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
      {segment.poolLabel && <span>{segment.poolLabel}</span>}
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
  未登录: 'signed-out',
  待刷新: 'stale',
  失败: 'failed',
  未知: 'unknown',
  未检查: 'unknown',
}
