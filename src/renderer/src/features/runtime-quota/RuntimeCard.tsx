import { useId, useRef, useState } from 'react'
import { agyPoolId } from '@shared/compute-slots'
import type { ComputeSlotQuotaWindow, ComputeSlotRuntime } from '@shared/compute-slots'
import { FloatingSurface } from '../../components/common/FloatingSurface'
import {
  effectiveRuntimeStatus,
  RUNTIME_STATUS,
} from '../../components/settings/compute-slots/compute-slots-view'
import { RuntimeIcon } from './RuntimeIcon'
import {
  formatQuotaWindowLabel,
  formatResetParts,
  isWindowStale,
  quotaLevel,
  shortRuntimeName,
} from './quota-view'

/** 12px circular arrow; spins in place while a probe is running. */
export function RefreshGlyph({ spinning }: { spinning: boolean }): React.ReactElement {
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

const AGY_SHARED_POOL_NOTE =
  'Claude 和 GPT 共用 agy 的这份额度，与独立的 Claude Code、Codex 订阅分开计算。'
const AGY_POOL_ORDER = { gemini: 0, 'claude-gpt': 1 } as const

function sortedCardWindows(runtime: ComputeSlotRuntime): ComputeSlotQuotaWindow[] {
  const windows = runtime.accounts.flatMap((item) => item.windows)
  if (runtime.runtimeId !== 'antigravity') {
    return windows.sort((a, b) => (b.usedPercent ?? -1) - (a.usedPercent ?? -1)).slice(0, 6)
  }
  const order = (window: ComputeSlotQuotaWindow) => {
    const pool = agyPoolId(window)
    return pool ? AGY_POOL_ORDER[pool] : 2
  }
  return windows.sort((a, b) => order(a) - order(b))
}

function isLiveExhausted(window: ComputeSlotQuotaWindow, now: number): boolean {
  return !isWindowStale(window, now) && (window.usedPercent ?? 0) >= 100
}

/** agy with one pool exhausted and another usable: the card colour follows the usable pool. */
function cardWorstPercent(
  runtime: ComputeSlotRuntime,
  windows: ComputeSlotQuotaWindow[],
  now: number,
  exhausted: boolean,
): number | null {
  if (runtime.runtimeId !== 'antigravity' || exhausted) return worstLiveUsedPercent(windows, now)
  const full = new Set(windows.filter((w) => isLiveExhausted(w, now)).map(agyPoolId))
  return worstLiveUsedPercent(
    windows.filter((w) => !full.has(agyPoolId(w))),
    now,
  )
}

function SharedPoolInfo(): React.ReactElement {
  const anchorRef = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState<'closed' | 'preview' | 'pinned'>('closed')
  const open = mode !== 'closed'
  const noteId = useId()
  const close = () => setMode('closed')
  const preview = () => setMode((current) => (current === 'pinned' ? current : 'preview'))
  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className="rq-pool-info"
        aria-label="共用池说明"
        aria-expanded={open}
        aria-describedby={open ? noteId : undefined}
        onMouseEnter={preview}
        onMouseLeave={() => {
          if (mode === 'preview') close()
        }}
        onFocus={preview}
        onBlur={close}
        onClick={() => setMode(mode === 'pinned' ? 'closed' : 'pinned')}
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" />
          <path d="M8 7.2v4.3" strokeLinecap="round" />
          <circle cx="8" cy="4.8" r="0.8" fill="currentColor" stroke="none" />
        </svg>
      </button>
      {open && (
        <FloatingSurface
          anchorRef={anchorRef}
          open
          placement="top-start"
          className="rq-pool-note"
          role="tooltip"
          onRequestClose={close}
        >
          <span id={noteId}>{AGY_SHARED_POOL_NOTE}</span>
        </FloatingSurface>
      )}
    </>
  )
}

function worstLiveUsedPercent(windows: ComputeSlotQuotaWindow[], now: number): number | null {
  return windows.reduce<number | null>((top, window) => {
    if (window.usedPercent === null || isWindowStale(window, now)) return top
    return top === null || window.usedPercent > top ? window.usedPercent : top
  }, null)
}

const ROW_PERIOD_LABEL: Record<string, string> = {
  five_hour: '5h',
  weekly: '一周',
  seven_day: '7天',
  monthly: '一月',
  unknown: '',
}
const ROW_PERIOD_ORDER: Record<string, number> = {
  five_hour: 0,
  weekly: 1,
  seven_day: 2,
  monthly: 3,
  unknown: 4,
}

/**
 * One line per window: label, bar, usage, reset countdown. Windows of the same pool (scope) sit
 * under one title line, so a pool with 5h + weekly limits takes three lines in total.
 */
function QuotaWindowRows({
  windows,
  now,
  offline,
  agy,
}: {
  windows: ComputeSlotQuotaWindow[]
  now: number
  offline?: boolean
  agy?: boolean
}): React.ReactElement {
  const groups: Array<{
    key: string
    title: string | null
    hint: string | null
    items: ComputeSlotQuotaWindow[]
  }> = []
  for (const window of windows) {
    const heading = formatQuotaWindowLabel(window)
    const key = heading.hasScope ? `scope:${heading.label}` : 'base'
    const group = groups.find((item) => item.key === key)
    if (group) group.items.push(window)
    else
      groups.push({
        key,
        title: heading.hasScope ? heading.label : null,
        hint: heading.title,
        items: [window],
      })
  }
  return (
    <>
      {groups.map((group) => (
        <div key={group.key} className="rq-window">
          {group.title && (
            <div className="rq-window-group">
              <span title={group.hint ?? undefined}>{group.title}</span>
              {agy && agyPoolId(group.items[0]) === 'claude-gpt' && <SharedPoolInfo />}
              {agy && !offline && group.items.some((w) => isLiveExhausted(w, now)) && (
                <span className="rq-pool-exhausted">已用尽</span>
              )}
            </div>
          )}
          {group.items
            .slice()
            .sort(
              (a, b) =>
                (ROW_PERIOD_ORDER[a.periodType] ?? 9) - (ROW_PERIOD_ORDER[b.periodType] ?? 9),
            )
            .map((window) => {
              const used = window.usedPercent
              const reset = formatResetParts(window.resetsAt, now, used)
              const stale = offline || isWindowStale(window, now)
              const level = stale ? 'unknown' : quotaLevel(used)
              const label =
                ROW_PERIOD_LABEL[window.periodType] || formatQuotaWindowLabel(window).label
              const noReset = agy && !window.resetsAt && agyPoolId(window) === 'claude-gpt'
              return (
                <div
                  key={window.windowId}
                  className="rq-window-row"
                  title={reset?.clock ? `${reset.countdown} · ${reset.clock}` : undefined}
                >
                  <span className="rq-window-label">{label}</span>
                  <span className={`rq-bar${stale ? ' rq-bar-stale' : ''}`} aria-hidden="true">
                    {used !== null && used > 0 && (
                      <span
                        className={`rq-bar-fill rq-level-${level}`}
                        style={{ width: `${Math.min(100, used)}%` }}
                      />
                    )}
                  </span>
                  <span
                    className={`rq-window-used rq-level-${level}${used === 0 ? ' rq-zero' : ''}`}
                  >
                    {used === null ? '未知' : stale ? `上次 ${used}%` : `已用 ${used}%`}
                  </span>
                  <span
                    className="rq-window-reset rq-muted"
                    title={noReset ? 'agy 未提供这个周期的重置时间。' : undefined}
                  >
                    {noReset ? '未提供' : (reset?.countdown ?? '')}
                  </span>
                </div>
              )
            })}
        </div>
      ))}
    </>
  )
}

export function RuntimeCard(props: {
  runtime: ComputeSlotRuntime
  now: number
  offline?: boolean
}): React.ReactElement {
  const { runtime, now } = props
  const effective = effectiveRuntimeStatus(runtime, now)
  const status = RUNTIME_STATUS[effective]
  const account = runtime.accounts[0]
  const windows = sortedCardWindows(runtime)
  const agy = runtime.runtimeId === 'antigravity'
  const worst = cardWorstPercent(runtime, windows, now, effective === 'exhausted')
  const cardLevel = props.offline || worst === null ? 'unknown' : quotaLevel(worst)
  return (
    <div className={`rq-card rq-card-level-${cardLevel}`}>
      <div className="rq-runtime-head">
        <RuntimeIcon runtimeId={runtime.runtimeId} name={shortRuntimeName(runtime)} size={14} />
        <strong>{runtime.name}</strong>
        {props.offline ? (
          <span className="rq-pill rq-muted">上次记录</span>
        ) : (
          <span className={`rq-pill rq-tone-${status.tone}`}>{status.label}</span>
        )}
        <span className="rq-spacer" />
        {account && (
          <span className="rq-muted rq-ellipsis" title={account.displayLabel}>
            {account.displayLabel}
            {account.plan ? ` · ${account.plan}` : ''}
          </span>
        )}
      </div>
      <QuotaWindowRows windows={windows} now={now} offline={props.offline} agy={agy} />
      {(windows.length === 0 || runtime.status === 'probe-failed') && runtime.detail && (
        <p className="rq-muted">{runtime.detail}</p>
      )}
    </div>
  )
}
