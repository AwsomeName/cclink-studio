import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import type {
  ProductDevelopActionInput,
  ProductDevelopJob,
  ProductDevelopResult,
  ProductNode,
} from '@shared/app-development'
import type { ProductActionFeedback } from './AppDevelopmentViews'

export interface DevelopStationViewProps {
  feature: ProductNode
  screens: ProductNode[]
  actionBusy?: boolean
  actionFeedback?: ProductActionFeedback | null
  onDevelopAction?: (input: ProductDevelopActionInput) => Promise<ProductDevelopResult | null>
  onClearFeedback?: () => void
  onOpenScreen: (screen: ProductNode) => void
}

function makeRequestId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function jobTone(status: string): 'done' | 'warn' | 'active' | 'muted' {
  if (status === '已完成' || status === '已完成（原有实现）') return 'done'
  if (status === '执行失败' || status === '需你定') return 'warn'
  if (status === '排队中' || status === '开发中' || status === '待审查') return 'active'
  return 'muted'
}

export function DevelopStationView({
  feature,
  screens,
  actionBusy,
  actionFeedback,
  onDevelopAction,
  onClearFeedback,
  onOpenScreen,
}: DevelopStationViewProps): ReactElement {
  const wf = feature.featureWorkflow
  const jobs = wf?.devJobs ?? []
  const screenNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of screens) {
      if (s.id) map.set(s.id, s.name)
    }
    return map
  }, [screens])

  const eligibleScreens = useMemo(
    () =>
      screens.filter(
        (s) => s.id && s.bindable && s.screenWorkflow?.digest && !s.screenWorkflow.startReason,
      ),
    [screens],
  )
  const skippedScreens = useMemo(
    () =>
      screens.filter(
        (s) =>
          !s.id ||
          !s.bindable ||
          !s.screenWorkflow?.digest ||
          Boolean(s.screenWorkflow.startReason),
      ),
    [screens],
  )

  const eligibleKey = useMemo(
    () => eligibleScreens.map((s) => `${s.id}:${s.screenWorkflow?.digest ?? ''}`).join('|'),
    [eligibleScreens],
  )

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    eligibleScreens.map((s) => s.id!).filter(Boolean),
  )
  const [batchRequestId, setBatchRequestId] = useState<string>(makeRequestId)
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null)
  const [retryDecision, setRetryDecision] = useState('')

  useEffect(() => {
    setSelectedIds(eligibleScreens.map((s) => s.id!).filter(Boolean))
    setBatchRequestId(makeRequestId())
  }, [feature.key, eligibleKey])

  useEffect(() => {
    setRetryingJobId(null)
    setRetryDecision('')
  }, [feature.key])

  const toggleScreen = (sid: string): void => {
    setSelectedIds((prev) =>
      prev.includes(sid) ? prev.filter((id) => id !== sid) : [...prev, sid],
    )
    setBatchRequestId(makeRequestId())
  }

  const handleBatchEnqueue = async (): Promise<void> => {
    if (!onDevelopAction || actionBusy) return
    const screensPayload: Record<string, string> = {}
    for (const screen of eligibleScreens) {
      if (screen.id && selectedIds.includes(screen.id) && screen.screenWorkflow?.digest) {
        screensPayload[screen.id] = screen.screenWorkflow.digest
      }
    }
    if (Object.keys(screensPayload).length === 0) return
    const res = await onDevelopAction({
      action: 'enqueue',
      featurePath: feature.path,
      screens: screensPayload,
      requestId: batchRequestId,
    })
    if (res?.ok) {
      setBatchRequestId(makeRequestId())
    }
  }

  const handleCancelJob = async (job: ProductDevelopJob): Promise<void> => {
    if (!onDevelopAction || actionBusy) return
    await onDevelopAction({
      action: 'cancel',
      featurePath: feature.path,
      jobId: job.jobId,
      expectedStatus: job.status,
    })
  }

  const handleRetrySubmit = async (job: ProductDevelopJob): Promise<void> => {
    if (!onDevelopAction || actionBusy) return
    const res = await onDevelopAction({
      action: 'retry',
      featurePath: feature.path,
      jobId: job.jobId,
      expectedStatus: job.status,
      ...(job.attempt ? { expectedAttempt: job.attempt } : {}),
      ...(retryDecision.trim() ? { decision: retryDecision.trim() } : {}),
    })
    if (res?.ok) {
      setRetryingJobId(null)
      setRetryDecision('')
    }
  }

  const handleCompleteJob = async (
    job: ProductDevelopJob,
    outcome: '已完成' | '已完成（原有实现）',
  ): Promise<void> => {
    if (!onDevelopAction || actionBusy) return
    await onDevelopAction({
      action: 'completeJob',
      featurePath: feature.path,
      jobId: job.jobId,
      expectedStatus: job.status,
      outcome,
    })
  }

  const handleVerifyFeature = async (): Promise<void> => {
    if (!onDevelopAction || actionBusy) return
    await onDevelopAction({
      action: 'verifyFeature',
      featurePath: feature.path,
    })
  }

  const canVerifyFeature = Boolean(
    onDevelopAction &&
    wf &&
    wf.designDone &&
    wf.total > 0 &&
    wf.completed === wf.total &&
    !wf.developmentDone,
  )

  const selectedCount = selectedIds.filter((id) => eligibleScreens.some((s) => s.id === id)).length

  return (
    <div className="appdev-station-panel">
      {actionFeedback && (
        <div
          className={`appdev-feedback${actionFeedback.tone === 'error' ? ' is-error' : ' is-ok'}`}
          role="status"
        >
          <span>{actionFeedback.text}</span>
          {onClearFeedback && (
            <button type="button" className="appdev-link" onClick={onClearFeedback}>
              知道了
            </button>
          )}
        </div>
      )}

      <dl className="appdev-counts">
        <div>
          <dt>已定稿</dt>
          <dd>
            {wf?.confirmed ?? 0}/{wf?.total ?? screens.length}
          </dd>
        </div>
        <div>
          <dt>已开发</dt>
          <dd>
            {wf?.completed ?? 0}/{wf?.total ?? screens.length}
          </dd>
        </div>
        <div>
          <dt>本批可派</dt>
          <dd>{eligibleScreens.length}</dd>
        </div>
        <div>
          <dt>开发批次</dt>
          <dd>{jobs.length}</dd>
        </div>
        <div>
          <dt>整功能复核</dt>
          <dd>{wf?.developmentDone ? '已通过' : '待完成'}</dd>
        </div>
      </dl>

      {canVerifyFeature && (
        <div className="appdev-pick-bar" role="region" aria-label="整功能开发复核">
          <div className="appdev-pick-copy">
            <strong>全部 {wf?.total} 个画面均已开发完成，可确认整功能复核</strong>
            <span>
              确认后将写入 <code>runs/2-develop/screens.json</code> 的 <code>verifiedRevision</code>
              ，打通 ② 开发 并放行 ③ 写用例进入 ④ 迭代与验收。
            </span>
          </div>
          <div className="appdev-pick-actions">
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={actionBusy}
              onClick={() => void handleVerifyFeature()}
            >
              确认整功能复核通过
            </button>
          </div>
        </div>
      )}

      <section className="appdev-dev-box" aria-label="合批派工预览">
        <div className="appdev-dev-box-head">
          <div>
            <h2>合批派工预览</h2>
            <p>
              仅纳入已确认设计、无待决项且未完成/未占用的自有画面；只读引用自动跳过，派工记录写入{' '}
              <code>runs/2-develop/screens.json</code>。
            </p>
          </div>
          {onDevelopAction && (
            <button
              type="button"
              className="appdev-button is-primary"
              disabled={actionBusy || selectedCount === 0}
              onClick={() => void handleBatchEnqueue()}
            >
              确认合批派工（{selectedCount} 张）
            </button>
          )}
        </div>

        {eligibleScreens.length > 0 ? (
          <div className="appdev-dev-checklist">
            {eligibleScreens.map((screen) => {
              const sid = screen.id!
              const checked = selectedIds.includes(sid)
              const swf = screen.screenWorkflow!
              return (
                <label key={screen.key} className="appdev-dev-check-row">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={actionBusy}
                    onChange={() => toggleScreen(sid)}
                  />
                  <span className="appdev-dev-check-name">{screen.name}</span>
                  <code className="appdev-mono">{swf.digest?.slice(0, 10)}</code>
                  <span
                    className={`appdev-screen-badge${swf.development === '需重开发' ? ' is-warn' : ' is-done'}`}
                  >
                    {swf.development === '需重开发' ? '需重开发' : swf.design}
                  </span>
                  <button
                    type="button"
                    className="appdev-link"
                    onClick={(e) => {
                      e.preventDefault()
                      onOpenScreen(screen)
                    }}
                  >
                    看样稿
                  </button>
                </label>
              )
            })}
          </div>
        ) : (
          <p className="appdev-dev-empty">
            当前没有可派工的新画面。请先在「① 定产品」确认设计，或处理下方进行中/失败批次。
          </p>
        )}

        {(skippedScreens.length > 0 || feature.references.length > 0) && (
          <div className="appdev-dev-skipped">
            <div className="appdev-dev-subhead">
              本批跳过（{skippedScreens.length + feature.references.length}）
            </div>
            <div className="appdev-list">
              {skippedScreens.map((screen) => (
                <button
                  type="button"
                  key={screen.key}
                  className="appdev-list-row"
                  onClick={() => onOpenScreen(screen)}
                >
                  <span className="appdev-list-name">{screen.name}</span>
                  <span className="appdev-list-note">
                    跳过原因：
                    {screen.screenWorkflow?.startReason ||
                      (!screen.bindable ? '对象待核对' : '缺少设计摘要')}
                  </span>
                  <span className="appdev-screen-badge">
                    {screen.screenWorkflow?.badge ?? '未定'}
                  </span>
                </button>
              ))}
              {feature.references.map((refId) => (
                <div key={`skip-ref:${refId}`} className="appdev-list-row is-static">
                  <span className="appdev-list-name">{refId}</span>
                  <span className="appdev-list-note">只读引用 · 由来源功能维护，不重复派工</span>
                  <span className="appdev-tag">引用</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      <section className="appdev-section" aria-label="开发批次记录">
        <h2>
          开发批次与执行状态<span>{jobs.length}</span>
        </h2>
        {jobs.length === 0 ? (
          <p className="appdev-dev-empty">还没有开发批次记录。</p>
        ) : (
          <div className="appdev-job-list">
            {jobs.map((job) => {
              const tone = jobTone(job.status)
              const isRetrying = retryingJobId === job.jobId
              return (
                <div key={job.jobId} className="appdev-job-card">
                  <div className="appdev-job-head">
                    <div className="appdev-job-title">
                      <strong>{job.label}</strong>
                      <span className={`appdev-status-pill is-${tone}`}>{job.status}</span>
                      <code className="appdev-mono">#{job.jobId.slice(0, 8)}</code>
                      {job.attempt && job.attempt > 1 && (
                        <span className="appdev-tag">第 {job.attempt} 次</span>
                      )}
                    </div>
                    <div className="appdev-actions">
                      {onDevelopAction && job.canCancel && (
                        <>
                          <button
                            type="button"
                            className="appdev-button is-primary"
                            disabled={actionBusy}
                            title="核对完实现与测试后，将本批全部画面标记为已完成"
                            onClick={() => void handleCompleteJob(job, '已完成')}
                          >
                            标记已完成
                          </button>
                          <button
                            type="button"
                            className="appdev-button"
                            disabled={actionBusy}
                            title="确认现有代码已完整覆盖本批画面设计"
                            onClick={() => void handleCompleteJob(job, '已完成（原有实现）')}
                          >
                            原有实现已涵盖
                          </button>
                          <button
                            type="button"
                            className="appdev-button"
                            disabled={actionBusy}
                            onClick={() => void handleCancelJob(job)}
                          >
                            {job.status === '排队中' ? '取消排队' : '取消本批'}
                          </button>
                        </>
                      )}
                      {onDevelopAction && job.canRetry && (
                        <button
                          type="button"
                          className={`appdev-button${isRetrying ? ' is-active' : ' is-primary'}`}
                          disabled={actionBusy}
                          onClick={() => {
                            setRetryingJobId(isRetrying ? null : job.jobId)
                            setRetryDecision('')
                          }}
                        >
                          重试本批
                        </button>
                      )}
                    </div>
                  </div>

                  {job.detail && <p className="appdev-job-detail">{job.detail}</p>}

                  <div className="appdev-job-screens">
                    {job.screens.map((sid) => {
                      const outcome = job.outcomes[sid]
                      const screenNode = screens.find((s) => s.id === sid)
                      return (
                        <button
                          type="button"
                          key={sid}
                          className="appdev-job-screen-chip"
                          disabled={!screenNode}
                          onClick={() => screenNode && onOpenScreen(screenNode)}
                        >
                          <span>{screenNameById.get(sid) ?? sid}</span>
                          {outcome && <em>{outcome}</em>}
                        </button>
                      )
                    })}
                  </div>

                  {job.canRetry && isRetrying && (
                    <div className="appdev-redraw-form">
                      <input
                        type="text"
                        value={retryDecision}
                        placeholder="补充本次重试说明或产品决定（可选）"
                        aria-label="重试说明"
                        onChange={(e) => setRetryDecision(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !actionBusy) void handleRetrySubmit(job)
                          else if (e.key === 'Escape') setRetryingJobId(null)
                        }}
                      />
                      <button
                        type="button"
                        className="appdev-button is-primary"
                        disabled={actionBusy}
                        onClick={() => void handleRetrySubmit(job)}
                      >
                        确认重试并填入右侧对话
                      </button>
                      <button
                        type="button"
                        className="appdev-button"
                        disabled={actionBusy}
                        onClick={() => setRetryingJobId(null)}
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )
}
