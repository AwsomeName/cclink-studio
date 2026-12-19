import { useCallback, useEffect, useMemo, useState } from 'react'
import type { WebAffairProjectSnapshot } from '@shared/web-affairs/web-affair-types'
import { workspaceRefLabel, type WorkspaceRef } from '@shared/workspace-ref'
import { useTabStore } from '../../stores'
import { getStaleWebAffairTabIds } from './web-affair-tab-reconciliation'
import { WEB_AFFAIR_CHANGED_EVENT, WEB_AFFAIR_STATUS_LABELS } from './web-affair-view-model'
import type { WebServiceStartupFailure } from '@shared/web-service-startup'
import { WebServiceStartupNotice } from '../diagnostics/WebServiceStartupNotice'

export function WebAffairsSidebar({
  workspaceRef,
}: {
  workspaceRef: WorkspaceRef
}): React.ReactElement {
  const openTab = useTabStore((state) => state.openTab)
  const [affairs, setAffairs] = useState<WebAffairProjectSnapshot | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [startupFailure, setStartupFailure] = useState<WebServiceStartupFailure | null>(null)
  const [confirmClaimId, setConfirmClaimId] = useState<string | null>(null)

  const reload = useCallback(async (): Promise<void> => {
    const affairResult = await window.cclinkStudio.webAffairs.getSnapshot({ workspaceRef })
    if (!affairResult.success) {
      setStartupFailure(affairResult.error.startupFailure ?? null)
      setError(affairResult.error.message)
      return
    }
    const tabStore = useTabStore.getState()
    for (const tabId of getStaleWebAffairTabIds(tabStore.tabs, affairResult.data, workspaceRef)) {
      tabStore.closeTab(tabId)
    }
    setAffairs(affairResult.data)
    setStartupFailure(null)
    setError(null)
  }, [workspaceRef])

  useEffect(() => {
    void reload().catch((reason) =>
      setError(reason instanceof Error ? reason.message : String(reason)),
    )
  }, [reload])

  useEffect(() => {
    const handleChange = (): void => {
      void reload().catch((reason) =>
        setError(reason instanceof Error ? reason.message : String(reason)),
      )
    }
    window.addEventListener(WEB_AFFAIR_CHANGED_EVENT, handleChange)
    return () => window.removeEventListener(WEB_AFFAIR_CHANGED_EVENT, handleChange)
  }, [reload])

  useEffect(
    () =>
      window.cclinkStudio.webAffairs.onChanged(() => {
        void reload().catch((reason) =>
          setError(reason instanceof Error ? reason.message : String(reason)),
        )
      }),
    [reload],
  )

  const sortedAffairs = useMemo(
    () =>
      [...(affairs?.affairs ?? [])]
        .filter((affair) => affair.kind === 'generic' || affair.kind === 'image-research')
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    [affairs],
  )

  const openAffair = (affairId: string, affairTitle: string): void => {
    openTab({
      type: 'web-affair',
      title: affairTitle,
      icon: '📋',
      webAffair: { affairId },
      workspaceRef,
    })
  }

  const claimLegacyAffair = async (affairId: string): Promise<void> => {
    setSaving(true)
    setError(null)
    try {
      const result = await window.cclinkStudio.webAffairs.claimLegacyAffair({
        workspaceRef,
        affairId,
      })
      if (!result.success) {
        setError(result.error.message)
        return
      }
      setConfirmClaimId(null)
      await reload()
      openAffair(result.data.id, result.data.title)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="web-affairs-sidebar">
      {startupFailure ? (
        <WebServiceStartupNotice failure={startupFailure} />
      ) : error ? (
        <div className="web-affairs-error">{error}</div>
      ) : null}
      {affairs && affairs.unassignedAffairCount > 0 ? (
        <div className="web-affairs-legacy-notice">
          <strong>待归属旧事务 · {affairs.unassignedAffairCount}</strong>
          <p>不会按旧路径自动归类。只有你逐项确认后，才会归入当前项目。</p>
          <div className="web-affairs-legacy-list">
            {affairs.unassignedAffairs.map((legacy) => (
              <div key={legacy.id} className="web-affairs-legacy-item">
                <span>
                  <b>{legacy.title}</b>
                  <small>{legacy.objective}</small>
                  <small>
                    原工作空间：{workspaceRefLabel(legacy.sourceWorkspaceRef)} · 关联{' '}
                    {legacy.accountCount} 个账号
                  </small>
                </span>
                {confirmClaimId === legacy.id ? (
                  <div className="web-affairs-legacy-confirm">
                    <em>确认归入当前项目？主进程会重新校验其主体和账号。</em>
                    <div>
                      <button type="button" onClick={() => setConfirmClaimId(null)}>
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void claimLegacyAffair(legacy.id)}
                      >
                        {saving ? '校验中…' : '确认归入'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" onClick={() => setConfirmClaimId(legacy.id)}>
                    归入当前项目
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : null}
      {!affairs && !error ? <div className="web-affairs-empty">正在读取事务…</div> : null}
      {affairs && !affairs.archived?.length && sortedAffairs.length === 0 ? (
        <div className="web-affairs-empty">当前项目没有历史网页事务记录。</div>
      ) : null}
      {!!affairs?.archived?.length && (
        <details className="web-affairs-list">
          <summary>已归档（{affairs.archived.length}）</summary>
          {affairs.archived.map((a) => (
            <details key={a.id} className="web-affair-row">
              <summary>
                {a.title} · {new Date(a.archivedAt!).toLocaleDateString()}
              </summary>
              {a.events.map((event) => (
                <small key={event.id}>
                  {new Date(event.occurredAt).toLocaleString()} · {event.summary}
                </small>
              ))}
            </details>
          ))}
        </details>
      )}
      <div className="web-affairs-list">
        {sortedAffairs.map((affair) => {
          const completed = affair.flow.nodes.filter((node) => node.status === 'completed').length
          return (
            <button
              type="button"
              className="web-affair-row"
              key={affair.id}
              onClick={() => openAffair(affair.id, affair.title)}
            >
              <span className="web-affair-row-title">
                <strong>{affair.title}</strong>
                <em className={`web-affair-status ${affair.status}`}>
                  {WEB_AFFAIR_STATUS_LABELS[affair.status]}
                </em>
              </span>
              <span>{affair.objective}</span>
              <small>
                {completed}/{affair.flow.nodes.length} 个节点完成 ·{' '}
                {new Date(affair.updatedAt).toLocaleDateString()}
              </small>
            </button>
          )
        })}
      </div>
    </div>
  )
}
