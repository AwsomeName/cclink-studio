import { OWNER_CONVERSE_MAX_LENGTH } from '@shared/ipc/owner-runtime'
import { useState, useSyncExternalStore, useRef, useEffect } from 'react'
import {
  ComposerFrame,
  type AgentPanelComposerModel,
} from '../../components/agent-panel/agent-panel-view'
import { ConversationMessageRenderer } from '../../components/common/ConversationMessageRenderer'
import { useConversationScroll } from '../agent-conversations/use-conversation-scroll'
import { affairChatEntries, affairRunBar, affairWaiting } from './affair-chat'
import { OwnerAvatar } from './owner-people'
import { ConversationMarkdown } from '../../components/common/ConversationMarkdown'
import { useAgentStore } from '../../stores/agent-store'
import {
  acceptDirectory,
  retryDirectory,
  hasDirectoryConflict,
  useSavedDirectory,
} from './owner-store'
import {
  converse,
  confirmResearch,
  research,
  interrupted,
  unfinishedWorker,
  subscribeWork,
  questionQueued,
  activeQuestion,
  grantSkip,
  declineSkip,
  proposeSources,
  withdrawProposal,
  confirmAmendment,
  deliverPartial,
  continueSameSources,
  holding,
  withdrawStep,
  dispatchNow,
} from './research-work'
import { addedSources } from '@shared/owner/amendment'
import {
  citationPlace,
  freshResearch,
  pendingSkips,
  sourceLabel,
  webLimit,
  workerLabel,
} from './research-model'
import { OWNER_WEB_EXTRA } from '@shared/ipc/owner-web'
import { OwnerDocument } from './owner-document'
import { CopyOwnerDiagnostics } from './owner-diagnostics-button'
import { BlockCard, ProposalDiff, DeliveryCard, SkippedCard, WebEvidenceCard } from './owner-board'
import { agreementVersion, flowLanes, flowSteps, focusStep, lifecycleStage } from './affair-flow'
import { AgreementDoc } from './owner-agreement'
import { FlowPanel, HoldBanner, OwnerStatusBar, TierTag } from './owner-flow'
import { StepDoc, type StepAction } from './owner-step'
import { DEFAULT_AGENT_RUNTIME_BINDING } from '@shared/agent-runtime'
import { affairSteps, authorization, runtimeName } from './affair-plan'
import { currentWorker, sessionStatus } from './owner-status'
import {
  BOARD,
  OWNER_FOCUS_COMPOSER,
  ownerView,
  tabKey,
  tabTitle,
  useOwnerShared,
  useOwnerView,
} from './owner-view-store'
import { showAffairProcess } from './affair-process-record'
import { useOwnerProfiles } from './owner-profiles-store'
import { openReport } from './owner-quick-actions'
import { session } from './owner-agent'
import { next, type Affair } from './affair'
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
      <small>保存到「我的空间 / Owner 事务」</small>
      {error && <p role="alert">{error}</p>}
      <button className="own-primary" disabled={!text.trim() || saving} onClick={start}>
        发给 Bot
      </button>
    </aside>
  )
}
/** Whether this machine can search the public web now; rechecked on demand. */
function useWebReady(enabled: boolean) {
  const [state, setState] = useState<{ ready: boolean; reason?: string } | null>(null)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void window.cclinkStudio.ownerWeb
      .status()
      .then((s) => live && setState(s))
      .catch(() => live && setState({ ready: false, reason: '联网搜索服务未就绪' }))
    return () => {
      live = false
    }
  }, [enabled, tick])
  return [state, () => setTick((t) => t + 1)] as const
}
/** Owner's short reasons may lack an ending; the next sentence must not run into them. */
const sentence = (s: string) => (/[。！？.!?]$/.test(s.trim()) ? s.trim() : s.trim() + '。')
function useSourceGrantCount(id: string, enabled: boolean) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let live = true
    const refresh = () =>
      window.cclinkStudio.ownerSources
        .list(id)
        .then((g) => live && setCount(g.filter((x) => !x.error).length))
        .catch(() => {})
    void refresh()
    const timer = setInterval(refresh, 4000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [id, enabled])
  return count
}
const DIRECTIVE_STATE = {
  pending: ['wait', '已转给执行流程 · 等 Bot 下一次判断时处理'],
  adjusted: ['ok', '已按这条调整流程'],
  agreement: ['agree', '超出已确认约定 · 转为约定修改'],
  declined: ['no', '未采纳'],
} as const
/** Where an instruction given in the chat went: still queued, or how Owner handled it. */
function DirectiveState({ r, from }: { r: NonNullable<Affair['research']>; from: string }) {
  const d = r.directives?.find((x) => x.from === from)
  if (!d) return null
  const [tone, label] = DIRECTIVE_STATE[d.outcome ?? 'pending']
  return (
    <small className={'own-directive ' + tone} data-owner-directive={d.outcome ?? 'pending'}>
      → {label}
      {d.note && d.outcome !== 'adjusted' ? '：' + d.note : ''}
    </small>
  )
}
/** Agreement and bounded text discussion in the same affair Tab. */
export function ResearchView({ a, part }: { a: Affair; part: 'center' | 'officer' }) {
  const center = part === 'center'
  const owner = useOwnerProfiles((s) => s.items.find((p) => p.id === a.ownerId))
  const ownerName = owner?.name ?? 'Bot'
  const draft = useOwnerShared((s) => s.drafts[a.id])
  const notice = useOwnerShared((s) => s.notices[a.id] ?? '')
  const text = draft?.text ?? ''
  const set = (value: string) => useOwnerShared.getState().setDraft(a.id, value)
  const setNotice = (value: string) => useOwnerShared.getState().setNotice(a.id, value)
  const r = a.research!,
    active = useSyncExternalStore(subscribeWork, () => !interrupted(a.id)),
    questionId = useSyncExternalStore(subscribeWork, () => activeQuestion(a.id)),
    queued = useSyncExternalStore(subscribeWork, () => questionQueued(a.id)),
    input = useRef<HTMLTextAreaElement>(null),
    chatMain = useRef<HTMLDivElement>(null)
  const view = useOwnerView((s) => ownerView(s, a.id))
  const activeDoc = view.tabs.find((t) => tabKey(t) === view.active)
  const { open: openTab, close: closeTab, activate } = useOwnerView.getState()
  // While the Bot answers, its unanswered question is not an interruption.
  const working = active || !!questionId
  const [label, detail] = next(a, working)
  const workerKey = currentWorker(a)
  const workerRun = useAgentStore((s) => s.conversations[session(a, workerKey)]?.activeRunId)
  const workerLoading = useAgentStore((s) => s.conversations[session(a, workerKey)]?.loading)
  const sourceGrants = useSourceGrantCount(a.id, center && !!a.directory && !a.directory.error)
  const perms = useAgentStore((s) => s.pendingConfirmations)
  // A conversation without an explicit binding runs on Studio's default runtime.
  const ownerRuntime = useAgentStore((s) => {
    const c = s.conversations[session(a, 'main')]
    if (!c) return undefined
    const binding = c.runtimeBinding ?? DEFAULT_AGENT_RUNTIME_BINDING
    return binding.kind === 'acp' ? binding.implementationId : binding.kind
  })
  const mine = perms.filter((p) => !!p.conversationId?.startsWith('owner-' + a.id + '-'))
  const {
    canConfirm,
    waitingForReentry,
    resumable,
    needsRecovery,
    deciding,
    confirmingRevision,
    count: waiting,
  } = affairWaiting(a, { active, questionId, permissions: mine.length })
  const [webState, recheckWeb] = useWebReady(deciding && !!r.block?.proposal?.web)
  const act = (fn: () => Promise<unknown>) => void fn().catch((e) => setNotice(String(e)))
  const needsUpgrade =
    !!a.directory &&
    !a.directory.error &&
    (!a.directory.files.includes('调度.md') || !a.directory.files.includes('事务配置.md'))
  const steps = affairSteps(a, {
    ownerRuntime: runtimeName(ownerRuntime),
    active,
    workerRun: active && r.phase === 'reading' ? (workerRun ?? undefined) : undefined,
  })
  const tiers = authorization(a).caps
  const entries = affairChatEntries(a, { id: questionId, queued })
  const scroll = useConversationScroll(
    'affair-' + a.id,
    entries
      .map((e) => (e.kind === 'message' ? e.message.id + ':' + e.message.rawText.length : e.id))
      .concat(mine.map((p) => p.id))
      .join('|'),
  )
  useEffect(() => {
    if (center) return
    const onFocus = (e: Event) => {
      if ((e as CustomEvent).detail === a.id) input.current?.focus()
    }
    window.addEventListener(OWNER_FOCUS_COMPOSER, onFocus)
    return () => window.removeEventListener(OWNER_FOCUS_COMPOSER, onFocus)
  }, [center, a.id])
  function focusOwnerComposer(affairId: string) {
    window.dispatchEvent(new CustomEvent(OWNER_FOCUS_COMPOSER, { detail: affairId }))
  }
  const chatBusy = !!questionId
  function openFile(name: string, line?: number) {
    openTab(a.id, { kind: 'affair', name, line })
  }
  function send() {
    const t = text.trim()
    if (chatBusy || !t || t.length > OWNER_CONVERSE_MAX_LENGTH || a.directory?.error) return
    set('')
    act(() => converse(a.id, t))
  }
  const flow = flowSteps(a, steps)
  const lanes = flowLanes(a, flow)
  const stage = lifecycleStage(a)
  const version = agreementVersion(a)
  const focus = focusStep(
    flow,
    pendingSkips(r).map((k) => 'k' + k.id),
  )
  const reportFile = !a.directory?.error ? a.directory?.reportFile : undefined
  // An Owner-added step in its withdraw window, if this run holds one.
  const decisionOf = (key: string) =>
    /^d\d+$/.test(key) ? r.decisions?.[Number(key.slice(1))] : undefined
  const holdingNow = useSyncExternalStore(subscribeWork, () =>
    flow.some((s) => s.holdUntil && holding(decisionOf(s.key)?.id)),
  )
  const held = holdingNow ? flow.find((s) => s.holdUntil) : undefined
  const heldId = held && decisionOf(held.key)?.id
  function ask(prefix: string) {
    set(prefix)
    focusOwnerComposer(a.id)
  }
  function openStep(s: { key: string; title: string }) {
    openTab(a.id, { kind: 'step', key: s.key, title: s.title })
  }
  // What needs the user decides which tab opens: the agreement while it waits for confirmation,
  // then the step that waits or runs, then the deliverable. Only a change of target moves focus.
  const attention =
    !r.plan || !a.confirmed || r.proposal
      ? BOARD
      : focus
        ? 'step:' + focus.key
        : r.phase === 'done' && reportFile
          ? 'affair:' + reportFile
          : ''
  useEffect(() => {
    if (!center || !attention) return
    if (attention === BOARD) activate(a.id, BOARD)
    else if (attention.startsWith('step:') && focus) openStep(focus)
    else if (reportFile) openFile(reportFile)
    // Focus moves only when the target changes, never on unrelated re-renders.
  }, [center, attention, a.id])
  const resumeKey = focus?.key ?? 'owner'
  function actionsFor(key: string): StepAction[] {
    const s = flow.find((x) => x.key === key)
    if (!s) return []
    const out: StepAction[] = []
    if (s.holdUntil && s.key === held?.key && heldId) {
      out.push({
        label: '撤回这一步',
        tier: 'now',
        primary: true,
        hint: '不派出；Bot 改用已有证据或别的做法',
        run: () => withdrawStep(heldId),
      })
      out.push({
        label: '现在派出',
        tier: 'now',
        hint: '不等倒计时',
        run: () => dispatchNow(heldId),
      })
    }
    if (key === 'owner' && !a.confirmed)
      out.push({
        label: '确认约定，开始',
        tier: 'confirm',
        primary: true,
        disabled: !canConfirm,
        hint: canConfirm ? '确认即授权，约定内的步骤不再逐项问你' : 'Bot 还在整理约定',
        run: () => act(() => confirmResearch(a)),
      })
    if (key === resumeKey && resumable) {
      out.push({
        label: unfinishedWorker(r) ? '核对原委托并继续' : '从这里继续',
        tier: 'now',
        primary: true,
        run: () =>
          act(() =>
            a.confirmed ? research(a.id) : converse(a.id, '请根据刚才的要求重新提出调研约定。'),
          ),
      })
      if (r.phase === 'error' && unfinishedWorker(r))
        out.push({
          label: '结束等待，重新取证',
          tier: 'now',
          run: () => act(() => research(a.id, true)),
        })
    }
    const skip = (r.skips ?? []).find((k) => 'k' + k.id === key)
    if (skip?.status === 'skipped') {
      out.push({
        label: '允许读取此文件并补查',
        tier: 'confirm',
        primary: !!skip.required,
        disabled: active,
        hint: '扩大授权：仅此文件、本事务、只读',
        run: () => act(() => grantSkip(a.id, skip.id)),
      })
      if (!skip.required)
        out.push({
          label: '不需要',
          tier: 'confirm',
          disabled: active,
          hint: '列为未完成项，交付时写明',
          run: () => act(() => declineSkip(a.id, skip.id)),
        })
    }
    if (key === 'deliver' && deciding && r.block) {
      if (r.block.kind === 'request')
        out.push({
          label: '不改约定，按原约定继续',
          tier: 'now',
          run: () => act(() => continueSameSources(a.id)),
        })
      if (r.block.kind === 'rounds')
        out.push({
          label: '按原来源再查一轮',
          tier: 'now',
          primary: true,
          run: () => act(() => continueSameSources(a.id)),
        })
      if (r.block.proposal)
        out.push({
          label: '扩大来源（看修改稿）',
          tier: 'confirm',
          primary: r.block.kind === 'sources',
          disabled: !!r.block.proposal.web && !webState?.ready,
          hint:
            r.block.proposal.web && webState && !webState.ready
              ? '本机还不能联网：' + (webState.reason ?? '联网搜索未启用')
              : 'Bot 写好修改稿，你确认后才生效',
          run: () => act(() => proposeSources(a.id)),
        })
      if (r.block.kind !== 'request')
        out.push({
          label: '按现有证据交付',
          tier: 'confirm',
          hint: '简报写明没完成的结果，记为“已交付 · 有缺口”',
          run: () => act(() => deliverPartial(a.id)),
        })
      out.push({
        label: '改目标…',
        tier: 'confirm',
        hint: 'Bot 写修改稿，你确认后才继续',
        run: () => ask('改约定 · 目标：'),
      })
    }
    if (key === 'deliver' && r.report?.gaps && r.block?.proposal && !r.proposal && !deciding)
      out.push({
        label: '扩大来源，补齐 ' + r.report.gaps.length + ' 项',
        tier: 'confirm',
        primary: true,
        disabled: active,
        run: () => act(() => proposeSources(a.id)),
      })
    return out
  }
  function ranOf(key: string) {
    const s = flow.find((x) => x.key === key)
    if (!s) return null
    if (s.lane.startsWith('w:')) {
      const id = s.lane.slice(2)
      const st = sessionStatus(r, id, !!workerLoading && workerKey === id)
      return (
        <>
          <p>
            执行会话 {workerLabel(id)}：<span className={'own-st ' + st.tone}>{st.text}</span>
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
        {r.report?.gaps && !a.directory?.error && (
          <div className="own-card amber" data-owner-gaps>
            <h3>
              已交付 · 有缺口
              <small>简报开头写明了这些未完成项，不当作已完成交付</small>
            </h3>
            <ul>
              {r.report.gaps.map((g, i) => (
                <li key={i}>
                  <span className={'own-tool' + (g.required ? ' required' : '')}>
                    {g.required ? '必需' : '可选'}
                  </span>
                  {g.text}
                  <small>{g.why}</small>
                </li>
              ))}
            </ul>
          </div>
        )}
        {r.report && !a.directory?.error && (
          <section>
            <ConversationMarkdown source={r.report.conclusion} />
            <button onClick={exportReport}>导出 Markdown</button>
          </section>
        )}
      </>
    )
  }
  async function exportReport() {
    try {
      const target = await window.cclinkStudio.dialog.showSaveDialog({
        title: '导出调研简报',
        defaultPath: '开源项目调研.md',
        filters: [{ name: 'Markdown', extensions: ['md'] }],
      })
      if (!target.filePath || target.canceled) return
      await window.cclinkStudio.fs.saveMarkdownDocumentAs({
        targetPath: target.filePath,
        content: [
          '# ' + a.title,
          r.report!.conclusion,
          ...r.report!.items.map(
            (v) =>
              '## ' +
              sourceLabel(r.plan, v.repo, r.files) +
              '\n\n' +
              v.finding +
              '\n\n> ' +
              v.quote +
              '\n\n' +
              citationPlace(r, v),
          ),
        ].join('\n\n'),
      })
      setNotice('已导出简报')
    } catch (e) {
      setNotice(String(e))
    }
  }
  if (center)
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
              § 约定{version.draft ? ' · 待确认' : ''}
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
            <CopyOwnerDiagnostics a={a} active={working} workerLoading={!!workerLoading} />
          </div>
          {(a.directory?.error || ['需要处理', '待恢复'].includes(label)) && (
            <div className="own-banner red own-center-alert" role="alert">
              <b>
                {a.directory?.error
                  ? r.report
                    ? '引文已核对，报告待保存'
                    : '事务文件待保存'
                  : waitingForReentry
                    ? '上次操作中断，未自动重派'
                    : a.issue || detail}
              </b>
              <button className="own-link" onClick={() => focusOwnerComposer(a.id)}>
                在交办页处理 ↓
              </button>
            </div>
          )}
          {held && heldId && (
            <HoldBanner
              step={held}
              withdraw={() => withdrawStep(heldId)}
              dispatch={() => dispatchNow(heldId)}
              open={() => openStep(held)}
            />
          )}
          <div className="own-center-body">
            {!activeDoc ? (
              <AgreementDoc
                a={a}
                steps={steps}
                version={version}
                sourceGrants={sourceGrants}
                canConfirm={canConfirm}
                busy={active}
                running={workerLoading ? workerKey : undefined}
                confirm={() => act(() => confirmResearch(a))}
                confirmRevision={() => act(() => confirmAmendment(a.id))}
                withdraw={() => act(() => withdrawProposal(a.id))}
                ask={ask}
              />
            ) : activeDoc.kind === 'step' ? (
              <StepDoc
                key={activeDoc.key}
                step={flow.find((s) => s.key === activeDoc.key)}
                index={flow.findIndex((s) => s.key === activeDoc.key)}
                lane={lanes.find((l) => l.key === flow.find((s) => s.key === activeDoc.key)?.lane)}
                actions={actionsFor(activeDoc.key)}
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
            stage={stage}
            selected={activeDoc?.kind === 'step' ? activeDoc.key : undefined}
            open={openStep}
          />
        </main>
        <OwnerStatusBar
          a={a}
          active={working}
          workerLoading={!!workerLoading}
          version={version}
          steps={flow}
          waiting={waiting}
          openAgreement={() => activate(a.id, BOARD)}
          openWaiting={() => {
            if (!a.confirmed || r.proposal) activate(a.id, BOARD)
            else if (focus) openStep(focus)
            focusOwnerComposer(a.id)
          }}
        />
      </>
    )
  const avatar = owner ? <OwnerAvatar p={owner} size={14} /> : undefined
  const runBar = affairRunBar(a, { active, workerLoading: !!workerLoading, webLimit: webLimit(r) })
  const composer: AgentPanelComposerModel = {
    value: text,
    placeholder:
      deciding || (r.report?.gaps && !r.proposal)
        ? '问 Bot 任何问题，或说要怎么改目标…'
        : a.confirmed
          ? '问 Bot 任何问题，例如进展或补查原因…'
          : '问 Bot 任何问题，或调整对象、维度和交付形式…',
    inputLabel: '和 Bot 沟通',
    submitLabel: '发送给 Bot',
    canSubmit: !chatBusy && !a.directory?.error && !!text.trim(),
    submitting: chatBusy,
    maxLength: OWNER_CONVERSE_MAX_LENGTH,
    textareaRef: input,
    onChange: set,
    onSubmit: send,
    stopCapability: { state: 'hidden' },
    actionBar: {
      kind: 'simple',
      hint: chatBusy ? '等 ' + ownerName + ' 答复后再发' : 'Enter 发送 · Shift+Enter 换行',
    },
  }
  return (
    <aside data-owner-officer className="agent-panel agent-panel-side agent-chat-compact">
      <div className="agent-conversation-main" ref={chatMain}>
        <div
          ref={scroll.listRef}
          className="agent-messages conversation-copy-surface"
          data-owner-thread
          data-agent-landmark="timeline"
          onScroll={scroll.onScroll}
          onWheel={scroll.onWheel}
          onPointerDown={scroll.onPointerDown}
          onTouchStart={scroll.onTouchStart}
        >
          {entries.length === 0 && (
            <p className="own-chat-empty">在下面告诉 {ownerName} 这件事要做什么。</p>
          )}
          {entries.map((e) =>
            e.kind === 'message' ? (
              <div key={e.message.id} className={e.answers ? 'own-answer' : 'own-chat-row'}>
                <ConversationMessageRenderer
                  message={e.message}
                  showAuthor
                  author={{ name: ownerName, avatar }}
                  detached
                  conversationId={'affair-chat-' + a.id}
                  workspaceKey={null}
                />
                {e.answers && <DirectiveState r={r} from={e.answers} />}
                {e.report && reportFile && (
                  <div className="own-chat-attach">
                    <button className="own-chat-chip primary" onClick={() => openReport(a)}>
                      📄 打开 {reportFile}
                    </button>
                  </div>
                )}
              </div>
            ) : e.kind === 'pending' ? (
              <div key={e.id} className="agent-chat-author own-chat-pending" role="status">
                {avatar}
                {e.queued
                  ? '对话会话暂不可用，排在 ' + ownerName + ' 当前判断之后答复…'
                  : ownerName + ' 正在答复'}
                <span className="own-typing" aria-hidden>
                  <i />
                  <i />
                  <i />
                </span>
              </div>
            ) : (
              <div key={e.id} className="own-chat-failed">
                <small>{e.error}</small>
                <button
                  className="own-chat-chip"
                  disabled={!!questionId}
                  onClick={() => void converse(a.id, e.question, e.questionId)}
                >
                  重新询问
                </button>
              </div>
            ),
          )}
        </div>
        {runBar && (
          <div className="own-runbar" role="status" data-owner-runbar>
            <div className="own-runbar-l1">
              <span className="own-runbar-dot" />
              <span>
                {runBar.owner}
                {workerLoading ? ' · ' + runBar.worker : ''}
              </span>
              {workerLoading && (
                <button
                  className="own-runbar-link"
                  onClick={() => showAffairProcess(a.id, workerKey)}
                >
                  查看过程 →
                </button>
              )}
            </div>
            {(runBar.latest || runBar.web) && (
              <div className="own-runbar-l2">
                {[runBar.latest && '最近：' + runBar.latest, runBar.web]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            )}
          </div>
        )}
        <div className="owner-dialog own-affair-cards">
          {a.directory?.error && <strong role="status">待保存 · 在下方重试保存文件</strong>}
          {mine.map((p) => (
            <div key={p.id} className="own-perm" data-owner-permission={p.toolName}>
              <b>
                {p.toolName === 'owner_read_local_file'
                  ? 'Bot 想读取一个不在参考目录中的文件'
                  : p.toolName === 'owner_web_more'
                    ? '联网次数已用完（' + (r.web?.used ?? 0) + ' / ' + webLimit(r) + '）'
                    : p.toolName + ' · ' + p.riskLevel}
              </b>
              <TierTag t="confirm" />
              {p.toolName === 'owner_read_local_file' && (
                <small>只读、仅此文件、仅本事务；60 秒无回应将跳过，其余步骤继续。</small>
              )}
              {p.toolName === 'owner_web_more' ? (
                <small>
                  追加 {OWNER_WEB_EXTRA} 次，仅本事务。60 秒无回应就停止联网，用已有资料继续。
                </small>
              ) : (
                p.summary.map((s, i) => (
                  <p key={i}>
                    {s.label}：{s.value}
                  </p>
                ))
              )}
              {[false, true].map((v) => (
                <button
                  key={String(v)}
                  onClick={async () => {
                    try {
                      await window.cclinkStudio.agent.resolveToolConfirmation(p.id, v, false)
                      useAgentStore.getState().removePendingConfirmation(p.id)
                    } catch (e) {
                      setNotice(String(e))
                    }
                  }}
                >
                  {p.toolName === 'owner_read_local_file'
                    ? v
                      ? '允许读取'
                      : '跳过'
                    : p.toolName === 'owner_web_more'
                      ? v
                        ? '追加 ' + OWNER_WEB_EXTRA + ' 次'
                        : '不追加'
                      : v
                        ? '仅允许这次'
                        : '拒绝'}
                </button>
              ))}
            </div>
          ))}
          {confirmingRevision && (
            <div className="own-perm own-act" data-owner-confirm-revision>
              <b>{r.proposal!.kind === 'goal' ? '确认修订后的约定' : '确认约定修订'}</b>
              <TierTag t="confirm" />
              <ProposalDiff a={a} />
              <small>
                {sentence(r.proposal!.why)}
                {r.plan && addedSources(r.plan, r.proposal!.plan).includes('web')
                  ? ' 搜索和读取各算 1 次；搜索词和网址会发给 DeepSeek，由它读取网页；事务目标原文和本地资料不会随搜索发出。'
                  : ''}{' '}
                确认即授权；已核实的原文和核对结论不重做。
              </small>
              <div className="own-card-actions">
                <button className="own-primary" onClick={() => act(() => confirmAmendment(a.id))}>
                  确认修订并继续
                </button>
                <button onClick={() => act(() => withdrawProposal(a.id))}>返回</button>
              </div>
            </div>
          )}
          {deciding && r.block && (
            <div className="own-perm own-act" data-owner-decide={r.block.kind}>
              <b>
                {r.block.kind === 'rounds'
                  ? '本次派工轮次已用完，等你决定'
                  : r.block.kind === 'request'
                    ? '你的要求超出已确认约定'
                    : '约定的来源不够完成 ' +
                      r.block.gaps.filter((g) => g.required).length +
                      ' 项必需结果'}
              </b>
              <small>
                {r.block.kind === 'rounds'
                  ? 'Bot 还想继续查。可以按原来源再查一轮，或从下面选一条路。'
                  : r.block.kind === 'request'
                    ? r.block.reason
                    : '照原来源再跑一遍，结论不会变。从下面选一条路。'}
              </small>
              {r.block.kind === 'request' && (
                <div className="own-option rec">
                  <b>不改约定，按原约定继续</b>
                  <small>放下这条要求，Bot 按当前约定接着做。要改约定就在下面说明怎么改。</small>
                  <button
                    className="own-primary"
                    onClick={() => act(() => continueSameSources(a.id))}
                    data-owner-continue-agreement
                  >
                    按原约定继续
                  </button>
                  <TierTag t="now" />
                </div>
              )}
              {r.block.kind === 'rounds' && (
                <div className="own-option rec">
                  <b>按原来源再查一轮</b>
                  <small>再派一轮执行会话，可能取得新证据。</small>
                  <button
                    className="own-primary"
                    onClick={() => act(() => continueSameSources(a.id))}
                  >
                    再查一轮
                  </button>
                  <TierTag t="now" />
                </div>
              )}
              {r.block.proposal && (
                <div className={'own-option' + (r.block.kind === 'sources' ? ' rec' : '')}>
                  <b>扩大来源</b>
                  {r.block.kind === 'sources' && <span className="own-tool">Bot 建议</span>}
                  <small>
                    {[
                      ...r.block.proposal.repos,
                      ...(r.block.proposal.folders.length
                        ? [r.block.proposal.folders.length + ' 个本地目录']
                        : []),
                      ...(r.block.proposal.web ? ['公开网页'] : []),
                    ].join('、')}
                    ：{sentence(r.block.proposal.why)}只补缺口，已核实的不重做。
                  </small>
                  {r.block.proposal.web && webState && !webState.ready ? (
                    <>
                      <small role="status">
                        本机还不能联网：{webState.reason ?? '联网搜索未启用'}。在 Studio
                        设置里启用后回到这里。
                      </small>
                      <button onClick={recheckWeb}>重新检查</button>
                    </>
                  ) : (
                    <button
                      className={r.block.kind === 'sources' ? 'own-primary' : ''}
                      disabled={!!r.block.proposal.web && !webState}
                      onClick={() => act(() => proposeSources(a.id))}
                    >
                      查看约定修订
                    </button>
                  )}
                  <TierTag t="confirm" />
                </div>
              )}
              {r.block.kind !== 'request' && (
                <div className="own-option">
                  <b>先交付已核实部分</b>
                  <small>
                    简报写明哪些结果没完成；事务记为“已交付 · 有缺口”，之后仍可扩大来源补齐。
                  </small>
                  <button onClick={() => act(() => deliverPartial(a.id))}>按现有证据交付</button>
                  <TierTag t="confirm" />
                </div>
              )}
              <div className="own-option">
                <b>改目标</b>
                <TierTag t="confirm" />
                <small>
                  在下面告诉 Bot 怎么改，例如“SII 部分先只写成假设”。Bot
                  会提出修订后的约定，你确认后才继续。
                </small>
              </div>
            </div>
          )}
          {(needsRecovery || needsUpgrade) && (
            <div className="own-perm own-act" data-owner-recover>
              <b>
                {a.directory?.error
                  ? r.report
                    ? '引文已核对，报告待保存'
                    : '事务文件待保存'
                  : needsRecovery
                    ? waitingForReentry
                      ? '上次操作中断，未自动重派'
                      : '运行出错，等你决定怎么继续'
                    : '这件事务缺少配置与调度文档'}
              </b>
              <TierTag t="now" />
              {a.directory?.error && <small>{a.directory.error}</small>}
              <div className="own-card-actions">
                {a.directory?.error && (
                  <button
                    className="own-primary"
                    onClick={() => void retryDirectory(a.id).catch((e) => setNotice(String(e)))}
                  >
                    重试保存文件
                  </button>
                )}
                {a.directory?.error && hasDirectoryConflict(a.id) && (
                  <button
                    onClick={() => void useSavedDirectory(a.id).catch((e) => setNotice(String(e)))}
                  >
                    放弃本次未保存修改，载入目录版本
                  </button>
                )}
                {resumable && (
                  <button
                    className="own-primary"
                    onClick={() =>
                      void (a.confirmed
                        ? research(a.id)
                        : converse(a.id, '请根据刚才的要求重新提出调研约定。'))
                    }
                  >
                    {unfinishedWorker(r) ? '核对原委托并继续' : '从这里继续'}
                  </button>
                )}
                {resumable && r.phase === 'error' && unfinishedWorker(r) && (
                  <button onClick={() => void research(a.id, true)}>
                    结束等待，授权 Bot 重新取证
                  </button>
                )}
                {needsUpgrade && (
                  <button
                    onClick={() =>
                      void window.cclinkStudio.ownerDirectories
                        .upgrade(a.id, a.directory!.revision)
                        .then(acceptDirectory)
                        .catch((e) => setNotice(String(e)))
                    }
                  >
                    补齐配置与调度文档
                  </button>
                )}
                {needsRecovery && (
                  <CopyOwnerDiagnostics a={a} active={working} workerLoading={!!workerLoading} />
                )}
              </div>
            </div>
          )}
          <SkippedCard
            a={a}
            busy={active}
            grant={(skipId) => void grantSkip(a.id, skipId).catch((e) => setNotice(String(e)))}
            decline={(skipId) => void declineSkip(a.id, skipId).catch((e) => setNotice(String(e)))}
          />
          {canConfirm && (
            <div className="own-perm own-act" data-owner-confirm>
              <b>确认约定</b>
              <TierTag t="confirm" />
              <small>
                直接做 {tiers.filter((c) => c.tier === 'direct').length} 项 · 先问我{' '}
                {tiers.filter((c) => c.tier === 'ask').length} 项 · 不做{' '}
                {tiers.filter((c) => c.tier === 'never').length}{' '}
                项。确认即授权，约定内的步骤不再逐项问你。
              </small>
              <button
                className="own-primary"
                onClick={() => void confirmResearch(a).catch((e) => setNotice(String(e)))}
              >
                确认约定，开始
              </button>
            </div>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
        <ComposerFrame compact model={composer} mainRef={chatMain} />
      </div>
    </aside>
  )
}
