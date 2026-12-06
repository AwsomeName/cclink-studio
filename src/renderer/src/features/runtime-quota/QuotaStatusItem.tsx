import { useEffect, useRef, useState } from 'react'
import type { ComputeSlotRuntime } from '@shared/compute-slots'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  formatRelative,
  formatReset,
  RUNTIME_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { useAppPageStore } from '../../stores/app-page-store'
import { LocalCodexHostImportDialog } from './LocalCodexHostImportDialog'
import {
  claudeSubscriptionHint,
  isWindowStale,
  popoverSections,
  quotaHeadline,
  quotaLevel,
} from './quota-view'
import { shouldOfferLocalImport, useRuntimeQuotaStore } from './runtime-quota-store'
import './runtime-quota.css'

/** Status bar entry: the fullest quota window at a glance; click for the popover. */
export function QuotaStatusItem(): React.ReactElement {
  const board = useRuntimeQuotaStore((s) => s.board)
  const load = useRuntimeQuotaStore((s) => s.load)
  const candidate = useRuntimeQuotaStore((s) => s.candidate)
  const importBusy = useRuntimeQuotaStore((s) => s.busy.has('import'))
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

  const headline = quotaHeadline(board, now)
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={`status-bar-item rq-status rq-level-${headline.level}`}
        title={headline.title}
        aria-label={headline.label}
        aria-expanded={open}
        data-status-item="runtime-quota"
        onClick={() => setOpen((value) => !value)}
      >
        <span className="rq-dot" aria-hidden="true" />
        <span className="status-bar-text">{headline.label}</span>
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
          busy={importBusy}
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
          {refreshing ? '正在检查…' : lastRefresh ? formatRelative(lastRefresh, now) : '未检查'}
        </span>
        <span className="rq-spacer" />
        {refreshing ? (
          <button type="button" onClick={() => store().cancel()}>
            取消
          </button>
        ) : (
          <button type="button" onClick={() => void store().refreshThisMachine()}>
            刷新
          </button>
        )}
        <button type="button" onClick={() => openBoard('compute-slots')}>
          完整看板 ↗
        </button>
      </header>

      {error && (
        <p className="rq-error" role="alert">
          {error}
        </p>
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
          sections.local.runtimes.map((runtime) => (
            <CompactRuntime key={runtime.runtimeId} runtime={runtime} now={now}>
              {runtime.runtimeId === 'claude-code' && (
                <p className="rq-hint">
                  {hint.text}
                  {hint.action === 'import' && candidate && (
                    <button type="button" className="rq-link" onClick={onImport}>
                      接入
                    </button>
                  )}
                </p>
              )}
            </CompactRuntime>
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
            <CompactRuntime key={runtime.runtimeId} runtime={runtime} now={now} />
          ))}
          {duplicates.length > 0 && (
            <button
              type="button"
              className="rq-link"
              onClick={() => setShowDuplicates((value) => !value)}
            >
              {showDuplicates
                ? '收起'
                : `另有 ${duplicates.length} 个同机运行时（${duplicates.map((item) => item.name).join('、')}，已在上文显示）`}
            </button>
          )}
          {showDuplicates &&
            duplicates.map((runtime) => (
              <CompactRuntime key={runtime.runtimeId} runtime={runtime} now={now} />
            ))}
        </section>
      ))}

      {sections.remote.total > 0 && (
        <button
          type="button"
          className="rq-link rq-remote"
          onClick={() => openBoard('compute-slots')}
        >
          远端主机：{sections.remote.online}/{sections.remote.total} 在线 · 在完整看板查看 ↗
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

function CompactRuntime(props: {
  runtime: ComputeSlotRuntime
  now: number
  children?: React.ReactNode
}): React.ReactElement {
  const { runtime, now } = props
  const status = RUNTIME_STATUS[runtime.status]
  const account = runtime.accounts[0]
  const windows = runtime.accounts
    .flatMap((item) => item.windows)
    .slice()
    .sort((a, b) => (b.usedPercent ?? -1) - (a.usedPercent ?? -1))
    .slice(0, 3)
  return (
    <div className="rq-runtime">
      <div className="rq-runtime-head">
        <strong>{runtime.name}</strong>
        <span className={`rq-pill rq-tone-${status.tone}`}>{status.label}</span>
        {account && (
          <span className="rq-muted rq-ellipsis">
            {account.displayLabel}
            {account.plan ? ` · ${account.plan}` : ''}
          </span>
        )}
      </div>
      {windows.map((window) => {
        const stale = isWindowStale(window, now)
        const level = stale ? 'unknown' : quotaLevel(window.usedPercent)
        return (
          <div key={window.windowId} className="rq-window">
            <span className="rq-window-label">{window.label}</span>
            <span className="rq-bar" aria-hidden="true">
              <span
                className={`rq-bar-fill rq-level-${level}`}
                style={{ width: `${Math.min(100, window.usedPercent ?? 0)}%` }}
              />
            </span>
            <span className={`rq-window-used rq-level-${level}`}>
              {window.usedPercent === null ? '未知' : `${window.usedPercent}%`}
            </span>
            <span className="rq-muted rq-window-reset">{formatReset(window.resetsAt, now)}</span>
          </div>
        )
      })}
      {windows.length === 0 && runtime.detail && <p className="rq-muted">{runtime.detail}</p>}
      {props.children}
    </div>
  )
}
