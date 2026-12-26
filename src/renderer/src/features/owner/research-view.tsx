import { useState, useRef, useSyncExternalStore } from 'react'
import { ConversationMarkdown } from '../../components/common/ConversationMarkdown'
import { useAgentStore } from '../../stores/agent-store'
import { acceptDirectory } from './owner-store'
import { converse, interrupted, subscribeWork } from './research-work'
import { freshResearch, workerLabel } from './research-model'
import { OwnerDocument } from './owner-document'
import { CopyOwnerDiagnostics } from './owner-diagnostics-button'
import { BlockCard, DeliveryCard, ProposalDiff, SkippedCard, WebEvidenceCard } from './owner-board'
import { flowLanes, flowSteps } from './affair-flow'
import { AgreementDoc } from './owner-agreement'
import { FlowPanel } from './owner-flow'
import { StepDoc } from './owner-step'
import { affairSteps } from './affair-plan'
import { currentWorker, sessionStatus } from './owner-status'
import {
  BOARD,
  ownerView,
  tabKey,
  tabTitle,
  useOwnerShared,
  useOwnerView,
} from './owner-view-store'
import { discussAffair } from './owner-workbench'
import { exportReport } from './owner-quick-actions'
import { session } from './owner-agent'
import type { Affair } from './affair'
export function ResearchInbox({ begin }: { begin: (id: string) => void }) {
  const [text, set] = useState('')
  const [saving, setSaving] = useState(false),
    [error, setError] = useState('')
  const creating = useRef(false)
  async function start() {
    const t = text.trim()
    if (!t || creating.current) return
    creating.current = true
    setSaving(true)
    const id = crypto.randomUUID()
    try {
      const created = acceptDirectory(
        await window.cclinkStudio.ownerDirectories.save(
          {
            id,
            title: t.slice(0, 60),
            goal: t.slice(0, 1500),
            sources: [],
            confirmed: false,
            updated: Date.now(),
            attempt: null,
            run: null,
            issue: '',
            method: null,
            result: null,
            research: freshResearch(),
          },
          0,
        ),
      )
      begin(id)
      if (!created.directory?.error) void converse(id, t)
    } catch (e) {
      setError(String(e))
    } finally {
      creating.current = false
      setSaving(false)
    }
  }
  return (
    <aside className="own-start">
      <h2>Bot 主对话</h2>
      <p>告诉我你想弄清什么、最后想拿到什么。我来选项目、派会话取证，并核对结果。</p>
      <small>保存到「我的空间 / Owner 事务」</small>
      {error && <p role="alert">{error}</p>}
      <label>
        交办一件新事务
        <textarea
          autoFocus
          value={text}
          maxLength={1500}
          onChange={(e) => set(e.target.value)}
          placeholder="帮我调研开源芯片项目"
        />
      </label>
      <button className="own-primary" disabled={!text.trim() || saving} onClick={start}>
        发给 Bot
      </button>
    </aside>
  )
}
export function ResearchView({ a }: { a: Affair }) {
  const r = a.research!
  const active = useSyncExternalStore(subscribeWork, () => !interrupted(a.id))
  const workerKey = currentWorker(a)
  const workerLoading = useAgentStore((s) => s.conversations[session(a, workerKey)]?.loading)
  const workerRun = useAgentStore((s) => s.conversations[session(a, workerKey)]?.activeRunId)
  const steps = affairSteps(a, { active, workerRun: workerRun ?? undefined })
  const flow = flowSteps(a, steps)
  const lanes = flowLanes(a, flow)
  const view = useOwnerView((s) => ownerView(s, a.id))
  const activeDoc = view.tabs.find((t) => tabKey(t) === view.active)
  const { open: openTab, close: closeTab, activate } = useOwnerView.getState()
  const notice = useOwnerShared((s) => s.notices[a.id])
  const setNotice = (value: string) => useOwnerShared.getState().setNotice(a.id, value)
  const act = (fn: () => Promise<unknown>) => void fn().catch((e) => setNotice(String(e)))
  const openFile = (name: string) => openTab(a.id, { kind: 'affair', name })
  const openStep = (s: { key: string; title: string }) =>
    openTab(a.id, { kind: 'step', key: s.key, title: s.title })
  const ask = (prefix: string) => void discussAffair(a.id, prefix)
  function ranOf(key: string) {
    const s = flow.find((x) => x.key === key)
    if (!s) return null
    if (s.lane.startsWith('w:')) {
      const id = s.lane.slice(2)
      const st = sessionStatus(r, id, !!workerLoading && workerKey === id)
      return (
        <>
          <p>
            步骤 {workerLabel(id)}：<span className={'own-st ' + st.tone}>{st.text}</span>
          </p>
          {s.can.some((c) => c.startsWith('查公开网页')) && <WebEvidenceCard a={a} />}
        </>
      )
    }
    if (key === 'deliver') return <BlockCard a={a} />
    return null
  }
  function producedOf(key: string) {
    const files = a.directory?.error ? [] : (a.directory?.files ?? [])
    const fileLinks = (names: string[]) =>
      names.length ? (
        <div className="own-step-files">
          {names.map((n) => (
            <button key={n} className="own-link" onClick={() => openFile(n)}>
              📄 {n}
            </button>
          ))}
        </div>
      ) : null
    if (key === 'owner')
      return fileLinks(['事务配置.md', '调度.md'].filter((f) => files.includes(f)))
    const s = flow.find((x) => x.key === key)
    if (s?.lane.startsWith('w:') || s?.origin === 'approval')
      return r.docs.length ? (
        <small>资料/ 已存 {r.docs.length} 份原文快照，在左侧“已落地文档”里打开。</small>
      ) : null
    if (key !== 'deliver') return null
    return (
      <>
        <DeliveryCard
          a={a}
          openReport={() => openFile(a.directory!.reportFile!)}
          reveal={() =>
            void window.cclinkStudio.ownerDirectories
              .reveal(a.id)
              .catch((e) => setNotice(String(e)))
          }
        />
        {r.report && !a.directory?.error && (
          <section>
            <ConversationMarkdown source={r.report.conclusion} />
            <button onClick={() => act(() => exportReport(a))}>导出 Markdown</button>
          </section>
        )}
      </>
    )
  }
  return (
    <>
      <main
        className="own-center"
        data-owner-phase={a.directory?.error ? 'pending-save' : r.phase}
        data-owner-id={a.id}
      >
        <div className="own-tabs" role="tablist" aria-label="Bot 中间标签">
          <button
            role="tab"
            aria-selected={view.active === BOARD}
            className={view.active === BOARD ? 'active' : ''}
            onClick={() => activate(a.id, BOARD)}
          >
            方案
          </button>
          {view.tabs.map((t) => {
            const key = tabKey(t)
            return (
              <span key={key} className={'own-tab' + (view.active === key ? ' active' : '')}>
                <button
                  role="tab"
                  aria-selected={view.active === key}
                  title={
                    t.kind === 'affair'
                      ? t.name
                      : t.kind === 'step'
                        ? t.title
                        : t.label + '/' + t.rel
                  }
                  onClick={() => activate(a.id, key)}
                >
                  {t.kind === 'step' ? '▸ ' : ''}
                  {tabTitle(t)}
                </button>
                <button
                  className="own-tab-x"
                  aria-label={'关闭 ' + tabTitle(t)}
                  onClick={() => closeTab(a.id, key)}
                >
                  ×
                </button>
              </span>
            )
          })}
          <span className="own-flex" />
          {notice && <small role="status">{notice}</small>}
          <button onClick={() => useOwnerView.getState().setPanel('flow')}>步骤</button>
          <button onClick={() => useOwnerView.getState().setPanel('log')}>记录</button>
          <CopyOwnerDiagnostics a={a} active={active} workerLoading={!!workerLoading} />
        </div>
        <div className="own-center-body">
          {!activeDoc ? (
            <>
              <BlockCard a={a} />
              <SkippedCard a={a} />
              <ProposalDiff a={a} />
              <AgreementDoc a={a} steps={flow} openStep={openStep} />
              <DeliveryCard
                a={a}
                openReport={() => openFile(a.directory!.reportFile!)}
                reveal={() => act(() => window.cclinkStudio.ownerDirectories.reveal(a.id))}
              />
            </>
          ) : activeDoc.kind === 'step' ? (
            <StepDoc
              key={activeDoc.key}
              step={flow.find((s) => s.key === activeDoc.key)}
              index={flow.findIndex((s) => s.key === activeDoc.key)}
              lane={lanes.find((l) => l.key === flow.find((s) => s.key === activeDoc.key)?.lane)}
              actions={[]}
              ran={ranOf(activeDoc.key)}
              produced={producedOf(activeDoc.key)}
              ask={ask}
            />
          ) : (
            <OwnerDocument a={a} tab={activeDoc} key={tabKey(activeDoc)} />
          )}
        </div>
        <FlowPanel
          a={a}
          steps={flow}
          lanes={lanes}
          selected={activeDoc?.kind === 'step' ? activeDoc.key : undefined}
          open={openStep}
        />
      </main>
    </>
  )
}
