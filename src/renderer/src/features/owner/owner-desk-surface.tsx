import type { AffairPresentation } from '@shared/owner/affair-presentation'
import { PendingRegion } from './pending-region'
import { sameHome } from '@shared/owner/affair'
import { useState, type ReactElement } from 'react'
import { flowSteps } from './affair-flow'
import { affairSteps } from './affair-plan'
import type { Affair } from './affair'
import { ArchivedDesk } from './owner-deletion'
import { DeskRevisionCard } from './desk-revision-card'
import { BOARD, useOwnerView } from './owner-view-store'
import { useAffairSelection } from './use-affair-selection'
import { useAgentStore } from '../../stores/agent-store'
import {
  AgentPanelHeaderOverride,
  AgentPanelTimelineNotices,
} from '../../components/agent-panel/agent-panel-view'
import { homeLabel } from './affair-home'
import { registerAgentPanelSurface } from '../../components/agent-panel/agent-panel-surfaces'
import type { OwnerProfile } from '@shared/owner/profile'
import { useOwners } from './owner-store'
import { useAffairPresentations } from './use-affair-presentations'
import { useTabStore } from '../../stores/tab-store'
import { askOrder } from './owner-signals'
import { pendingMemory, useOwnerMemory, useOwnerProfiles } from './owner-profiles-store'
import { OwnerDeskContext } from './owner-desk-context'
import {
  affairTitle,
  openOwnerDesk,
  openOwnerHome,
  openOwnerSettings,
  newAffairFor,
  openOwnerBoard,
} from './owner-workbench'
import { affairAsk, openAffair, QuickActions } from './owner-quick-actions'
import { BotRuntimeBadge, HabitChip, OwnerAvatar } from './owner-people'
import './owner.css'

const DESK = 'owner-desk-'
function useDeskClaim(): ((standard: ReactElement) => ReactElement) | null {
  const activeId = useAgentStore((s) => s.activeConversationId)
  const ownerId = activeId?.startsWith(DESK) ? activeId.slice(DESK.length) : null
  const p = useOwnerProfiles((s) => (ownerId ? s.items.find((x) => x.id === ownerId) : undefined))
  const error = useOwnerProfiles((s) => s.error)
  const affairs = useOwners((s) => s.items)
  const deleted = useOwnerProfiles((s) => ownerId && s.deletedNames[ownerId])
  const messages = useAgentStore((s) => s.conversations[activeId]?.messages)
  const page = useTabStore((s) => s.tabs.find((t) => t.id === s.activeTabId)?.ownerAffair)
  const viewed = page?.affairId
  const centerId =
    page?.ownerId ?? (viewed ? affairs.find((a) => a.id === viewed)?.ownerId : undefined)
  const center = useOwnerProfiles((s) =>
    centerId && centerId !== ownerId ? s.items.find((x) => x.id === centerId) : undefined,
  )
  const legacy = affairs.find((a) => a.id === viewed && !a.ownerId && !a.research)
  const views = useAffairPresentations()
  const orphan = legacy && views[legacy.id]?.blockedOnYou ? legacy : undefined
  if (!ownerId)
    return orphan
      ? (standard) => (
          <div className="owner-host-agent">
            <PendingRegion count={1}>
              <LegacyExcerptRequest a={orphan} view={views[orphan.id]} />
            </PendingRegion>
            <div className="own-agent-standard">{standard}</div>
          </div>
        )
      : null
  if (deleted) return () => <ArchivedDesk messages={messages ?? []} />
  const notices = affairs.flatMap((a) =>
    (a.directory?.deliveries ?? [])
      .filter((entry) => entry.ownerId === ownerId)
      .map((entry) => ({
        kind: 'status' as const,
        id: 'delivery-' + a.id + '-' + entry.revision,
        timestamp: entry.at,
        label:
          '✓ 交办「' +
          affairTitle(a) +
          '」已交付' +
          (entry.gaps ? '（有 ' + entry.gaps + ' 项缺口）' : ''),
        action: {
          label: entry.file ? '打开报告' : '查看交办',
          run: () => {
            openAffair(a)()
            if (entry.file) useOwnerView.getState().open(a.id, { kind: 'affair', name: entry.file })
          },
        },
      })),
  )
  for (const a of affairs) {
    for (const [index, entry] of (a.directory?.decisionReceipts ?? []).entries()) {
      if (entry.ownerId === ownerId)
        notices.push({
          kind: 'status',
          id: 'decision-' + a.id + '-' + entry.at + '-' + index,
          timestamp: entry.at,
          label: entry.text + ' · ' + affairTitle(a),
          action: { label: '查看事务', run: openAffair(a) },
        })
    }
    const receipt = a.directory?.confirmedReceipt
    if (receipt?.ownerId === ownerId)
      notices.push({
        kind: 'status',
        id: 'confirm-' + a.id,
        timestamp: receipt.at,
        label: '已确认「' + affairTitle(a) + '」的方案，开始执行。',
        action: { label: '查看事务', run: openAffair(a) },
      })
  }
  return (standard) => (
    <div className="owner-host-agent" data-owner-desk={ownerId}>
      <AgentPanelHeaderOverride.Provider
        value={(header) =>
          p ? (
            <div className="owner-dialog owner-host-agent-strip own-desk-strip">
              <header className="own-agent-strip own-desk-head" data-agent-landmark="header">
                <OwnerAvatar p={p} size={28} />
                <div className="own-desk-who">
                  <b>{p.name}</b>
                  <small>
                    <BotRuntimeBadge profile={p} activityOnly /> · 所在项目：
                    {homeLabel(p.workspaceHome)}
                  </small>
                </div>
                <button onClick={() => openOwnerBoard(p.id)}>主页</button>
                <details className="own-desk-menu" key={ownerId}>
                  <summary aria-label="Bot 主聊天菜单">⋯</summary>
                  <div>
                    <button
                      disabled={p.status !== 'active'}
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open')
                        newAffairFor(p.id)
                      }}
                    >
                      派活
                    </button>
                    <button
                      aria-label={p.name + ' · 设置'}
                      onClick={(e) => {
                        e.currentTarget.closest('details')?.removeAttribute('open')
                        openOwnerSettings(p.id)
                      }}
                    >
                      设置
                    </button>
                    <span>{header.runtimeLabel}</span>
                    <span title={header.status.detail}>{header.status.label}</span>
                    <OwnerDeskContext ownerId={p.id} />
                    {header.diagnostics.state !== 'hidden' && (
                      <button
                        type="button"
                        disabled={header.diagnostics.state !== 'enabled'}
                        onClick={header.diagnostics.onInvoke}
                      >
                        {header.diagnostics.label}
                      </button>
                    )}
                    {(header.title !== p.name + ' · 主聊天' || header.editTitle?.annotation) && (
                      <section>
                        <b>历史备注</b>
                        {header.title !== p.name + ' · 主聊天' && <p>{header.title}</p>}
                        {header.editTitle?.annotation && <p>{header.editTitle.annotation}</p>}
                      </section>
                    )}
                    <button onClick={() => openOwnerHome('settings')}>Bot 全局默认 ↗</button>
                  </div>
                </details>
              </header>
              {center && sameHome(center.workspaceHome, p.workspaceHome) && (
                <div className="own-current-affair">
                  消息发给 {p.name}，中栏是 {center.name} 的{viewed ? '交办' : '主页'}。
                  <button onClick={() => void openOwnerDesk(center.id)}>切到 {center.name}</button>
                </div>
              )}
              <DeskAsks key={p.id + '/' + (viewed ?? '')} p={p} orphan={orphan} />
            </div>
          ) : (
            <header data-agent-landmark="header">{error || 'Bot 档案暂不可用'}</header>
          )
        }
      >
        <AgentPanelTimelineNotices.Provider value={notices}>
          <div className="own-agent-standard">{standard}</div>
        </AgentPanelTimelineNotices.Provider>
      </AgentPanelHeaderOverride.Provider>
    </div>
  )
}

function LegacyExcerptRequest({ a, view }: { a: Affair; view: AffairPresentation }) {
  const ask = affairAsk(a, view)
  if (!ask) return null
  return (
    <article className="own-pending-card" data-desk-ask={a.id}>
      <b>{affairTitle(a)}</b>
      <p>{view.summary}</p>
      {view.primaryAction.kind === 'selectAgentExcerpts' && (
        <p>Bot 选取原文后核对出处。本机汇编使用每份材料开头的 500 字。</p>
      )}
      {view.evidence.map((line, i) => (
        <div key={i}>{line}</div>
      ))}
      <QuickActions actions={ask.actions} />
    </article>
  )
}
function DeskAsks({ p, orphan }: { p: OwnerProfile; orphan?: Affair }) {
  const views = useAffairPresentations()
  const current = useTabStore(
    (s) => s.tabs.find((t) => t.id === s.activeTabId)?.ownerAffair?.affairId,
  )
  const all = useOwners((s) => s.items)
  const affairs = all.filter((a) => a.ownerId === p.id)
  const habits = pendingMemory(useOwnerMemory((s) => s.entries[p.id]))
  const others = useOwnerProfiles((s) => s.items).filter(
    (bot) => bot.id !== p.id && sameHome(bot.workspaceHome, p.workspaceHome),
  )
  const pending = affairs
    .filter((a) => views[a.id].blockedOnYou)
    .sort((a, b) => askOrder(a, b, views))
  const focused = affairs.find((a) => a.id === current)
  const [expanded, setExpanded] = useState(false)
  // A different Bot may still be visible during a switch, or after an explicit chat change.
  const red = current && !expanded ? pending.filter((a) => a.id === current) : pending
  const more = current && pending.some((a) => a.id !== current)
  const selection = useAffairSelection(red, p.id + '/' + (expanded ? 'all' : (current ?? '')))
  return (
    <>
      {!!others.length && (
        <nav aria-label="本项目其他 Bot">
          {others.map((bot) => {
            const count = all.filter(
              (a) => a.ownerId === bot.id && views[a.id].notifyOutsideDesk,
            ).length
            return (
              <button key={bot.id} onClick={() => void openOwnerDesk(bot.id)}>
                {bot.name}
                {count ? ' · ' + count : ''}
              </button>
            )
          })}
        </nav>
      )}
      {(focused || more) && (
        <div className="own-current-affair" data-current-affair={focused?.id}>
          {focused && (
            <button title={focused.title} onClick={openAffair(focused)}>
              交办 · {affairTitle(focused)}
            </button>
          )}
          {more && (
            <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {focused
                ? expanded
                  ? '只看当前'
                  : '全部待决 · ' + pending.length
                : (expanded ? '收起' : '查看') + p.name + '的待决 · ' + pending.length}
            </button>
          )}
        </div>
      )}
      <PendingRegion count={red.length + habits.length + Number(!!orphan)}>
        {orphan && <LegacyExcerptRequest a={orphan} view={views[orphan.id]} />}
        {red.map((a) => {
          const view = views[a.id]
          const ask = affairAsk(a, view)!
          return (
            <article
              className="own-pending-card"
              key={a.id}
              data-desk-ask={a.id}
              {...selection.row(a.id)}
            >
              <button className="own-desk-ask-title" onClick={() => openAffair(a)()}>
                {affairTitle(a)} ↗
              </button>
              {current === a.id && <small>当前查看</small>}
              {view.secondaryAction?.kind === 'rejectDesk' ? (
                <DeskRevisionCard a={a} presentation={view} />
              ) : (
                <>
                  {view.primaryAction.kind === 'confirm' ? (
                    <PlanReview a={a} plan={view.plan} />
                  ) : (
                    <>
                      <h4>{ask.title}</h4>
                      <p>
                        {view.stepSummary} · {view.summary}
                      </p>
                      <EvidenceList key={view.primaryAction.kind} lines={view.evidence} />
                    </>
                  )}
                  <QuickActions actions={ask.actions} />
                </>
              )}
            </article>
          )
        })}
        {!!habits.length && (
          <div className="own-desk-ask gray">
            <b>想记住的习惯，你确认了才算数</b>
            <div className="own-desk-habits">
              {habits.map((e) => (
                <HabitChip key={e.id} ownerId={p.id} e={e} />
              ))}
            </div>
          </div>
        )}
      </PendingRegion>
    </>
  )
}

function EvidenceList({ lines }: { lines: string[] }) {
  const [expanded, setExpanded] = useState(false)
  const previewCount = 4
  return (
    <>
      <ul>
        {(expanded ? lines : lines.slice(0, previewCount)).map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {lines.length > previewCount && (
        <button
          className="own-link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起' : '展开全部（' + lines.length + ' 项）'}
        </button>
      )}
    </>
  )
}

function PlanReview({ a, plan }: { a: Affair; plan: AffairPresentation['plan'] }) {
  if (!plan) return null
  const steps = flowSteps(a, affairSteps(a, { active: false }))
  const outcomes = plan.outcomes ?? []
  return (
    <>
      <h4>确认方案</h4>
      {outcomes.length > 6 && <small>验收清单共 {outcomes.length} 项，可滚动查看</small>}
      <ul className={outcomes.length > 6 ? 'own-plan-scroll' : undefined}>
        {outcomes.map((o, i) => (
          <li key={i}>
            {o.required ? '必需' : '可选'} · {o.text}
          </li>
        ))}
      </ul>
      {!outcomes.length && <p>验收清单为空 · 产出：{plan.output}</p>}
      <dl>
        <dt>读</dt>
        <dd>
          {[
            ...plan.repos,
            ...(plan.folders ?? []).map((f) => f.label),
            ...(plan.web ? ['公开网页 · 最多 ' + plan.web.limit + ' 次'] : []),
          ].join('、')}
        </dd>
        <dt>写</dt>
        <dd>{['事务目录', ...(a.writableSubdirs ?? [])].join('、')}</dd>
        <dt>对外</dt>
        <dd>公开发布或发送须单独授权。{plan.web && '联网搜索词和网址发送给搜索服务。'}</dd>
      </dl>
      <p>计划步骤 · {steps.map((s) => s.title).join(' → ')}</p>
      <a
        href="#affair-plan"
        onClick={(e) => {
          e.preventDefault()
          openAffair(a)()
          useOwnerView.getState().activate(a.id, BOARD)
          useOwnerView.getState().showSection(a.id, 'agreement')
        }}
      >
        在中栏修改 ↗
      </a>
      {!!a.directory?.boardEdits && (
        <small>
          {a.directory.previousEditOnly ? '上次修改了' : '刚改了'} {a.directory.boardEdits} 处
        </small>
      )}
    </>
  )
}

registerAgentPanelSurface({ id: 'owner-desk', useClaim: useDeskClaim })
