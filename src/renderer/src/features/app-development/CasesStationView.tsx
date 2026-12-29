import { useEffect, useState, type ReactElement } from 'react'
import {
  checklistQuestions,
  checklistReady,
  PRODUCT_CASE_UNASSIGNED,
  type ProductCaseItem,
  type ProductCasesActionInput,
  type ProductCasesResult,
  type ProductCasesSnapshot,
  type ProductNode,
} from '@shared/app-development'
import { productMenuEvents } from '../context-actions/app-development-context-surface'
import type { ProductActionFeedback } from './AppDevelopmentViews'

export interface CasesStationViewProps {
  feature: ProductNode
  screens: ProductNode[]
  focus?: ProductNode
  reloadToken: number
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onReadCases?: (featurePath: string) => Promise<ProductCasesSnapshot | null>
  onCasesAction?: (input: ProductCasesActionInput) => Promise<ProductCasesResult | null>
  onClearFeedback?: () => void
  onOpenScreen: (screen: ProductNode) => void
  onIterate: () => void
}

const groups = ['核心主流程', '关键异常与打断', '本人真机主观走查'] as const
function groupFor(item: ProductCaseItem) {
  if (item.verify === '人工') return groups[2]
  return item.type === '正常进入' || item.type === '另一种走法' ? groups[0] : groups[1]
}

export function CasesStationView({
  feature,
  screens,
  focus,
  reloadToken,
  actionBusy,
  actionFeedback,
  onReadCases,
  onCasesAction,
  onClearFeedback,
  onOpenScreen,
  onIterate,
}: CasesStationViewProps): ReactElement {
  const [data, setData] = useState<ProductCasesSnapshot | null>(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [target, setTarget] = useState('')
  const [draft, setDraft] = useState('')
  const featurePath = feature.path
  useEffect(() => {
    let current = true
    setError('')
    if (!onReadCases) return
    void onReadCases(featurePath)
      .then((result) => {
        if (!current) return
        if (result) setData(result)
        else setError('未能读取验收清单')
      })
      .catch((e) => {
        if (current) setError(e instanceof Error ? e.message : '读取验收清单失败')
      })
    return () => {
      current = false
    }
  }, [featurePath, onReadCases, reloadToken, retry])
  if (error || !onReadCases)
    return (
      <div className="appdev-banner is-error" role="alert">
        {error || '验收清单暂不可用'}{' '}
        <button className="appdev-link" onClick={() => setRetry((n) => n + 1)}>
          重试
        </button>
      </div>
    )
  if (!data || data.featurePath !== featurePath) return <p role="status">正在读取验收清单…</p>

  const screenId = focus?.id ?? undefined
  const blocks = data.blocks.filter((b) => !screenId || b.screenId === screenId)
  const items = data.cases.filter((item) => !screenId || item.screen === screenId)
  const questions = checklistQuestions(data.questions, screenId)
  const ready = checklistReady(items.length, questions)
  const stale = blocks.filter((b) => b.changed)
  const selected = blocks.find((b) => b.screenId === target) ?? blocks[0]
  const run = data.caseRun
  const busy = !!actionBusy || !onCasesAction
  const canAuthor = !busy && !run?.active && blocks.some((b) => b.designConfirmed)
  const dispatch = (sync: boolean) =>
    onCasesAction?.({
      action: 'author',
      featurePath,
      mode: sync ? 'sync' : screenId ? 'screen' : 'write',
      requestId: crypto.randomUUID(),
      ...(screenId ? { screenId, expectedDigest: selected?.digest } : {}),
    })
  const add = async () => {
    const name = draft.trim()
    if (busy || !name || !selected) return
    const result = await onCasesAction?.({
      action: 'quickAdd',
      featurePath,
      screenId: selected.screenId,
      expectedDigest: selected.digest,
      name,
    })
    if (result?.ok) setDraft('')
  }
  return (
    <section
      className="appdev-station-panel appdev-checklist"
      aria-label={'验收清单 · ' + (focus ?? feature).name}
    >
      <div
        className={
          'appdev-cases-hero ' + (questions.length ? 'is-warn' : ready ? 'is-done' : 'is-ready')
        }
      >
        <div className="appdev-cases-hero-copy">
          <span className="appdev-cases-kicker">
            {feature.name}
            {focus && ' / ' + focus.name} · {items.length} 项
          </span>
          <h2>
            {questions.length
              ? '⚠ 规则歧义 · 需你拍板'
              : ready
                ? '✓ 免审直通已就绪'
                : '清单为空，先添加验收项'}
          </h2>
          {questions.map((q, index) => {
            const answer = (choice: string) =>
              onCasesAction?.({
                action: 'answerQuestion',
                featurePath,
                questionId: q.id,
                expectedQuestion: q.revision,
                choice,
              })
            const page = data.blocks.find((b) => b.screenId === (q.targetScreen ?? q.screen))
            return (
              <div key={q.revision + ':' + index} className="appdev-cases-question-card">
                <strong>
                  {page && page.title + ' · '}
                  {q.text || '请补充这条规则的验收标准'}
                </strong>
                <div className="appdev-cases-hero-actions">
                  {q.options.length ? (
                    q.options.map((choice) => (
                      <button
                        key={choice}
                        className="appdev-button"
                        disabled={busy}
                        onClick={() => void answer(choice)}
                      >
                        {choice}
                      </button>
                    ))
                  ) : (
                    <input
                      className="appdev-iterate-note-input"
                      aria-label="补充规则结论"
                      placeholder="输入结论，回车拍板"
                      maxLength={4000}
                      disabled={busy}
                      onKeyDown={(e) => {
                        if (
                          e.key === 'Enter' &&
                          !e.nativeEvent.isComposing &&
                          e.currentTarget.value.trim()
                        )
                          void answer(e.currentTarget.value.trim())
                      }}
                    />
                  )}
                </div>
              </div>
            )
          })}
        </div>
        {ready && (
          <button type="button" className="appdev-button is-primary" onClick={onIterate}>
            直接去 ④ 实机与迭代 →
          </button>
        )}
      </div>
      {actionFeedback && (
        <div
          role="status"
          className={'appdev-banner' + (actionFeedback.tone === 'error' ? ' is-error' : '')}
        >
          {actionFeedback.text}{' '}
          <button className="appdev-link" onClick={onClearFeedback}>
            知道了
          </button>
        </div>
      )}
      {data.issues.length > 0 && (
        <div role="alert" className="appdev-banner is-error">
          {data.issues.join('；')}
        </div>
      )}
      {onCasesAction && (
        <div className="appdev-cases-hero-actions">
          {!screenId && blocks.length > 1 && (
            <select
              className="appdev-checklist-select"
              aria-label="新增到页面或场景"
              value={selected?.screenId}
              onChange={(e) => setTarget(e.target.value)}
              disabled={busy}
            >
              {blocks.map((b) => (
                <option key={b.screenId} value={b.screenId}>
                  {b.title}
                </option>
              ))}
            </select>
          )}
          <input
            className="appdev-iterate-note-input"
            aria-label="一句话新增验收项"
            placeholder="一句话补充验收项，回车保存"
            value={draft}
            maxLength={200}
            disabled={busy || !selected}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void add()
              }
            }}
          />
          <button
            className="appdev-button"
            disabled={!canAuthor}
            onClick={() => void dispatch(false)}
          >
            派 AI 提炼/更新验收清单
          </button>
          {stale.length > 0 && (
            <button
              className="appdev-button"
              disabled={!canAuthor || !stale.some((b) => b.designConfirmed)}
              onClick={() => void dispatch(true)}
            >
              同步设计变更
            </button>
          )}
        </div>
      )}
      {run && (
        <div className="appdev-dispatch-meta" role="status">
          清单任务 · {run.status}
          {run.active && onCasesAction && (
            <button
              className="appdev-link"
              disabled={busy}
              onClick={() =>
                void onCasesAction({ action: 'cancelAuthor', featurePath, jobId: run.jobId })
              }
            >
              取消停跑
            </button>
          )}
        </div>
      )}
      {stale.length > 0 && (
        <div className="appdev-station-banner">
          设计已变更 · {stale.map((b) => b.title).join('、')}。重新定稿后可只同步这些页面。
        </div>
      )}
      {!blocks.some((b) => b.designConfirmed) && (
        <div className="appdev-station-banner">在 ① 定稿后可派 AI 提炼清单。</div>
      )}
      {groups.map((group) => {
        const members = items.filter((item) => groupFor(item) === group)
        if (!members.length) return null
        return (
          <section key={group} className="appdev-dev-box">
            <header className="appdev-dev-box-head">
              <h2>
                {group} · {members.length}
              </h2>
            </header>
            {members.map((item) => {
              const block = blocks.find((b) => b.screenId === item.screen)!
              const page = screens.find((s) => s.id === item.screen)
              const edit = {
                featurePath,
                screenId: item.screen,
                caseId: item.id,
                expectedDigest: block.digest,
              }
              const manual = item.verify === '人工'
              const detail = [
                ...new Set(
                  [item.given, item.when, item.then].filter(
                    (v) => v && v !== item.name && v !== block.title,
                  ),
                ),
              ].join(' → ')
              return (
                <article
                  key={item.id}
                  className="appdev-checklist-row"
                  tabIndex={0}
                  {...productMenuEvents(feature, {
                    item: { type: 'case', caseId: item.id },
                    title: item.name,
                  })}
                >
                  <div className="appdev-checklist-copy">
                    <strong>{item.name}</strong>
                    {detail && <p>{detail}</p>}
                    {!screenId &&
                      (page ? (
                        <button
                          type="button"
                          className="appdev-link"
                          title="打开对应样稿或场景"
                          onClick={() => onOpenScreen(page)}
                        >
                          {page.name} ↗
                        </button>
                      ) : (
                        <span>
                          {item.screen === PRODUCT_CASE_UNASSIGNED ? '跨画面' : block.title}
                        </span>
                      ))}
                    {block.changed && <span className="appdev-count-warn"> 待同步</span>}
                  </div>
                  <button
                    className={'appdev-button appdev-btn-xs ' + (manual ? '' : 'is-primary')}
                    disabled={busy}
                    title={manual ? '切换为机器自动测' : '切换为本人真机走查'}
                    onClick={() => void onCasesAction?.({ ...edit, action: 'toggleVerify' })}
                  >
                    {manual ? '本人真机走查' : '机器自动测'}
                  </button>
                  {onCasesAction && (
                    <button
                      className="appdev-link"
                      aria-label={'删除 ' + item.name}
                      disabled={busy}
                      onClick={() => void onCasesAction({ ...edit, action: 'deleteCase' })}
                    >
                      删除
                    </button>
                  )}
                </article>
              )
            })}
          </section>
        )
      })}
    </section>
  )
}
