import type { AffairSelection } from './use-affair-selection'
import { useSyncExternalStore } from 'react'
import type { OwnerProfile } from '@shared/owner/profile'
import { OWNER_MAX_ACTIVE } from '@shared/owner/research-work-core'
import { next, type Affair } from './affair'
import { activeWork, queuedWork, subscribeWork } from './research-work'
import { groupOf, rowMeta, waitsForMe } from './owner-status'
import { affairTitle } from './owner-workbench'
import { affairAsk, openAffair, openReport, QuickActions } from './owner-quick-actions'
import { affairScope } from './owner-tree'
import { homeOf, homeTitle } from './affair-home'
import { useHomeLocations } from './home-locations'
import { PAUSED_BY_USER, resumeAffair } from './owner-affair-actions'

// One card per affair on an employee's board (docs/design/owner-im-2026-12-04 §5): its state,
// what it is stuck on with the buttons that unstick it, the sources it touches, and the files it
// produced. Clicking the card opens the affair in the middle.

type Badge = { text: string; tone: 'red' | 'blue' | 'green' | 'gray' }

export function affairBadge(a: Affair, running: boolean, owner?: OwnerProfile): Badge {
  if (owner?.status === 'disabled') return { text: '负责人已停用', tone: 'gray' }
  if (a.paused)
    return {
      text: a.paused.reason.startsWith(PAUSED_BY_USER) ? '你暂停了' : a.paused.reason,
      tone: 'gray',
    }
  if (queuedWork(a.id)) return { text: '排队中', tone: 'gray' }
  if (waitsForMe(a, running)) return { text: '等你定', tone: 'red' }
  if (groupOf(a, running) === 'done') return { text: '✓ ' + next(a, running)[0], tone: 'green' }
  return { text: running ? '进行中' : next(a, running)[0], tone: 'blue' }
}

export function AffairCard({
  a,
  owner,
  selection,
}: {
  a: Affair
  owner?: OwnerProfile
  selection: AffairSelection
}) {
  const active = useSyncExternalStore(subscribeWork, activeWork)
  const running = active.has(a.id)
  const badge = affairBadge(a, running, owner)
  const ask = affairAsk(a, running)
  const scope = affairScope(a)
  const report = !a.directory?.error ? a.directory?.reportFile : undefined
  const at = useHomeLocations()[a.id]
  const meta = queuedWork(a.id)
    ? '同时最多推进 ' + OWNER_MAX_ACTIVE + ' 件，空出来就接着做'
    : rowMeta(a, running)
  return (
    <article
      className={'own-card-affair ' + badge.tone}
      data-affair-card={a.id}
      role="button"
      {...selection.row(a.id)}
      onClick={() => {
        const text = window.getSelection()
        if (!text || text.isCollapsed) openAffair(a)()
      }}
      onKeyDown={(e) => {
        if (e.currentTarget === e.target && e.key === 'Enter') openAffair(a)()
      }}
      title="打开交办页"
    >
      {selection.checkbox(a)}
      <div className="own-card-affair-head">
        <span className="own-card-affair-kind" aria-hidden>
          ◈
        </span>
        <b>{affairTitle(a)}</b>
        <span className={'own-badge ' + badge.tone}>{badge.text}</span>
      </div>
      {ask?.tone === 'red' && (
        <div className="own-card-affair-ask" data-affair-ask>
          <b>{ask.title}</b>
          <small>{ask.detail}</small>
          <QuickActions actions={ask.actions} />
        </div>
      )}
      {a.paused?.reason.startsWith(PAUSED_BY_USER) && owner?.status !== 'disabled' && (
        <div className="own-card-affair-ask gray">
          <small>恢复前不会派新工作，也不会动任何文件。</small>
          <QuickActions actions={[{ label: '恢复', run: () => resumeAffair(a) }]} />
        </div>
      )}
      {/* The board is by person, so each card says where the affair shows up (ADR 0042). */}
      <div className="own-card-affair-row" data-affair-home>
        <small>归属</small>
        <span className={'own-chip' + (at?.status === 'missing' ? ' amber' : '')}>
          {homeTitle(homeOf(a), at)}
        </span>
      </div>
      <div className="own-card-affair-row">
        <small>涉及</small>
        {scope.length ? (
          scope.map((s) => (
            <span key={s} className="own-chip">
              {s}
            </span>
          ))
        ) : (
          <span className="own-chip muted">{a.research?.plan ? '未涉及项目' : '约定还没定'}</span>
        )}
      </div>
      {report && (
        <div className="own-card-affair-row">
          <small>产出</small>
          <button
            className="own-file-chip"
            onClick={(e) => {
              e.stopPropagation()
              openReport(a)
            }}
          >
            📄 {report}
          </button>
        </div>
      )}
      <div className="own-card-affair-foot">
        <small>{meta}</small>
        <span className="own-flex" />
        <small className="own-card-affair-go">打开交办 →</small>
      </div>
    </article>
  )
}
