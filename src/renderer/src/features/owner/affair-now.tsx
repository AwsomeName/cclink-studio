import { DeskRevisionCard } from './desk-revision-card'
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Affair } from './affair'
import { presentationActions, QuickActions } from './owner-quick-actions'
import { useAffairPresentations } from './use-affair-presentations'
import { OwnerDocument } from './owner-document'
import { AffairProcessRecord } from './affair-process-record'
import { BOARD, useOwnerView, ownerView, tabKey } from './owner-view-store'
import { AffairHomeBar } from './affair-home-bar'
import { AffairSlotBar } from './affair-slot-bar'
import { AffairOwnerBar } from './owner-people'
import { OwnerAffairChildren } from './owner-sidebar'
import { AffairClaim } from './affair-claim'
import { activeOwners, useOwnerProfiles } from './owner-profiles-store'
import { useHomeLocations } from './home-locations'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFixedSpacesStore } from '../workspace-open/fixed-spaces-store'
import { OwnerStatusBar, HoldBanner } from './owner-flow'
import { discussAffair } from './owner-workbench'
import { dispatchNow, subscribeWork, withdrawStep, workSnapshot } from './research-work'

function HeldStep({ a }: { a: Affair }) {
  const work = useSyncExternalStore(subscribeWork, workSnapshot, workSnapshot)
  const decisions = a.research?.decisions ?? []
  const index = decisions.findIndex((d) => d.id && work.holds.includes(d.id))
  const held = decisions[index]
  if (!held?.id) return null
  const step = {
    key: 'd' + index,
    title: held.ask ?? held.reason,
    reason: held.reason,
    holdUntil: held.holdUntil,
  }
  return (
    <HoldBanner
      step={step}
      withdraw={() => withdrawStep(held.id!)}
      dispatch={() => dispatchNow(held.id!)}
      open={() =>
        useOwnerView.getState().open(a.id, { kind: 'step', key: step.key, title: step.title })
      }
    />
  )
}

function ArchivedAffair({ a, signature, label }: { a: Affair; signature: string; label: string }) {
  const view = useOwnerView((s) => ownerView(s, a.id))
  const doc = view.tabs.find((t) => tabKey(t) === view.active)
  const file =
    doc?.kind === 'affair'
      ? doc
      : { kind: 'affair' as const, name: a.directory?.reportFile ?? '工作记录.md' }
  return (
    <article className="own-affair-page" aria-label="历史交办">
      <h2>{a.title}</h2>
      <p>
        {label} · {signature}
      </p>
      <label>
        交办文件{' '}
        <select
          value={file.name}
          onChange={(e) =>
            useOwnerView.getState().open(a.id, { kind: 'affair', name: e.target.value })
          }
        >
          {a.directory?.files.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <OwnerDocument a={a} tab={file} />
      <AffairProcessRecord a={a} />
    </article>
  )
}
export function AffairPage({ a, children }: { a: Affair; children: ReactNode }) {
  const p = useAffairPresentations()[a.id]
  const [notice, setNotice] = useState('')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const page = useRef<HTMLDivElement>(null)
  const settings = useRef<HTMLDetailsElement>(null)
  const section = useOwnerView((s) => s.section)
  const profiles = useOwnerProfiles((s) => s.items)
  const workspace = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const spaces = useFixedSpacesStore((s) => s.spaces)
  const home = useHomeLocations()[a.id]
  useLayoutEffect(() => {
    if (!section || section.id !== a.id) return
    const { target } = section
    const selectors = {
      folders: '[data-affair-settings]',
      repairHome: '[aria-label="改归属"]',
      assign: '[data-affair-claim] :is(select,button)',
      reassign: '[aria-label="改派给"]',
      excerpt: '[data-excerpt-materials]',
      log: a.research ? '.own-panel' : '.own-affair-process',
      report: a.research ? '.own-center-body' : '[data-excerpt-report]',
      agreement: '.own-agree',
    }
    if ((target === 'folders' || target === 'repairHome') && settings.current)
      settings.current.open = true
    const el = page.current?.querySelector<HTMLElement>(selectors[target])
    if (el instanceof HTMLDetailsElement) el.open = true
    el?.scrollIntoView({ block: 'nearest' })
    el?.focus({ preventScroll: true })
    useOwnerView.setState({ section: null })
  }, [a.id, a.research, section])
  if (p.readOnly && a.directory)
    return <ArchivedAffair a={a} signature={p.ownerName} label={p.label} />
  return (
    <>
      <div ref={page} className="own-affair-page">
        <div className="own-owner-bar">
          <b>{a.title}</b>
          {a.ownerId && (
            <button onClick={() => void discussAffair(a.id)}>在主聊天中讨论/修订</button>
          )}
        </div>
        <section className={'own-now tone-' + p.tone} aria-label="现在">
          <header>
            <h3>现在</h3>
            <strong>{p.label}</strong>
          </header>
          <ol aria-label="交办阶段" className="own-now-stages">
            {['起草约定', '确认', '执行', '交付'].map((name, i) => (
              <li
                key={name}
                aria-current={i + 1 === p.stageIndex ? 'step' : undefined}
                className={i + 1 < p.stageIndex || p.tone === 'done' ? 'complete' : ''}
              >
                {name}
              </li>
            ))}
          </ol>
          <p>
            <b>{p.blocker === '无' ? '已交付' : p.blocker}</b> · {p.summary}
          </p>
          <ul className="own-now-evidence">
            {[...p.evidence, p.timeHint].map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          {p.secondaryAction?.kind === 'rejectDesk' ? (
            <DeskRevisionCard
              a={a}
              presentation={p}
              actions={<QuickActions actions={presentationActions(a, p)} />}
            />
          ) : (
            <QuickActions actions={presentationActions(a, p)} />
          )}
          {p.tone === 'run' && <HeldStep a={a} />}
        </section>
        {p.deskRevision && p.secondaryAction?.kind !== 'rejectDesk' && (
          <DeskRevisionCard a={a} presentation={p} />
        )}
        <AffairOwnerBar a={a} />
        {!a.ownerId && a.directory && (
          <div data-affair-claim>
            <AffairClaim
              a={a}
              owners={activeOwners(profiles)}
              workspace={workspace}
              spaces={spaces}
              at={home}
              notify={setNotice}
            />
          </div>
        )}
        {a.directory && (
          <details
            ref={settings}
            className="own-affair-settings"
            onToggle={(e) => setSettingsOpen(e.currentTarget.open)}
          >
            <summary data-affair-settings>资料、文件与模型设置</summary>
            <AffairHomeBar a={a} />
            <AffairSlotBar a={a} />
            {settingsOpen && <OwnerAffairChildren a={a} notify={setNotice} focus={() => {}} />}
          </details>
        )}
        {notice && <p role="status">{notice}</p>}
        {children}
      </div>
      <OwnerStatusBar
        a={a}
        presentation={p}
        openAgreement={() => {
          useOwnerView.getState().activate(a.id, BOARD)
          useOwnerView.getState().showSection(a.id, a.research ? 'agreement' : 'excerpt')
        }}
      />
    </>
  )
}
