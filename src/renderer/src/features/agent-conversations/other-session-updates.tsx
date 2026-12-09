import { createContext, useContext, type ReactElement } from 'react'
import { useUIStore, type SessionActivityFilter } from '../../stores/ui-store'

/** AgentWorkspace supplies the same projection it uses for the filtered session list. */
export const OtherSessionCounts = createContext<
  readonly { readonly label: SessionActivityFilter; readonly count: number }[]
>([])

const SHORT_LABELS = {
  待确认: '确认',
  运行中: '运行',
  新完成: '完成',
} as const

export function OtherSessionUpdates(): ReactElement | null {
  const statuses = useContext(OtherSessionCounts)
  if (statuses.length === 0) return null

  const isSingle = statuses.length === 1

  return (
    <>
      <div
        className={`agent-other-updates ${isSingle ? 'is-single' : 'is-segmented'}`}
        role="group"
        aria-label="其他项目会话动态"
      >
        {statuses.map(({ label, count }) => {
          const displayCount = count > 99 ? '99+' : String(count)
          return (
            <button
              key={label}
              type="button"
              className="agent-update-count"
              data-status={label}
              aria-label={`${label} ${count}`}
              title={`${label} · ${count} 个其他项目会话，在项目会话列表里查看`}
              onClick={() => useUIStore.getState().showAgentSessions(label)}
            >
              <i className="agent-update-dot" aria-hidden="true" />
              <span className="agent-update-num">{displayCount}</span>
              {isSingle ? (
                <>
                  <span className="agent-update-label">{label}</span>
                  <span className="agent-update-short">{SHORT_LABELS[label]}</span>
                </>
              ) : (
                <span className="agent-update-seg-text">{SHORT_LABELS[label]}</span>
              )}
            </button>
          )
        })}
      </div>
      <span className="agent-header-vdiv" aria-hidden="true" />
    </>
  )
}
